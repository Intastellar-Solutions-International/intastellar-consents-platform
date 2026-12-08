/**
 * POST /api/shield-siteverify   (server-to-server, from the site's backend)
 * Body, form-encoded or JSON: secret=<shs_…>&response=<token>
 * The secret can instead go in an "Authorization: Bearer shs_…" header.
 * Optional `fields`: the form's fields ({ name: value }, or that object as a
 * JSON string) for the content check in api/_shield-content.js. Checked in
 * memory only; just the reason codes are logged.
 *
 * Same response shape as Cloudflare Turnstile / reCAPTCHA siteverify, so a
 * site moving over only changes the URL and field name:
 *   { success, challenge_ts, hostname, "error-codes": [...], score, reasons }
 * Each token can be verified once.
 */
import { getPool } from "./_db.js";
import { ensureShieldTables, siteBySecret, unsign, markUsed, logEvent, PASS_SCORE, withShieldErrors } from "./_shield.js";
import { checkContent } from "./_shield-content.js";

function parseFields(fields) {
    if (typeof fields !== "string") return fields;
    try { return JSON.parse(fields); } catch { return null; }
}

function fail(res, status, codes, extra = {}) {
    return res.status(status).json({ success: false, "error-codes": codes, ...extra });
}

async function handler(req, res) {
    res.setHeader("Cache-Control", "no-store");
    if (req.method !== "POST") return fail(res, 405, ["bad-request"]);

    const body = req.body && typeof req.body === "object" ? req.body : {};
    const bearer = String(req.headers.authorization || "").match(/^Bearer\s+(shs_\S+)$/i);
    const secret = body.secret || (bearer && bearer[1]);
    if (!secret) return fail(res, 400, ["missing-input-secret"]);

    const db = getPool();
    await ensureShieldTables(db);
    const site = await siteBySecret(db, String(secret));
    if (!site) return fail(res, 401, ["invalid-input-secret"]);

    // Logged so the dashboard counts it: a form posted without the widget's
    // token is the most common kind of spam.
    if (!body.response) {
        await logEvent(db, { siteId: site.id, kind: "verify", success: false, reasons: ["missing-input-response"] });
        return fail(res, 200, ["missing-input-response"]);
    }

    const token = unsign(String(body.response), "t");
    if (!token || token.s !== site.id) {
        await logEvent(db, { siteId: site.id, kind: "verify", success: false, reasons: ["invalid-input-response"] });
        return fail(res, 200, ["invalid-input-response"]);
    }
    const base = {
        challenge_ts: new Date(token.iat * 1000).toISOString(),
        hostname: token.h,
        score: token.sc,
        reasons: token.r,
    };
    if (token.exp < Math.floor(Date.now() / 1000)) {
        await logEvent(db, { siteId: site.id, kind: "verify", success: false, score: token.sc, reasons: ["timeout-or-duplicate"], hostname: token.h });
        return fail(res, 200, ["timeout-or-duplicate"], base);
    }
    if (!(await markUsed(db, "t:" + token.id, token.exp))) {
        await logEvent(db, { siteId: site.id, kind: "verify", success: false, score: token.sc, reasons: ["timeout-or-duplicate"], hostname: token.h });
        return fail(res, 200, ["timeout-or-duplicate"], base);
    }

    // What was written: lowers the browser-side score, or fails it outright.
    const content = checkContent(parseFields(body.fields));
    const score = content.hard ? 0 : Math.max(0, Math.round((token.sc - content.penalty) * 10) / 10);
    const reasons = [...new Set([...(token.r || []), ...content.reasons])];
    const success = score >= PASS_SCORE;
    await logEvent(db, { siteId: site.id, kind: "verify", success, score, reasons, hostname: token.h });
    return res.status(200).json({ success, ...base, score, reasons, "error-codes": success ? [] : ["low-score"] });
}

export default withShieldErrors(handler, () => ({ success: false, "error-codes": ["internal-error"] }));
