import { CONFIG_ERROR_PREFIXES } from "./ad-conversion-push.js";
import { getPool } from "./_db.js";
import { validateJwt, withMembership } from "./_member-auth.js";
import { ensureExtraPropertiesColumn } from "./_gsc-properties.js";
/**
 * GET    /api/ad-connections?domain=example.com  — list connections for org (optionally filtered by domain)
 * DELETE /api/ad-connections?platform=google_ads&domain=example.com — remove a connection
 *
 * Required headers: Authorization: Bearer <token>, Organisation: <org_id>
 *
 * Required env vars:
 *   POSTGRES_URL — Neon connection string
 */
const ALLOWED_ORIGINS = [
    "https://www.intastellarconsents.com",
    "https://www.consentsmanagement.com",
    "https://consentsplatform.com",
    "http://localhost:8080",
    "http://localhost:3000",
];

function setCors(req, res) {
    const origin = req.headers.origin || "";
    if (ALLOWED_ORIGINS.includes(origin)) res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,PATCH,DELETE,OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Authorization,Organisation,Content-Type");
}

// Platforms that authenticate with a static API key instead of OAuth.
// POST /api/ad-connections verifies the key and saves the connection.
const API_KEY_PLATFORMS = new Set(["openai_ads"]);

let tableReady = false;
async function ensureTable(db) {
    if (tableReady) return;
    await db.query(`
        CREATE TABLE IF NOT EXISTS ad_platform_connections (
            id                SERIAL PRIMARY KEY,
            organisation_id   INTEGER NOT NULL,
            domain            TEXT    NOT NULL,
            platform          TEXT    NOT NULL,
            account_id        TEXT,
            account_label     TEXT,
            login_customer_id TEXT,
            account_currency  TEXT,
            access_token      TEXT,
            refresh_token     TEXT,
            token_expires_at  TIMESTAMPTZ,
            scopes            TEXT,
            created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            UNIQUE (organisation_id, domain, platform)
        )
    `);
    await db.query(`ALTER TABLE ad_platform_connections ADD COLUMN IF NOT EXISTS login_customer_id TEXT`).catch(() => {});
    await db.query(`ALTER TABLE ad_platform_connections ADD COLUMN IF NOT EXISTS account_currency TEXT`).catch(() => {});
    // conversion_action stores the platform-specific conversion identifier needed to push:
    // Google Ads → resource name like "customers/123/conversionActions/456"
    // Microsoft Ads → conversion goal name (string)
    // Meta Ads → Pixel ID — distinct from account_id, which is the ad account
    // (act_...) used for reading spend reports, not a valid Conversions API
    // destination. Picked via the same live picker Google Ads uses (see
    // api/ad-conversion-actions.js / AnalyticsSettings.js).
    await db.query(`ALTER TABLE ad_platform_connections ADD COLUMN IF NOT EXISTS conversion_action TEXT`).catch(() => {});
    // Extra Search Console properties (_gsc-properties.js, api/gsc-properties.js)
    await ensureExtraPropertiesColumn(db).catch(() => {});
    // Last sync outcome — written by cron-ad-sync.js (which also adds these),
    // read here so the UI can show it; ensured on both sides so neither
    // depends on the other having run first.
    await db.query(`
        ALTER TABLE ad_platform_connections
            ADD COLUMN IF NOT EXISTS last_sync_at     TIMESTAMPTZ,
            ADD COLUMN IF NOT EXISTS last_sync_status TEXT,
            ADD COLUMN IF NOT EXISTS last_sync_error  TEXT,
            ADD COLUMN IF NOT EXISTS last_sync_days   INTEGER
    `).catch(() => {});
    tableReady = true;
}

async function handler(req, res) {
    setCors(req, res);
    if (req.method === "OPTIONS") return res.status(204).end();

    const authHeader = req.headers.authorization
        || (req.query.token ? `Bearer ${req.query.token}` : "");
    const jwt = validateJwt(authHeader, { allowCron: true });
    if (!jwt) return res.status(401).json({ error: "Unauthorized" });

    const orgId = parseInt(
        req.headers.organisation || req.headers.organization || req.query.org || "0", 10
    );
    if (!orgId) return res.status(400).json({ error: "Organisation header or ?org param required" });

    const db = getPool();
    await ensureTable(db);

    if (req.method === "GET") {
        const { domain } = req.query;

        // Query finalized connections
        const finalizedResult = domain
            ? await db.query(
                `SELECT id, platform, domain, account_id, account_label, login_customer_id, account_currency, scopes, extra_account_ids,
                        conversion_action, created_at, updated_at,
                        last_sync_at, last_sync_status, last_sync_error, last_sync_days,
                        (access_token IS NOT NULL) AS has_token, NULL::uuid AS pending_id
                 FROM ad_platform_connections WHERE organisation_id=$1 AND domain=$2 ORDER BY platform`,
                [orgId, domain]
            )
            : await db.query(
                `SELECT id, platform, domain, account_id, account_label, login_customer_id, account_currency, scopes, extra_account_ids,
                        conversion_action, created_at, updated_at,
                        last_sync_at, last_sync_status, last_sync_error, last_sync_days,
                        (access_token IS NOT NULL) AS has_token, NULL::uuid AS pending_id
                 FROM ad_platform_connections WHERE organisation_id=$1 ORDER BY domain, platform`,
                [orgId]
            );

        // Also check pending_ad_connections for OAuth flows that completed but never had
        // an account selected. Surface these so the user can finish without re-doing OAuth.
        let pendingRows = [];
        try {
            const pendingParams = domain ? [orgId, domain] : [orgId];
            const pendingWhere = domain
                ? `WHERE organisation_id=$1 AND domain=$2`
                : `WHERE organisation_id=$1`;

            const pendingResult = await db.query(
                `SELECT DISTINCT ON (organisation_id, domain, platform)
                        id AS pending_id, platform, domain, scopes, created_at
                 FROM pending_ad_connections
                 ${pendingWhere}
                 ORDER BY organisation_id, domain, platform, created_at DESC`,
                pendingParams
            );

            // Only surface pending entries that don't already have a finalized connection
            const finalizedKey = new Set(
                finalizedResult.rows.map(r => `${r.domain}|${r.platform}`)
            );
            pendingRows = pendingResult.rows
                .filter(r => !finalizedKey.has(`${r.domain}|${r.platform}`))
                .map(r => ({
                    id: null,
                    platform: r.platform,
                    domain: r.domain,
                    account_id: null,
                    account_label: null,
                    login_customer_id: null,
                    account_currency: null,
                    scopes: r.scopes,
                    created_at: r.created_at,
                    updated_at: r.created_at,
                    has_token: true,
                    pending_id: r.pending_id,
                }));
        } catch (_) {
            // pending_ad_connections table doesn't exist yet — ignore
        }

        const connections = [...finalizedResult.rows, ...pendingRows]
            .sort((a, b) => (a.domain || "").localeCompare(b.domain || "") || a.platform.localeCompare(b.platform));

        return res.status(200).json({ connections });
    }

    if (req.method === "POST") {
        let body = {};
        try {
            body = typeof req.body === "object" && req.body !== null ? req.body : JSON.parse(req.body || "{}");
        } catch { return res.status(400).json({ error: "Invalid JSON" }); }

        const { platform, domain, apiKey } = body;
        if (!platform || !domain || !apiKey) {
            return res.status(400).json({ error: "platform, domain, and apiKey are required" });
        }
        if (!API_KEY_PLATFORMS.has(platform)) {
            return res.status(400).json({ error: `${platform} uses OAuth — use the Connect button instead` });
        }

        // Verify the key against the ad account endpoint and fetch account metadata
        let accountId, accountLabel, currency;
        try {
            const verifyResp = await fetch("https://api.ads.openai.com/v1/ad_account", {
                headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
            });
            if (!verifyResp.ok) {
                const raw = await verifyResp.text().catch(() => "");
                return res.status(400).json({ error: `OpenAI Ads rejected the key (${verifyResp.status}): ${raw.slice(0, 120)}` });
            }
            const acct = await verifyResp.json();
            accountId    = acct.id   || null;
            accountLabel = acct.name || acct.url || acct.id || "OpenAI Ads account";
            currency     = acct.currency_code || "USD";
        } catch (err) {
            return res.status(502).json({ error: `Could not reach OpenAI Ads API: ${err.message}` });
        }

        await db.query(`
            INSERT INTO ad_platform_connections
                (organisation_id, domain, platform, account_id, account_label, account_currency, access_token, updated_at)
            VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
            ON CONFLICT (organisation_id, domain, platform) DO UPDATE SET
                account_id       = EXCLUDED.account_id,
                account_label    = EXCLUDED.account_label,
                account_currency = EXCLUDED.account_currency,
                access_token     = EXCLUDED.access_token,
                updated_at       = NOW()`,
            [orgId, domain, platform, accountId, accountLabel, currency, apiKey]
        );

        return res.status(200).json({ ok: true, accountId, accountLabel, currency });
    }

    if (req.method === "PATCH") {
        const { platform, domain } = req.query;
        if (!platform || !domain) return res.status(400).json({ error: "?platform= and ?domain= required" });
        let body = {};
        try {
            body = typeof req.body === "object" && req.body !== null ? req.body : JSON.parse(req.body || "{}");
        } catch { return res.status(400).json({ error: "Invalid JSON" }); }
        const { conversionAction } = body;
        const result = await db.query(
            `UPDATE ad_platform_connections SET conversion_action=$1, updated_at=NOW()
             WHERE organisation_id=$2 AND domain=$3 AND platform=$4`,
            [conversionAction || null, orgId, domain, platform]
        );
        if (result.rowCount === 0) {
            return res.status(404).json({ error: `No ${platform} connection found for ${domain}` });
        }
        // Pushes that failed only because this setting was missing go back in the
        // queue (the next push run sends the ones the platform still accepts)
        let requeued = 0;
        if (conversionAction) {
            const r = await db.query(
                `UPDATE analytics_conversion_pushes p
                    SET status = 'pending', error_message = NULL, platform_response = NULL
                   FROM analytics_sites s
                  WHERE s.id = p.site_id AND p.organisation_id = $1 AND LOWER(s.domain) = LOWER($2)
                    AND p.platform = $3 AND p.status = 'failed'
                    AND (${CONFIG_ERROR_PREFIXES.map((_, i) => `p.error_message LIKE $${i + 4}`).join(" OR ")})`,
                [orgId, domain, platform, ...CONFIG_ERROR_PREFIXES.map((x) => `${x}%`)]
            ).catch(() => ({ rowCount: 0 }));
            requeued = r.rowCount || 0;
        }
        return res.status(200).json({ ok: true, requeued });
    }

    if (req.method === "DELETE") {
        const { platform, domain } = req.query;
        if (!platform || !domain) return res.status(400).json({ error: "platform and domain are required" });
        // Soft-disconnect: clear tokens but keep conversion_action and other settings so
        // they survive a reconnect. The row without tokens is treated as disconnected by
        // the GET handler (has_token = false) and the OAuth callback upserts tokens back in.
        await db.query(
            `UPDATE ad_platform_connections
             SET access_token=NULL, refresh_token=NULL, token_expires_at=NULL, scopes=NULL, updated_at=NOW()
             WHERE organisation_id=$1 AND domain=$2 AND platform=$3`,
            [orgId, domain, platform]
        );
        return res.status(200).json({ ok: true });
    }

    return res.status(405).json({ error: "Method not allowed" });
}

export default withMembership(handler);
