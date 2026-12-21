// Ad platforms vs. first-party analytics (api/_ad-compare.js, api/analytics-ad-compare.js).
import assert from "node:assert/strict";
import { test } from "./_harness.mjs";
import { verdict, splitClaim, inWindow, matchCampaign, weeklyRatios, compareAds, landingsVsClicks, syncHealth } from "../api/_ad-compare.js";
import { metaConversions } from "../api/_ad-platform-fetch.js";
import { adCompareReport, declinedSamePage } from "../api/analytics-ad-compare.js";

test("ad compare: verdicts need enough of your conversions", () => {
    assert.equal(verdict(33, 29).verdict, "holds");
    assert.equal(verdict(24, 13).verdict, "over");
    assert.equal(verdict(41, 9).verdict, "strong");
    assert.equal(verdict(7, 4).verdict, "few");
    assert.equal(verdict(9, 10).verdict, "holds");
    assert.equal(verdict(5, 0).ratio, null);
});

test("ad compare: a claim splits into matched, declined, untracked and view-through", () => {
    // Half accept ad cookies: as many declined conversions as matched ones
    assert.deepEqual(splitClaim({ conversions: 48, viewThrough: 21, matched: 20, acceptShare: 0.5 }), { claimed: 69, matched: 20, declined: 20, declinedMeasured: 0, untracked: 8, viewThrough: 21 });
    // Without the ad-cookie rate the gap isn't split
    assert.deepEqual(splitClaim({ conversions: 48, viewThrough: 21, matched: 25 }), { claimed: 69, matched: 25, declined: null, declinedMeasured: 0, untracked: 23, viewThrough: 21 });
    // Nothing of ours matched: none of the gap is put down to declined cookies
    assert.deepEqual(splitClaim({ conversions: 77, viewThrough: 0, matched: 0, acceptShare: 0.6 }), { claimed: 77, matched: 0, declined: 0, declinedMeasured: 0, untracked: 77, viewThrough: 0 });
    // Declined never exceeds the gap; more sent back than credited is capped
    assert.equal(splitClaim({ conversions: 12, matched: 10, acceptShare: 0.2 }).declined, 2);
    assert.deepEqual(splitClaim({ conversions: 9, viewThrough: 0, matched: 10, acceptShare: 0.7 }), { claimed: 9, matched: 9, declined: 0, declinedMeasured: 0, untracked: 0, viewThrough: 0 });
});

test("ad compare: attribution windows", () => {
    const day = 86400;
    assert.ok(inWindow({ deltaSec: 600, sameVisit: true }, "visit"));
    assert.ok(!inWindow({ deltaSec: 2 * day, sameVisit: false }, "visit"));
    assert.ok(inWindow({ deltaSec: 2 * day, sameVisit: false }, "7d"));
    assert.ok(!inWindow({ deltaSec: 9 * day }, "7d"));
    assert.ok(inWindow({ deltaSec: 9 * day }, "28d"));
    assert.ok(!inWindow({ deltaSec: -5 }, "28d"));
});

test("ad compare: campaign by click, then by tag id or name", () => {
    const camps = [{ id: "111", name: "Ferries · Search" }, { id: "222", name: "Winter sale" }];
    assert.equal(matchCampaign(camps, { gclidCampaign: "111", utmCampaign: "222" }), "111");
    assert.equal(matchCampaign(camps, { utmCampaign: "222" }), "222");
    assert.equal(matchCampaign(camps, { utmCampaign: " winter SALE " }), "222");
    assert.equal(matchCampaign(camps, { utmCampaign: "nope", utmContent: "111" }), "111");
    assert.equal(matchCampaign(camps, { utmCampaign: "nope", gclidCampaign: "999" }), null);
});

test("ad compare: Meta counts pixel conversions once, by window", () => {
    const row = {
        actions: [
            { action_type: "offsite_conversion.fb_pixel_purchase", value: "12", "7d_click": "10", "1d_view": "2" },
            { action_type: "purchase", value: "12", "7d_click": "10", "1d_view": "2" },
            { action_type: "omni_purchase", value: "12", "7d_click": "10", "1d_view": "2" },
            { action_type: "offsite_conversion.custom.555", "7d_click": "3" },
            { action_type: "link_click", "7d_click": "400" },
        ],
        action_values: [{ action_type: "offsite_conversion.fb_pixel_purchase", "7d_click": "500.5", "1d_view": "100" }],
    };
    assert.deepEqual(metaConversions(row), { conversions: 13, viewThrough: 2, conversionValue: 600.5 });
    assert.deepEqual(metaConversions({}), { conversions: 0, viewThrough: 0, conversionValue: 0 });
});

test("ad compare: weekly ratios by click week", () => {
    const weeks = weeklyRatios(
        { meta_ads: { "2026-12-01": { conversions: 8, viewThrough: 4 }, "2026-12-09": { conversions: 6, viewThrough: 0 } } },
        { meta_ads: { "2026-12-02": 4, "2026-12-10": 3 } },
        "2026-12-01", "2026-12-14",
    );
    assert.equal(weeks.length, 2);
    assert.deepEqual(weeks[0].platforms.meta_ads, { claimed: 12, ours: 4, ratio: 3 });
    assert.deepEqual(weeks[1].platforms.meta_ads, { claimed: 6, ours: 3, ratio: 2 });
    assert.equal(weeks[1].start, "2026-12-08");
});

const fixture = () => {
    const day = 86400;
    const conv = (o) => ({ consentAdv: true, pushStatus: "sent", sameVisit: false, deltaSec: day, ...o });
    return {
        platformRows: [
            { platform: "google_ads", supported: true, campaigns: [
                { id: "g1", name: "Search", spend: 1000, conversions: 10, viewThrough: 0 },
                { id: "g2", name: "PMax", spend: 500, conversions: 4, viewThrough: 2 },
            ] },
            { platform: "meta_ads", supported: true, campaigns: [{ id: "m1", name: "Winter", spend: 900, conversions: 20, viewThrough: 10 }] },
            { platform: "linkedin_ads", supported: false, campaigns: [] },
        ],
        conversions: [
            ...Array.from({ length: 7 }, () => conv({ platform: "google_ads", campaignId: "g1", sameVisit: true, deltaSec: 60 })),
            conv({ platform: "google_ads", campaignId: "g1", deltaSec: 10 * day }),
            conv({ platform: "google_ads", campaignId: "g2", pushStatus: "failed", pushError: "bad" }),
            ...Array.from({ length: 6 }, () => conv({ platform: "meta_ads", campaignId: "m1" })),
            conv({ platform: "meta_ads", campaignId: null, consentAdv: false, pushStatus: null }),
        ],
        consent: { meta_ads: { landings: 200, accepted: 96 }, google_ads: { landings: 100, accepted: 71 } },
    };
};

test("ad compare: totals, platforms, campaigns and sent back follow the window", () => {
    const r = compareAds({ ...fixture(), window: "7d" });
    assert.equal(r.totals.claimed, 46);
    assert.equal(r.totals.ours, 15);
    assert.deepEqual(r.totals.byWindow, { visit: 7, "7d": 15, "28d": 16 });
    const meta = r.platforms.find((p) => p.platform === "meta_ads");
    assert.equal(meta.ours, 7);
    assert.equal(meta.matched, 6);
    assert.equal(meta.declined, 6.5);
    assert.equal(meta.untracked, 7.5);
    assert.equal(meta.unmatchedCampaign, 1);
    assert.equal(meta.verdict, "strong");
    assert.equal(meta.adConsent.share, 0.48);
    assert.equal(r.totals.adConsent.share, (96 + 71) / 300);
    assert.equal(r.platforms.find((p) => p.platform === "linkedin_ads").supported, false);
    assert.equal(r.totals.splitKnown, true);
    const g1 = r.campaigns.find((c) => c.id === "g1");
    assert.equal(g1.ours, 7);
    assert.equal(g1.verdict, "holds");
    assert.equal(r.campaigns.find((c) => c.id === "g2").verdict, "few");
    assert.equal(r.sentBack.sent, 13);
    assert.equal(r.sentBack.failed, 1);
    assert.equal(r.sentBack.noAdConsent, 1);
    assert.deepEqual(r.sentBack.failedReasons, [{ platform: "google_ads", error: "bad", n: 1 }]);
    const r28 = compareAds({ ...fixture(), window: "28d" });
    assert.equal(r28.campaigns.find((c) => c.id === "g1").ours, 8);
    assert.equal(compareAds({ ...fixture(), window: "visit" }).totals.ours, 7);
});

test("ad compare: endpoint joins platforms, clicks and pushes", async () => {
    const calls = [];
    const db = {
        async query(sql, params) {
            calls.push(sql);
            if (/FROM ad_platform_connections/.test(sql)) {
                return { rows: [
                    { platform: "google_ads", account_id: "1", access_token: "t" },
                    { platform: "meta_ads", account_id: "2", access_token: "t" },
                ] };
            }
            if (/FROM analytics_sites/.test(sql)) return { rows: [{ id: "s1" }] };
            if (/FROM analytics_custom_events/.test(sql)) {
                return { rows: [
                    { id: 1, received_at: "2026-12-03T10:05:00Z", session_id: "a", consent_adv: true, gclid: "G1" },
                    { id: 2, received_at: "2026-12-05T09:00:00Z", session_id: "b", consent_adv: true, fbclid: "F1", utm_campaign: "Winter" },
                    // Clicked before the range: not counted
                    { id: 3, received_at: "2026-12-02T09:00:00Z", session_id: "c", consent_adv: true, gclid: "G0" },
                ] };
            }
            if (/AS id, MIN\(received_at\)/.test(sql)) {
                if (/gclid/.test(sql)) {
                    return { rows: [
                        { id: "G1", at: "2026-12-03T10:00:00Z", session_id: "a" },
                        { id: "G0", at: "2026-11-20T10:00:00Z", session_id: "c" },
                    ].filter((r) => params[3].includes(r.id)) };
                }
                if (/fbclid/.test(sql)) return { rows: [{ id: "F1", at: "2026-12-01T09:00:00Z", session_id: "z", utm_campaign: "Winter" }] };
                return { rows: [] };
            }
            if (/FROM analytics_conversion_pushes/.test(sql)) return { rows: [{ custom_event_id: 1, platform: "google_ads", status: "sent", delay_sec: 240 }] };
            if (/ad_platform IS NOT NULL/.test(sql)) return { rows: [{ ad_platform: "meta_ads", landings: 50, accepted: 24, since: "2026-12-01T00:00:00Z" }] };
            if (/UPDATE|refresh/i.test(sql)) return { rows: [] };
            throw new Error(`unexpected query: ${sql.slice(0, 80)}`);
        },
    };
    const out = await adCompareReport(db, { organisationId: 7 }, { domain: "acme.test", from: "2026-12-01", to: "2026-12-14", window: "7d" }, {
        fetchers: {
            google_ads: async () => [{ id: "c9", name: "Search", spend: 100, conversions: 3, viewThrough: 0, currency: "EUR" }],
            meta_ads: async () => [{ id: "m1", name: "Winter", spend: 80, conversions: 5, viewThrough: 2, currency: "EUR" }],
        },
        daily: { google_ads: async () => ({ "2026-12-03": { conversions: 3, viewThrough: 0 } }) },
        clickCampaigns: async (_c, days, ids) => { assert.deepEqual(days, ["2026-12-03"]); assert.deepEqual(ids, ["G1"]); return { G1: "c9" }; },
        byAction: async () => [{ id: "77", name: "Suggested Goal", source: "ga4", category: "PURCHASE", primary: true, conversions: 3, value: 3 }],
    });
    assert.equal(out.status, 200);
    assert.equal(out.body.conversionActions.google_ads[0].name, "Suggested Goal");
    assert.equal(out.body.conversionActions.google_ads[0].ours, false, "not the action Intastellar uploads to");
    assert.equal(out.body.totals.ours, 2);
    assert.equal(out.body.currency, "EUR");
    const search = out.body.campaigns.find((c) => c.id === "c9");
    assert.equal(search.ours, 1);
    assert.equal(out.body.campaigns.find((c) => c.id === "m1").ours, 1);
    assert.equal(out.body.sentBack.sent, 1);
    assert.equal(out.body.sentBack.medianDelaySec, 240);
    assert.equal(out.body.totals.byWindow.visit, 1);
    assert.equal(out.body.platforms.find((p) => p.platform === "meta_ads").adConsent.share, 0.48);
    assert.deepEqual(out.body.weekly[0].platforms.google_ads, { claimed: 3, ours: 1, ratio: 3 });
    assert.ok(!out.body.weekly[0].platforms.meta_ads, "no daily series from Meta here: no line");
});

test("ad compare: a platform counting none of what was sent back is flagged", () => {
    const r = compareAds({
        platformRows: [{ platform: "google_ads", supported: true, campaigns: [{ id: "g", name: "S", spend: 1400, conversions: 0, viewThrough: 0 }] }],
        conversions: [1, 2, 3].map(() => ({ platform: "google_ads", campaignId: "g", pushStatus: "sent", consentAdv: true, deltaSec: 60, sameVisit: true })),
    });
    const g = r.platforms[0];
    assert.equal(g.sentButNone, true);
    assert.equal(g.ratio, null);
    assert.equal(r.totals.ratio, null);
    assert.equal(r.campaigns[0].ratio, null);
    // No ad-cookie rate here, but no gap either: the split is complete
    assert.equal(r.totals.splitKnown, true);
});

test("ad compare: the platform filter leaves the others out of every total", async () => {
    const db = {
        async query(sql) {
            if (/FROM ad_platform_connections/.test(sql)) return { rows: [{ platform: "google_ads", account_id: "1", access_token: "t" }, { platform: "meta_ads", account_id: "2", access_token: "t" }] };
            if (/FROM analytics_sites/.test(sql)) return { rows: [{ id: "s1" }] };
            if (/FROM analytics_custom_events/.test(sql)) return { rows: [{ id: 2, received_at: "2026-12-05T09:00:00Z", session_id: "b", consent_adv: true, fbclid: "F1" }] };
            if (/AS id, MIN\(received_at\)/.test(sql)) return { rows: /fbclid/.test(sql) ? [{ id: "F1", at: "2026-12-04T09:00:00Z", session_id: "z" }] : [] };
            return { rows: [] };
        },
    };
    let metaFetched = false;
    const out = await adCompareReport(db, { organisationId: 7 }, { domain: "acme.test", from: "2026-12-01", to: "2026-12-14", platforms: "google_ads,bogus;drop" }, {
        fetchers: {
            google_ads: async () => [{ id: "g", name: "S", spend: 100, conversions: 3, currency: "EUR" }],
            meta_ads: async () => { metaFetched = true; return [{ id: "m", name: "W", spend: 80, conversions: 5, currency: "EUR" }]; },
        },
        byAction: async () => [],
        daily: {}, clickCampaigns: async () => ({}),
    });
    assert.equal(metaFetched, false);
    assert.deepEqual(out.body.platforms.map((p) => p.platform), ["google_ads"]);
    assert.equal(out.body.totals.spend, 100);
    assert.equal(out.body.totals.ours, 0, "the Meta conversion is left out");
    assert.deepEqual(out.body.platformsConnected, ["google_ads", "meta_ads"]);
});

test("ad compare: no ad platform connected", async () => {
    const db = { query: async () => ({ rows: [] }) };
    const out = await adCompareReport(db, { organisationId: 7 }, { domain: "acme.test" });
    assert.deepEqual(out.body, { connected: false });
});

test("ad spend: clicks that arrived, counted from the first recorded landing", () => {
    const daily = [
        { date: "2026-12-01", byPlatform: { meta_ads: { clicks: 100 } } },
        { date: "2026-12-10", byPlatform: { meta_ads: { clicks: 50 }, google_ads: { clicks: 40 } } },
        { date: "2026-12-11", byPlatform: { meta_ads: { clicks: 50 }, google_ads: { clicks: 60 } } },
    ];
    const out = landingsVsClicks([
        { ad_platform: "meta_ads", landings: "76", since: "2026-12-10T08:00:00Z" },
        { ad_platform: "google_ads", landings: 120, since: "2026-12-10T08:00:00Z" },
    ], daily);
    assert.deepEqual(out.meta_ads, { landings: 76, clicks: 100, share: 0.76, since: "2026-12-10" });
    assert.equal(out.google_ads.share, 1, "reloads can exceed clicks: capped");
    assert.deepEqual(landingsVsClicks([], daily), {});
});

test("ad spend: sync health flags accounts whose data stops early", () => {
    const rows = [
        { platform: "google_ads", last_sync_at: "2026-12-20T02:00:00Z", last_sync_status: "ok", last_day: "2026-12-19" },
        { platform: "meta_ads", last_sync_at: "2026-12-19T11:15:00Z", last_sync_status: "error", last_sync_error: "Token expired", last_day: "2026-12-15" },
        { platform: "microsoft_ads", last_sync_at: null, last_day: null },
    ];
    const h = syncHealth(rows, "2026-12-19", "2026-12-20");
    assert.equal(h[0].stale, false);
    assert.equal(h[1].stale, true);
    assert.equal(h[1].error, "Token expired");
    assert.equal(h[1].authFailed, true);
    assert.equal(h[1].lastDay, "2026-12-15");
    assert.equal(h[2].stale, true);
    // A past period ending on its last synced day is fine
    assert.equal(syncHealth([{ platform: "g", last_day: "2026-11-30" }], "2026-11-30", "2026-12-20")[0].stale, false);
});

test("ad compare: declined conversions measured on the arrival page", async () => {
    // Measured ones are a floor under the estimate…
    assert.deepEqual(splitClaim({ conversions: 48, viewThrough: 0, matched: 20, acceptShare: 0.5, measuredDeclined: 6 }),
        { claimed: 48, matched: 20, declined: 20, declinedMeasured: 6, untracked: 8, viewThrough: 0 });
    // …lift it when the estimate is lower…
    assert.equal(splitClaim({ conversions: 48, matched: 20, acceptShare: 0.8, measuredDeclined: 9 }).declined, 9);
    // …stand alone without an ad-cookie rate, and never exceed the unmatched gap
    const alone = splitClaim({ conversions: 10, matched: 4, measuredDeclined: 9 });
    assert.equal(alone.declined, 6); assert.equal(alone.declinedMeasured, 6); assert.equal(alone.untracked, 0);

    let sql = "";
    const db = { async query(q, args) { sql = q; return { rows: [{ ad_platform: "google_ads", n: "4" }] }; } };
    assert.deepEqual(await declinedSamePage(db, "s1", "2026-12-01", "2026-12-15"), { google_ads: 4 });
    assert.match(sql, /consent_adv IS NOT TRUE/);
    assert.match(sql, /ad_platform IS NOT NULL/);
    assert.doesNotMatch(sql, /session_id|gclid|fbclid|msclkid/, "no identifier is used");
    const old = { async query() { throw new Error('column ace.ad_platform does not exist'); } };
    assert.deepEqual(await declinedSamePage(old, "s1", "2026-12-01", "2026-12-15"), {});
});

test("ad compare: measured declined conversions reach the platform split", () => {
    const out = compareAds({
        platformRows: [{ platform: "google_ads", supported: true, campaigns: [{ id: "g", spend: 100, conversions: 30 }] }],
        conversions: [],
        consent: { google_ads: { landings: 0, accepted: 0, declinedConversions: 5 } },
    });
    assert.equal(out.platforms[0].declined, 5);
    assert.equal(out.platforms[0].declinedMeasured, 5);
    assert.equal(out.totals.declinedMeasured, 5);
    assert.equal(out.totals.splitKnown, false, "the rest is still unknown without an ad-cookie rate");
});

test("live view: ad campaigns right now, per platform and campaign", async () => {
    const { liveCampaigns } = await import("../api/analytics-live.js");
    const out = liveCampaigns(
        [
            { platform: "google_ads", campaign: "Winter sale", visits: "5" },
            { platform: "google_ads", campaign: null, visits: "3" },      // no statistics consent: no campaign
            { platform: "meta_ads", campaign: "Retargeting", visits: "2" },
        ],
        [
            { platform: "google_ads", campaign: "Winter sale", conversions: "1" },
            { platform: "google_ads", campaign: null, conversions: "1" }, // declined, counted by platform only
        ],
    );
    assert.deepEqual(out.platforms[0], { platform: "google_ads", visits: 8, untagged: 3, conversions: 2 });
    assert.deepEqual(out.campaigns.map((c) => [c.campaign, c.visits, c.conversions]), [["Winter sale", 5, 1], ["Retargeting", 2, 0]]);
    assert.deepEqual(liveCampaigns([], []), { platforms: [], campaigns: [] });
});

test("campaign names: cached first, the platform asked once an hour for unknown IDs", async () => {
    const { campaignNames, isCampaignId } = await import("../api/_campaign-names.js");
    assert.equal(isCampaignId("120252562368290338"), true);
    assert.equal(isCampaignId("Winter sale"), false);

    const now = Date.now();
    let lookedUpAt = null, fetched = 0;
    const saved = [];
    const db = {
        async query(sql, args) {
            if (/CREATE TABLE/.test(sql)) return { rows: [] };
            if (/FROM ad_campaign_names/.test(sql)) {
                const rows = [{ platform: "google_ads", campaign_id: "111111", name: "Brand", updated_at: new Date(now) }];
                if (lookedUpAt) rows.push({ platform: "meta_ads", campaign_id: "*", name: null, updated_at: new Date(lookedUpAt) });
                return { rows };
            }
            if (/FROM ad_platform_connections/.test(sql)) return { rows: args[2].map((p) => ({ platform: p, account_id: "a", access_token: "t", expires_at: new Date(now + 3600e3) })) };
            if (/INSERT INTO ad_campaign_names/.test(sql)) { saved.push(...args[3]); if (args[3].includes("*")) lookedUpAt = now; return { rows: [] }; }
            return { rows: [] };
        },
    };
    const fetchers = { meta_ads: async () => { fetched++; return [{ id: "120252562368290338", name: "Winter sale" }, { id: "999", name: "Other" }]; } };
    const items = [{ platform: "google_ads", campaign: "111111" }, { platform: "meta_ads", campaign: "120252562368290338" }, { platform: "meta_ads", campaign: "Named already" }];

    const first = await campaignNames(db, 7, "acme.test", items, { fetchers, now });
    assert.equal(first.get("google_ads|111111"), "Brand", "from the cache, no call");
    assert.equal(first.get("meta_ads|120252562368290338"), "Winter sale", "asked Meta for the unknown ID");
    assert.ok(saved.includes("120252562368290338") && saved.includes("*"));
    assert.equal(fetched, 1);

    // Still unnamed in the cache (the mock doesn't keep it): not asked again within the hour…
    await campaignNames(db, 7, "acme.test", [{ platform: "meta_ads", campaign: "555555" }], { fetchers, now: now + 60e3 });
    assert.equal(fetched, 1);
    // …but after it
    await campaignNames(db, 7, "acme.test", [{ platform: "meta_ads", campaign: "555555" }], { fetchers, now: now + 2 * 3600e3 });
    assert.equal(fetched, 2);

    // A failing database never breaks the page
    const broken = { async query() { throw new Error("down"); } };
    assert.equal((await campaignNames(broken, 7, "acme.test", items, { fetchers })).size, 0);
});

test("live view: ad visitors are active visitors by the ad their visit started from", async () => {
    const { adVisitRows, entryPlatform } = await import("../api/analytics-live.js");
    assert.equal(entryPlatform({ has_gclid: true }), "google_ads");
    assert.equal(entryPlatform({ has_fbclid: true, entry_utm_medium: "" }), null, "a bare fbclid is a shared post");
    assert.equal(entryPlatform({ has_fbclid: true, entry_utm_medium: "paid" }), "meta_ads");
    assert.deepEqual(adVisitRows(
        [{ pages: 3, has_gclid: true, entry_utm_campaign: "24162287646" }, { pages: 0, has_gclid: true }, { pages: 2 }],
        [{ platform: "meta_ads", visits: "2" }, { platform: "google_ads", visits: "-1" }],
    ), [{ platform: "google_ads", campaign: "24162287646", visits: 1 }, { platform: "meta_ads", campaign: null, visits: 2 }]);
});

test("Meta ads: a placement tag in utm_medium counts as paid, in the tracker and the Live View", async () => {
    const vm = await import("node:vm");
    const { EMBED_SCRIPT } = await import("../api/a.js");
    const { isMetaAd } = await import("../api/analytics-live.js");
    const pick = (name) => {
        const i = EMBED_SCRIPT.indexOf("function " + name + "(");
        for (let k = EMBED_SCRIPT.indexOf("{", i), d = 0; k < EMBED_SCRIPT.length; k++) {
            if (EMBED_SCRIPT[k] === "{") d++; else if (EMBED_SCRIPT[k] === "}" && --d === 0) return EMBED_SCRIPT.slice(i, k + 1);
        }
    };
    const ctx = vm.createContext({ document: { referrer: "https://m.facebook.com/" }, location: { search: "" }, URL, URLSearchParams, rootDomain: () => "acme.test" });
    vm.runInContext(pick("fromOwnSite") + pick("adPlat"), ctx);
    const tracker = (q) => vm.runInContext(`adPlat(${JSON.stringify(q)})`, ctx) ?? null;
    const cases = [
        ["?utm_source=fb&utm_medium=paid", "meta_ads"],
        ["?utm_source=fb&utm_medium=facebook_mobile_feed&fbclid=x", "meta_ads"],
        ["?utm_source=ig&utm_medium=instagram_reels", "meta_ads"],
        ["?utm_source=an&utm_medium=an_classic", "meta_ads"],
        ["?fbclid=x", null],                                 // a shared post
        ["?utm_source=facebook&utm_medium=social", null],    // organic
        ["?utm_source=newsletter&utm_medium=facebook_feed", null],
    ];
    for (const [q, want] of [
        ["?li_fat_id=abc", "linkedin_ads"],
        ["?utm_source=linkedin&utm_medium=paid_social", "linkedin_ads"],
        ["?utm_source=linkedin&utm_medium=sponsored", "linkedin_ads"],
        ["?utm_source=linkedin&utm_medium=social", null],   // an organic post
        ["?utm_source=chatgpt.com", null],                  // ChatGPT's cited links are not OpenAI ads
    ]) assert.equal(tracker(q), want, `tracker ${q}`);
    for (const [q, want] of cases) {
        assert.equal(tracker(q), want, `tracker ${q}`);
        const p = new URLSearchParams(q);
        assert.equal(isMetaAd(p.get("utm_source"), p.get("utm_medium"), p.has("fbclid")) ? "meta_ads" : null, want, `live ${q}`);
    }
});

test("ad compare, all domains: inputs merge per platform, ids can't collide", async () => {
    const { mergeDomainParts } = await import("../api/analytics-ad-compare.js");
    const part = (domain, convs, landings, accepted, day) => ({
        domain, siteId: "s-" + domain, conns: [{ platform: "google_ads" }],
        platformRows: [{ platform: "google_ads", supported: true, campaigns: [{ id: "1", name: "Search", spend: 10, conversions: convs, currency: "EUR" }] }],
        dailyRows: [["google_ads", { [day]: { conversions: convs, viewThrough: 0 } }]],
        conversions: [{ platform: "google_ads", campaignId: "1", clickDay: day, deltaSec: 60 }],
        consent: { google_ads: { landings, accepted, since: day + "T00:00:00Z" } },
        actions: [{ id: "a-" + domain, conversions: convs }],
    });
    const m = mergeDomainParts([part("a.dk", 3, 10, 4, "2026-12-02"), part("b.dk", 5, 20, 10, "2026-12-02")]);
    assert.deepEqual(m.domains, ["a.dk", "b.dk"]);
    assert.equal(m.platformRows.length, 1);
    assert.deepEqual(m.platformRows[0].campaigns.map((c) => c.id), ["a.dk:1", "b.dk:1"]);
    assert.deepEqual(m.conversions.map((c) => c.campaignId), ["a.dk:1", "b.dk:1"]);
    assert.deepEqual(m.consent.google_ads, { landings: 30, accepted: 14, since: "2026-12-02T00:00:00Z" });
    assert.equal(m.platformDaily.google_ads["2026-12-02"].conversions, 8);
    assert.deepEqual(m.actions.map((a) => a.id), ["a-b.dk", "a-a.dk"]);
    const one = mergeDomainParts([part("a.dk", 3, 10, 4, "2026-12-02")]);
    assert.equal(one.platformRows[0].campaigns[0].id, "1", "one domain keeps its ids");
});
