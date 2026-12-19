// Several Search Console properties on one connection (api/_gsc-properties.js).
import assert from "node:assert/strict";
import { test } from "./_harness.mjs";
import {
    gscProperties, propertyCoversUrl, propertiesOverlap, propertyForUrl, validateExtras, sumByKeys, sumDaily,
} from "../api/_gsc-properties.js";
import { joinSearchKeywords } from "../api/_search-keywords.js";
import { dailyClicksVsVisits } from "../api/analytics-search-keywords.js";

test("gsc properties: main first, extras after, no duplicates", () => {
    assert.deepEqual(gscProperties({ account_id: "sc-domain:a.com", extra_account_ids: ["sc-domain:b.de", "sc-domain:a.com"] }), ["sc-domain:a.com", "sc-domain:b.de"]);
    assert.deepEqual(gscProperties({ account_id: "sc-domain:a.com", extra_account_ids: null }), ["sc-domain:a.com"]);
});

test("gsc properties: which property covers a URL", () => {
    assert.ok(propertyCoversUrl("sc-domain:a.com", "https://www.a.com/x"));
    assert.ok(!propertyCoversUrl("sc-domain:a.com", "https://notа.com/"));
    assert.ok(!propertyCoversUrl("sc-domain:a.com", "https://a.com.evil.net/"));
    assert.ok(propertyCoversUrl("https://shop.a.com/de/", "https://shop.a.com/de/item"));
    assert.ok(!propertyCoversUrl("https://shop.a.com/de/", "https://shop.a.com/en/item"));
    assert.equal(propertyForUrl(["sc-domain:a.com", "sc-domain:b.de"], "https://b.de/p"), "sc-domain:b.de");
    assert.equal(propertyForUrl(["sc-domain:a.com"], "https://c.org/"), null);
});

test("gsc properties: overlapping properties are refused, unknown ones too", () => {
    assert.ok(propertiesOverlap("sc-domain:a.com", "https://www.a.com/"));
    assert.ok(propertiesOverlap("sc-domain:a.com", "sc-domain:shop.a.com"));
    assert.ok(!propertiesOverlap("sc-domain:a.com", "sc-domain:b.de"));
    const avail = ["sc-domain:a.com", "sc-domain:b.de", "https://www.a.com/", "sc-domain:c.dk"];
    assert.deepEqual(validateExtras("sc-domain:a.com", ["sc-domain:b.de", "sc-domain:c.dk", "sc-domain:a.com"], avail), { ok: ["sc-domain:b.de", "sc-domain:c.dk"] });
    assert.match(validateExtras("sc-domain:a.com", ["https://www.a.com/"], avail).error, /overlaps/);
    assert.match(validateExtras("sc-domain:a.com", ["sc-domain:x.io"], avail).error, /can read/);
});

test("gsc properties: rows from several properties add up per key, position weighted", () => {
    const rows = sumByKeys([
        [{ keys: ["ferry"], clicks: 10, impressions: 100, position: 2 }],
        [{ keys: ["ferry"], clicks: 5, impressions: 300, position: 6 }, { keys: ["fähre"], clicks: 1, impressions: 10, position: 1 }],
    ]);
    const ferry = rows.find((r) => r.keys[0] === "ferry");
    assert.equal(ferry.clicks, 15);
    assert.equal(ferry.impressions, 400);
    assert.equal(ferry.position, 5);
    assert.equal(ferry.ctr, 15 / 400);
    const days = sumDaily([{ "2026-12-01": { clicks: 2, impressions: 10, avgPosition: 4 } }, { "2026-12-01": { clicks: 1, impressions: 30, avgPosition: 8 } }]);
    assert.equal(days["2026-12-01"].clicks, 3);
    assert.equal(days["2026-12-01"].avgPosition, 7);
});

test("gsc properties: keywords join counts a page on an extra property as in the property", () => {
    const out = joinSearchKeywords({
        gscPages: [{ page: "https://b.de/", clicks: 10, impressions: 50, position: 3 }],
        gscQueryPages: [{ query: "fähre", page: "https://b.de/", clicks: 10, impressions: 50, position: 3 }],
        landing: [{ host: "b.de", path: "/", googleEntries: 10, searchEntries: 10, sessions: 4, googleSessions: 4, convertedSessions: 1, conversions: 1, googleConversions: 1, revenueCents: 0, googleRevenueCents: 0 }],
        property: ["sc-domain:a.com", "sc-domain:b.de"],
    });
    assert.equal(out.totals.otherDomains.hosts.length, 0);
    assert.equal(out.pages[0].inProperty, true);
    const d = dailyClicksVsVisits([{ date: "2026-12-01", clicks: 2, impressions: 5 }, { date: "2026-12-01", clicks: 3, impressions: 7 }], {}, "2026-12-01", "2026-12-01");
    assert.deepEqual(d, [{ date: "2026-12-01", clicks: 5, impressions: 12, visits: 0 }]);
});
