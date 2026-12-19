// Search Console × analytics join (api/_search-keywords.js): page matching,
// splitting a page's conversions over its queries, hidden queries, other
// domains, and Search Console paging.
import assert from "node:assert/strict";
import { test } from "./_harness.mjs";
import { pageKey, gscPageKey, propertyCoversHost, joinSearchKeywords, fetchGscRows } from "../api/_search-keywords.js";

test("search keywords: Search Console URLs and tracked page views meet on one key", () => {
    assert.equal(gscPageKey("https://www.example.com/pricing/"), "example.com|/pricing");
    assert.equal(pageKey("example.com", "/pricing"), "example.com|/pricing");
    assert.equal(gscPageKey("https://example.com/"), "example.com|/");
    assert.equal(gscPageKey("https://example.com/a?x=1#top"), "example.com|/a");
    assert.equal(pageKey("WWW.Example.com", "/f%C3%A6rge/"), "example.com|/færge");
    assert.equal(gscPageKey("not a url"), null);
});

test("search keywords: which hosts a Search Console property covers", () => {
    assert.ok(propertyCoversHost("sc-domain:example.com", "www.example.com"));
    assert.ok(propertyCoversHost("sc-domain:example.com", "shop.example.com"));
    assert.ok(!propertyCoversHost("sc-domain:example.com", "example.de"));
    assert.ok(!propertyCoversHost("sc-domain:example.com", "notexample.com"));
    assert.ok(propertyCoversHost("https://www.example.com/", "example.com"));
    assert.ok(!propertyCoversHost("https://www.example.com/", "shop.example.com"));
});

test("search keywords: a page's conversions are split by each query's share of its clicks", () => {
    const out = joinSearchKeywords({
        property: "sc-domain:example.com",
        gscPages: [{ page: "https://www.example.com/pricing", clicks: 100, impressions: 2000, position: 6 }],
        gscQueryPages: [
            { query: "cmp pricing", page: "https://www.example.com/pricing", clicks: 60, impressions: 1000, position: 5 },
            { query: "cookie banner cost", page: "https://www.example.com/pricing", clicks: 20, impressions: 500, position: 8 },
        ],
        landing: [{
            host: "www.example.com", path: "/pricing", googleEntries: 110, searchEntries: 120,
            sessions: 55, googleSessions: 50, convertedSessions: 9, conversions: 10, googleConversions: 10,
            revenueCents: 20000, googleRevenueCents: 20000,
        }],
    });
    const byQuery = Object.fromEntries(out.keywords.map((k) => [k.query, k]));
    assert.equal(byQuery["cmp pricing"].estConversions, 6);
    assert.equal(byQuery["cmp pricing"].estSessions, 30);
    assert.equal(byQuery["cmp pricing"].estRevenueCents, 12000);
    assert.equal(byQuery["cmp pricing"].estRate, 20);
    assert.equal(byQuery["cookie banner cost"].estConversions, 2);
    // The 20 clicks Google reports no query for
    assert.equal(out.totals.hidden.conversions, 2);
    assert.equal(out.totals.keywordCoverage, 0.8);
    // Opportunity: converts, ranks 4–20
    assert.deepEqual(out.opportunities.map((k) => k.query).sort(), ["cmp pricing", "cookie banner cost"]);
    // The page row links both sides
    const page = out.pages[0];
    assert.equal(page.clicks, 100);
    assert.equal(page.googleEntries, 110);
    assert.equal(page.rate, (9 / 55) * 100);
    assert.deepEqual(page.topQueries, ["cmp pricing", "cookie banner cost"]);
});

test("search keywords: one query on several pages adds up, position weighted by impressions", () => {
    const out = joinSearchKeywords({
        gscPages: [
            { page: "https://example.com/a", clicks: 10, impressions: 100, position: 2 },
            { page: "https://example.com/b", clicks: 10, impressions: 900, position: 12 },
        ],
        gscQueryPages: [
            { query: "q", page: "https://example.com/a", clicks: 10, impressions: 100, position: 2 },
            { query: "q", page: "https://example.com/b", clicks: 10, impressions: 900, position: 12 },
        ],
        landing: [
            { host: "example.com", path: "/a", googleSessions: 10, sessions: 10, googleConversions: 1, conversions: 1 },
            { host: "example.com", path: "/b", googleSessions: 10, sessions: 10, googleConversions: 3, conversions: 3 },
        ],
    });
    assert.equal(out.keywords.length, 1);
    assert.equal(out.keywords[0].clicks, 20);
    assert.equal(out.keywords[0].estConversions, 4);
    assert.equal(out.keywords[0].position, 11);
    assert.deepEqual(out.keywords[0].pages.map((p) => p.path).sort(), ["/a", "/b"]);
});

test("search keywords: visits Search Console can't explain are kept apart, not given to a keyword", () => {
    const out = joinSearchKeywords({
        property: "sc-domain:example.com",
        gscPages: [],
        gscQueryPages: [],
        landing: [
            // Same property, no Search Console clicks (Maps / Business Profile)
            { host: "example.com", path: "/", googleEntries: 40, googleSessions: 20, sessions: 20, googleConversions: 2, conversions: 2 },
            // A language domain in another property
            { host: "www.example.de", path: "/", googleEntries: 30, googleSessions: 15, sessions: 15, googleConversions: 1, conversions: 1 },
        ],
    });
    assert.equal(out.keywords.length, 0);
    assert.equal(out.totals.unmatched.conversions, 2);
    assert.deepEqual(out.totals.otherDomains.hosts, ["example.de"]);
    assert.equal(out.totals.otherDomains.conversions, 1);
    assert.equal(out.totals.otherDomains.googleEntries, 30);
    assert.equal(out.pages.find((p) => p.host === "example.de").inProperty, false);
});

test("search keywords: query clicks above the page total never split more than 100%", () => {
    const out = joinSearchKeywords({
        gscPages: [{ page: "https://example.com/x", clicks: 5, impressions: 50, position: 3 }],
        gscQueryPages: [{ query: "q", page: "https://example.com/x", clicks: 8, impressions: 50, position: 3 }],
        landing: [{ host: "example.com", path: "/x", googleSessions: 4, sessions: 4, googleConversions: 2, conversions: 2 }],
    });
    assert.equal(out.keywords[0].estConversions, 2);
    assert.equal(out.totals.hidden.conversions, 0);
});

test("search keywords: Search Console rows are paged and named by dimension", async () => {
    const calls = [];
    const page = { rows: [
        { keys: ["q0", "https://e.com/"], clicks: 1, impressions: 2, position: 3 },
        { keys: ["q1", "https://e.com/"], clicks: 1, impressions: 2, position: 3 },
        { keys: ["q2", "https://e.com/b"], clicks: 4, impressions: 5, position: 6 },
    ] };
    const fetchImpl = async (_url, init) => {
        calls.push(JSON.parse(init.body));
        return { ok: true, json: async () => page };
    };
    const rows = await fetchGscRows("tok", "sc-domain:e.com", "2026-01-01", "2026-01-31", ["query", "page"], 4, fetchImpl);
    assert.equal(rows.length, 3);
    assert.deepEqual(rows[2], { clicks: 4, impressions: 5, position: 6, query: "q2", page: "https://e.com/b" });
    assert.deepEqual(calls.map((c) => [c.startRow, c.rowLimit]), [[0, 4]]);
    // A full page asks for the next one, from where it ended
    const starts = [];
    await fetchGscRows("tok", "p", "a", "b", ["query"], 50000, async (_u, init) => {
        starts.push(JSON.parse(init.body).startRow);
        return { ok: true, json: async () => ({ rows: starts.length === 1 ? new Array(25000).fill({ keys: ["x"] }) : [] }) };
    });
    assert.deepEqual(starts, [0, 25000]);
    await assert.rejects(fetchGscRows("tok", "p", "a", "b", ["query"], 4, async () => ({ ok: false, status: 403 })), /Search Console 403/);
});
