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

test("shield: widget script parses", () => {
    assert.doesNotThrow(() => new Function(WIDGET_SCRIPT));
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
