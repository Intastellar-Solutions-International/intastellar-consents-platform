/**
 * POST /api/shield-reveal   (from the widget, for protected contacts)
 * Body (text/plain JSON, so the browser skips the CORS preflight):
 *   { payload, number, sealed: ["v1.…", …], signals: { webdriver, clicked, hl } }
 *
 * Opens the email addresses and phone numbers a page carries sealed (see
 * sealContact in api/_shield.js), for visitors who solved the proof of work
 * and pass revealDecision. Answers one of:
 *   { contacts: [{ type, value, href } | null, …] }   same order as `sealed`; null = not this site's
 *   { click: true }                                    show a "click to see" button instead
 *   { challenge }                                      solve this harder one and post again
 *   { blocked: true }
 * Logged as kind "reveal" (outcome and reason codes only, never the contacts).
 */
import { getPool } from "./_db.js";
import { clientIp, lookupNetwork } from "./_geoip.js";
import {
    EXTRA_MAX, RATE_WINDOW_MIN, MAX_CONTACTS_PER_REVEAL, ensureShieldTables, checkSolution, makeChallenge, markUsed,
    ipHash, logEvent, setBrowserCors, requestHostname, hostAllowed, withShieldErrors, loadRules, ruleReasons,
    openContact, revealDecision,
} from "./_shield.js";

function parseBody(body) {
    if (body && typeof body === "object") return body;
    try { return JSON.parse(body || "{}"); } catch { return {}; }
}

async function recentReveals(db, siteId, hash) {
    if (!hash) return 0;
    const { rows } = await db.query(
        `SELECT COUNT(*)::int AS n FROM shield_events
          WHERE site_id = $1 AND ip_hash = $2 AND kind = 'reveal'
            AND created_at > NOW() - make_interval(mins => $3)`,
        [siteId, hash, RATE_WINDOW_MIN]);
    return rows[0].n;
}

const VERDICT = { shown: "pass", click: "review", blocked: "block" };

async function handler(req, res) {
    res.setHeader("Cache-Control", "no-store");
    if (req.method === "OPTIONS") { setBrowserCors(req, res, null); return res.status(204).end(); }
    if (req.method !== "POST") return res.status(405).json({ error: "method-not-allowed" });

    const body = parseBody(req.body);
    const sealed = Array.isArray(body.sealed) ? body.sealed.slice(0, MAX_CONTACTS_PER_REVEAL).map(String) : [];
    if (!sealed.length) { setBrowserCors(req, res, null); return res.status(400).json({ error: "nothing-to-reveal" }); }
    const { challenge, error } = checkSolution(body.payload, body.number);
    if (error) { setBrowserCors(req, res, null); return res.status(400).json({ error }); }
    const signals = body.signals && typeof body.signals === "object" ? body.signals : {};
    const hostname = requestHostname(req);

    // Test site keys: the pass key shows, the block key never does.
    if (String(challenge.s).startsWith("test:")) {
        setBrowserCors(req, res, null);
        if (challenge.s !== "test:pass") return res.status(200).json({ blocked: true });
        return res.status(200).json({ contacts: sealed.map((s) => openContact(challenge.s, s)) });
    }

    const db = getPool();
    await ensureShieldTables(db);
    const { rows } = await db.query(`SELECT domains FROM shield_sites WHERE id = $1 AND revoked_at IS NULL`, [challenge.s]);
    if (!rows[0]) { setBrowserCors(req, res, null); return res.status(400).json({ error: "invalid-sitekey" }); }
    setBrowserCors(req, res, rows[0].domains);
    if (hostname !== challenge.h || !hostAllowed(hostname, rows[0].domains)) {
        return res.status(403).json({ error: "hostname-not-allowed" });
    }
    if (!(await markUsed(db, "c:" + challenge.id, challenge.exp))) {
        return res.status(400).json({ error: "challenge-already-used" });
    }

    const ip = clientIp(req);
    const hash = ipHash(ip);
    const [reveals, network] = await Promise.all([recentReveals(db, challenge.s, hash), lookupNetwork(req)]);
    const rules = ruleReasons(await loadRules(db, challenge.s, ["ip", "network"]), { ip, asn: network.asn });
    const { outcome, reasons } = revealDecision(signals, {
        ua: String(req.headers["user-agent"] || ""),
        isHosting: network.isHosting,
        recentReveals: reveals,
        ruleReasons: rules,
        work: challenge.max,
    });

    if (outcome === "work") {
        return res.status(200).json({ challenge: makeChallenge({ siteId: challenge.s, hostname, max: EXTRA_MAX }) });
    }
    await logEvent(db, {
        siteId: challenge.s, kind: "reveal", success: outcome === "shown", verdict: VERDICT[outcome], reasons, hostname, ipHash: hash,
        features: [signals.clicked ? "reveal:click" : "reveal:auto", ...(challenge.max >= EXTRA_MAX ? ["pow:extra"] : [])],
    });
    if (outcome === "click") return res.status(200).json({ click: true });
    if (outcome === "blocked") return res.status(200).json({ blocked: true });
    return res.status(200).json({ contacts: sealed.map((s) => openContact(challenge.s, s)) });
}

export default withShieldErrors(handler);
