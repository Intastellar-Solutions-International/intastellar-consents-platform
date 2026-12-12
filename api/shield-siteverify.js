/**
 * POST /api/shield-siteverify   (server-to-server, from the site's backend)
 * Body, form-encoded or JSON: secret=<shs_…>&response=<token>
 * The secret can instead go in an "Authorization: Bearer shs_…" header.
 * Optional `fields`: the form's fields ({ name: value }, or that object as a
 * JSON string) for the content check in api/_shield-content.js. Checked in
 * memory only; what's logged is the reason codes, the wording groups matched
 * and the message's fingerprint (api/_shield-learn.js).
 *
 * The score is worked out here, from the token's browser signals and the
 * content, with the site's learned weights: owners' spam / not-spam marks
 * move how much each soft signal counts.
 *
 * Same response shape as Cloudflare Turnstile / reCAPTCHA siteverify, so a
 * site moving over only changes the URL and field name:
 *   { success, challenge_ts, hostname, action, "error-codes": [...], score, reasons, verdict, threshold }
 * `threshold` is the pass mark used: the form action's own, else the
 * site's, else 0.5 (set under Scores in the dashboard). The owner's allow
 * and block lists apply on top (block wins over allow, allow over the checks).
 *
 * Test secrets (TEST_SECRETS in _shield.js) answer without a database:
 * shs_test_always_pass, shs_test_always_fail, shs_test_token_spent.
 * `verdict` is "pass", "review" or "block" (verdictFor in _shield.js):
 * "review" means unsure, for sites that deliver those marked for checking
 * instead of dropping them. `success` alone works as before.
 * Each token can be verified once.
 */
import { getPool } from "./_db.js";
import {
    ensureShieldTables, siteBySecret, unsign, markUsed, logEvent, scoreReasons, verdictFor, withShieldErrors,
    passScoreFor, testSecretMode, loadRules, ruleReasons, HARD_REASONS, ALLOW_REASONS,
} from "./_shield.js";
import { checkContent } from "./_shield-content.js";
import { loadWeights, fingerprint, bands, matchMessage } from "./_shield-learn.js";

function parseFields(fields) {
    if (typeof fields !== "string") return fields;
    try { return JSON.parse(fields); } catch { return null; }
}

function fail(res, status, codes, extra = {}) {
    return res.status(status).json({ success: false, verdict: "block", "error-codes": codes, ...extra });
}

/** What a test secret answers, whatever the token: for staging and automated tests. */
function testAnswer(res, mode, token) {
    const base = { challenge_ts: new Date().toISOString(), hostname: token?.h || "localhost", action: token?.a || null, threshold: 0.5 };
    if (mode === "pass") return res.status(200).json({ success: true, ...base, score: 1, reasons: [], verdict: "pass", "error-codes": [] });
    if (mode === "spent") return fail(res, 200, ["timeout-or-duplicate"], base);
    return fail(res, 200, ["low-score"], { ...base, score: 0, reasons: ["test-key"] });
}

async function handler(req, res) {
    const started = Date.now();
    res.setHeader("Cache-Control", "no-store");
    if (req.method !== "POST") return fail(res, 405, ["bad-request"]);

    const body = req.body && typeof req.body === "object" ? req.body : {};
    const bearer = String(req.headers.authorization || "").match(/^Bearer\s+(shs_\S+)$/i);
    const secret = body.secret || (bearer && bearer[1]);
    if (!secret) return fail(res, 400, ["missing-input-secret"]);

    const test = testSecretMode(secret);
    if (test) return testAnswer(res, test, body.response ? unsign(String(body.response), "t") : null);

    const db = getPool();
    await ensureShieldTables(db);
    const site = await siteBySecret(db, String(secret));
    if (!site) return fail(res, 401, ["invalid-input-secret"]);
    const ms = () => Date.now() - started;

    // Logged so the dashboard counts it: a form posted without the widget's
    // token is the most common kind of spam.
    if (!body.response) {
        await logEvent(db, { siteId: site.id, kind: "verify", success: false, reasons: ["missing-input-response"], durationMs: ms() });
        return fail(res, 200, ["missing-input-response"]);
    }

    // A test token (test site key) fails here: it belongs to no site.
    const token = unsign(String(body.response), "t");
    if (!token || token.s !== site.id) {
        await logEvent(db, { siteId: site.id, kind: "verify", success: false, reasons: ["invalid-input-response"], durationMs: ms() });
        return fail(res, 200, ["invalid-input-response"]);
    }
    const action = token.a || null;
    const threshold = passScoreFor(site, action);
    const base = {
        challenge_ts: new Date(token.iat * 1000).toISOString(),
        hostname: token.h,
        action,
        threshold,
        score: token.sc,
        reasons: token.r,
    };
    // Logged as token-expired / token-reused (widget health tells them
    // apart); the response keeps the standard code for both.
    if (token.exp < Math.floor(Date.now() / 1000)) {
        await logEvent(db, { siteId: site.id, kind: "verify", success: false, score: token.sc, reasons: ["token-expired"], hostname: token.h, action, durationMs: ms() });
        return fail(res, 200, ["timeout-or-duplicate"], base);
    }
    if (!(await markUsed(db, "t:" + token.id, token.exp))) {
        await logEvent(db, { siteId: site.id, kind: "verify", success: false, score: token.sc, reasons: ["token-reused"], hostname: token.h, action, durationMs: ms() });
        return fail(res, 200, ["timeout-or-duplicate"], base);
    }

    // What was written, and whether the same text was reported or mass-sent
    // before: lowers the browser-side score, or fails it outright.
    const fields = parseFields(body.fields);
    const [learned, rules] = await Promise.all([loadWeights(db), loadRules(db, site.id, ["email-domain", "phrase"])]);
    const weights = learned.site(site.id);
    const content = checkContent(fields, weights);
    const fp = fingerprint(content.message);
    const seen = await matchMessage(db, site, fp);
    // Phrases match any field (a short subject line too), not only the message.
    const allText = fields && typeof fields === "object" ? Object.values(fields).map((v) => String(v ?? "")).join("\n") : "";
    const listed = ruleReasons(rules, { fields, text: allText });
    const reasons = [...new Set([...(token.r || []), ...content.reasons, ...seen, ...listed])];
    // Content reasons are already in content.penalty; the rest are scored by name.
    const scored = reasons.filter((r) => !content.reasons.includes(r) || r === "spam-content");
    const score = scoreReasons(scored, { weights, extra: content.penalty });
    const blocked = reasons.some((r) => HARD_REASONS.has(r));
    const allowed = !blocked && reasons.some((r) => ALLOW_REASONS.has(r));
    const success = allowed || (!blocked && score >= threshold);
    const verdict = verdictFor(score, reasons, threshold);
    await logEvent(db, {
        siteId: site.id, kind: "verify", success, verdict, score, reasons, hostname: token.h, action,
        features: [...content.features, ...(Array.isArray(token.o) ? token.o : [])], fpHashes: fp, fpBands: fp && bands(fp),
        durationMs: ms(),
    });
    return res.status(200).json({ success, ...base, score, reasons, verdict, "error-codes": success ? [] : ["low-score"] });
}

export default withShieldErrors(handler, () => ({ success: false, "error-codes": ["internal-error"] }));
