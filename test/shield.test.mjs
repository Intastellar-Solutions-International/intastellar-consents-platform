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
    assert.deepStrictEqual(shield.score(human, { elapsedMs: 30_000, ua }), { score: 1, reasons: [], pass: true });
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
    assert.deepStrictEqual(checkContent(null), { reasons: [], hard: false, penalty: 0 });
    assert.deepStrictEqual(checkContent("not an object"), { reasons: [], hard: false, penalty: 0 });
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
