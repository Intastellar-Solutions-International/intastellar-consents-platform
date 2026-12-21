/**
 * GET /api/cookie-banner?domain=example.com
 *
 * Public endpoint for cookie banners. No authentication required — data
 * describes publicly observable behaviour on the scanned website only.
 *
 * Returns cookies and vendors from the most recent completed scan, grouped
 * into the four standard consent categories:
 *   necessary  — first-party / CMP infrastructure
 *   analytics  — analytics platforms
 *   marketing  — advertising, fingerprinting, social pixels
 *   functional — chat widgets, CDN / font services, unclassified third-parties
 *
 * Query params:
 *   domain  string  required  e.g. "example.com" or "www.example.com"
 *                             (a leading "www." is stripped so both resolve
 *                             to the root-domain scan)
 *
 * Caching: responses are publicly cacheable for 1 hour (CDN edge), with a
 * 24-hour stale-while-revalidate window so banners never block on cold cache.
 *
 * CORS: wildcard — this endpoint is designed to be called from any website.
 */

import { waitUntil } from "@vercel/functions";
import { getPool } from "./_db.js";
import { NOT_FIRST_VISIT, scanRegion, ensureScanColumns } from "./_scan-schema.js";
import { normalizeBannerDomain, isScannableHost } from "./_banner-domain.js";
// _scan-core.js (which bundles Chromium/Puppeteer) is loaded dynamically so
// it doesn't bloat the cold-start module graph for the common happy path.
let tableReady = false;
async function ensureTable(db) {
    if (tableReady) return;
    // Fast existence check — one query instead of running DDL every cold start.
    // Only falls through to full setup on a brand-new database.
    const { rows: exists } = await db.query(
        `SELECT 1 FROM information_schema.tables WHERE table_name = 'pre_consent_scans' LIMIT 1`
    );
    if (exists.length) { tableReady = true; return; }
    await db.query(`
        CREATE TABLE IF NOT EXISTS pre_consent_scans (
            id                SERIAL          PRIMARY KEY,
            domain            VARCHAR(255)    NOT NULL,
            organisation_id   INTEGER         DEFAULT NULL,
            workspace_id      INTEGER         DEFAULT NULL,
            scanned_at        TIMESTAMP       NOT NULL DEFAULT NOW(),
            scan_duration_ms  INTEGER         DEFAULT NULL,
            status            VARCHAR(20)     NOT NULL DEFAULT 'completed'
                                  CHECK (status IN ('pending', 'in_progress', 'completed', 'failed')),
            transfers         JSONB           DEFAULT NULL,
            cookies           JSONB           DEFAULT NULL,
            error_message     TEXT            DEFAULT NULL,
            created_at        TIMESTAMP       NOT NULL DEFAULT NOW()
        )
    `);
    await db.query(
        `CREATE INDEX IF NOT EXISTS idx_pcs_domain_status ON pre_consent_scans (domain, status)`
    );
    await db.query(
        `ALTER TABLE pre_consent_scans ALTER COLUMN organisation_id DROP NOT NULL`
    );
    await db.query(`
        ALTER TABLE pre_consent_scans DROP CONSTRAINT IF EXISTS pre_consent_scans_status_check;
        ALTER TABLE pre_consent_scans ADD CONSTRAINT pre_consent_scans_status_check
            CHECK (status IN ('pending', 'in_progress', 'completed', 'failed'));
    `).catch(() => {});
    tableReady = true;
}

const BANNER_CATEGORY = {
    advertising:    "marketing",
    fingerprinting: "marketing",
    social:         "marketing",
    analytics:      "analytics",
    functional:     "functional",
    cdn:            "functional",
    cmp:            "necessary",
    security:       "security",
    "third-party":  "functional",
};

const BANNER_CATEGORIES = ["necessary", "security", "analytics", "marketing", "functional", "unclassified"];

// Same freshness window as cookie-banner-scan.js and cron-scan-domains.js.
const RESCAN_AFTER_DAYS = 7;
const RETRY_FAILED_AFTER_HOURS = 6;
const FIRST_SCAN_RETRY_MINUTES = 60;

// Shared data-processing: turns raw transfers + cookies arrays into the
// grouped categories object the banner consumes.
// overrides: Record<cookieName, { bannerCategory?, vendor?, description? }>
function buildCategories(domain, transfers, rawCookies, overrides = {}, definitions = [], scanCore) {
    const { categoryFromCookieName, vendorFromCookieName, describeCookie, VENDOR_META, reclassifyStoredTransfer } = scanCore;
    const domainRoot = domain.split(".").slice(-2).join(".");

    const vendorMap = new Map();
    for (const t of (transfers || []).map(reclassifyStoredTransfer)) {
        const bannerCategory = t.bannerCategory || BANNER_CATEGORY[t.category] || "functional";
        if (!vendorMap.has(t.service)) {
            vendorMap.set(t.service, {
                service:           t.service,
                category:          t.category,
                bannerCategory,
                dataRegion:        t.dataRegion,
                dataCountry:       t.dataCountry,
                description:       t.description       || null,
                privacyUrl:        t.privacyUrl        || null,
                legalBasis:        t.legalBasis        || null,
                transferMechanism: t.transferMechanism || null,
                hosts:             [],
                cookies:           [],
            });
        }
        const vendor = vendorMap.get(t.service);
        if (!vendor.hosts.includes(t.host)) vendor.hosts.push(t.host);
    }
    const vendors = [...vendorMap.values()];

    const vendorByService = new Map(vendors.map(v => [v.service, v]));
    const vendorByRoot    = new Map();
    for (const v of vendors) {
        for (const host of v.hosts) {
            vendorByRoot.set(host.split(".").slice(-2).join("."), v);
        }
    }

    const cookies = (rawCookies || []).map(c => {
        const ov            = overrides[c.name] || {};
        const cookieRoot    = (c.domain || "").replace(/^\./, "").split(".").slice(-2).join(".");
        const domainVendor  = vendorByRoot.get(cookieRoot);
        const nameCategory  = categoryFromCookieName(c.name);

        // Check promoted cookie_definitions for this cookie name (exact then prefix)
        const defMatch = definitions.find(d =>
            d.is_prefix ? c.name.startsWith(d.name) : c.name === d.name
        );

        // User override wins for unknown cookies; well-known pattern matches always take priority.
        // No match at all → "unclassified" rather than guessing, so genuinely unclassified
        // cookies surface distinctly instead of being silently bucketed as necessary/functional.
        const bannerCategory = nameCategory
            || (ov.bannerCategory || null)
            || defMatch?.category
            || (domainVendor ? domainVendor.bannerCategory : null)
            || "unclassified";

        const cookieService = vendorFromCookieName(c.name);
        const enriched = {
            name:           c.name,
            domain:         c.domain,
            session:        c.session,
            expires:        c.expires ?? null,
            httpOnly:       c.httpOnly,
            secure:         c.secure,
            sameSite:       c.sameSite,
            bannerCategory,
            description:    ov.description || describeCookie(c.name) || c.description || defMatch?.description || null,
            provider:       ov.vendor || cookieService || defMatch?.vendor || null,
        };

        // Exact service name match, then brand-family fallback (e.g. "Google Ads" cookie
        // on a site where only "Google Analytics" was detected — both are Google).
        const owningVendor = domainVendor
            || vendorByService.get(cookieService)
            || (cookieService
                ? [...vendorByService.values()].find(v =>
                    v.service.split(" ")[0] === cookieService.split(" ")[0])
                : null);
        if (owningVendor) owningVendor.cookies.push(enriched);

        enriched.privacyUrl = owningVendor?.privacyUrl
            || VENDOR_META[enriched.provider]?.privacyUrl
            || null;

        return enriched;
    });

    const categories = Object.fromEntries(
        BANNER_CATEGORIES.map(cat => {
            const catCookies = cookies.filter(c => c.bannerCategory === cat);
            return [
                cat,
                {
                    count:   catCookies.length,
                    cookies: catCookies,
                    vendors: vendors.filter(v => v.bannerCategory === cat),
                },
            ];
        })
    );

    return categories;
}

async function loadDefinitions(db) {
    try {
        const { rows } = await db.query(
            `SELECT name, is_prefix, vendor, category, description FROM cookie_definitions`
        );
        return rows;
    } catch (_) {
        return [];
    }
}

async function loadOverrides(db, domain) {
    try {
        const { rows } = await db.query(
            `SELECT cookie_name, banner_category, vendor, description
               FROM cookie_overrides WHERE domain = $1`,
            [domain]
        );
        const map = {};
        for (const r of rows) {
            map[r.cookie_name] = {
                bannerCategory: r.banner_category || "",
                vendor:         r.vendor          || "",
                description:    r.description     || "",
            };
        }
        return map;
    } catch (_) {
        // table may not exist yet
        return {};
    }
}

async function runBackgroundScan(domain, db, scanCore) {
    if (!isScannableHost(domain)) return;
    // Skip if a scan is already running for this domain, or failed recently
    const { rows: active } = await db.query(
        `SELECT id FROM pre_consent_scans
          WHERE domain = $1 AND ${NOT_FIRST_VISIT}
            AND ((status IN ('pending', 'in_progress')
            -- A scan that died mid-run (function timeout/crash) stays
            -- in_progress until the daily cleanup cron; don't let it block
            -- rescans for up to a day. Same 10-minute window as
            -- cookie-banner-scan.js.
            AND scanned_at > NOW() - INTERVAL '10 minutes')
            -- After a failure, wait before trying again: every visitor's
            -- request would otherwise start another scan.
              OR (status = 'failed' AND scanned_at > NOW() - INTERVAL '${RETRY_FAILED_AFTER_HOURS} hours'))
          LIMIT 1`,
        [domain]
    );
    if (active.length) return;

    // Insert an in_progress sentinel to block duplicate concurrent scans
    let scanId = null;
    try {
        const { rows } = await db.query(
            `INSERT INTO pre_consent_scans
                 (domain, organisation_id, scanned_at, status, transfers, cookies, scan_region)
              VALUES ($1, NULL, NOW(), 'in_progress', '[]', '[]', $2) RETURNING id`,
            [domain, scanRegion()]
        );
        scanId = rows[0].id;
    } catch (err) {
        console.error("[cookie-banner] bg-scan insert failed:", err.message);
        return;
    }

    const { transfers, cookies: rawCookies, durationMs, error } = await scanCore.scanDomain(domain);
    const finalStatus = error ? "failed" : "completed";
    const finalAt     = new Date().toISOString().slice(0, 19).replace("T", " ");

    try {
        await db.query(
            `UPDATE pre_consent_scans
                SET status = $2, scanned_at = $3, scan_duration_ms = $4,
                    transfers = $5, cookies = $6, error_message = $7
              WHERE id = $1`,
            [scanId, finalStatus, finalAt, durationMs,
             JSON.stringify(transfers), JSON.stringify(rawCookies), error || null]
        );
    } catch (err) {
        console.error("[cookie-banner] bg-scan update failed:", err.message);
    }
}

export default async function handler(req, res) {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Cache-Control, Authorization, X-Requested-With, Accept, Origin");
    res.setHeader("Access-Control-Max-Age", "300");

    if (req.method === "OPTIONS") return res.status(204).end();

    if (req.method !== "GET") {
        res.setHeader("Allow", "GET, OPTIONS");
        return res.status(405).json({ error: "Method not allowed" });
    }

    const domain = normalizeBannerDomain(req.query.domain);
    if (!domain) {
        return res.status(400).json({ error: "domain query parameter is required" });
    }

    try {
        const db = getPool();

        // Auto-create the table if this is a fresh database deployment
        await ensureTable(db);
        await ensureScanColumns(db);

        // Load scan-core and query for a completed scan in parallel. scan-core
        // (Chromium + Puppeteer) is cached after the first dynamic import so this
        // resolves near-instantly on warm function instances.
        const [scanCore, { rows }] = await Promise.all([
            import("./_scan-core.js"),
            db.query(
                `SELECT domain, scanned_at, transfers, cookies
                   FROM pre_consent_scans
                  WHERE domain = $1 AND status = 'completed' AND ${NOT_FIRST_VISIT}
                  ORDER BY scanned_at DESC
                  LIMIT 1`,
                [domain]
            ),
        ]);

        if (rows.length) {
            const row = rows[0];
            const [overrides, definitions] = await Promise.all([
                loadOverrides(db, row.domain),
                loadDefinitions(db),
            ]);
            res.setHeader("Cache-Control", "public, s-maxage=3600, stale-while-revalidate=86400");
            res.json({
                domain:     row.domain,
                scanned_at: row.scanned_at,
                categories: buildCategories(row.domain, row.transfers, row.cookies, overrides, definitions, scanCore),
            });
            // Refresh the scan in the background once it is older than
            // RESCAN_AFTER_DAYS — not on every request, or every CDN cache miss
            // rescans the site and a bad run replaces the good scan.
            // waitUntil keeps the function running after the response; without it
            // Vercel freezes the instance mid-scan and Chromium times out.
            if (Date.now() - new Date(row.scanned_at).getTime() > RESCAN_AFTER_DAYS * 86400000) {
                waitUntil(runBackgroundScan(domain, db, scanCore).catch(err =>
                    console.error("[cookie-banner] bg-scan error:", err.message)
                ));
            }
            return;
        }

        // A scan is already running — tell the banner to retry shortly.
        // Same 10-minute staleness window as runBackgroundScan(): a first
        // scan that crashed must not answer "in progress" until the daily
        // cleanup cron removes it.
        const { rows: pending } = await db.query(
            `SELECT id FROM pre_consent_scans
              WHERE domain = $1 AND status IN ('pending', 'in_progress') AND ${NOT_FIRST_VISIT}
                AND scanned_at > NOW() - INTERVAL '10 minutes'
              LIMIT 1`,
            [domain]
        );

        if (pending.length) {
            res.setHeader("Cache-Control", "no-store");
            return res.status(202).json({
                domain,
                status:  "scan_in_progress",
                message: "A scan is already running. Re-call this endpoint in ~30 seconds.",
            });
        }

        // Not a site we can scan ("$", Tag Manager's preview host, …)
        if (!isScannableHost(domain)) {
            res.setHeader("Cache-Control", "public, s-maxage=3600");
            return res.status(404).json({ domain, status: "not_scannable" });
        }

        // Never scanned successfully and the last try failed: don't start
        // another Chromium run for every visitor (cht.com.tw: 66 failed scans in
        // 7 minutes). Retried after FIRST_SCAN_RETRY_MINUTES.
        const { rows: failedRecently } = await db.query(
            `SELECT error_message FROM pre_consent_scans
              WHERE domain = $1 AND status = 'failed' AND ${NOT_FIRST_VISIT}
                AND scanned_at > NOW() - INTERVAL '${FIRST_SCAN_RETRY_MINUTES} minutes'
              ORDER BY scanned_at DESC
              LIMIT 1`,
            [domain]
        );
        if (failedRecently.length) {
            res.setHeader("Cache-Control", "public, s-maxage=300");
            return res.status(503).json({
                domain,
                status:  "scan_failed",
                message: `The last scan failed; it is retried after ${FIRST_SCAN_RETRY_MINUTES} minutes.`,
                error:   failedRecently[0].error_message,
            });
        }

        // No scan at all — run one now and return the results to this visitor
        const { transfers, cookies: rawCookies, durationMs, error } = await scanCore.scanDomain(domain);
        const finalStatus = error ? "failed" : "completed";
        const finalAt     = new Date().toISOString().slice(0, 19).replace("T", " ");

        try {
            await db.query(
                `INSERT INTO pre_consent_scans
                     (domain, organisation_id, scanned_at, scan_duration_ms, status, transfers, cookies, error_message, scan_region)
                  VALUES ($1, NULL, $2, $3, $4, $5, $6, $7, $8)`,
                [domain, finalAt, durationMs, finalStatus, JSON.stringify(transfers), JSON.stringify(rawCookies), error || null, scanRegion()]
            );
        } catch (insErr) {
            console.error("[cookie-banner] auto-scan save failed:", insErr.message);
        }

        if (error) {
            res.setHeader("Cache-Control", "no-store");
            return res.status(503).json({
                domain,
                status:  "scan_failed",
                message: "Scan could not complete. Re-call this endpoint to retry.",
                error,
            });
        }

        const [overrides, definitions] = await Promise.all([
            loadOverrides(db, domain),
            loadDefinitions(db),
        ]);
        res.setHeader("Cache-Control", "public, s-maxage=3600, stale-while-revalidate=86400");
        return res.json({
            domain,
            scanned_at: finalAt,
            categories: buildCategories(domain, transfers, rawCookies, overrides, definitions, scanCore),
        });

    } catch (err) {
        console.error("[cookie-banner] error:", err.message);
        res.setHeader("Cache-Control", "no-store");
        return res.status(500).json({ error: "Internal server error" });
    }
}
