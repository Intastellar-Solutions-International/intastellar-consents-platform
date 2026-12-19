// Google Analytics 4 × first-party analytics (api/_ga4-compare.js): report
// parsing, channel mapping, the "why GA4 sees less" breakdown and the joins.
import assert from "node:assert/strict";
import { test } from "./_harness.mjs";
import { dailyClicksVsVisits } from "../api/analytics-search-keywords.js";
import {
    parseGa4, ga4Day, mapGaChannel, reconcileGa4, blockedShareOf,
    compareChannels, compareDimension, comparePages, pagePathKey, compareDaily,
} from "../api/_ga4-compare.js";

test("ga4 compare: parses a runReport response by header name", () => {
    const rows = parseGa4({
        dimensionHeaders: [{ name: "date" }],
        metricHeaders: [{ name: "sessions" }, { name: "keyEvents" }],
        rows: [{ dimensionValues: [{ value: "20261201" }], metricValues: [{ value: "12" }, { value: "1.5" }] }],
    });
    assert.deepEqual(rows, [{ date: "20261201", sessions: 12, keyEvents: 1.5 }]);
    assert.deepEqual(parseGa4({}), []);
    assert.equal(ga4Day("20261201"), "2026-12-01");
});

test("ga4 compare: GA4 channel groups land in our five channels", () => {
    assert.equal(mapGaChannel("Organic Search"), "organic");
    assert.equal(mapGaChannel("Paid Search"), "paid");
    assert.equal(mapGaChannel("Email"), "paid");
    assert.equal(mapGaChannel("Paid Social"), "paid_social");
    assert.equal(mapGaChannel("Organic Social"), "referral");
    assert.equal(mapGaChannel("Unassigned"), "direct");
    assert.equal(mapGaChannel("Something new"), "direct");
});

test("ga4 compare: the difference splits into declined, ad blockers and the rest", () => {
    const r = reconcileGa4({ ours: 5480, observed: 2410, gaSessions: 3120, blockedShare: 0.1 });
    assert.equal(r.declined, 3070);
    assert.equal(r.blockers, 241);
    assert.equal(r.ga + r.declined + r.blockers + r.other - r.gaAbove, r.ours);
    assert.ok(Math.abs(r.visibleShare - 3120 / 5480) < 1e-9);
    // GA4 counting more than the rest explains: reported, never negative
    const above = reconcileGa4({ ours: 1000, observed: 900, gaSessions: 990, blockedShare: null });
    assert.equal(above.blockers, null);
    assert.equal(above.other, 0);
    assert.equal(above.gaAbove, 90);
    assert.equal(blockedShareOf({ checked: 10, blocked: 5 }), null);
    assert.equal(blockedShareOf({ checked: 40, blocked: 10 }), 0.25);
});

test("ga4 compare: channels sum GA4's groups into ours", () => {
    const rows = compareChannels(
        [
            { sessionDefaultChannelGroup: "Paid Search", sessions: 100, keyEvents: 4, engagementRate: 0.6, purchaseRevenue: 50 },
            { sessionDefaultChannelGroup: "Email", sessions: 100, keyEvents: 1, engagementRate: 0.4, purchaseRevenue: 0 },
            { sessionDefaultChannelGroup: "Direct", sessions: 50, keyEvents: 0, engagementRate: 0.5, purchaseRevenue: 0 },
        ],
        { paid: { observed: 150, modelled: 300 }, direct: { observed: 40, modelled: 100 } },
        { paid: 7 },
    );
    const paid = rows.find((r) => r.channel === "paid");
    assert.equal(paid.gaSessions, 200);
    assert.equal(paid.gaKeyEvents, 5);
    assert.ok(Math.abs(paid.gaEngagementRate - 0.5) < 1e-9);
    assert.equal(paid.sessions, 300);
    assert.equal(paid.conversions, 7);
    assert.ok(Math.abs(paid.gaShare - 2 / 3) < 1e-9);
    assert.equal(rows[0].channel, "paid");
    assert.ok(!rows.some((r) => r.channel === "organic"));
});

test("ga4 compare: countries scale consenting sessions by their own consent rate", () => {
    const rows = compareDimension(
        [{ countryId: "DE", sessions: 40 }, { countryId: "(not set)", sessions: 9 }],
        "countryId",
        [{ key: "de", views: 200, fullViews: 50, sessions: 25 }, { key: "DK", views: 5, fullViews: 5, sessions: 3 }],
        { siteRate: 0.5 },
    );
    const de = rows.find((r) => r.key === "DE");
    assert.equal(de.sessions, 100);
    assert.equal(de.gaShare, 0.4);
    assert.equal(de.consentRate, 0.25);
    // Too few views for its own rate: the site's
    assert.equal(rows.find((r) => r.key === "DK").sessions, 6);
    assert.ok(!rows.some((r) => r.key === "(not set)"));
});

test("ga4 compare: pages meet on the path without trailing slash or query", () => {
    assert.equal(pagePathKey("/pricing/?a=1"), "/pricing");
    assert.equal(pagePathKey("/"), "/");
    const rows = comparePages([{ pagePath: "/pricing/", screenPageViews: 30 }], [{ path: "/pricing", views: 60 }]);
    assert.deepEqual(rows, [{ path: "/pricing", gaViews: 30, views: 60, gaShare: 0.5 }]);
});

test("ga4 compare: daily series covers every day of the range", () => {
    const d = compareDaily([{ date: "20261202", sessions: 5 }], { "2026-12-01": 9 }, "2026-12-01", "2026-12-03");
    assert.deepEqual(d, [
        { date: "2026-12-01", ga: 0, ours: 9 },
        { date: "2026-12-02", ga: 5, ours: 0 },
        { date: "2026-12-03", ga: 0, ours: 0 },
    ]);
    const k = dailyClicksVsVisits([{ date: "2026-12-02", clicks: 3, impressions: 40 }], { "2026-12-01": 2 }, "2026-12-01", "2026-12-02");
    assert.deepEqual(k, [
        { date: "2026-12-01", clicks: 0, impressions: 0, visits: 2 },
        { date: "2026-12-02", clicks: 3, impressions: 40, visits: 0 },
    ]);
});
