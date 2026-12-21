/**
 * GET /api/cookie-banner-scan?domain=example.com
 *
 * A leading "www." on the domain param is stripped so it resolves to the
 * same root-domain scan/cache row as /api/cookie-banner.
 *
 * Public endpoint for cookie banners on sites with no existing scan data.
 * Runs a live Puppeteer scan the first time a banner loads on a new domain,
 * then serves cached results for subsequent calls within SCAN_MAX_AGE_DAYS.
 *
 * Security: the browser always sends an `Origin` header on cross-origin fetch,
 * and only the scanned domain itself can legitimately set that header — so we
 * verify the request comes FROM the domain being scanned. This prevents any
 * third-party site from triggering an expensive scan of an arbitrary domain.
 *
 * Flow:
 *   1. Recent completed scan (< 7 days) → return cached categories (same format
 *      as /api/cookie-banner). Header: Cache-Control public, s-maxage=3600.
 *   2. In-progress scan for this domain → return 202 (retry in a moment).
 *   3. No scan / stale → mark in_progress, run Puppeteer scan, save result,
 *      return categories.
 *
 * CORS: wildcard — designed to be called from any website.
 */

import { scanDomain, BANNER_CATEGORY, categoryFromCookieName, describeCookie, vendorFromCookieName, reclassifyStoredTransfer } from "./_scan-core.js";
import { getPool } from "./_db.js";
import { NOT_FIRST_VISIT, scanRegion, ensureScanColumns } from "./_scan-schema.js";
import { normalizeBannerDomain, isScannableHost, originMatchesDomain } from "./_banner-domain.js";
let tableReady = false;
async function ensureTable(db) {
    if (tableReady) return;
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

const SCAN_MAX_AGE_DAYS = 7;
const BANNER_CATEGORIES = ["necessary", "security", "analytics", "marketing", "functional", "unclassified"];

const RETRY_FAILED_AFTER_HOURS = 6;

export default async function handler(req, res) {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    res.setHeader("Access-Control-Max-Age", "86400");

    if (req.method === "OPTIONS") return res.status(204).end();

    if (req.method !== "GET") {
        res.setHeader("Allow", "GET, OPTIONS");
        return res.status(405).json({ error: "Method not allowed" });
    }

    // Parse and normalise domain
    const domain = normalizeBannerDomain(req.query.domain);
    if (!domain || !isScannableHost(domain)) {
        return res.status(400).json({ error: "domain query parameter is required" });
    }

    // Verify the request originates from the domain being scanned.
    // Browsers always send Origin on cross-origin fetch — this stops any third-party
    // site from triggering a scan of someone else's domain.
    const originHeader = (req.headers.origin || req.headers.referer || "").trim();
    if (originHeader && !originMatchesDomain(originHeader, domain)) {
        return res.status(403).json({
            error: "Request origin does not match the requested domain.",
        });
    }
    // Requests without an Origin header (e.g. server-side, curl) are allowed
    // through — the WordPress cookie-table plugin and customers proxying the
    // banner API (data-api-base) call without one. The recency guard prevents
    // runaway scanning of the same domain.

    const db = getPool();

    try {
        await ensureTable(db);
        await ensureScanColumns(db);

        // 1. Return cached scan if recent enough
        const { rows: cached } = await db.query(
            `SELECT domain, scanned_at, transfers, cookies
               FROM pre_consent_scans
              WHERE domain = $1
                AND status = 'completed'
                AND ${NOT_FIRST_VISIT}
                AND scanned_at > NOW() - INTERVAL '${SCAN_MAX_AGE_DAYS} days'
              ORDER BY scanned_at DESC
              LIMIT 1`,
            [domain]
        );

        if (cached.length) {
            res.setHeader("Cache-Control", "public, s-maxage=3600, stale-while-revalidate=86400");
            return res.status(200).json(buildResponse(cached[0], domain));
        }

        // 2. Bail if a scan is already running (prevents duplicate Puppeteer instances)
        const { rows: inProg } = await db.query(
            `SELECT 1 FROM pre_consent_scans
              WHERE domain = $1
                AND status = 'in_progress'
                AND ${NOT_FIRST_VISIT}
                AND scanned_at > NOW() - INTERVAL '10 minutes'
              LIMIT 1`,
            [domain]
        );
        if (inProg.length) {
            return res.status(202).json({
                status: "in_progress",
                message: "A scan is already running for this domain. Retry in a moment.",
            });
        }

        // After a failure, wait before trying again, as api/cookie-banner.js
        // does: the banner calls this from every visitor's page load, so a site
        // that can't be scanned started a new Chromium run each time (66 in
        // 7 minutes for one site).
        const { rows: failedRecently } = await db.query(
            `SELECT 1 FROM pre_consent_scans
              WHERE domain = $1
                AND status = 'failed'
                AND ${NOT_FIRST_VISIT}
                AND scanned_at > NOW() - INTERVAL '${RETRY_FAILED_AFTER_HOURS} hours'
              LIMIT 1`,
            [domain]
        );
        if (failedRecently.length) {
            res.setHeader("Cache-Control", "public, s-maxage=600");
            return res.status(503).json({
                status: "failed_recently",
                message: `The last scan of this domain failed. It is retried after ${RETRY_FAILED_AFTER_HOURS} hours.`,
            });
        }

        // 3. Insert an in_progress sentinel before launching Puppeteer so
        //    concurrent requests don't each start their own browser instance.
        const startTs = new Date().toISOString().slice(0, 19).replace("T", " ");
        let rowId = null;
        try {
            const { rows: ins } = await db.query(
                `INSERT INTO pre_consent_scans
                    (domain, organisation_id, scanned_at, status, transfers, cookies, scan_region)
                 VALUES ($1, NULL, $2, 'in_progress', '[]', '[]', $3)
                 RETURNING id`,
                [domain, startTs, scanRegion()]
            );
            rowId = ins[0]?.id ?? null;
        } catch (dbErr) {
            // If the table has a NOT NULL constraint on organisation_id or no id column,
            // we still proceed — the scan result will be returned even without caching.
            console.error("[cookie-banner-scan] in_progress insert failed:", dbErr.message);
        }

        // 4. Run the scan
        const { transfers, cookies, durationMs, error } = await scanDomain(domain);
        const status    = error ? "failed" : "completed";
        const scannedAt = new Date().toISOString().slice(0, 19).replace("T", " ");

        // 5. Persist the result (update the sentinel row, or insert fresh if no id)
        try {
            if (rowId !== null) {
                await db.query(
                    `UPDATE pre_consent_scans
                        SET status = $1, scanned_at = $2, scan_duration_ms = $3,
                            transfers = $4, cookies = $5, error_message = $6
                      WHERE id = $7`,
                    [status, scannedAt, durationMs, JSON.stringify(transfers), JSON.stringify(cookies), error || null, rowId]
                );
            } else {
                await db.query(
                    `INSERT INTO pre_consent_scans
                        (domain, organisation_id, scanned_at, scan_duration_ms, status, transfers, cookies, error_message, scan_region)
                     VALUES ($1, NULL, $2, $3, $4, $5, $6, $7, $8)`,
                    [domain, scannedAt, durationMs, status, JSON.stringify(transfers), JSON.stringify(cookies), error || null, scanRegion()]
                );
            }
        } catch (dbErr) {
            console.error("[cookie-banner-scan] result persist failed:", dbErr.message);
        }

        if (error && !transfers.length) {
            return res.status(500).json({ error: "Scan failed: " + error });
        }

        return res.status(200).json(
            buildResponse({ domain, scanned_at: scannedAt, transfers, cookies }, domain)
        );
    } catch (err) {
        console.error("[cookie-banner-scan] unexpected error:", err.message);
        return res.status(500).json({ error: "Internal server error" });
    }
}

function buildResponse(row, domain) {
    const domainRoot = domain.split(".").slice(-2).join(".");

    const vendors = (row.transfers || []).map(reclassifyStoredTransfer).map(t => ({
        service:        t.service,
        host:           t.host,
        category:       t.category,
        bannerCategory: t.bannerCategory || BANNER_CATEGORY[t.category] || "functional",
        dataRegion:     t.dataRegion,
        dataCountry:    t.dataCountry,
    }));

    const cookies = (row.cookies || []).map(c => {
        const cookieRoot    = (c.domain || "").replace(/^\./, "").split(".").slice(-2).join(".");
        const matchedVendor = vendors.find(v => v.host.split(".").slice(-2).join(".") === cookieRoot);
        const nameCategory  = categoryFromCookieName(c.name);
        // No match at all → "unclassified" rather than guessing, so genuinely unclassified
        // cookies surface distinctly instead of being silently bucketed as necessary/functional.
        const bannerCategory = nameCategory
            || (matchedVendor ? matchedVendor.bannerCategory : null)
            || "unclassified";
        const provider = vendorFromCookieName(c.name) || null;
        return {
            name:           c.name,
            domain:         c.domain,
            session:        c.session,
            expires:        c.expires ?? null,
            httpOnly:       c.httpOnly,
            secure:         c.secure,
            sameSite:       c.sameSite,
            bannerCategory,
            description:    describeCookie(c.name) || c.description || null,
            provider,
        };
    });

    const categories = Object.fromEntries(
        BANNER_CATEGORIES.map(cat => [
            cat,
            {
                cookies: cookies.filter(c => c.bannerCategory === cat),
                vendors: vendors.filter(v => v.bannerCategory === cat),
            },
        ])
    );

    return { domain: row.domain, scanned_at: row.scanned_at, categories };
}
