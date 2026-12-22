import assert from "node:assert";
import { test } from "./_harness.mjs";

process.env.SHIELD_SECRET = process.env.SHIELD_SECRET || "test-secret-0123456789-0123456789-abcdef";
const shield = await import("../api/_shield.js");
const { WIDGET_SCRIPT } = await import("../api/_shield-widget.js");

function bruteForce(c) {
    for (let n = 0; n <= c.max; n++) if (shield.sha256Hex(c.salt + n) === c.challenge) return n;
    throw new Error("no solution");
}

test("shield: a solved challenge checks out, a wrong number doesn't", () => {
    const c = shield.makeChallenge({ siteId: "7", hostname: "example.com", max: 2000 });
    const n = bruteForce(c);
    const ok = shield.checkSolution(c.payload, n);
    assert.strictEqual(ok.error, undefined);
    assert.strictEqual(ok.challenge.s, "7");
    assert.strictEqual(shield.checkSolution(c.payload, n === 0 ? 1 : n - 1).error, "invalid-solution");
    assert.strictEqual(shield.checkSolution(c.payload, c.max + 1).error, "invalid-solution");
});

test("shield: tampered or swapped payloads are rejected", () => {
    const c = shield.makeChallenge({ siteId: "7", hostname: "example.com", max: 1000 });
    const [body, sig] = c.payload.split(".");
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, "base64").toString()), max: 0 })).toString("base64url");
    assert.strictEqual(shield.unsign(`${forged}.${sig}`, "c"), null);
    // A challenge can't be used as a token.
    assert.strictEqual(shield.unsign(c.payload, "t"), null);
    assert.ok(shield.unsign(c.payload, "c"));
});

test("shield: renewal keeps the first challenge's start time for the same site only", () => {
    const first = shield.makeChallenge({ siteId: "7", hostname: "example.com", max: 10 });
    const t0 = shield.unsign(first.payload, "c").t0 - 60_000;
    const old = shield.sign({ ...shield.unsign(first.payload, "c"), t0 });
    assert.strictEqual(shield.unsign(shield.makeChallenge({ siteId: "7", hostname: "example.com", max: 10, prev: old }).payload, "c").t0, t0);
    assert.notStrictEqual(shield.unsign(shield.makeChallenge({ siteId: "8", hostname: "example.com", max: 10, prev: old }).payload, "c").t0, t0);
});

test("shield: scoring — hard signals fail, one soft signal passes, two don't", () => {
    const human = { interactions: 12, webdriver: false, honeypot: "" };
    const ua = "Mozilla/5.0 (Macintosh) Safari/605.1.15";
    assert.deepStrictEqual(shield.score(human, { elapsedMs: 30_000, ua }), { score: 1, reasons: [], pass: true, observed: [] });
    for (const [signals, server, reason] of [
        [{ ...human, honeypot: "http://spam" }, { elapsedMs: 30_000, ua }, "honeypot"],
        [{ ...human, webdriver: true }, { elapsedMs: 30_000, ua }, "webdriver"],
        [human, { elapsedMs: 500, ua }, "too-fast"],
        [human, { elapsedMs: 30_000, ua: "python-requests/2.31" }, "bot-ua"],
        [human, { elapsedMs: 30_000, ua: "" }, "bot-ua"],
    ]) {
        const r = shield.score(signals, server);
        assert.strictEqual(r.pass, false, reason);
        assert.ok(r.reasons.includes(reason), reason);
    }
    assert.strictEqual(shield.score(human, { elapsedMs: 30_000, ua, isHosting: true }).pass, true);
    assert.strictEqual(shield.score({ ...human, interactions: 0 }, { elapsedMs: 30_000, ua, isHosting: true }).pass, false);
});

test("shield: unsure scores get the review verdict and a harder second round", () => {
    assert.strictEqual(shield.verdictFor(1, []), "pass");
    assert.strictEqual(shield.verdictFor(0.7, ["no-interaction"]), "pass");
    assert.strictEqual(shield.verdictFor(0.6, ["mass-sent"]), "review");
    assert.strictEqual(shield.verdictFor(0.4, ["no-interaction", "hosting-network"]), "review");
    assert.strictEqual(shield.verdictFor(0.1, ["no-interaction", "hosting-network", "rate-limited"]), "block");
    assert.strictEqual(shield.verdictFor(0, ["honeypot"]), "block");
    // A hard reason blocks even if learned weights left the score high.
    assert.strictEqual(shield.verdictFor(0.9, ["known-spam"]), "block");

    const sure = shield.score({ interactions: 3 }, {});
    const unsure = shield.score({ interactions: 0 }, { isHosting: true });
    const hard = shield.score({ interactions: 0, honeypot: "x" }, { isHosting: true });
    assert.strictEqual(shield.needsExtraWork(sure), false);
    assert.strictEqual(shield.needsExtraWork(unsure), true);
    assert.strictEqual(shield.needsExtraWork(hard), false);

    // The extra round carries the first round's result, signed, and the start time.
    const c = shield.makeChallenge({ siteId: "7", hostname: "example.com", max: shield.EXTRA_MAX, t0: 123, result: unsure });
    const payload = shield.unsign(c.payload, "c");
    assert.strictEqual(payload.t0, 123);
    assert.strictEqual(c.max, shield.EXTRA_MAX);
    assert.deepStrictEqual(payload.x, { score: unsure.score, reasons: unsure.reasons, observed: [] });
    assert.strictEqual(shield.unsign(shield.makeChallenge({ siteId: "7", hostname: "example.com", max: 10 }).payload, "c").x, undefined);
});

test("shield: behaviour counts become observe-only codes that never change the score", () => {
    const person = { mm: 840, jp: 0, sg: 12, ls: 1, md: 3, tp: 0, cc: 0, kd: 160, kn: 140, kcv: 0.62, nt: 0, hd: false, hl: [] };
    assert.deepStrictEqual(shield.behaviour(person), []);
    // Keyboard-only and touch visitors: no mouse at all is not a signal.
    assert.deepStrictEqual(shield.behaviour({ ...person, mm: 0, sg: 0, ls: 0, md: 0 }), []);
    const script = { mm: 2, jp: 0, sg: 0, ls: 0, md: 1, tp: 1, cc: 1, kd: 40, kn: 39, kcv: 0.02, nt: 1, hd: true, hl: ["software-gl", "made-up"] };
    assert.deepStrictEqual(shield.behaviour(script),
        ["mouse-teleport", "robotic-typing", "no-typing", "hidden-tab", "headless-software-gl"]);
    assert.deepStrictEqual(shield.behaviour({ ...person, sg: 4, ls: 3 }), ["straight-mouse"]);
    assert.deepStrictEqual(shield.behaviour({ ...person, cc: 3 }), ["centre-clicks"]);
    assert.deepStrictEqual(shield.behaviour("junk"), []);
    const human = { interactions: 12, webdriver: false, honeypot: "" };
    const r = shield.score({ ...human, b: script }, { elapsedMs: 30_000, ua: "Mozilla/5.0 Safari/605.1.15" });
    assert.strictEqual(r.score, 1, "observe only");
    assert.ok(r.observed.includes("b:no-typing"));
    assert.deepStrictEqual(shield.unsign(shield.makeToken({ siteId: "1", hostname: "a.dk", t0: 0, result: r }), "t").o, r.observed);
});

test("shield: hostnames match the domain and its subdomains only", () => {
    assert.ok(shield.hostAllowed("example.com", ["example.com"]));
    assert.ok(shield.hostAllowed("www.example.com", ["example.com"]));
    assert.ok(!shield.hostAllowed("badexample.com", ["example.com"]));
    assert.ok(!shield.hostAllowed("example.com.evil.io", ["example.com"]));
    assert.ok(!shield.hostAllowed(null, ["example.com"]));
});

test("shield: keys have the expected shape", () => {
    assert.ok(shield.isValidSiteKey(shield.newSiteKey()));
    assert.ok(!shield.isValidSiteKey("shk_nothex"));
    assert.ok(shield.newSecretKey().startsWith("shs_"));
});

test("shield: widget script parses and carries the badge", () => {
    assert.doesNotThrow(() => new Function(WIDGET_SCRIPT));
    assert.ok(WIDGET_SCRIPT.includes("Protected by {name}"));
    assert.ok(WIDGET_SCRIPT.includes('"Intastellar Shield"'));
    // The badge shows the Intastellar Shield symbol (src/icons/shield-icon.svg).
    assert.ok(WIDGET_SCRIPT.includes("viewBox='0 0 614.646 283.617'"));
    // A backslash in the template literal would be silently dropped.
    assert.ok(!WIDGET_SCRIPT.includes("\\"));
});

test("shield: domains entered in Settings are cleaned up and validated", async () => {
    const { parseDomains } = await import("../api/shield-sites.js");
    assert.deepStrictEqual(parseDomains("https://www.Example.com/contact, example.dk  localhost:8080"), { domains: ["www.example.com", "example.dk", "localhost"] });
    assert.deepStrictEqual(parseDomains(["a.com", "A.com"]), { domains: ["a.com"] });
    assert.ok(parseDomains("").error);
    assert.ok(parseDomains("not a domain").error);
    assert.ok(parseDomains(Array.from({ length: 11 }, (_, i) => `d${i}.com`)).error);
});

test("shield: overview date range defaults to 30 days and rejects bad ranges", async () => {
    const { dayRange } = await import("../api/shield-sites.js");
    assert.deepStrictEqual(dayRange({}, new Date("2026-12-08T10:00:00Z")), { from: "2026-11-09", to: "2026-12-08" });
    assert.deepStrictEqual(dayRange({ from: "2026-11-01", to: "2026-11-30" }), { from: "2026-11-01", to: "2026-11-30" });
    assert.strictEqual(dayRange({ from: "2026-12-01", to: "2026-11-01" }), null);
    assert.strictEqual(dayRange({ from: "2024-01-01", to: "2026-01-01" }), null);
    // Malformed dates fall back to the default instead of reaching SQL.
    assert.deepStrictEqual(dayRange({ from: "1; DROP TABLE x", to: "2026-12-08" }), { from: "2026-11-09", to: "2026-12-08" });
});

test("shield: secret keys round-trip through encryption, tampering is caught", () => {
    const secret = shield.newSecretKey();
    const stored = shield.encryptSecret(secret);
    assert.ok(!stored.includes(secret));
    assert.notStrictEqual(shield.encryptSecret(secret), stored); // fresh IV each time
    assert.strictEqual(shield.decryptSecret(stored), secret);
    const parts = stored.split(".");
    parts[3] = parts[3].slice(0, -2) + (parts[3].endsWith("AA") ? "BB" : "AA");
    assert.strictEqual(shield.decryptSecret(parts.join(".")), null);
    assert.strictEqual(shield.decryptSecret(null), null);
    assert.strictEqual(shield.decryptSecret("garbage"), null);
});

test("shield content: the Touristcove listing pitch fails, real enquiries pass", async () => {
    const { checkContent } = await import("../api/_shield-content.js");
    const spam = checkContent({
        emne: "Allgemein", navn: "Martin Lang", email: "martin@touristcove.com", telefon: "1000000000", sprog: "de",
        besked: "Hello,\n\nWe make Tourist, a travel catalogue, and we want to add your business. It is free and there is no commission.\n\nSend \"yes\" to martin@touristcove.com and I will do it for you. Or you can do it yourself here: touristcove.com\n\nMartin",
    });
    assert.strictEqual(spam.hard, true);
    assert.deepStrictEqual(spam.reasons, ["spam-content", "promotes-own-site", "fake-phone"]);

    for (const fields of [
        { navn: "Hanne", email: "hanne@gmail.com", telefon: "+45 22 34 56 78", besked: "Hej, vi er 4 personer der gerne vil booke en tur med færgen den 12. juli. Kan vi have cykler med?" },
        { email: "a@b.de", message: "Can you send me your catalogue? I saw your catalog and want to order for our shop." },
        { email: "info@hotel-sonne.de", message: "Guten Tag, wir möchten für eine Gruppe von 20 Personen am 3. Mai buchen. Gibt es Rabatt?" },
    ]) {
        const r = checkContent(fields);
        assert.strictEqual(r.hard, false, JSON.stringify(r));
        assert.ok(r.penalty < 0.5, JSON.stringify(r));
    }
    // Mentioning your own website once is a soft signal only.
    assert.deepStrictEqual(checkContent({ email: "p@acme-shipping.com", message: "Quote please. Our website is acme-shipping.com" }).reasons, ["promotes-own-site"]);
});

test("shield content: fake phones, links, sensitive fields and size limits", async () => {
    const { checkContent, isFakePhone, cleanFields } = await import("../api/_shield-content.js");
    for (const p of ["1000000000", "1234567890", "5555555", "0000000000", "+1 999 999 9999"]) assert.ok(isFakePhone(p), p);
    for (const p of ["+45 22 34 56 78", "040 123 456 78", "12345"]) assert.ok(!isFakePhone(p), p);
    assert.deepStrictEqual(checkContent({ m: "see https://a.com https://b.com and www.c.net" }).reasons, ["many-links"]);
    assert.deepStrictEqual(checkContent({ m: "details: bit.ly/x1" }).reasons, ["many-links"]);
    assert.deepStrictEqual(cleanFields({ password: "add your business no commission reply yes", card_number: "4111", "inta-shield-response": "t", note: "ok" }).map((f) => f.name), ["note"]);
    assert.ok(cleanFields({ a: "x".repeat(6000) })[0].value.length === 5000);
    const empty = { reasons: [], hard: false, penalty: 0, features: [], message: "" };
    assert.deepStrictEqual(checkContent(null), empty);
    assert.deepStrictEqual(checkContent("not an object"), empty);
});

test("shield learning: feedback moves a site's soft signals, never the hard ones", async () => {
    const { computeWeights } = await import("../api/_shield-learn.js");
    const vote = (siteId, workspace, feature, spam, notSpam) => ({ siteId, workspace, feature, spam, notSpam });
    const learned = computeWeights([
        vote("1", "org:1", "hosting-network", 0, 8),   // a B2B site whose visitors use company VPNs
        vote("1", "org:1", "g:seo", 6, 0),
        vote("1", "org:1", "honeypot", 0, 20),
    ]);
    const w1 = learned.site("1");
    assert.ok(w1.get("hosting-network") < 0.6, "relaxed on the site that marked it");
    assert.ok(w1.get("g:seo") > 1.2, "stricter on the site that marked it");
    assert.strictEqual(w1.has("honeypot"), false, "hard signals don't learn");
    // Another site only feels the network, and one workspace can't move it far.
    const w2 = learned.site("2");
    assert.ok(w2.get("hosting-network") > 0.85 && w2.get("hosting-network") < 1);
    // With the weights, VPN + no interaction passes on site 1 and still fails elsewhere.
    assert.ok(shield.scoreReasons(["hosting-network", "no-interaction"], { weights: w1 }) >= shield.PASS_SCORE);
    assert.ok(shield.scoreReasons(["hosting-network", "no-interaction"], { weights: w2 }) < shield.PASS_SCORE);
    assert.strictEqual(shield.scoreReasons(["honeypot"], { weights: w1 }), 0);
    // Weights stay within bounds however many marks.
    const many = computeWeights([vote("3", "org:3", "many-links", 0, 10_000), vote("3", "org:3", "fake-phone", 10_000, 0)]).site("3");
    assert.strictEqual(many.get("many-links"), 0.25);
    assert.ok(many.get("fake-phone") > 1.99 && many.get("fake-phone") <= 2);
});

test("shield learning: wording groups weigh in per site", async () => {
    const { checkContent } = await import("../api/_shield-content.js");
    const text = { message: "We offer SEO and link building, and we can boost your traffic for you." };
    assert.deepStrictEqual(checkContent(text).features.sort(), ["g:growth", "g:seo"]);
    assert.strictEqual(checkContent(text).penalty, 0.6);
    // A marketing agency's site, where "SEO" is what customers ask about.
    assert.strictEqual(checkContent(text, new Map([["g:seo", 0.25], ["g:growth", 0.5]])).penalty, 0.22);
    // Three groups fail it outright by default; a relaxed group needs more company.
    const three = { message: "Boost your traffic with our SEO and link building. Reply yes to get started." };
    assert.strictEqual(checkContent(three).hard, true);
    assert.strictEqual(checkContent(three, new Map([["g:seo", 0.5]])).hard, false);
});

test("shield learning: fingerprints match reworded templates, not different messages", async () => {
    const { fingerprint, bands, similarity, SAME_MESSAGE, judgeMatches } = await import("../api/_shield-learn.js");
    const pitch = (name) => `Hello ${name}, We make Tourist, a travel catalogue, and we want to add your business. It is free and there is no commission. Send "yes" to ${name.toLowerCase()}@touristcove.com and I will do it for you. Or do it yourself here: touristcove.com`;
    const a = fingerprint(pitch("Martin"));
    const b = fingerprint(pitch("Anna"));
    assert.strictEqual(a.length, 64);
    assert.ok(similarity(a, b) >= SAME_MESSAGE, String(similarity(a, b)));
    assert.ok(bands(a).some((x) => bands(b).includes(x)), "found by the band index");
    const ferry = fingerprint("Hi, we are 4 people who would like to book a trip on the ferry on 12 July. Can we bring bikes and is there parking near the harbour please?");
    assert.ok(similarity(a, ferry) < 0.2);
    assert.strictEqual(fingerprint("Call me back please, thanks"), null, "too short to fingerprint");
    // Emails, links and numbers don't change it.
    assert.deepStrictEqual(fingerprint(pitch("Martin").replace("touristcove.com and", "example.org and") + " 12345"), fingerprint(pitch("Martin").replace("touristcove.com and", "example.org and")));

    const at = (daysAgo) => new Date(Date.now() - daysAgo * 86400000);
    const row = (ws, extra = {}) => ({ site_id: ws, organisation_id: ws, owner_key: null, created_at: at(1), ...extra });
    assert.deepStrictEqual(judgeMatches("org:1", [row(1, { spam_at: at(1) })]), ["known-spam"]);
    assert.deepStrictEqual(judgeMatches("org:1", [row(2, { spam_at: at(1) })]), [], "one other reporter isn't enough");
    assert.deepStrictEqual(judgeMatches("org:1", [row(2, { spam_at: at(1) }), row(3, { spam_at: at(2) })]), ["known-spam"]);
    const five = [2, 3, 4, 5, 6].map((n) => row(n));
    assert.deepStrictEqual(judgeMatches("org:1", five), ["mass-sent"]);
    assert.deepStrictEqual(judgeMatches("org:1", five.slice(1)), []);
    assert.deepStrictEqual(judgeMatches("org:1", five.map((r) => ({ ...r, created_at: at(10) }))), [], "only the last 7 days");
    assert.deepStrictEqual(judgeMatches("org:1", [...five, row(1, { not_spam_at: at(1) })]), [], "the owner's not-spam wins");
});

test("shield: personal keys need a real Intastellar Account (no organisation)", async () => {
    const { requireAccount } = await import("../api/_member-auth.js");
    const crypto = await import("node:crypto");
    const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const jwt = (claims) => {
        const head = `${enc({ alg: "HS256" })}.${enc(claims)}`;
        return `${head}.${crypto.createHmac("sha256", "acc-secret").update(head).digest("base64url")}`;
    };
    const req = (claims, email = "dev@example.com") => ({ headers: { authorization: `Bearer ${Buffer.from(jwt(claims)).toString("base64")}`, "x-user-email": email } });
    const reply = (body, ok = true) => async () => ({ ok, json: async () => body });
    const claims = { iss: "Intastellar Account", email: "dev@example.com", exp: 4000000000 };

    // A valid session: the accounts service answers with an organisation list, also an empty one.
    assert.deepStrictEqual(await requireAccount(req(claims), { fetchImpl: reply([]), secret: "acc-secret" }), { email: "dev@example.com" });
    // A forged or expired session: the service answers with an error string.
    assert.strictEqual((await requireAccount(req({ ...claims, email: "x@example.com" }, "x@example.com"), { fetchImpl: reply("Err_Login_Expired"), secret: "acc-secret" })).status, 401);
    // The email header must match the token's.
    assert.strictEqual((await requireAccount(req(claims, "other@example.com"), { fetchImpl: reply([]), secret: "acc-secret" })).status, 401);
    // Wrong signature, wrong issuer, expired.
    assert.strictEqual((await requireAccount(req(claims), { fetchImpl: reply([]), secret: "other-secret" })).status, 401);
    assert.strictEqual((await requireAccount(req({ ...claims, iss: "Intastellar Cron" }), { fetchImpl: reply([]), secret: "acc-secret" })).status, 401);
    assert.strictEqual((await requireAccount(req({ ...claims, exp: 1 }), { fetchImpl: reply([]), secret: "acc-secret" })).status, 401);
    // Accounts service down: refused, not let through.
    assert.strictEqual((await requireAccount(req({ ...claims, email: "down@example.com" }, "down@example.com"), { fetchImpl: async () => { throw new Error("offline"); }, secret: "acc-secret" })).status, 503);
});

test("shield: inta.dev's portal key acts only for a named personal workspace", async () => {
    const { portalMember } = await import("../api/shield-sites.js");
    const KEY = "portal-key-0123456789-0123456789-abcdef";
    const req = (headers) => ({ headers: { authorization: `Bearer ${KEY}`, ...headers } });
    // Not the portal key (an Intastellar Accounts token, or nothing configured): not a portal request.
    assert.strictEqual(portalMember({ headers: { authorization: "Bearer something-else" } }, KEY), null);
    assert.strictEqual(portalMember(req({ "x-shield-owner": "user:1" }), undefined), null);
    assert.strictEqual(portalMember(req({ "x-shield-owner": "user:1" }), "short"), null);
    assert.deepStrictEqual(portalMember(req({ "x-shield-owner": "user:65f0c2a1", "x-user-email": "Dev@Example.com" }), KEY),
        { ownerKey: "portal:user:65f0c2a1", email: "dev@example.com" });
    assert.deepStrictEqual(portalMember(req({ "x-shield-owner": "github:12345" }), KEY), { ownerKey: "portal:github:12345", email: null });
    for (const owner of ["", "nocolon", "user:", "user:has space", "USER:1", "account:x@y.dk; DROP"]) {
        assert.strictEqual(portalMember(req({ "x-shield-owner": owner }), KEY).status, 400, owner);
    }
    assert.strictEqual(portalMember(req({ "x-shield-owner": "user:1", organisation: "7" }), KEY).status, 400);
});

test("shield: the unsure band and the pass mark move together", () => {
    assert.strictEqual(shield.verdictFor(0.5, []), "review");
    assert.strictEqual(shield.verdictFor(0.7, []), "pass");
    // At 0.6 the band is 0.45–0.75.
    assert.strictEqual(shield.verdictFor(0.44, [], 0.6), "block");
    assert.strictEqual(shield.verdictFor(0.6, [], 0.6), "review");
    assert.strictEqual(shield.verdictFor(0.75, [], 0.6), "pass");
    // Hard reasons block, an allow rule passes, block beats allow.
    assert.strictEqual(shield.verdictFor(1, ["honeypot"], 0.6), "block");
    assert.strictEqual(shield.verdictFor(0.1, ["no-interaction", "allow-ip"]), "pass");
    assert.strictEqual(shield.verdictFor(1, ["allow-ip", "block-phrase"]), "block");
});

test("shield: pass marks per site and form action, within 0.1–0.9", () => {
    const site = { pass_score: 0.6, action_scores: { signup: 0.8 } };
    assert.strictEqual(shield.passScoreFor(site, "signup"), 0.8);
    assert.strictEqual(shield.passScoreFor(site, "contact"), 0.6);
    assert.strictEqual(shield.passScoreFor({ pass_score: null, action_scores: {} }, null), 0.5);
    assert.strictEqual(shield.cleanPassScore(0.654), 0.65);
    assert.strictEqual(shield.cleanPassScore(null), null);
    assert.strictEqual(shield.cleanPassScore(0.95), undefined);
    assert.strictEqual(shield.cleanAction(" Contact-Form "), "contact-form");
    assert.strictEqual(shield.cleanAction("a b"), null);
    assert.strictEqual(shield.cleanAction("x".repeat(33)), null);
});

test("shield: allow and block rules match IPs, email domains and phrases", () => {
    assert.deepStrictEqual(shield.cleanRuleValue("ip", "203.0.113.0/24"), { value: "203.0.113.0/24" });
    assert.ok(shield.cleanRuleValue("ip", "300.1.1.1").error);
    assert.deepStrictEqual(shield.cleanRuleValue("email-domain", "Someone@Partner.com"), { value: "partner.com" });
    assert.ok(shield.cleanRuleValue("phrase", "ab").error);
    assert.ok(shield.ipMatches("203.0.113.200", "203.0.113.0/24"));
    assert.ok(!shield.ipMatches("203.0.114.1", "203.0.113.0/24"));
    assert.ok(shield.ipMatches("2001:db8::1", "2001:DB8::1"));
    const rules = [
        { list: "allow", type: "email-domain", value: "partner.com" },
        { list: "block", type: "phrase", value: "Guest Post" },
        { list: "allow", type: "ip", value: "198.51.100.7" },
    ];
    assert.deepStrictEqual(shield.ruleReasons(rules, { fields: { email: "anna@mail.partner.com" } }), ["allow-email-domain"]);
    assert.deepStrictEqual(shield.ruleReasons(rules, { fields: { email: "anna@notpartner.com" } }), []);
    assert.deepStrictEqual(shield.ruleReasons(rules, { text: "A guest post offer" }), ["block-phrase"]);
    assert.deepStrictEqual(shield.ruleReasons(rules, { ip: "198.51.100.7" }), ["allow-ip"]);
});

test("shield: test keys answer without a database and carry the form action", async () => {
    const res = () => { const r = { code: 0, body: null, headers: {} }; r.status = (c) => { r.code = c; return r; }; r.json = (b) => { r.body = b; return r; }; r.setHeader = (k, v) => { r.headers[k] = v; }; r.end = () => r; return r; };
    const challenge = (await import("../api/shield-challenge.js")).default;
    const solve = (await import("../api/shield-solve.js")).default;
    const verify = (await import("../api/shield-siteverify.js")).default;
    const headers = { origin: "https://staging.example.org" };

    for (const [key, pass] of [["shk_test_always_pass", true], ["shk_test_always_block", false]]) {
        const c = res();
        await challenge({ method: "GET", query: { sitekey: key }, headers }, c);
        assert.strictEqual(c.code, 200);
        const s = res();
        await solve({ method: "POST", headers, body: JSON.stringify({ payload: c.body.payload, number: bruteForce(c.body), action: "Signup" }) }, s);
        const token = shield.unsign(s.body.token, "t");
        assert.strictEqual(token.sc, pass ? 1 : 0);
        assert.strictEqual(token.a, "signup");
    }
    const v = res();
    await verify({ method: "POST", headers: {}, body: { secret: "shs_test_always_pass", response: "anything" } }, v);
    assert.strictEqual(v.body.success, true);
    await verify({ method: "POST", headers: {}, body: { secret: "shs_test_always_fail", response: "anything" } }, v);
    assert.strictEqual(v.body.success, false);
    await verify({ method: "POST", headers: {}, body: { secret: "shs_test_token_spent", response: "x" } }, v);
    assert.deepStrictEqual(v.body["error-codes"], ["timeout-or-duplicate"]);
});

test("shield alerts: a stopped integration once per incident, a spike at most daily", async () => {
    const { stoppedDue, spikeDue } = await import("../api/cron-shield-alerts.js");
    const now = Date.parse("2026-12-12T12:00:00Z");
    const before = { lastVerifiedAt: "2026-12-10T00:00:00Z", lastSolveAt: "2026-12-12T11:00:00Z" };
    assert.ok(stoppedDue(before, now));
    assert.ok(!stoppedDue({ ...before, alertedAt: "2026-12-12T11:30:00Z" }, now), "already said");
    assert.ok(!stoppedDue({ ...before, lastSolveAt: "2026-12-12T11:55:00Z" }, now), "give the server 10 minutes");
    assert.ok(!stoppedDue({ ...before, lastVerifiedAt: null }, now), "never checked: that's 'not set up', not 'stopped'");
    assert.ok(!stoppedDue({ ...before, lastVerifiedAt: "2026-12-12T11:01:00Z" }, now));
    assert.ok(spikeDue({ checked: 30, blocked: 20, baseChecked: 200, baseBlocked: 20 }, now));
    assert.ok(!spikeDue({ checked: 30, blocked: 20, baseChecked: 200, baseBlocked: 100 }, now), "usual share");
    assert.ok(!spikeDue({ checked: 12, blocked: 9, baseChecked: 0, baseBlocked: 0 }, now), "too few");
    assert.ok(!spikeDue({ checked: 30, blocked: 20, baseChecked: 200, baseBlocked: 20, alertedAt: "2026-12-12T01:00:00Z" }, now));
});

test("shield rules: networks (ASN) are blocked by number, block-only", async () => {
    const { cleanRuleValue, ruleReasons, HARD_REASONS, BLOCK_ONLY_TYPES, RULE_TYPES } = await import("../api/_shield.js");
    assert.ok(RULE_TYPES.includes("network"));
    assert.deepEqual(cleanRuleValue("network", "AS16509"), { value: "16509" });
    assert.deepEqual(cleanRuleValue("network", " as 14061 "), { value: "14061" });
    assert.deepEqual(cleanRuleValue("network", "16509"), { value: "16509" });
    for (const bad of ["", "AS", "AS-1", "Amazon", "AS0", "99999999999"]) assert.ok(cleanRuleValue("network", bad).error, bad);
    const rules = [{ list: "block", type: "network", value: "16509" }];
    assert.deepEqual(ruleReasons(rules, { asn: 16509 }), ["block-network"]);
    assert.deepEqual(ruleReasons(rules, { asn: 14061 }), []);
    assert.deepEqual(ruleReasons(rules, {}), [], "no network known, no match");
    assert.ok(HARD_REASONS.has("block-network"));
    assert.ok(BLOCK_ONLY_TYPES.has("network") && BLOCK_ONLY_TYPES.has("phrase"));
});

test("shield contacts: cleanContact spots emails and phones, rejects junk", () => {
    assert.deepStrictEqual(shield.cleanContact(" Info@Example.com "), { type: "email", value: "Info@Example.com" });
    assert.deepStrictEqual(shield.cleanContact("mailto:a@b.dk"), { type: "email", value: "a@b.dk" });
    assert.deepStrictEqual(shield.cleanContact("+45  12 34 56 78"), { type: "phone", value: "+45 12 34 56 78" });
    assert.deepStrictEqual(shield.cleanContact("tel:(555) 123-4567"), { type: "phone", value: "(555) 123-4567" });
    assert.ok(shield.cleanContact("not an address").error);
    assert.ok(shield.cleanContact("a@b").error);
    assert.ok(shield.cleanContact("123").error);
    assert.ok(shield.cleanContact("<script>@x.com").error);
    assert.ok(shield.cleanContact("a@b.com", "fax").error);
    assert.strictEqual(shield.contactHref({ type: "phone", value: "+45 12 34 56 78" }), "tel:+4512345678");
    assert.strictEqual(shield.contactHref({ type: "email", value: "a@b.dk" }), "mailto:a@b.dk");
});

test("shield contacts: sealed values open for their own site only, and hide the address", () => {
    const c = shield.cleanContact("sales@example.com");
    const sealed = shield.sealContact("7", c);
    assert.ok(sealed.startsWith("v1."));
    assert.ok(!sealed.includes("example") && !Buffer.from(sealed.slice(3), "base64url").toString("latin1").includes("example"));
    assert.notStrictEqual(shield.sealContact("7", c), sealed, "random IV: no two seals alike");
    assert.deepStrictEqual(shield.openContact("7", sealed), { type: "email", value: "sales@example.com", href: "mailto:sales@example.com" });
    assert.strictEqual(shield.openContact("8", sealed), null);
    const flipped = "v1." + Buffer.from(Buffer.from(sealed.slice(3), "base64url").map((b, i) => (i === 40 ? b ^ 1 : b))).toString("base64url");
    assert.strictEqual(shield.openContact("7", flipped), null);
    assert.strictEqual(shield.openContact("7", "v1.short"), null);
    assert.strictEqual(shield.openContact("7", "garbage"), null);
    const phone = shield.openContact("test:pass", shield.sealContact("test:pass", shield.cleanContact("+45 12 34 56 78")));
    assert.deepStrictEqual(phone, { type: "phone", value: "+45 12 34 56 78", href: "tel:+4512345678" });
});

test("shield contacts: reveal decision — shown, click, extra work, blocked", () => {
    const d = (signals, server = {}) => shield.revealDecision(signals, { ua: "Mozilla/5.0", ...server }).outcome;
    assert.strictEqual(d({}), "shown");
    assert.strictEqual(d({ webdriver: true }), "blocked");
    assert.strictEqual(d({ webdriver: true, clicked: true }), "blocked");
    assert.strictEqual(d({}, { ua: "python-requests/2.31" }), "blocked");
    assert.strictEqual(d({}, { ua: "" }), "blocked");
    // One suspicious sign: a click is needed, which then costs the harder puzzle.
    assert.strictEqual(d({}, { isHosting: true }), "click");
    assert.strictEqual(d({ clicked: true }, { isHosting: true, work: shield.BASE_MAX }), "work");
    assert.strictEqual(d({ clicked: true }, { isHosting: true, work: shield.EXTRA_MAX }), "shown");
    assert.strictEqual(d({ hl: ["software-gl"] }), "click");
    assert.strictEqual(d({ hl: ["made-up-flag"] }), "shown");
    assert.strictEqual(d({}, { recentReveals: shield.REVEAL_RATE_LIMIT }), "click");
    // Two signs: not even a click helps.
    assert.strictEqual(d({ clicked: true, hl: ["zero-window"] }, { isHosting: true, work: shield.EXTRA_MAX }), "blocked");
    // The owner's lists: block wins, allow skips the soft checks.
    assert.strictEqual(d({}, { ruleReasons: ["block-ip"] }), "blocked");
    assert.strictEqual(d({}, { ruleReasons: ["allow-ip"], isHosting: true }), "shown");
    assert.strictEqual(d({}, { ruleReasons: ["allow-ip", "block-network"] }), "blocked");
});

test("shield contacts: the widget reveals .inta-shield-contact elements", () => {
    assert.ok(WIDGET_SCRIPT.includes(".inta-shield-contact[data-contact]"));
    // A shown address is drawn in a closed shadow root and never put in the href.
    assert.ok(WIDGET_SCRIPT.includes('attachShadow({ mode: "closed" }).textContent = value'));
    assert.ok(!/el[.]href = contact[.]href/.test(WIDGET_SCRIPT), "the mailto:/tel: target stays out of the page");
    // Reveals on scroll wait for a person: browser events only, in a visible tab.
    assert.ok(/whenPerson[(]function [(][)] [{] queueReveal[(]el[)]/.test(WIDGET_SCRIPT));
    assert.ok(/if [(]!e[.]isTrusted [|][|] personSeen [|][|] document[.]visibilityState === "hidden"[)] return;/.test(WIDGET_SCRIPT));
    assert.ok(WIDGET_SCRIPT.includes("/api/shield-reveal"));
    assert.doesNotThrow(() => new Function(WIDGET_SCRIPT));
});

test("shield contacts: say they're protected (symbol while waiting, tooltip), and badges go anywhere", async () => {
    const vm = await import("node:vm");
    const start = WIDGET_SCRIPT.indexOf("function contactIcon");
    const end = WIDGET_SCRIPT.indexOf("function showContact");
    assert.ok(start > 0 && end > start);
    const node = (tag) => {
        const attrs = {};
        const el = {
            tagName: tag, style: {}, children: [], parentNode: null, textContent: "",
            getAttribute: (k) => (k in attrs ? attrs[k] : null), setAttribute: (k, v) => { attrs[k] = String(v); },
            hasAttribute: (k) => k in attrs, removeAttribute: (k) => { delete attrs[k]; },
            attachShadow: () => (el.shadowRoot = { innerHTML: "" }),
            insertBefore: (c) => { el.children.unshift(c); c.parentNode = el; },
            removeChild: (c) => { el.children = el.children.filter((x) => x !== c); c.parentNode = null; },
            contains: (c) => el.children.includes(c), firstChild: null,
        };
        return el;
    };
    const ctx = vm.createContext({
        document: { createElement: (t) => node(t.toUpperCase()) },
        badgeText: () => "Protected by Intastellar Shield", pageLang: () => "en",
        SHOW_TEXT: { en: "Show" }, SHIELD_ICON: "<svg></svg>",
    });
    const setState = vm.runInContext(WIDGET_SCRIPT.slice(start, end) + "; setContactState", ctx);

    const a = node("A");
    a.__intaContact = { addedRole: false };
    setState(a, "click");
    assert.strictEqual(a.getAttribute("title"), "Protected by Intastellar Shield");
    assert.strictEqual(a.textContent, "Show");
    assert.strictEqual(a.children.length, 1, "the symbol is in front of the placeholder");
    assert.ok(a.children[0].shadowRoot.innerHTML.includes("<svg"));
    setState(a, "click");
    assert.strictEqual(a.children.length, 1, "only one symbol");
    setState(a, "shown");
    assert.strictEqual(a.children.length, 0, "the symbol goes once the address shows");
    assert.strictEqual(a.getAttribute("title"), "Protected by Intastellar Shield");

    const own = node("A");
    own.setAttribute("title", "Write to us");
    own.__intaContact = { addedRole: false };
    setState(own, "waiting");
    assert.strictEqual(own.getAttribute("title"), "Write to us", "a title the site set stays");

    assert.ok(WIDGET_SCRIPT.includes('document.querySelectorAll(".inta-shield-badge")'));
});

test("shield: forms without data-action are named from the page", async () => {
    const vm = await import("node:vm");
    const start = WIDGET_SCRIPT.indexOf("// ── Form names");
    const end = WIDGET_SCRIPT.indexOf("function makeParts");
    assert.ok(start > 0 && end > start);
    const attrs = (o) => ({ getAttribute: (k) => (k in o ? o[k] : null) });
    const form = (o = {}, heading = null) => ({ ...attrs(o), querySelector: () => (heading ? { textContent: heading } : null), parentElement: null, previousElementSibling: null });
    const widget = (own, f) => ({ ...attrs(own), closest: () => f });
    const run = (el, path = "/kontakt/") => {
        const ctx = vm.createContext({ location: { pathname: path, href: `https://example.com${path}` }, document: { body: {}, getElementById: () => null }, URL });
        return vm.runInContext(WIDGET_SCRIPT.slice(start, end) + "; formAction", ctx)(el);
    };
    assert.strictEqual(run(widget({ "data-action": "signup" }, form({ id: "x" }))), "signup");
    assert.strictEqual(run(widget({}, form({ name: "newsletter" }))), "newsletter");
    // Generated ids are skipped for the heading, then the target page, then this page.
    assert.strictEqual(run(widget({}, form({ id: "umbraco_form_3fa85f6457174562b3fc2c963f66afa6" }, "Kontakt os – Ærø"))), "kontakt-os-aero");
    assert.strictEqual(run(widget({}, form({ id: "form_1234", action: "/send/contact.php" }))), "contact");
    assert.strictEqual(run(widget({}, form({ action: "/" })), "/da/booking.html"), "booking");
    assert.strictEqual(run(widget({}, null), "/"), "home");
    assert.strictEqual(run(widget({}, form({ "aria-label": "A very long form label that goes on and on and on" }))).length <= 32, true);
});

test("shield exposed: only masked samples and clean paths are kept", async () => {
    const { cleanPath } = await import("../api/shield-exposed.js");
    assert.deepStrictEqual(shield.cleanExposedItem({ k: "email", s: "in…@Example.com", w: "text" }), { kind: "email", place: "text", sample: "in…@example.com" });
    assert.deepStrictEqual(shield.cleanExposedItem({ k: "phone", s: "…78", w: "link" }), { kind: "phone", place: "link", sample: "…78" });
    assert.strictEqual(shield.cleanExposedItem({ k: "email", s: "info@example.com", w: "text" }), null, "a whole address is refused");
    assert.strictEqual(shield.cleanExposedItem({ k: "phone", s: "+4512345678", w: "link" }), null);
    assert.strictEqual(shield.cleanExposedItem({ k: "fax", s: "…78", w: "link" }), null);
    assert.strictEqual(shield.cleanExposedItem({ k: "email", s: "in…@example.com", w: "attr" }), null);
    assert.deepStrictEqual(shield.cleanExposedItem({ k: "email", s: "in…@example.com", w: "schema" }), { kind: "email", place: "schema", sample: "in…@example.com" });
    assert.strictEqual(cleanPath("/kontakt/?email=a@b.dk#x"), "/kontakt/");
    assert.strictEqual(cleanPath("https://evil.com/"), null);
    assert.strictEqual(cleanPath('/a"<b'), null);
});

test("shield exposed: the widget reports masked findings only", () => {
    assert.ok(WIDGET_SCRIPT.includes("/api/shield-exposed"));
    assert.ok(WIDGET_SCRIPT.includes("script[type='application/ld+json']"), "schema markup is checked too");
    assert.ok(WIDGET_SCRIPT.includes("function maskEmail"));
    assert.ok(!/localStorage|sessionStorage|document[.]cookie/.test(WIDGET_SCRIPT), "no browser storage");
});

test("shield contacts: local and test hostnames are told apart from real ones", () => {
    const sql = shield.testHostSql("e.hostname");
    assert.ok(sql.startsWith("COALESCE(e.hostname, '') ~* '"));
    const re = new RegExp(sql.match(/~\* '(.*)'$/)[1], "i");
    for (const h of ["localhost", "127.0.0.1", "10.0.0.5", "shop.test", "site.local", "app.localhost"]) assert.ok(re.test(h), h);
    for (const h of ["cykelfaergen.info", "www.example.com", "localhost-shop.dk", "test.dk", "local.dk", ""]) assert.ok(!re.test(h), h || "(empty)");
});
