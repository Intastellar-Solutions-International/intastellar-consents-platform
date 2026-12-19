import { getPool } from "./_db.js";
import { requireMember } from "./_member-auth.js";
import { tryRefreshToken } from "./_ad-platform-fetch.js";
import {
    ensureExtraPropertiesColumn, gscProperties, listGscSites, validateExtras, propertyCoversUrl, propertyLabel,
} from "./_gsc-properties.js";

/**
 * /api/gsc-properties — the Search Console properties a site's connection
 * reads (_gsc-properties.js): its main property plus extra ones, for a site
 * served on several domains.
 *
 *   GET ?domain=            → { connected, main, extras, available: [...] }
 *       available: every property the connection's Google grant can read, with
 *       whether it's in use and the page views the site's analytics tracked on
 *       the hosts it covers in the last 90 days (to suggest the right ones).
 *   PUT ?domain=  { extras: ["sc-domain:example.de", …] }
 *       Replaces the extra properties. Cached daily Search Console totals for
 *       the domain are cleared, so the next sync rebuilds them from every property.
 *
 * Signed in: Authorization + Organisation (requireMember).
 */
const ALLOWED_ORIGINS = [
    "https://www.intastellarconsents.com",
    "https://www.consentsmanagement.com",
    "https://consentsplatform.com",
    "http://localhost:8080",
    "http://localhost:3000",
];

async function trackedHosts(db, orgId, domain) {
    const { rows } = await db.query(
        `SELECT e.page_host AS host, COUNT(*) AS views
           FROM analytics_events e
           JOIN analytics_sites s ON s.id = e.site_id
          WHERE s.organisation_id = $1 AND LOWER(s.domain) = LOWER($2) AND s.active = true
            AND e.received_at >= NOW() - INTERVAL '90 days' AND e.page_host IS NOT NULL AND e.is_embedded = false
          GROUP BY 1`,
        [orgId, domain],
    ).catch(() => ({ rows: [] }));
    return rows.map((r) => ({ host: String(r.host).toLowerCase(), views: Number(r.views) || 0 }));
}

export async function gscPropertiesState(db, orgId, domain, { fetchImpl } = {}) {
    await ensureExtraPropertiesColumn(db);
    const { rows } = await db.query(
        `SELECT * FROM ad_platform_connections
          WHERE organisation_id = $1 AND domain = $2 AND platform = 'google_search_console' AND account_id IS NOT NULL LIMIT 1`,
        [orgId, domain],
    );
    if (!rows.length) return { connected: false };
    if (!rows[0].access_token) return { connected: false, reconnect: true };
    const conn = await tryRefreshToken(db, rows[0]).catch(() => rows[0]);
    const [sites, hosts] = await Promise.all([listGscSites(conn.access_token, fetchImpl), trackedHosts(db, orgId, domain)]);
    const inUse = gscProperties(conn);
    const available = sites.map((s) => {
        const covered = hosts.filter((h) => propertyCoversUrl(s.siteUrl, `https://${h.host}/`));
        return {
            siteUrl: s.siteUrl,
            label: propertyLabel(s.siteUrl),
            permission: s.permissionLevel,
            main: s.siteUrl === conn.account_id,
            selected: inUse.includes(s.siteUrl),
            trackedViews: covered.reduce((n, h) => n + h.views, 0),
            trackedHosts: covered.map((h) => h.host),
        };
    }).sort((a, b) => Number(b.main) - Number(a.main) || b.trackedViews - a.trackedViews || a.label.localeCompare(b.label));
    // Hosts with traffic that no readable property covers (not verified in Search Console)
    const uncovered = hosts
        .filter((h) => h.views >= 20 && !sites.some((s) => propertyCoversUrl(s.siteUrl, `https://${h.host}/`)))
        .sort((a, b) => b.views - a.views);
    return {
        connected: true,
        main: conn.account_id,
        extras: (conn.extra_account_ids || []).filter((p) => p !== conn.account_id),
        available,
        uncovered,
        _conn: conn,
        _sites: sites,
    };
}

export async function saveGscExtras(db, orgId, domain, requested, { fetchImpl } = {}) {
    const state = await gscPropertiesState(db, orgId, domain, { fetchImpl });
    if (!state.connected) return { status: 404, body: { error: "No Search Console connection for this domain." } };
    const check = validateExtras(state.main, requested, state._sites.map((s) => s.siteUrl));
    if (check.error) return { status: 400, body: { error: check.error } };
    await db.query(
        `UPDATE ad_platform_connections SET extra_account_ids = $1, updated_at = NOW()
          WHERE organisation_id = $2 AND domain = $3 AND platform = 'google_search_console'`,
        [check.ok.length ? check.ok : null, orgId, domain],
    );
    // Cached day totals were for the old set of properties: the dashboard reads
    // live until the next sync rebuilds them from every property.
    await db.query(
        `DELETE FROM ad_daily_data WHERE organisation_id = $1 AND domain = $2 AND platform = 'google_search_console'`,
        [orgId, domain],
    ).catch(() => {});
    const fresh = await gscPropertiesState(db, orgId, domain, { fetchImpl });
    return { status: 200, body: publicState(fresh) };
}

const publicState = ({ _conn, _sites, ...rest }) => rest;

export default async function handler(req, res) {
    const origin = req.headers.origin || "";
    if (ALLOWED_ORIGINS.includes(origin)) {
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Vary", "Origin");
    }
    res.setHeader("Access-Control-Allow-Methods", "GET, PUT, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Organisation, X-User-Email, Content-Type");
    res.setHeader("Cache-Control", "no-store");
    if (req.method === "OPTIONS") return res.status(204).end();
    if (req.method !== "GET" && req.method !== "PUT") {
        res.setHeader("Allow", "GET, PUT");
        return res.status(405).json({ error: "Method not allowed" });
    }
    const member = await requireMember(req);
    if (member.error) return res.status(member.status).json({ error: member.error });
    const domain = String(req.query?.domain || "").trim().toLowerCase();
    if (!domain) return res.status(400).json({ error: "?domain= is required" });
    const db = getPool();
    try {
        if (req.method === "GET") {
            return res.status(200).json(publicState(await gscPropertiesState(db, member.organisationId, domain)));
        }
        let body = req.body;
        if (typeof body === "string") { try { body = JSON.parse(body); } catch { return res.status(400).json({ error: "Invalid JSON" }); } }
        if (!Array.isArray(body?.extras)) return res.status(400).json({ error: "extras (an array of properties) is required" });
        const out = await saveGscExtras(db, member.organisationId, domain, body.extras);
        return res.status(out.status).json(out.body);
    } catch (err) {
        console.error("[gsc-properties]", err.message);
        if (/Search Console API/.test(err.message)) return res.status(502).json({ error: "Search Console didn't answer. Try again, or reconnect it." });
        return res.status(500).json({ error: "Request failed" });
    }
}
