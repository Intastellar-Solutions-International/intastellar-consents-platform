/**
 * POST /api/shield-solve
 * Body (sent as text/plain JSON, so the browser skips the CORS preflight):
 *   { payload, number, action?, signals: { interactions, webdriver, honeypot, b } }
 * `action` is the widget's data-action ("contact", "signup"), carried in the
 * token so siteverify can report it and apply that form's pass mark.
 * `b` is the widget's behaviour counts (see behaviour() in _shield.js).
 *
 * Checks the proof of work, scores the submission and returns a single-use
 * token for the form to carry to the site's backend. A low score still gets a
 * token: siteverify reports it as a failure with the reasons, so the site
 * owner sees why a submission was rejected.
 *
 * Unsure submissions (needsExtraWork) get { challenge } instead: a harder
 * proof of work carrying this round's score, signed. Solving it and posting
 * again gets the token; the second round isn't scored again.
 */
import { getPool } from "./_db.js";
import { clientIp, lookupNetwork } from "./_geoip.js";
import {
    EXTRA_MAX, PASS_SCORE, ensureShieldTables, checkSolution, score, needsExtraWork, verdictFor, makeChallenge, makeToken, markUsed,
    ipHash, recentSolves, logEvent, setBrowserCors, requestHostname, hostAllowed, withShieldErrors,
    cleanAction, loadRules, ruleReasons, scoreReasons, HARD_REASONS, ALLOW_REASONS,
} from "./_shield.js";

function parseBody(body) {
    if (body && typeof body === "object") return body;
    try { return JSON.parse(body || "{}"); } catch { return {}; }
}

async function handler(req, res) {
    res.setHeader("Cache-Control", "no-store");
    if (req.method === "OPTIONS") { setBrowserCors(req, res, null); return res.status(204).end(); }
    if (req.method !== "POST") return res.status(405).json({ error: "method-not-allowed" });

    const body = parseBody(req.body);
    const { challenge, error } = checkSolution(body.payload, body.number);
    if (error) { setBrowserCors(req, res, null); return res.status(400).json({ error }); }
    const action = cleanAction(body.action);

    // Test site keys (TEST_SITE_KEYS): a token that always passes or always
    // fails, without touching the database.
    if (String(challenge.s).startsWith("test:")) {
        setBrowserCors(req, res, null);
        const pass = challenge.s === "test:pass";
        const result = { score: pass ? 1 : 0, reasons: pass ? [] : ["test-key"], observed: [] };
        return res.status(200).json({ token: makeToken({ siteId: challenge.s, hostname: requestHostname(req), t0: challenge.t0, result, action }) });
    }

    const db = getPool();
    await ensureShieldTables(db);
    const { rows } = await db.query(`SELECT domains FROM shield_sites WHERE id = $1 AND revoked_at IS NULL`, [challenge.s]);
    if (!rows[0]) { setBrowserCors(req, res, null); return res.status(400).json({ error: "invalid-sitekey" }); }

    setBrowserCors(req, res, rows[0].domains);
    const hostname = requestHostname(req);
    if (hostname !== challenge.h || !hostAllowed(hostname, rows[0].domains)) {
        return res.status(403).json({ error: "hostname-not-allowed" });
    }
    if (!(await markUsed(db, "c:" + challenge.id, challenge.exp))) {
        return res.status(400).json({ error: "challenge-already-used" });
    }

    const ip = clientIp(req);
    const hash = ipHash(ip);
    let result = challenge.x;
    if (!result) {
        const [solves, network] = await Promise.all([recentSolves(db, challenge.s, hash), lookupNetwork(req)]);
        const signals = body.signals && typeof body.signals === "object" ? body.signals : {};
        result = score(signals, {
            elapsedMs: Date.now() - challenge.t0,
            ua: String(req.headers["user-agent"] || ""),
            isHosting: network.isHosting,
            recentSolves: solves,
        });
        // The owner's IP and network rules: only the widget's own requests see
        // the visitor's IP, so they're applied here and ride along in the token.
        const ipRules = ruleReasons(await loadRules(db, challenge.s, ["ip", "network"]), { ip, asn: network.asn });
        if (ipRules.length) {
            const reasons = [...result.reasons, ...ipRules];
            const blocked = reasons.some((r) => HARD_REASONS.has(r));
            const allowed = !blocked && reasons.some((r) => ALLOW_REASONS.has(r));
            result = { ...result, reasons, score: allowed ? result.score : scoreReasons(reasons) };
        }
        if (needsExtraWork(result) && !result.reasons.some((r) => ALLOW_REASONS.has(r))) {
            return res.status(200).json({ challenge: makeChallenge({ siteId: challenge.s, hostname, max: EXTRA_MAX, t0: challenge.t0, result }) });
        }
    }

    const verdict = verdictFor(result.score, result.reasons);
    await logEvent(db, {
        siteId: challenge.s, kind: "solve", success: verdict !== "block" && (result.score >= PASS_SCORE || verdict === "pass"), verdict, score: result.score, reasons: result.reasons, hostname, ipHash: hash,
        features: [...result.observed, ...(challenge.x ? ["pow:extra"] : [])], action,
    });
    return res.status(200).json({ token: makeToken({ siteId: challenge.s, hostname, t0: challenge.t0, result, action }) });
}

export default withShieldErrors(handler);
