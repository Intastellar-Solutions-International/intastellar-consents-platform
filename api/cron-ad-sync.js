/**
 * GET /api/cron-ad-sync
 *
 * Vercel cron — runs daily (schedule in vercel.json).
 *
 * For every active ad connection (account_id + access_token set):
 *   1. Refreshes the access token if needed.
 *   2. Determines which days in the last BACKFILL_DAYS are missing from
 *      the ad_daily_data cache table.
 *   3. Fetches missing days in one API call using daily granularity.
 *   4. Upserts each day into ad_daily_data.
 *
 * On first run a connection gets up to BACKFILL_DAYS of history.
 * After that, only yesterday is fetched (1 call per connection per day).
 *
 * Required env vars:
 *   CRON_SECRET           — Vercel sends this automatically
 *   POSTGRES_URL
 *   GOOGLE_ADS_DEVELOPER_TOKEN (Google Ads only)
 *   GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET
 *   META_ADS_CLIENT_ID / META_ADS_CLIENT_SECRET
 *   LINKEDIN_CLIENT_ID / LINKEDIN_CLIENT_SECRET
 *
 * Optional env vars:
 *   CRON_AD_SYNC_BACKFILL_DAYS  — how far back missing days are filled (default and max 400)
 */

import { tryRefreshToken, fetchPlatformDataDaily, PLATFORM_MAX_DAYS } from "./_ad-platform-fetch.js";
import { getEcbRates, fx } from "./_fx.js";
import { getPool } from "./_db.js";
import { importGa4Orders, importStatus } from "./_ga4-orders.js";
import { validateJwt, withMembership } from "./_member-auth.js";
import { ensureExtraPropertiesColumn } from "./_gsc-properties.js";

// How far back the nightly run looks for missing days. A day the sync missed
// (an expired token, an API outage) used to stay missing for good once it was
// older than 30 days — Ad Spend totals and Blended ROAS then fell short of the
// live campaign rows. Missing days are fetched in one request per connection
// (first missing → last missing), so a long window costs one call, not many.
const BACKFILL_DAYS = Math.min(
    parseInt(process.env.CRON_AD_SYNC_BACKFILL_DAYS || "400", 10),
    400
);

function isoDate(d) {
    return d.toISOString().slice(0, 10);
}

function daysInRange(fromDate, toDate) {
    const days = [];
    let d = new Date(fromDate + "T00:00:00Z");
    const end = new Date(toDate + "T00:00:00Z");
    while (d <= end) {
        days.push(isoDate(d));
        d = new Date(d.getTime() + 86_400_000);
    }
    return days;
}

async function ensureDailyTable(db) {
    await db.query(`
        CREATE TABLE IF NOT EXISTS ad_daily_data (
            id              SERIAL      PRIMARY KEY,
            organisation_id INTEGER     NOT NULL,
            domain          TEXT        NOT NULL,
            platform        TEXT        NOT NULL,
            date            DATE        NOT NULL,
            clicks          BIGINT      NOT NULL DEFAULT 0,
            impressions     BIGINT      NOT NULL DEFAULT 0,
            spend           NUMERIC(14,4),
            currency        TEXT,
            synced_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            UNIQUE (organisation_id, domain, platform, date)
        )
    `);
    // Search Console's own weighted-average ranking metric for the day —
    // unlike CTR, this isn't derivable from clicks/impressions, so it needs
    // its own column. NULL for every other platform.
    await db.query(`ALTER TABLE ad_daily_data ADD COLUMN IF NOT EXISTS avg_position NUMERIC(6,2)`).catch(() => {});
    await ensureExtraPropertiesColumn(db).catch(() => {});
    // spend_eur: native spend converted to EUR at the time of sync, using ECB
    // rates fetched that day. Used by ad-spend-report.js to convert to any
    // display currency without re-hitting ECB on every page load.
    await db.query(`ALTER TABLE ad_daily_data ADD COLUMN IF NOT EXISTS spend_eur NUMERIC(14,4)`).catch(() => {});
    // Outcome of the most recent sync per connection, so Ad Connections can
    // show "last synced … / no data / <error>" instead of failures only
    // living in the function logs.
    await db.query(`
        ALTER TABLE ad_platform_connections
            ADD COLUMN IF NOT EXISTS last_sync_at     TIMESTAMPTZ,
            ADD COLUMN IF NOT EXISTS last_sync_status TEXT,
            ADD COLUMN IF NOT EXISTS last_sync_error  TEXT,
            ADD COLUMN IF NOT EXISTS last_sync_days   INTEGER
    `).catch(() => {});
}

// status: "ok" (days saved), "no-data" (platform returned nothing for the
// missing days), "up-to-date", or "error". Best-effort — a failed status
// write must never fail the sync itself.
async function recordSync(db, conn, status, { error = null, days = null } = {}) {
    await db.query(
        `UPDATE ad_platform_connections
            SET last_sync_at = NOW(), last_sync_status = $2, last_sync_error = $3, last_sync_days = $4
          WHERE id = $1`,
        [conn.id, status, error ? String(error).slice(0, 500) : null, days]
    ).catch(e => console.warn("[cron-ad-sync] recordSync failed:", e.message));
}

// "Sync now" in the dashboard calls this from the browser: same-origin in
// production, cross-origin from the dev server, so it needs to answer CORS.
const ALLOWED_ORIGINS = [
    "https://www.intastellarconsents.com",
    "https://www.consentsmanagement.com",
    "https://consentsplatform.com",
    "http://localhost:8080",
    "http://localhost:3000",
];

async function handler(req, res) {
    const origin = req.headers.origin || "";
    if (ALLOWED_ORIGINS.includes(origin)) {
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Vary", "Origin");
    }
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Organisation, Content-Type");
    if (req.method === "OPTIONS") return res.status(204).end();
    if (req.method !== "GET" && req.method !== "POST") {
        return res.status(405).json({ error: "Method not allowed" });
    }

    // Two auth modes:
    // 1. Vercel cron: Authorization: Bearer <CRON_SECRET>
    // 2. Manual trigger from the dashboard: Authorization: Bearer <JWT>  + Organisation header + ?domain=
    const secret = process.env.CRON_SECRET;
    const isCronCall = secret && req.headers.authorization === `Bearer ${secret}`;
    const jwt = !isCronCall ? validateJwt(req.headers.authorization) : null;

    if (!isCronCall && !jwt) {
        return res.status(401).json({ error: "Unauthorized" });
    }

    const db = getPool();
    await ensureDailyTable(db);

    // Manual trigger: scope to the requesting org + optional domain/platform/date filter
    const manualOrgId   = jwt ? parseInt(req.headers.organisation || "", 10) : null;
    const manualDomain  = jwt ? (req.query.domain    || "").trim().toLowerCase() : null;
    const manualPlat    = jwt ? (req.query.platform  || "").trim()               : null;
    const manualFrom    = jwt ? (req.query.fromDate  || "").trim()               : null;
    const manualTo      = jwt ? (req.query.toDate    || "").trim()               : null;

    const whereExtra = manualOrgId
        ? `AND organisation_id = ${manualOrgId}
           ${manualDomain ? `AND LOWER(domain) = '${manualDomain.replace(/'/g, "''")}'` : ""}
           ${manualPlat   ? `AND platform = '${manualPlat.replace(/'/g, "''")}'`         : ""}`
        : "";

    // Fetch connections (all for cron, scoped for manual trigger)
    const { rows: connections } = await db.query(`
        SELECT id, organisation_id, domain, platform, account_id, account_label,
               login_customer_id, account_currency, extra_account_ids,
               access_token, refresh_token, token_expires_at
        FROM ad_platform_connections
        WHERE account_id IS NOT NULL AND access_token IS NOT NULL
        ${whereExtra}
        ORDER BY organisation_id, domain, platform
    `);

    const today = new Date();
    const yesterday = isoDate(new Date(today.getTime() - 86_400_000));
    const backfillFrom = isoDate(new Date(today.getTime() - BACKFILL_DAYS * 86_400_000));

    // Fetch ECB rates once for the whole sync run so every platform's native
    // currency can be normalised to EUR in the same upsert (no per-row fetch).
    const fxRates = await getEcbRates().catch(() => null);

    const results = [];
    let totalDaysFetched = 0;
    let totalErrors = 0;

    for (const rawConn of connections) {
        const conn = { ...rawConn };
        const tag = `[${conn.platform}] ${conn.domain}`;

        // For manual triggers with a requested date range: clamp to the platform's
        // maximum look-back window. Cron runs always use the global backfill window.
        // Never further back than the platform keeps data (GA4 365 days, …)
        const platformMax = PLATFORM_MAX_DAYS[conn.platform] || BACKFILL_DAYS;
        let windowFrom = platformMax < BACKFILL_DAYS
            ? isoDate(new Date(today.getTime() - platformMax * 86_400_000))
            : backfillFrom;
        let windowTo   = yesterday;
        if (manualFrom && manualTo) {
            const maxDays = PLATFORM_MAX_DAYS[conn.platform] || BACKFILL_DAYS;
            const platformEarliestMs = today.getTime() - maxDays * 86_400_000;
            const requestedFromMs    = new Date(manualFrom + "T00:00:00Z").getTime();
            const requestedToMs      = new Date(manualTo   + "T00:00:00Z").getTime();
            windowFrom = isoDate(new Date(Math.max(requestedFromMs, platformEarliestMs)));
            windowTo   = isoDate(new Date(Math.min(requestedToMs,   today.getTime() - 86_400_000)));
            if (windowFrom > windowTo) {
                results.push({ tag, platform: conn.platform, status: "skipped", reason: "date range out of platform window" });
                continue;
            }
        }

        // Find which days in the window are already cached
        const { rows: cachedRows } = await db.query(
            `SELECT date::text AS date FROM ad_daily_data
             WHERE organisation_id=$1 AND domain=$2 AND platform=$3
               AND date >= $4::date AND date <= $5::date`,
            [conn.organisation_id, conn.domain, conn.platform, windowFrom, windowTo]
        );
        const cached = new Set(cachedRows.map(r => r.date));
        const allDays = daysInRange(windowFrom, windowTo);
        const missingDays = allDays.filter(d => !cached.has(d));

        // Refresh token before any API call (currency resolution or data fetch).
        try {
            const refreshed = await tryRefreshToken(db, conn);
            conn.access_token = refreshed.access_token;
        } catch (e) {
            console.warn(`${tag} token refresh failed:`, e.message);
        }

        // For Google Ads connections where account_currency was never stored (or was
        // stored wrong), resolve the real currency from the API and backfill stale
        // cache rows — even when all days are already cached and no fetch is needed.
        if (conn.platform === "google_ads" && !conn.account_currency && conn.account_id) {
            try {
                const customerId = conn.account_id.replace(/\D/g, "");
                const devToken = process.env.GOOGLE_ADS_DEVELOPER_TOKEN || "";
                const gadsHeaders = {
                    Authorization: `Bearer ${conn.access_token}`,
                    "developer-token": devToken,
                    "Content-Type": "application/json",
                };
                if (conn.login_customer_id) {
                    gadsHeaders["login-customer-id"] = String(conn.login_customer_id).replace(/\D/g, "");
                }
                const cr = await fetch(
                    `https://googleads.googleapis.com/v25/customers/${customerId}/googleAds:search`,
                    { method: "POST", headers: gadsHeaders, body: JSON.stringify({ query: "SELECT customer.currency_code FROM customer LIMIT 1" }) }
                );
                if (cr.ok) {
                    const cd = await cr.json().catch(() => ({}));
                    const resolvedCurrency = cd?.results?.[0]?.customer?.currencyCode || null;
                    if (resolvedCurrency) {
                        conn.account_currency = resolvedCurrency;
                        await db.query(
                            `UPDATE ad_platform_connections SET account_currency=$1, updated_at=NOW()
                             WHERE organisation_id=$2 AND domain=$3 AND platform='google_ads'`,
                            [resolvedCurrency, conn.organisation_id, conn.domain]
                        ).catch(() => {});
                        // Fix stale cache rows: correct currency and null out spend_eur so
                        // the query-time conversion uses the right currency going forward.
                        await db.query(
                            `UPDATE ad_daily_data SET currency=$1, spend_eur=NULL
                             WHERE organisation_id=$2 AND domain=$3 AND platform='google_ads'
                               AND currency IS DISTINCT FROM $1`,
                            [resolvedCurrency, conn.organisation_id, conn.domain]
                        ).catch(() => {});
                        console.log(`${tag} resolved and stored currency: ${resolvedCurrency}`);
                    }
                }
            } catch (e) {
                console.warn(`${tag} currency resolution failed:`, e.message);
            }
        }

        if (missingDays.length === 0) {
            results.push({ tag, platform: conn.platform, status: "up-to-date" });
            await recordSync(db, conn, "up-to-date", { days: 0 });
            continue;
        }

        // Fetch the full missing range in one call (daily granularity)
        const fromDate = missingDays[0];
        const toDate = missingDays[missingDays.length - 1];

        let byDay;
        try {
            byDay = await fetchPlatformDataDaily(conn, fromDate, toDate, db);
        } catch (err) {
            console.error(`${tag} fetch failed:`, err.message);
            results.push({ tag, platform: conn.platform, status: "error", error: err.message });
            totalErrors++;
            await recordSync(db, conn, "error", { error: err.message });
            continue;
        }

        // Upsert each day
        let daysSaved = 0;
        for (const day of missingDays) {
            const v = byDay[day];
            if (!v) continue; // platform returned no data for this day (e.g. no campaigns active)
            const spendEur = fxRates && v.spend != null && v.currency
                ? fx(v.spend, v.currency, "EUR", fxRates)
                : null;
            try {
                await db.query(`
                    INSERT INTO ad_daily_data
                        (organisation_id, domain, platform, date, clicks, impressions, spend, currency, avg_position, spend_eur)
                    VALUES ($1,$2,$3,$4::date,$5,$6,$7,$8,$9,$10)
                    ON CONFLICT (organisation_id, domain, platform, date) DO UPDATE SET
                        clicks       = EXCLUDED.clicks,
                        impressions  = EXCLUDED.impressions,
                        spend        = EXCLUDED.spend,
                        currency     = COALESCE(EXCLUDED.currency, ad_daily_data.currency),
                        avg_position = EXCLUDED.avg_position,
                        spend_eur    = COALESCE(EXCLUDED.spend_eur, ad_daily_data.spend_eur),
                        synced_at    = NOW()
                `, [
                    conn.organisation_id, conn.domain, conn.platform, day,
                    v.clicks || 0, v.impressions || 0, v.spend ?? null, v.currency ?? null,
                    v.avgPosition ?? null, spendEur ?? null,
                ]);
                daysSaved++;
            } catch (e) {
                console.error(`${tag} DB insert for ${day}:`, e.message);
            }
        }

        totalDaysFetched += daysSaved;
        // 0 days saved is not a success worth reporting as "synced" — it's
        // what a silently-failing parser looked like (see Microsoft Ads CSV).
        const syncStatus = daysSaved > 0 ? "synced" : "no-data";
        results.push({ tag, platform: conn.platform, status: syncStatus, missingDays: missingDays.length, daysSaved });
        await recordSync(db, conn, daysSaved > 0 ? "ok" : "no-data", { days: daysSaved });
        console.log(`${tag} synced ${daysSaved}/${missingDays.length} days`);
    }

    // GA4 purchases (Sales page gap filling, api/_ga4-orders.js): for sites
    // that imported them once, refresh the last 14 days each night — GA4 keeps
    // processing a day for up to 48 hours. Sites that never imported are left alone.
    const ga4Results = [];
    for (const rawConn of connections.filter((c) => c.platform === "google_analytics")) {
        try {
            const { rows: sites } = await db.query(
                `SELECT id, organisation_id FROM analytics_sites WHERE organisation_id = $1 AND LOWER(domain) = LOWER($2) AND active = true LIMIT 1`,
                [rawConn.organisation_id, rawConn.domain],
            );
            if (!sites.length || !(await importStatus(db, sites[0].id))) continue;
            const conn = await tryRefreshToken(db, { ...rawConn }).catch(() => rawConn);
            const today = isoDate(new Date());
            const r = await importGa4Orders(db, { id: sites[0].id, organisationId: sites[0].organisation_id }, conn,
                isoDate(new Date(Date.now() - 14 * 86_400_000)), today);
            ga4Results.push({ domain: rawConn.domain, orders: r.orders });
        } catch (e) {
            console.warn(`[ga4 orders] ${rawConn.domain}:`, e.message);
            ga4Results.push({ domain: rawConn.domain, error: e.message });
        }
    }

    return res.status(200).json({
        ga4Orders: ga4Results,
        ok: true,
        connections: connections.length,
        totalDaysFetched,
        totalErrors,
        results,
    });
}

export default withMembership(handler);
