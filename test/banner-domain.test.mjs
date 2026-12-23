import assert from "node:assert/strict";
import { test } from "./_harness.mjs";
import { normalizeBannerDomain, originMatchesDomain } from "../api/_banner-domain.js";

test("normalizeBannerDomain gives www/URL/trailing-dot variants one canonical key", () => {
    for (const raw of [
        "example.com", "www.example.com", "WWW.Example.COM", "https://www.example.com/cookies?x=1",
        "http://example.com:8080/", "www.example.com.", " example.com ",
    ]) {
        assert.strictEqual(normalizeBannerDomain(raw), "example.com", raw);
    }
    // Real subdomains are kept — only a leading "www." is stripped.
    assert.strictEqual(normalizeBannerDomain("shop.example.com"), "shop.example.com");
    assert.strictEqual(normalizeBannerDomain(""), "");
    assert.strictEqual(normalizeBannerDomain(undefined), "");
});

test("originMatchesDomain accepts the site, its subdomains and its parent", () => {
    assert.ok(originMatchesDomain("https://example.com", "example.com"));
    assert.ok(originMatchesDomain("https://www.example.com", "example.com"));
    assert.ok(originMatchesDomain("https://shop.example.com/page", "example.com"));
    assert.ok(originMatchesDomain("https://example.com", "shop.example.com"));
});

test("originMatchesDomain rejects other sites, including same-suffix ones", () => {
    assert.ok(!originMatchesDomain("https://evil.com", "example.com"));
    assert.ok(!originMatchesDomain("https://notexample.com", "example.com"));
    // The old "last two labels" check treated these as the same site.
    assert.ok(!originMatchesDomain("https://evil.co.uk", "example.co.uk"));
    assert.ok(!originMatchesDomain("", "example.com"));
});

test("isScannableHost: real hostnames only, no tool hosts", async () => {
    const { isScannableHost } = await import("../api/_banner-domain.js");
    for (const ok of ["example.com", "shop.example.co.uk", "www.cht.com.tw", "xn--mgbh0fb.xn--kgbechtv", "a-b.dk"]) {
        assert.strictEqual(isScannableHost(ok), true, ok);
    }
    for (const bad of ["$", "", "localhost", "-x.com", "x..com", "exa mple.com", "example.c", "gtm-msr.appspot.com", "site-com.translate.goog", "%2fprivacy.example.com"]) {
        assert.strictEqual(isScannableHost(bad), false, bad);
    }
});

test("reachableHost: falls back to www only when the bare name doesn't resolve", async () => {
    const { reachableHost } = await import("../api/_scan-core.js");
    const dns = (known) => async (h) => { if (!known.includes(h)) throw Object.assign(new Error("nf"), { code: "ENOTFOUND" }); };
    assert.strictEqual(await reachableHost("cht.com.tw", dns(["www.cht.com.tw"])), "www.cht.com.tw");
    assert.strictEqual(await reachableHost("example.com", dns(["example.com", "www.example.com"])), "example.com");
    assert.strictEqual(await reachableHost("gone.example", dns([])), null);
    // a DNS hiccup (not "not found") still lets the scan try the name as given
    const flaky = async () => { throw Object.assign(new Error("t"), { code: "ETIMEOUT" }); };
    assert.strictEqual(await reachableHost("example.com", flaky), "example.com");
});

test("banner-geo: country and region from Vercel's headers, nothing else", async () => {
    const { bannerGeo } = await import("../api/banner-geo.js");
    assert.deepStrictEqual(bannerGeo({ "x-vercel-ip-country": "US", "x-vercel-ip-country-region": "CA" }), { country: "US", region_code: "CA", region: "California" });
    assert.deepStrictEqual(bannerGeo({ "x-vercel-ip-country": "dk", "x-vercel-ip-country-region": "84" }), { country: "DK", region_code: "84", region: "Hovedstaden" });
    assert.deepStrictEqual(bannerGeo({ "x-vercel-ip-country": "DK", "x-vercel-ip-country-region": "99" }), { country: "DK", region_code: "99", region: null }, "unknown code: no name");
    assert.equal(bannerGeo({ "x-vercel-ip-country-region": "CA" }).region, null, "no name without a country");
    assert.deepStrictEqual(bannerGeo({}), { country: null, region_code: null, region: null });
    assert.deepStrictEqual(bannerGeo({ "x-vercel-ip-country": "<script>", "x-vercel-ip-country-region": "x".repeat(20) }), { country: null, region_code: null, region: null });
});

test("legal-basis sync: only a real answer counts as done, and the PHP error is passed on", async () => {
    const { syncResult } = await import("../api/legal-basis.js");
    assert.deepStrictEqual(syncResult(200, '{"updated":["a.com"],"skipped":["b.com"]}'), { ok: true, updated: ["a.com"], skipped: ["b.com"] });
    const fatal = "<br />\n<b>Warning</b>:  require(../functions/Authentication.php): Failed to open stream: No such file or directory in <b>/www/apis/analytics/settings/_banner-config.php</b> on line <b>15</b><br />\n<b>Fatal error</b>:  Uncaught Error: Failed opening required '../functions/Authentication.php' (include_path='.:/usr/share/php') in /www/x.php:15";
    const f = syncResult(200, fatal);
    assert.equal(f.ok, false);
    assert.equal(f.status, 200);
    assert.equal(f.error, "Fatal error: Uncaught Error: Failed opening required '../functions/Authentication.php'");
    assert.ok(f.detail.startsWith("Warning: require(../functions/Authentication.php)"), "markup stripped");
    const token = '<br /><b>Warning</b>: Undefined array key 1 in <b>/www/apis/functions/Authentication.php</b> on line <b>30</b><br />"Err_Token_Not_Found"';
    assert.equal(syncResult(200, token).error, "Err_Token_Not_Found");
    assert.equal(syncResult(403, '{"error":"Forbidden"}').error, "Forbidden");
    assert.equal(syncResult(502, "").error, "The banner server answered 502 without saying what happened");
    assert.equal(syncResult(200, "{}").ok, false, "a 200 without the updated list isn't a success");
});

test("legal basis for a client: the owner comes from domain-owner.php, never from a guess", async () => {
    const { ownerResult } = await import("../api/legal-basis.js");
    assert.deepStrictEqual(ownerResult(200, '{"domain":"asasoftware.aero","organisationId":7}'), { organisationId: 7 });
    assert.equal(ownerResult(404, '{"error":"asasoftware.aero isn\'t registered to any organisation"}').status, 404);
    assert.equal(ownerResult(403, "{}").status, 403);
    const warning = ownerResult(200, '<b>Warning</b>: x "Err_Token_Not_Found"');
    assert.equal(warning.status, 502, "a 200 without an organisation id isn't an answer");
    assert.match(warning.error, /Err_Token_Not_Found/);
    assert.equal(ownerResult(200, '{"organisationId":0}').status, 502);
    assert.match(ownerResult(503, '{"error":"The domain database couldn\'t be reached","reason":"no-db-config"}').error, /database couldn't be reached \(db-config\.php is missing next to domain-owner\.php\)/);
});

test("legal basis for a client: only Intastellar Solutions may ask", async () => {
    const { clientAccessError } = await import("../api/legal-basis.js");
    assert.equal(clientAccessError({ organisationId: 1, email: "a@b.dk" }), null);
    assert.equal(clientAccessError({ organisationId: 5, email: "a@b.dk" }).status, 403);
});
