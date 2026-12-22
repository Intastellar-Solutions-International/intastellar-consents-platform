/**
 * Shield: spam protection for third-party forms (working name — it becomes
 * its own product later, so nothing here depends on CMP or Analytics tables).
 *
 * Flow, Turnstile-style but without cookies or visual puzzles:
 *   1. GET  /api/shield-challenge  → signed proof-of-work challenge
 *   2. POST /api/shield-solve      → widget sends the solution plus a few
 *      submit-time signals; we score them and return a signed, single-use token
 *   3. POST /api/shield-siteverify → the site's backend redeems the token with
 *      its secret key; response shape matches Turnstile/reCAPTCHA siteverify
 *
 * The proof of work (ALTCHA-style): find n in [0, max] with
 * sha256(salt + n) === challenge. Costs a browser ~0.3s at the base difficulty,
 * which is nothing for one visitor and a lot for a bot posting thousands.
 *
 * Nothing identifying is stored: IPs are only kept as an HMAC with the day in
 * it, so the same visitor can't be linked across days, and rows are deleted
 * after SHIELD_RETENTION_DAYS by api/cron-cleanup-events.js.
 */
import crypto from "crypto";

export const BASE_MAX = 50_000;          // ~25k hashes on average
export const RAISED_MAX = 500_000;       // for IPs over the rate limit
export const EXTRA_MAX = 200_000;        // second round for unsure submissions, ~1 s more
export const CHALLENGE_TTL_S = 20 * 60;  // a form can sit open a while
export const TOKEN_TTL_S = 5 * 60;       // submit → siteverify is seconds in practice
export const MIN_FILL_MS = 2_000;        // nobody fills a form faster than this
export const RATE_WINDOW_MIN = 10;
export const RATE_LIMIT = 10;            // solves per IP per site per window
export const PASS_SCORE = 0.5;
// Around PASS_SCORE the checks are unsure: the verdict is "review" instead of
// "pass" or "block", so a site can deliver the message marked for checking
// rather than lose it. `success` still splits at PASS_SCORE for integrations
// that only read that.
export const REVIEW_SCORE = 0.35;
export const SURE_SCORE = 0.65;
export const SHIELD_RETENTION_DAYS = 30;
// Submissions someone marked as "spam" or "not spam" are what Shield learns
// from, so they're kept longer (reasons and a fingerprint, no content).
export const SHIELD_NOT_SPAM_RETENTION_DAYS = 365;

// Hard signals fail the submission outright; soft ones lower the score, so a
// single soft signal (a VPN user, say) still passes and two don't.
// spam-content and known-spam come from siteverify's content check.
export const HARD_REASONS = new Set([
    "webdriver", "honeypot", "too-fast", "bot-ua", "spam-content", "known-spam",
    // The site owner's own block list (shield_rules).
    "block-ip", "block-email-domain", "block-phrase", "block-network",
]);
// The owner's allow list: passes whatever Shield's own checks said, unless a
// block rule matched too (block wins).
export const ALLOW_REASONS = new Set(["allow-ip", "allow-email-domain"]);
export const isRuleReason = (r) => r.startsWith("allow-") || r.startsWith("block-");
export const SOFT_PENALTY = 0.3;
// What each soft signal costs before any feedback; owners' "spam" / "not
// spam" marks move it per site (api/_shield-learn.js). mass-sent alone still
// passes, so a real person sending one request to several companies isn't lost.
export const BASE_PENALTY = {
    "no-interaction": SOFT_PENALTY,
    "hosting-network": SOFT_PENALTY,
    "rate-limited": SOFT_PENALTY,
    "promotes-own-site": SOFT_PENALTY,
    "fake-phone": SOFT_PENALTY,
    "many-links": SOFT_PENALTY,
    "mass-sent": 0.4,
};

const BOT_UA = /bot|spider|crawler|crawling|headless|phantomjs|selenium|puppeteer|playwright|curl\/|wget\/|python-requests|python-urllib|go-http-client|okhttp|libwww|httpclient|axios\/|node-fetch|scrapy/i;

function secret() {
    const s = process.env.SHIELD_SECRET;
    if (!s || s.length < 32) throw new Error("SHIELD_SECRET is missing or shorter than 32 characters");
    return s;
}

const b64url = (buf) => Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64url = (str) => Buffer.from(String(str).replace(/-/g, "+").replace(/_/g, "/"), "base64");
const hmac = (data) => crypto.createHmac("sha256", secret()).update(data).digest();
export const sha256Hex = (str) => crypto.createHash("sha256").update(str).digest("hex");
/** A key of its own for `purpose`, derived from SHIELD_SECRET. */
export const derivedKey = (purpose) => crypto.createHash("sha256").update(`${purpose}|${secret()}`).digest();

// "<payload>.<sig>", both base64url. Used for challenges and tokens alike;
// the `k` field keeps one from being passed off as the other.
export function sign(obj) {
    const body = b64url(JSON.stringify(obj));
    return `${body}.${b64url(hmac(body))}`;
}

export function unsign(str, kind) {
    if (typeof str !== "string" || str.length > 4096) return null;
    const dot = str.indexOf(".");
    if (dot < 1) return null;
    const body = str.slice(0, dot);
    const sig = fromB64url(str.slice(dot + 1));
    const expected = hmac(body);
    if (sig.length !== expected.length || !crypto.timingSafeEqual(sig, expected)) return null;
    try {
        const obj = JSON.parse(fromB64url(body).toString("utf8"));
        return obj && obj.k === kind ? obj : null;
    } catch {
        return null;
    }
}

const nowS = () => Math.floor(Date.now() / 1000);

// The day is part of the input, so the hash changes at midnight UTC.
export function ipHash(ip) {
    if (!ip) return null;
    const day = new Date().toISOString().slice(0, 10);
    return hmac(`ip|${day}|${ip}`).toString("hex").slice(0, 32);
}

/**
 * `t0` is when the visitor first got a challenge on this page. A renewal
 * (challenge expired while the form was open) carries it over from the
 * previous signed challenge so the too-fast check still measures fill time.
 * `result` makes it the extra round (needsExtraWork): the first round's score
 * rides along signed, and solving it gets the token.
 */
export function makeChallenge({ siteId, hostname, max, prev, t0: start, result }) {
    const old = prev ? unsign(prev, "c") : null;
    const t0 = start ?? (old && old.s === siteId ? old.t0 : Date.now());
    const salt = crypto.randomBytes(12).toString("hex");
    const n = crypto.randomInt(0, max + 1);
    const payload = {
        k: "c",
        id: crypto.randomBytes(9).toString("hex"),
        s: siteId,
        h: hostname,
        salt,
        challenge: sha256Hex(salt + n),
        max,
        t0,
        exp: nowS() + CHALLENGE_TTL_S,
        ...(result ? { x: { score: result.score, reasons: result.reasons, observed: result.observed || [] } } : {}),
    };
    return { algorithm: "SHA-256", challenge: payload.challenge, salt, max, expiresIn: CHALLENGE_TTL_S, payload: sign(payload) };
}

export function checkSolution(signed, number) {
    const c = unsign(signed, "c");
    if (!c) return { error: "invalid-challenge" };
    if (c.exp < nowS()) return { error: "challenge-expired" };
    const n = Number(number);
    if (!Number.isInteger(n) || n < 0 || n > c.max) return { error: "invalid-solution" };
    if (sha256Hex(c.salt + n) !== c.challenge) return { error: "invalid-solution" };
    return { challenge: c };
}

/**
 * signals: what the widget saw at submit time (all client-reported, so only
 * ever used to *lower* trust). server: what we know ourselves.
 */
/**
 * How the visitor moved and typed, from the widget's counts (it sends no
 * paths, keystrokes or text). Each code is a soft hint at a script, but
 * keyboard-only and screen-reader users, phones and autofill all look odd
 * in some way, so these are recorded *without* counting ("observe only")
 * until feedback shows which hold up. Stored as "b:<code>" features.
 */
export function behaviour(b) {
    if (!b || typeof b !== "object") return [];
    const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
    const codes = [];
    // Clicked where the pointer never moved to, or the pointer jumped across the page.
    if ((n(b.md) > 0 && n(b.tp) === n(b.md)) || n(b.jp) >= 3) codes.push("mouse-teleport");
    // Mouse paths that are dead straight (people curve and wobble).
    if (n(b.sg) >= 2 && n(b.ls) / n(b.sg) >= 0.5) codes.push("straight-mouse");
    // Every click on the exact centre of its target.
    if (n(b.md) >= 2 && n(b.cc) === n(b.md)) codes.push("centre-clicks");
    // Keystrokes at an even pace (people's gaps vary a lot).
    if (n(b.kn) >= 10 && b.kcv != null && n(b.kcv) < 0.15) codes.push("robotic-typing");
    // A message box filled with no typing, pasting or dictation.
    if (n(b.nt) > 0) codes.push("no-typing");
    if (b.hd === true) codes.push("hidden-tab");
    const HEADLESS = ["no-languages", "zero-window", "no-chrome-object", "software-gl"];
    for (const f of Array.isArray(b.hl) ? b.hl : []) if (HEADLESS.includes(f)) codes.push(`headless-${f}`);
    return codes;
}

/**
 * Score from reason codes. `weights` (feature → multiplier, from feedback)
 * scales each soft penalty; `extra` is penalty already worked out elsewhere
 * (the content check's wording groups).
 */
export function scoreReasons(reasons, { weights = null, extra = 0 } = {}) {
    if (reasons.some(r => HARD_REASONS.has(r))) return 0;
    const penalty = reasons.reduce((sum, r) => {
        const base = BASE_PENALTY[r];
        return base == null ? sum : sum + base * (weights?.get(r) ?? 1);
    }, extra);
    return Math.max(0, Math.round((1 - penalty) * 100) / 100);
}

/**
 * "pass", "review" (unsure) or "block". Hard reasons always block. The
 * unsure band sits around the site's pass mark (`pass`, default
 * PASS_SCORE), as wide as REVIEW_SCORE–SURE_SCORE is around 0.5.
 */
export function verdictFor(value, reasons = [], pass = PASS_SCORE) {
    if (reasons.some(r => HARD_REASONS.has(r))) return "block";
    if (reasons.some(r => ALLOW_REASONS.has(r))) return "pass";
    if (value < Math.max(0, pass - (PASS_SCORE - REVIEW_SCORE))) return "block";
    return value >= Math.min(1, pass + (SURE_SCORE - PASS_SCORE)) ? "pass" : "review";
}

// ── Thresholds and form actions ──────────────────────────────────────────
// A site can move its pass mark, and set its own per form action
// (data-action="contact" on the widget). Scores are 0–1 in 0.01 steps.
export const MIN_PASS_SCORE = 0.1;
export const MAX_PASS_SCORE = 0.9;
export function cleanPassScore(v) {
    if (v === null || v === undefined || v === "") return null;
    const n = Math.round(Number(v) * 100) / 100;
    return Number.isFinite(n) && n >= MIN_PASS_SCORE && n <= MAX_PASS_SCORE ? n : undefined;
}

/** "Contact-Form" → "contact-form"; null for anything that isn't a short name. */
export function cleanAction(a) {
    const s = String(a ?? "").trim().toLowerCase();
    return /^[a-z0-9][a-z0-9_-]{0,31}$/.test(s) ? s : null;
}

/** The pass mark for one submission: the action's own, else the site's, else the default. */
export function passScoreFor(site, action) {
    const own = action && site?.action_scores ? site.action_scores[action] : null;
    return own ?? site?.pass_score ?? PASS_SCORE;
}

// ── Test keys ────────────────────────────────────────────────────────────
// Fixed, public keys for staging and automated tests, like Turnstile's.
// They work on any hostname, need no account and are never logged, so they
// stay out of every statistic. A real secret rejects a test token and a
// test secret ignores the token, so they can't be mixed up in production.
export const TEST_SITE_KEYS = { shk_test_always_pass: "pass", shk_test_always_block: "block" };
export const TEST_SECRETS = { shs_test_always_pass: "pass", shs_test_always_fail: "fail", shs_test_token_spent: "spent" };
export const testSiteMode = (key) => TEST_SITE_KEYS[String(key || "")] || null;
export const testSecretMode = (key) => TEST_SECRETS[String(key || "")] || null;

// ── Allow and block lists ────────────────────────────────────────────────
export const RULE_LISTS = ["allow", "block"];
export const RULE_TYPES = ["ip", "email-domain", "phrase", "network"];
// Whole provider networks can only be blocked: allowing one would wave through
// everyone on, say, a hosting provider or a national ISP.
export const BLOCK_ONLY_TYPES = new Set(["phrase", "network"]);
export const MAX_RULES_PER_SITE = 200;

function ipv4ToInt(ip) {
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
    if (!m) return null;
    const parts = m.slice(1).map(Number);
    if (parts.some((p) => p > 255)) return null;
    return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
}

/**
 * A rule's value as stored, or { error }. IPs: one IPv4 or IPv6 address, or
 * an IPv4 range ("203.0.113.0/24"). Email domains: "partner.com" (also
 * covers subdomains). Phrases: 3–200 characters, matched case-insensitively.
 */
export function cleanRuleValue(type, raw) {
    const v = String(raw ?? "").trim();
    if (type === "ip") {
        const [addr, bits] = v.split("/");
        if (ipv4ToInt(addr) != null && (bits === undefined || (/^\d{1,2}$/.test(bits) && Number(bits) >= 8 && Number(bits) <= 32))) return { value: v };
        if (bits === undefined && /^[0-9a-f:]{2,39}$/i.test(addr) && addr.includes(":")) return { value: addr.toLowerCase() };
        return { error: "Enter an IP address, or an IPv4 range like 203.0.113.0/24." };
    }
    if (type === "email-domain") {
        const d = v.toLowerCase().replace(/^.*@/, "").replace(/^\*\./, "");
        return /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(d) ? { value: d } : { error: "Enter a domain like partner.com." };
    }
    if (type === "phrase") {
        const p = v.replace(/\s+/g, " ");
        return p.length >= 3 && p.length <= 200 ? { value: p } : { error: "A phrase is 3 to 200 characters." };
    }
    if (type === "network") {
        // An autonomous system number, as "AS16509" or "16509"; stored as digits
        const m = /^(?:AS)?\s*(\d{1,10})$/i.exec(v);
        const n = m ? Number(m[1]) : NaN;
        return Number.isInteger(n) && n > 0 && n < 4294967296 ? { value: String(n) } : { error: "Enter a network number like AS16509." };
    }
    return { error: "Unknown rule type" };
}

export function ipMatches(ip, rule) {
    if (!ip) return false;
    const [addr, bits] = rule.split("/");
    if (bits === undefined) return String(ip).toLowerCase() === addr.toLowerCase();
    const a = ipv4ToInt(ip), b = ipv4ToInt(addr);
    if (a == null || b == null) return false;
    const mask = Number(bits) === 0 ? 0 : (~0 << (32 - Number(bits))) >>> 0;
    return ((a & mask) >>> 0) === ((b & mask) >>> 0);
}

/** Email domains found anywhere in the form's values. */
export function emailDomainsIn(fields) {
    const out = new Set();
    for (const v of Object.values(fields && typeof fields === "object" ? fields : {})) {
        for (const m of String(v ?? "").matchAll(/[^\s@<>"',;]+@([a-z0-9.-]+\.[a-z]{2,63})/gi)) out.add(m[1].toLowerCase());
    }
    return [...out];
}

const domainCovers = (rule, domain) => domain === rule || domain.endsWith("." + rule);

/**
 * Reasons from the owner's rules. `ip` and `asn` (the visitor's network) at
 * solve time (only the widget's requests see the visitor), `fields` at siteverify.
 */
export function ruleReasons(rules, { ip = null, asn = null, fields = null, text = "" } = {}) {
    const reasons = new Set();
    const domains = fields ? emailDomainsIn(fields) : [];
    const lower = String(text || "").toLowerCase();
    for (const r of rules || []) {
        let hit = false;
        if (r.type === "ip") hit = ipMatches(ip, r.value);
        else if (r.type === "email-domain") hit = domains.some((d) => domainCovers(r.value, d));
        else if (r.type === "phrase") hit = lower.includes(r.value.toLowerCase());
        else if (r.type === "network") hit = asn != null && String(asn) === r.value;
        if (hit) reasons.add(`${r.list}-${r.type}`);
    }
    return [...reasons];
}

export async function loadRules(db, siteId, types) {
    const { rows } = await db.query(
        `SELECT list, type, value FROM shield_rules WHERE site_id = $1 AND type = ANY($2)`, [siteId, types]);
    return rows;
}

/**
 * Unsure or failing on soft signals only: the browser does a second, harder
 * proof of work before it gets a token. A visitor waits about a second; a
 * bot sending thousands pays for each. Hard failures fail anyway.
 */
export const needsExtraWork = (result) => !result.reasons.some(r => HARD_REASONS.has(r)) && result.score < SURE_SCORE;

export function score(signals = {}, server = {}, weights = null) {
    const reasons = [];
    if (signals.webdriver === true) reasons.push("webdriver");
    if (typeof signals.honeypot === "string" && signals.honeypot.length > 0) reasons.push("honeypot");
    if (server.elapsedMs != null && server.elapsedMs < MIN_FILL_MS) reasons.push("too-fast");
    if (server.ua != null && (!server.ua || BOT_UA.test(server.ua))) reasons.push("bot-ua");
    if (!(Number(signals.interactions) > 0)) reasons.push("no-interaction");
    if (server.isHosting) reasons.push("hosting-network");
    if (server.recentSolves != null && server.recentSolves >= RATE_LIMIT) reasons.push("rate-limited");

    const value = scoreReasons(reasons, { weights });
    return { score: value, reasons, pass: value >= PASS_SCORE, observed: behaviour(signals.b).map((c) => `b:${c}`) };
}

export function makeToken({ siteId, hostname, t0, result, action = null }) {
    const iat = nowS();
    return sign({
        k: "t",
        id: crypto.randomBytes(12).toString("hex"),
        s: siteId,
        h: hostname,
        t0,
        iat,
        exp: iat + TOKEN_TTL_S,
        sc: result.score,
        r: result.reasons,
        o: result.observed || [],
        ...(action ? { a: action } : {}),
    });
}

// Hostname from Origin (or Referer, which some browsers send instead on
// same-site POSTs), checked against the site's domains. A domain also covers
// its subdomains, so "example.com" allows "www.example.com".
export function requestHostname(req) {
    const raw = req.headers.origin || req.headers.referer || "";
    try {
        return new URL(raw).hostname.toLowerCase();
    } catch {
        return null;
    }
}

export function hostAllowed(hostname, domains) {
    if (!hostname) return false;
    return (domains || []).some(d => {
        const dom = String(d).toLowerCase().replace(/^\*\./, "");
        return hostname === dom || hostname.endsWith("." + dom);
    });
}

// ── Protected contacts ───────────────────────────────────────────────────
// Email addresses and phone numbers on a site's pages, kept out of the HTML
// that scrapers harvest. The page carries them sealed (AES-256-GCM, a key
// per site derived from SHIELD_SECRET, so rotating the site's secret doesn't
// break the pages); the widget asks /api/shield-reveal to open them after a
// proof of work and the bot checks. Sealing is done by the platform (the
// dashboard, or /api/shield-seal with the site's secret), never in the page.
//
//   <a class="inta-shield-contact" data-sitekey="shk_…" data-contact="v1.…" href="#">Show email</a>
export const MAX_CONTACT_LENGTH = 254;
export const MAX_CONTACTS_PER_REVEAL = 50;
export const REVEAL_RATE_LIMIT = 20;        // reveal requests per IP per site per RATE_WINDOW_MIN
export const EXPOSED_DAYS = 30;             // pages not reported again for this long drop off

/**
 * SQL that is true for a local or test hostname (localhost, an IP address,
 * *.test, *.local): views from a developer's machine, left out of the
 * Emails & phones figures and counted separately.
 */
export const testHostSql = (col) => `COALESCE(${col}, '') ~* '^(localhost|[0-9.]+)$|[.](test|local|localhost)$'`;
const EMAIL_ADDRESS = /^[^\s@<>"'(),;:\\[\]]{1,64}@([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

/**
 * { type: "email" | "phone", value } from what someone typed ("mailto:" and
 * "tel:" prefixes allowed), or { error }. Phone numbers keep their spacing
 * for display; contactHref() makes the dialable form.
 */
export function cleanContact(raw, type = null) {
    let v = String(raw ?? "").trim();
    if (/^mailto:/i.test(v)) { v = v.slice(7); type = type || "email"; }
    else if (/^tel:/i.test(v)) { v = v.slice(4); type = type || "phone"; }
    v = v.replace(/\s+/g, " ");
    if (!v || v.length > MAX_CONTACT_LENGTH) return { error: "Enter an email address or a phone number." };
    const kind = type || (v.includes("@") ? "email" : "phone");
    if (kind === "email") {
        return EMAIL_ADDRESS.test(v) ? { type: "email", value: v } : { error: `"${v}" isn't an email address.` };
    }
    if (kind === "phone") {
        const digits = v.replace(/\D/g, "").length;
        return /^\+?[0-9 ()./-]+$/.test(v) && digits >= 5 && digits <= 17 ? { type: "phone", value: v } : { error: `"${v}" isn't a phone number.` };
    }
    return { error: "Unknown contact type" };
}

/**
 * One exposed-contact finding from the widget, checked: it must already be
 * masked ("in…@example.com", "…78"), so a whole address is never stored.
 */
export function cleanExposedItem(item) {
    if (!item || typeof item !== "object") return null;
    const k = item.k, w = item.w, sample = String(item.s || "").toLowerCase();
    if (!["email", "phone"].includes(k) || !["link", "text", "schema"].includes(w) || sample.length > 120) return null;
    if (k === "email" && !/^[a-z0-9._%+-]{0,2}…@([a-z0-9-]{1,63}\.)+[a-z]{2,63}$/.test(sample)) return null;
    if (k === "phone" && !/^…[0-9]{2}$/.test(sample)) return null;
    return { kind: k, place: w, sample };
}

/** mailto:/tel: link for a cleaned contact. */
export function contactHref({ type, value }) {
    return type === "email" ? `mailto:${value}` : `tel:${value.replace(/[^\d+]/g, "")}`;
}

const contactKey = (siteId) => derivedKey(`shield-contact|${siteId}`);

/** "v1.<iv|tag|data>" for one cleaned contact, openable only for `siteId`. */
export function sealContact(siteId, contact) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", contactKey(siteId), iv);
    const data = Buffer.concat([cipher.update(`${contact.type === "email" ? "e" : "p"}:${contact.value}`, "utf8"), cipher.final()]);
    return `v1.${b64url(Buffer.concat([iv, cipher.getAuthTag(), data]))}`;
}

/** { type, value, href } or null (tampered with, or sealed for another site). */
export function openContact(siteId, sealed) {
    const s = String(sealed || "");
    if (!s.startsWith("v1.") || s.length > 1024) return null;
    try {
        const raw = fromB64url(s.slice(3));
        if (raw.length < 30) return null;
        const decipher = crypto.createDecipheriv("aes-256-gcm", contactKey(siteId), raw.subarray(0, 12));
        decipher.setAuthTag(raw.subarray(12, 28));
        const plain = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
        const contact = { type: plain[0] === "e" ? "email" : "phone", value: plain.slice(2) };
        return { ...contact, href: contactHref(contact) };
    } catch {
        return null;
    }
}

// Signs of a script among the widget's headless flags (see behaviour()).
const HEADLESS_FLAGS = ["no-languages", "zero-window", "no-chrome-object", "software-gl"];

/**
 * Whether a page may show its protected contacts. Stricter than forms in
 * one way (nothing about a page view says "person"), gentler in another (a
 * wrong refusal costs a click, not a lost lead):
 *   - hard signals (automation, bot user agent, the owner's block list) → "blocked"
 *   - the owner's allow list, or nothing suspicious → "shown"
 *   - something suspicious (hosting network, headless traits, many reveals
 *     from one IP) on a reveal by scrolling → "click": the visitor clicks to see them
 *   - on a click: one such sign costs a harder proof of work ("work"), two or more → "blocked"
 * Returns { outcome, reasons }.
 */
export function revealDecision(signals = {}, server = {}) {
    const reasons = [...(server.ruleReasons || [])];
    if (signals.webdriver === true) reasons.push("webdriver");
    if (server.ua != null && (!server.ua || BOT_UA.test(server.ua))) reasons.push("bot-ua");
    if (server.isHosting) reasons.push("hosting-network");
    if (server.recentReveals != null && server.recentReveals >= REVEAL_RATE_LIMIT) reasons.push("rate-limited");
    const hl = Array.isArray(signals.hl) ? signals.hl.filter((f) => HEADLESS_FLAGS.includes(f)) : [];
    if (hl.length) reasons.push("headless");

    if (reasons.some((r) => HARD_REASONS.has(r))) return { outcome: "blocked", reasons };
    if (reasons.some((r) => ALLOW_REASONS.has(r))) return { outcome: "shown", reasons };
    const soft = reasons.filter((r) => !isRuleReason(r)).length;
    if (!soft) return { outcome: "shown", reasons };
    if (!signals.clicked) return { outcome: "click", reasons };
    if (soft >= 2) return { outcome: "blocked", reasons };
    return { outcome: (server.work ?? 0) >= EXTRA_MAX ? "shown" : "work", reasons };
}

export function isValidSiteKey(key) {
    return typeof key === "string" && /^shk_[0-9a-f]{32}$/.test(key);
}

export function newSiteKey() {
    return "shk_" + crypto.randomBytes(16).toString("hex");
}

// Secret keys are stored twice: as SHA-256 for siteverify's lookup, and
// encrypted (AES-256-GCM, key derived from SHIELD_SECRET) so the platform
// can show them again. Sites created before this only have the hash.
function secretCipherKey() {
    return crypto.createHash("sha256").update(`shield-secret-key|${secret()}`).digest();
}

export function encryptSecret(plain) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", secretCipherKey(), iv);
    const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
    return `v1.${b64url(iv)}.${b64url(cipher.getAuthTag())}.${b64url(data)}`;
}

/** Null when missing, tampered with, or encrypted under another SHIELD_SECRET. */
export function decryptSecret(stored) {
    const parts = String(stored || "").split(".");
    if (parts.length !== 4 || parts[0] !== "v1") return null;
    try {
        const decipher = crypto.createDecipheriv("aes-256-gcm", secretCipherKey(), fromB64url(parts[1]));
        decipher.setAuthTag(fromB64url(parts[2]));
        return Buffer.concat([decipher.update(fromB64url(parts[3])), decipher.final()]).toString("utf8");
    } catch {
        return null;
    }
}

export function newSecretKey() {
    return "shs_" + crypto.randomBytes(24).toString("hex");
}

let ready = false;
export async function ensureShieldTables(db) {
    if (ready) return;
    await db.query(`
        CREATE TABLE IF NOT EXISTS shield_sites (
            id              BIGSERIAL PRIMARY KEY,
            organisation_id INTEGER,
            label           TEXT,
            domains         TEXT[] NOT NULL,
            site_key        TEXT NOT NULL UNIQUE,
            secret_hash     TEXT NOT NULL UNIQUE,
            secret_prefix   TEXT NOT NULL,
            created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            revoked_at      TIMESTAMPTZ
        )
    `);
    // Challenge ids (on solve) and token ids (on siteverify), so each works once.
    await db.query(`
        CREATE TABLE IF NOT EXISTS shield_used (
            id         TEXT PRIMARY KEY,
            expires_at TIMESTAMPTZ NOT NULL
        )
    `);
    await db.query(`
        CREATE TABLE IF NOT EXISTS shield_events (
            id         BIGSERIAL PRIMARY KEY,
            site_id    BIGINT NOT NULL,
            kind       TEXT NOT NULL,
            success    BOOLEAN NOT NULL,
            score      REAL,
            reasons    TEXT[] NOT NULL DEFAULT '{}',
            hostname   TEXT,
            ip_hash    TEXT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);
    await db.query(`ALTER TABLE shield_sites ADD COLUMN IF NOT EXISTS secret_enc TEXT`);
    // Who created the site; for sites without an organisation, also who owns them.
    await db.query(`ALTER TABLE shield_sites ADD COLUMN IF NOT EXISTS owner_email TEXT`);
    await db.query(`CREATE INDEX IF NOT EXISTS idx_shield_sites_owner ON shield_sites (lower(owner_email)) WHERE organisation_id IS NULL`);
    // Personal workspaces (sites without an organisation) are keyed by owner:
    // "account:<email>" for an Intastellar Accounts sign-in, "portal:<id>" for
    // a user that inta.dev vouches for (GitHub sign-in included).
    await db.query(`ALTER TABLE shield_sites ADD COLUMN IF NOT EXISTS owner_key TEXT`);
    await db.query(`CREATE INDEX IF NOT EXISTS idx_shield_sites_owner_key ON shield_sites (owner_key) WHERE organisation_id IS NULL`);
    // When a page last fetched a challenge: the widget is live there, even
    // before anyone submits (Overview's "Ready, waiting for first submission").
    await db.query(`ALTER TABLE shield_sites ADD COLUMN IF NOT EXISTS widget_seen_at TIMESTAMPTZ`);
    await db.query(`
        UPDATE shield_sites SET owner_key = 'account:' || lower(owner_email)
         WHERE organisation_id IS NULL AND owner_key IS NULL AND owner_email IS NOT NULL
    `);
    // Every verified email inta.dev has reported for a workspace (GitHub and
    // Intastellar sign-ins of one inta.dev account can differ). An
    // Intastellar sign-in with any of them sees that workspace in Personal.
    await db.query(`
        CREATE TABLE IF NOT EXISTS shield_workspace_emails (
            owner_key     TEXT NOT NULL,
            email         TEXT NOT NULL,
            first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY (owner_key, email)
        )
    `);
    await db.query(`CREATE INDEX IF NOT EXISTS idx_shield_workspace_emails_email ON shield_workspace_emails (email)`);
    await db.query(`
        INSERT INTO shield_workspace_emails (owner_key, email)
        SELECT DISTINCT owner_key, lower(owner_email) FROM shield_sites
         WHERE owner_key LIKE 'portal:%' AND owner_email IS NOT NULL
        ON CONFLICT DO NOTHING
    `);
    await db.query(`
        CREATE TABLE IF NOT EXISTS shield_workspaces (
            owner_key    TEXT PRIMARY KEY,
            email        TEXT,
            created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);
    await db.query(`
        INSERT INTO shield_workspace_emails (owner_key, email)
        SELECT owner_key, lower(email) FROM shield_workspaces WHERE email IS NOT NULL
        ON CONFLICT DO NOTHING
    `);
    await db.query(`ALTER TABLE shield_events ADD COLUMN IF NOT EXISTS not_spam_at TIMESTAMPTZ, ADD COLUMN IF NOT EXISTS not_spam_by TEXT`);
    // Owners' feedback the other way: a passed (or blocked) submission that was spam.
    await db.query(`ALTER TABLE shield_events ADD COLUMN IF NOT EXISTS spam_at TIMESTAMPTZ, ADD COLUMN IF NOT EXISTS spam_by TEXT`);
    // What the content check matched (wording groups, "g:seo" …), for learning
    // which of them a site's real visitors use. Not shown as reasons.
    await db.query(`ALTER TABLE shield_events ADD COLUMN IF NOT EXISTS features TEXT[] NOT NULL DEFAULT '{}'`);
    // The message's similarity fingerprint (api/_shield-learn.js): MinHash
    // numbers that can't be turned back into text, and their band hashes to
    // find near-duplicates by index.
    await db.query(`ALTER TABLE shield_events ADD COLUMN IF NOT EXISTS fp_hashes INTEGER[], ADD COLUMN IF NOT EXISTS fp_bands INTEGER[]`);
    // "pass", "review" or "block" (verdictFor); older rows have none.
    await db.query(`ALTER TABLE shield_events ADD COLUMN IF NOT EXISTS verdict TEXT`);
    await db.query(`CREATE INDEX IF NOT EXISTS idx_shield_events_fp ON shield_events USING GIN (fp_bands) WHERE fp_bands IS NOT NULL`);
    await db.query(`CREATE INDEX IF NOT EXISTS idx_shield_events_labelled ON shield_events (site_id) WHERE spam_at IS NOT NULL OR not_spam_at IS NOT NULL`);
    await db.query(`CREATE INDEX IF NOT EXISTS idx_shield_events_site ON shield_events (site_id, created_at DESC)`);
    await db.query(`CREATE INDEX IF NOT EXISTS idx_shield_events_ip ON shield_events (ip_hash, created_at DESC) WHERE ip_hash IS NOT NULL`);
    // Per-site pass mark, and per form action ({ "contact": 0.6 }).
    await db.query(`ALTER TABLE shield_sites ADD COLUMN IF NOT EXISTS pass_score REAL, ADD COLUMN IF NOT EXISTS action_scores JSONB NOT NULL DEFAULT '{}'`);
    // Email alerts (api/cron-shield-alerts.js): who gets them, which, and when each last went out.
    await db.query(`ALTER TABLE shield_sites ADD COLUMN IF NOT EXISTS alert_emails TEXT[],
        ADD COLUMN IF NOT EXISTS alert_spike BOOLEAN NOT NULL DEFAULT TRUE,
        ADD COLUMN IF NOT EXISTS alert_stopped BOOLEAN NOT NULL DEFAULT TRUE,
        ADD COLUMN IF NOT EXISTS alert_spike_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS alert_stopped_at TIMESTAMPTZ`);
    // The form's data-action, and how long siteverify took (widget health).
    await db.query(`ALTER TABLE shield_events ADD COLUMN IF NOT EXISTS action TEXT, ADD COLUMN IF NOT EXISTS duration_ms INTEGER`);
    // The owner's allow and block lists. Kept until removed (they're the
    // owner's own entries, like an office IP), not part of event retention.
    await db.query(`
        CREATE TABLE IF NOT EXISTS shield_rules (
            id         BIGSERIAL PRIMARY KEY,
            site_id    BIGINT NOT NULL,
            list       TEXT NOT NULL,
            type       TEXT NOT NULL,
            value      TEXT NOT NULL,
            note       TEXT,
            created_by TEXT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            UNIQUE (site_id, list, type, value)
        )
    `);
    // Contacts the widget saw shown in the open on a page (api/shield-exposed.js):
    // masked samples only, replaced on every report for that page.
    await db.query(`
        CREATE TABLE IF NOT EXISTS shield_exposed (
            site_id      BIGINT NOT NULL,
            hostname     TEXT NOT NULL,
            path         TEXT NOT NULL,
            kind         TEXT NOT NULL,
            sample       TEXT NOT NULL,
            place        TEXT NOT NULL,
            last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY (site_id, hostname, path, kind, sample, place)
        )
    `);
    // Every page the widget checked for open addresses, clean or not, so the
    // dashboard can tell "checked, nothing found" from "never checked".
    await db.query(`
        CREATE TABLE IF NOT EXISTS shield_exposed_checks (
            site_id         BIGINT NOT NULL,
            hostname        TEXT NOT NULL,
            path            TEXT NOT NULL,
            last_checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY (site_id, hostname, path)
        )
    `);
    ready = true;
}

export async function siteByKey(db, siteKey) {
    if (!isValidSiteKey(siteKey)) return null;
    const { rows } = await db.query(
        `SELECT id, domains FROM shield_sites WHERE site_key = $1 AND revoked_at IS NULL`,
        [siteKey]
    );
    return rows[0] || null;
}

export async function siteBySecret(db, secretKey) {
    if (typeof secretKey !== "string" || !secretKey.startsWith("shs_")) return null;
    const { rows } = await db.query(
        `SELECT id, domains, organisation_id, owner_key, pass_score, action_scores FROM shield_sites WHERE secret_hash = $1 AND revoked_at IS NULL`,
        [sha256Hex(secretKey)]
    );
    return rows[0] || null;
}

// false when the id was already used.
export async function markUsed(db, id, expS) {
    const { rowCount } = await db.query(
        `INSERT INTO shield_used (id, expires_at) VALUES ($1, to_timestamp($2)) ON CONFLICT (id) DO NOTHING`,
        [id, expS]
    );
    return rowCount === 1;
}

export async function recentSolves(db, siteId, hash) {
    if (!hash) return 0;
    const { rows } = await db.query(
        `SELECT COUNT(*)::int AS n FROM shield_events
          WHERE site_id = $1 AND ip_hash = $2 AND kind = 'solve'
            AND created_at > NOW() - make_interval(mins => $3)`,
        [siteId, hash, RATE_WINDOW_MIN]
    );
    return rows[0].n;
}

// Stamps the site as live; at most once an hour, so page views don't write every time.
export async function markWidgetSeen(db, siteId) {
    await db.query(
        `UPDATE shield_sites SET widget_seen_at = NOW()
          WHERE id = $1 AND (widget_seen_at IS NULL OR widget_seen_at < NOW() - INTERVAL '1 hour')`,
        [siteId]
    ).catch(err => console.error("[shield] markWidgetSeen:", err.message));
}

export async function logEvent(db, e) {
    await db.query(
        `INSERT INTO shield_events (site_id, kind, success, score, reasons, hostname, ip_hash, features, fp_hashes, fp_bands, verdict, action, duration_ms)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [e.siteId, e.kind, e.success, e.score ?? null, e.reasons || [], e.hostname || null, e.ipHash || null,
            e.features || [], e.fpHashes ?? null, e.fpBands ?? null, e.verdict ?? (e.success ? "pass" : "block"),
            e.action ?? null, e.durationMs ?? null]
    ).catch(err => console.error("[shield] logEvent:", err.message));
}

// Browser-facing endpoints answer only the site's own origins.
export function setBrowserCors(req, res, domains) {
    const origin = req.headers.origin;
    res.setHeader("Vary", "Origin");
    if (!origin) return;
    let host = null;
    try { host = new URL(origin).hostname.toLowerCase(); } catch { /* ignore */ }
    if (domains ? hostAllowed(host, domains) : true) {
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
        res.setHeader("Access-Control-Allow-Headers", "Content-Type");
        res.setHeader("Access-Control-Max-Age", "86400");
    }
}

/**
 * An unexpected error (database down, missing env) answers 500 instead of
 * escaping: on Vercel that's the same, but under `vercel dev` an escaped
 * rejection takes the whole local server down. siteverify's 500 keeps its
 * response shape, so IntaShield.php's fail-open still applies.
 */
export function withShieldErrors(handler, body = () => ({ error: "Spam protection is temporarily unavailable" })) {
    return async function shieldHandler(req, res) {
        try {
            return await handler(req, res);
        } catch (err) {
            console.error("[shield]", err?.message || err);
            if (!res.headersSent) return res.status(500).json(body());
        }
    };
}
