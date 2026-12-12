/**
 * GET /api/shield-challenge?sitekey=<shk_…>[&prev=<previous payload>]
 *
 * Returns a signed proof-of-work challenge for the Shield widget (see
 * api/_shield.js). Only answers pages on the site's own domains. IPs that
 * have solved a lot recently get a ten times harder puzzle.
 */
import { getPool } from "./_db.js";
import { clientIp } from "./_geoip.js";
import {
    BASE_MAX, RAISED_MAX, RATE_LIMIT,
    ensureShieldTables, siteByKey, requestHostname, hostAllowed,
    makeChallenge, markWidgetSeen, ipHash, recentSolves, setBrowserCors, withShieldErrors, testSiteMode,
} from "./_shield.js";

async function handler(req, res) {
    res.setHeader("Cache-Control", "no-store");
    if (req.method === "OPTIONS") { setBrowserCors(req, res, null); return res.status(204).end(); }
    if (req.method !== "GET") return res.status(405).json({ error: "method-not-allowed" });

    // Test site keys: any page, a tiny puzzle, nothing stored.
    const test = testSiteMode(req.query.sitekey);
    if (test) {
        setBrowserCors(req, res, null);
        return res.status(200).json(makeChallenge({ siteId: `test:${test}`, hostname: requestHostname(req), max: 1000, prev: req.query.prev }));
    }

    const db = getPool();
    await ensureShieldTables(db);
    const site = await siteByKey(db, req.query.sitekey);
    if (!site) { setBrowserCors(req, res, null); return res.status(400).json({ error: "invalid-sitekey" }); }

    setBrowserCors(req, res, site.domains);
    const hostname = requestHostname(req);
    if (!hostAllowed(hostname, site.domains)) return res.status(403).json({ error: "hostname-not-allowed" });

    const [solves] = await Promise.all([recentSolves(db, site.id, ipHash(clientIp(req))), markWidgetSeen(db, site.id)]);
    const max = solves >= RATE_LIMIT ? RAISED_MAX : BASE_MAX;
    return res.status(200).json(makeChallenge({ siteId: site.id, hostname, max, prev: req.query.prev }));
}

export default withShieldErrors(handler);
