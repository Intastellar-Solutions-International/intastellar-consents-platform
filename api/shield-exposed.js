/**
 * POST /api/shield-exposed   (from the widget, a sample of page views)
 * Body (text/plain JSON): { sitekey, path, items: [{ k: "email" | "phone", s: "<masked>", w: "link" | "text" }] }
 *
 * What the page still shows in the open: email addresses and phone numbers
 * scrapers can read (see "Exposed contacts" in api/_shield-widget.js). Each
 * report replaces that page's list, so an empty list clears a fixed page.
 * Only masked samples are accepted (cleanExposedItem); the path is kept
 * without its query string. Shown on the dashboard's Emails & phones page.
 */
import { getPool } from "./_db.js";
import {
    ensureShieldTables, siteByKey, requestHostname, hostAllowed, setBrowserCors, withShieldErrors, testSiteMode, cleanExposedItem,
} from "./_shield.js";

function parseBody(body) {
    if (body && typeof body === "object") return body;
    try { return JSON.parse(body || "{}"); } catch { return {}; }
}

/** "/kontakt/?x=1#y" → "/kontakt/"; null for anything that isn't a path. */
export function cleanPath(p) {
    const s = String(p || "").split(/[?#]/)[0].slice(0, 200);
    return s.startsWith("/") && !/[\s<>"]/.test(s) ? s : null;
}

async function handler(req, res) {
    res.setHeader("Cache-Control", "no-store");
    if (req.method === "OPTIONS") { setBrowserCors(req, res, null); return res.status(204).end(); }
    if (req.method !== "POST") return res.status(405).json({ error: "method-not-allowed" });

    const body = parseBody(req.body);
    if (testSiteMode(body.sitekey)) { setBrowserCors(req, res, null); return res.status(204).end(); }
    const path = cleanPath(body.path);
    if (!path) { setBrowserCors(req, res, null); return res.status(400).json({ error: "invalid-path" }); }

    const db = getPool();
    await ensureShieldTables(db);
    const site = await siteByKey(db, body.sitekey);
    if (!site) { setBrowserCors(req, res, null); return res.status(400).json({ error: "invalid-sitekey" }); }
    setBrowserCors(req, res, site.domains);
    const hostname = requestHostname(req);
    if (!hostAllowed(hostname, site.domains)) return res.status(403).json({ error: "hostname-not-allowed" });

    const items = [];
    const seen = new Set();
    for (const raw of Array.isArray(body.items) ? body.items.slice(0, 20) : []) {
        const item = cleanExposedItem(raw);
        const key = item && `${item.kind}|${item.place}|${item.sample}`;
        if (item && !seen.has(key)) { seen.add(key); items.push(item); }
    }

    const client = await db.connect();
    try {
        await client.query("BEGIN");
        await client.query(`DELETE FROM shield_exposed WHERE site_id = $1 AND hostname = $2 AND path = $3`, [site.id, hostname, path]);
        await client.query(
            `INSERT INTO shield_exposed_checks (site_id, hostname, path) VALUES ($1, $2, $3)
             ON CONFLICT (site_id, hostname, path) DO UPDATE SET last_checked_at = NOW()`,
            [site.id, hostname, path]);
        if (items.length) {
            await client.query(
                `INSERT INTO shield_exposed (site_id, hostname, path, kind, sample, place)
                 SELECT $1, $2, $3, k, s, p FROM unnest($4::text[], $5::text[], $6::text[]) AS t(k, s, p)
                 ON CONFLICT DO NOTHING`,
                [site.id, hostname, path, items.map((i) => i.kind), items.map((i) => i.sample), items.map((i) => i.place)]);
        }
        await client.query("COMMIT");
    } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
    } finally {
        client.release();
    }
    return res.status(204).end();
}

export default withShieldErrors(handler);
