import { getPool } from "./_db.js";
import { validateJwt, withMembership } from "./_member-auth.js";
/**
 * GET /api/analytics-bots?domain=<domain>&from=<YYYY-MM-DD>&to=<YYYY-MM-DD>
 *
 * Returns bot/crawler traffic for a domain over a date range — the same
 * requests detectBot() in api/a.js diverted out of analytics_events, so this
 * is purely additive: it never affects the "real visitor" numbers elsewhere.
 * Requires: Authorization: Bearer <token>   Organisation: <org_id>
 */
const ALLOWED_ORIGINS = [
    "https://www.intastellarconsents.com",
    "https://www.consentsmanagement.com",
    "https://analytics.consentsmanagement.com",
    "https://consentsplatform.com",
    "http://localhost:8080",
    "http://localhost:3000",
];

function setCors(req, res) {
    const origin = req.headers.origin || "";
    if (ALLOWED_ORIGINS.includes(origin)) res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Access-Control-Allow-Methods", "GET,OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Authorization,Organisation,Content-Type");
}

function safeDate(str, fallback) {
    const d = new Date(str);
    return isNaN(d.getTime()) ? fallback : d.toISOString().slice(0, 10);
}

async function handler(req, res) {
    setCors(req, res);
    if (req.method === "OPTIONS") return res.status(204).end();
    if (req.method !== "GET") return res.status(405).end();

    const jwt = validateJwt(req.headers.authorization);
    if (!jwt) return res.status(401).json({ error: "Unauthorized" });

    const orgId = parseInt(req.headers.organisation || "", 10);
    if (!orgId) return res.status(400).json({ error: "Organisation header required" });

    const domain = (req.query.domain || "").trim().toLowerCase();
    if (!domain) return res.status(400).json({ error: "domain is required" });

    const today     = new Date().toISOString().slice(0, 10);
    const thirtyAgo = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
    const fromDate  = safeDate(req.query.from, thirtyAgo);
    const toDate    = safeDate(req.query.to,   today);
    const toDateExclusive = new Date(new Date(toDate).getTime() + 86400000).toISOString().slice(0, 10);

    const db = getPool();

    const { rows: siteRows } = await db.query(
        `SELECT id FROM analytics_sites WHERE organisation_id = $1 AND LOWER(domain) = LOWER($2) AND active = true LIMIT 1`,
        [orgId, domain]
    ).catch(() => ({ rows: [] }));

    if (!siteRows.length) return res.status(200).json({ noSiteKey: true });
    const siteId = siteRows[0].id;

    const [totalsRes, categoryRes, botsRes, pagesRes, recentRes, hostRes, asnRes, suspiciousTotalRes, suspiciousOrgRes, suspiciousRecentRes] = await Promise.all([

        db.query(
            `SELECT COUNT(*) AS total, COUNT(DISTINCT bot_name) AS unique_bots
             FROM analytics_bot_visits
             WHERE site_id = $1 AND received_at >= $2 AND received_at < $3`,
            [siteId, fromDate, toDateExclusive]
        ).catch(() => ({ rows: [] })),

        db.query(
            `SELECT bot_category, COUNT(*) AS n
             FROM analytics_bot_visits
             WHERE site_id = $1 AND received_at >= $2 AND received_at < $3
             GROUP BY bot_category ORDER BY n DESC`,
            [siteId, fromDate, toDateExclusive]
        ).catch(() => ({ rows: [] })),

        db.query(
            `SELECT bot_name, bot_category, COUNT(*) AS n, MAX(received_at) AS last_seen,
                    array_agg(DISTINCT page_host) FILTER (WHERE page_host IS NOT NULL) AS hosts
             FROM analytics_bot_visits
             WHERE site_id = $1 AND received_at >= $2 AND received_at < $3
             GROUP BY bot_name, bot_category
             ORDER BY n DESC LIMIT 30`,
            [siteId, fromDate, toDateExclusive]
        ).catch(() => ({ rows: [] })),

        db.query(
            `SELECT pathname, COUNT(*) AS n
             FROM analytics_bot_visits
             WHERE site_id = $1 AND received_at >= $2 AND received_at < $3
             GROUP BY pathname ORDER BY n DESC LIMIT 20`,
            [siteId, fromDate, toDateExclusive]
        ).catch(() => ({ rows: [] })),

        db.query(
            `SELECT received_at, bot_name, bot_category, pathname, country_code, page_host,
                    dns_verified, dns_hostname
             FROM analytics_bot_visits
             WHERE site_id = $1 AND received_at >= $2 AND received_at < $3
             ORDER BY received_at DESC LIMIT 20`,
            [siteId, fromDate, toDateExclusive]
        ).catch(() => ({ rows: [] })),

        db.query(
            `SELECT page_host, bot_name, COUNT(*) AS n
             FROM analytics_bot_visits
             WHERE site_id = $1 AND received_at >= $2 AND received_at < $3
               AND page_host IS NOT NULL
             GROUP BY page_host, bot_name
             ORDER BY n DESC LIMIT 50`,
            [siteId, fromDate, toDateExclusive]
        ).catch(() => ({ rows: [] })),

        // Hosting-provider/ASN breakdown of self-identified bot traffic —
        // e.g. "which cloud is GPTBot actually crawling from".
        db.query(
            `SELECT as_org, COUNT(*) AS n, COUNT(DISTINCT bot_name) AS unique_bots
             FROM analytics_bot_visits
             WHERE site_id = $1 AND received_at >= $2 AND received_at < $3 AND as_org IS NOT NULL
             GROUP BY as_org ORDER BY n DESC LIMIT 15`,
            [siteId, fromDate, toDateExclusive]
        ).catch(() => ({ rows: [] })),

        // Suspicious traffic: real pageviews (not caught by UA-based bot
        // detection, so still counted as "real visitors" everywhere else)
        // that nonetheless came from a hosting/datacenter network rather than
        // a residential or mobile one — worth a human look, not diverted out
        // of any existing report.
        db.query(
            `SELECT COUNT(*) AS total, COUNT(DISTINCT as_org) AS unique_orgs
             FROM analytics_events
             WHERE site_id = $1 AND received_at >= $2 AND received_at < $3 AND is_hosting_ip = true`,
            [siteId, fromDate, toDateExclusive]
        ).catch(() => ({ rows: [] })),

        db.query(
            `SELECT as_org, asn, COUNT(*) AS n
             FROM analytics_events
             WHERE site_id = $1 AND received_at >= $2 AND received_at < $3 AND is_hosting_ip = true
             GROUP BY as_org, asn ORDER BY n DESC LIMIT 15`,
            [siteId, fromDate, toDateExclusive]
        ).catch(() => ({ rows: [] })),

        db.query(
            `SELECT received_at, pathname, as_org, country_code
             FROM analytics_events
             WHERE site_id = $1 AND received_at >= $2 AND received_at < $3 AND is_hosting_ip = true
             ORDER BY received_at DESC LIMIT 20`,
            [siteId, fromDate, toDateExclusive]
        ).catch(() => ({ rows: [] })),

    ]);

    const totals = totalsRes.rows[0] || {};
    const suspiciousTotal = Number(suspiciousTotalRes.rows[0]?.total || 0);

    // One crawler behind most of the bot traffic (Meta-Webindexer: 69k of 77k
    // hits, looping over review pages) — which pages it keeps fetching, so the
    // page can say so instead of leaving it as one row in a table.
    const lead = botsRes.rows[0];
    let dominantBot = null;
    if (lead && Number(totals.total) > 0 && Number(lead.n) >= 1000 && Number(lead.n) / Number(totals.total) >= 0.5) {
        const { rows } = await db.query(
            `SELECT page_host, pathname, COUNT(*) AS n
             FROM analytics_bot_visits
             WHERE site_id = $1 AND received_at >= $2 AND received_at < $3 AND bot_name = $4
             GROUP BY 1, 2 ORDER BY n DESC LIMIT 5`,
            [siteId, fromDate, toDateExclusive, lead.bot_name]
        ).catch(() => ({ rows: [] }));
        dominantBot = {
            name: lead.bot_name, n: Number(lead.n), share: Number(lead.n) / Number(totals.total),
            pages: rows.map((r) => ({ host: r.page_host, pathname: r.pathname, n: Number(r.n) })),
        };
    }

    return res.status(200).json({
        siteId,
        domain,
        from: fromDate,
        to: toDate,
        noData: !Number(totals.total || 0) && !suspiciousTotal,
        totals: {
            total:      Number(totals.total       || 0),
            uniqueBots: Number(totals.unique_bots  || 0),
        },
        byCategory: categoryRes.rows.map(r => ({
            category: r.bot_category, n: Number(r.n || 0),
        })),
        topBots: botsRes.rows.map(r => ({
            name: r.bot_name, category: r.bot_category,
            n: Number(r.n || 0), lastSeen: r.last_seen,
            hosts: r.hosts || [],
        })),
        dominantBot,
        topPages: pagesRes.rows.map(r => ({
            pathname: r.pathname, n: Number(r.n || 0),
        })),
        recent: recentRes.rows.map(r => ({
            at: r.received_at, name: r.bot_name, category: r.bot_category,
            pathname: r.pathname, country: r.country_code, host: r.page_host,
            dnsVerified: r.dns_verified, dnsHostname: r.dns_hostname,
        })),
        byHost: hostRes.rows.map(r => ({
            host: r.page_host, bot: r.bot_name, n: Number(r.n || 0),
        })),
        topAsns: asnRes.rows.map(r => ({
            org: r.as_org, n: Number(r.n || 0), uniqueBots: Number(r.unique_bots || 0),
        })),
        suspicious: {
            total: suspiciousTotal,
            uniqueOrgs: Number(suspiciousTotalRes.rows[0]?.unique_orgs || 0),
            byOrg: suspiciousOrgRes.rows.map(r => ({
                org: r.as_org, asn: r.asn, n: Number(r.n || 0),
            })),
            recent: suspiciousRecentRes.rows.map(r => ({
                at: r.received_at, pathname: r.pathname, org: r.as_org, country: r.country_code,
            })),
        },
    });
}

export default withMembership(handler);
