import { getPool } from "./_db.js";
import { requireMember } from "./_member-auth.js";
import { isHeadlineConversionSql, tierCaseSql } from "./_conversions.js";
import { channelSql } from "./analytics-report.js";
import { getApprovedDomains, getInternalTags } from "./_self-referral.js";
import { tryRefreshToken } from "./_ad-platform-fetch.js";
import { joinSearchKeywords, fetchGscRows } from "./_search-keywords.js";

/**
 * /api/analytics-search-keywords — Search Console linked with first-party
 * analytics: estimated conversions per search keyword and, per landing page,
 * Google clicks next to the organic visits, sessions and conversions we
 * tracked. See api/_search-keywords.js for how the two are joined.
 *
 *   GET ?domain=&from=YYYY-MM-DD&to=YYYY-MM-DD
 *
 * Organic entries count every page view (all consent levels). Sessions,
 * conversions and revenue need a session, so they cover visitors who accepted
 * statistics cookies and are attributed to the page the session started on.
 * Signed in: Authorization + Organisation (requireMember).
 */
const ALLOWED_ORIGINS = [
    "https://www.intastellarconsents.com",
    "https://www.consentsmanagement.com",
    "https://consentsplatform.com",
    "http://localhost:8080",
    "http://localhost:3000",
];
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
// Search Console keeps ~16 months; query × page is the big one.
const MAX_QUERY_PAGE_ROWS = 50000;
const MAX_PAGE_ROWS = 25000;
// Google search referrers; Tag Assistant is Google's tag debugger, not a search
const GOOGLE_REF = `(referrer_host ~* '(^|\\.)google\\.' AND referrer_host !~* '^tagassistant\\.')`;

const num = (v) => Number(v) || 0;
const missingTable = (err) => { if (/does not exist/.test(err.message)) return { rows: [] }; throw err; };

export async function organicLandings(db, siteId, domain, from, toExcl, { excludeBots = true } = {}) {
    const { CHANNEL_SQL } = channelSql(domain, await getApprovedDomains(db, siteId).catch(() => []), await getInternalTags(db, siteId));
    const PV = `AND is_embedded = false${excludeBots ? " AND NOT (is_hosting_ip IS TRUE AND consent_level <> 'full')" : ""}`;
    const base = [siteId, from, toExcl];
    const [entriesRes, sessionsRes, currencyRes] = await Promise.all([
        // Every organic page view is an arrival from a search engine (later
        // page views in a visit carry the site itself as referrer).
        db.query(`
            SELECT page_host AS host, pathname AS path,
                   COUNT(*) FILTER (WHERE ${GOOGLE_REF}) AS google_entries,
                   COUNT(*) AS search_entries
              FROM analytics_events
             WHERE site_id = $1 AND received_at >= $2 AND received_at < $3 ${PV}
               AND ${CHANNEL_SQL.organic}
             GROUP BY 1, 2`, base),
        // Consented sessions that started on an organic landing, and their conversions
        db.query(`
            WITH firsts AS (
                SELECT DISTINCT ON (session_id) session_id, page_host, pathname,
                       (${CHANNEL_SQL.organic}) AS organic, COALESCE(${GOOGLE_REF}, false) AS google
                  FROM analytics_events
                 WHERE site_id = $1 AND received_at >= $2 AND received_at < $3
                   AND consent_level = 'full' AND session_id IS NOT NULL ${PV}
                 ORDER BY session_id, received_at
            ),
            conv AS (
                SELECT ace.session_id AS sid, COUNT(*) AS n,
                       COALESCE(SUM(ace.value_cents) FILTER (WHERE ${tierCaseSql("ace", "d")} = 'sale'), 0) AS value_cents
                  FROM analytics_custom_events ace
                  LEFT JOIN analytics_event_defs d ON d.site_id = ace.site_id AND d.name = ace.name
                 WHERE ace.site_id = $1 AND ace.received_at >= $2 AND ace.received_at < $3
                   AND ace.session_id IS NOT NULL AND ${isHeadlineConversionSql("ace", "d")}
                 GROUP BY 1
            )
            SELECT f.page_host AS host, f.pathname AS path,
                   COUNT(*) AS sessions,
                   COUNT(*) FILTER (WHERE f.google) AS google_sessions,
                   COUNT(c.sid) AS converted_sessions,
                   COALESCE(SUM(c.n), 0) AS conversions,
                   COALESCE(SUM(c.n) FILTER (WHERE f.google), 0) AS google_conversions,
                   COALESCE(SUM(c.value_cents), 0) AS revenue_cents,
                   COALESCE(SUM(c.value_cents) FILTER (WHERE f.google), 0) AS google_revenue_cents
              FROM firsts f
              LEFT JOIN conv c ON c.sid = f.session_id
             WHERE f.organic
             GROUP BY 1, 2`, base).catch(missingTable),
        db.query(`
            SELECT ace.currency, COUNT(*) AS n
              FROM analytics_custom_events ace
              LEFT JOIN analytics_event_defs d ON d.site_id = ace.site_id AND d.name = ace.name
             WHERE ace.site_id = $1 AND ace.received_at >= $2 AND ace.received_at < $3
               AND ace.value_cents IS NOT NULL AND ace.currency IS NOT NULL
               AND ${tierCaseSql("ace", "d")} = 'sale'
             GROUP BY 1 ORDER BY 2 DESC`, base).catch(missingTable),
    ]);

    const rows = new Map();
    const row = (host, path) => {
        const k = `${host}|${path}`;
        if (!rows.has(k)) rows.set(k, { host, path, googleEntries: 0, searchEntries: 0 });
        return rows.get(k);
    };
    for (const r of entriesRes.rows) {
        const x = row(r.host, r.path);
        x.googleEntries += num(r.google_entries);
        x.searchEntries += num(r.search_entries);
    }
    for (const r of sessionsRes.rows) {
        Object.assign(row(r.host, r.path), {
            sessions: num(r.sessions),
            googleSessions: num(r.google_sessions),
            convertedSessions: num(r.converted_sessions),
            conversions: num(r.conversions),
            googleConversions: num(r.google_conversions),
            revenueCents: num(r.revenue_cents),
            googleRevenueCents: num(r.google_revenue_cents),
        });
    }
    // Revenue in one currency only: summing EUR and DKK would mean nothing
    const currencies = currencyRes.rows.map((r) => r.currency);
    return { landing: [...rows.values()], currency: currencies.length === 1 ? currencies[0] : null, mixedCurrencies: currencies.length > 1 };
}

export async function searchKeywordsReport(db, member, query, { excludeBots = true, fetchImpl } = {}) {
    if (!DAY_RE.test(String(query.from || "")) || !DAY_RE.test(String(query.to || ""))) {
        return { status: 400, body: { error: "from and to (YYYY-MM-DD) are required" } };
    }
    const domain = String(query.domain || "").trim().toLowerCase();
    const from = query.from;
    const to = query.to;
    const toExcl = new Date(Date.parse(to) + 864e5).toISOString().slice(0, 10);

    const { rows: sites } = await db.query(
        "SELECT id FROM analytics_sites WHERE organisation_id = $1 AND LOWER(domain) = LOWER($2) AND active = true LIMIT 1",
        [member.organisationId, domain],
    );
    const { rows: conns } = await db.query(
        `SELECT * FROM ad_platform_connections
          WHERE organisation_id = $1 AND domain = $2 AND platform = 'google_search_console'
            AND account_id IS NOT NULL AND access_token IS NOT NULL LIMIT 1`,
        [member.organisationId, domain],
    ).catch(missingTable);
    if (!conns.length) return { status: 200, body: { connected: false } };
    if (!sites.length) return { status: 200, body: { connected: true, noSite: true } };

    const conn = await tryRefreshToken(db, conns[0]).catch(() => conns[0]);
    let gscPages, gscQueryPages, ours;
    try {
        [gscPages, gscQueryPages, ours] = await Promise.all([
            fetchGscRows(conn.access_token, conn.account_id, from, to, ["page"], MAX_PAGE_ROWS, fetchImpl),
            fetchGscRows(conn.access_token, conn.account_id, from, to, ["query", "page"], MAX_QUERY_PAGE_ROWS, fetchImpl),
            organicLandings(db, sites[0].id, domain, from, toExcl, { excludeBots }),
        ]);
    } catch (err) {
        if (/^Search Console/.test(err.message)) return { status: 502, body: { error: "Search Console didn't answer. Try again, or reconnect it in settings." } };
        throw err;
    }

    const joined = joinSearchKeywords({ gscPages, gscQueryPages, landing: ours.landing, property: conn.account_id });
    return {
        status: 200,
        body: { connected: true, property: conn.account_id, from, to, currency: ours.currency, mixedCurrencies: ours.mixedCurrencies, ...joined },
    };
}

export default async function handler(req, res) {
    const origin = req.headers.origin || "";
    if (ALLOWED_ORIGINS.includes(origin)) {
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Vary", "Origin");
    }
    res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Organisation, X-User-Email, ExcludeBots, Content-Type");
    res.setHeader("Cache-Control", "no-store");
    if (req.method === "OPTIONS") return res.status(204).end();
    if (req.method !== "GET") {
        res.setHeader("Allow", "GET");
        return res.status(405).json({ error: "Method not allowed" });
    }
    const member = await requireMember(req);
    if (member.error) return res.status(member.status).json({ error: member.error });
    try {
        const excludeBots = String(req.headers.excludebots ?? "1") !== "0";
        const out = await searchKeywordsReport(getPool(), member, req.query || {}, { excludeBots });
        return res.status(out.status).json(out.body);
    } catch (err) {
        console.error("[analytics-search-keywords]", err.message);
        return res.status(500).json({ error: "Request failed" });
    }
}
