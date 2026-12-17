// The Sales page (api/_sales.js, api/analytics-sales.js, src/Pages/Analytics/Sales.js).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "./_harness.mjs";
import {
    pickDisplayCurrency, toDisplay, foldByKey, shapeFunnel, campaignName, CHECKOUT_STEPS,
    cumulativeReach, mergeSamePageSteps, periodWindows, shapeCoverage, leadTime, shapeHealth,
} from "../api/_sales.js";
import { buildCampaignGroups, norm } from "../src/Pages/Analytics/salesCampaigns.js";
import { namedRangeLabel } from "../src/Components/Filter/filterDatePresets.js";
import { salesReport, ordersCte, attributionCte } from "../api/analytics-sales.js";
import { FALLBACK_RATES } from "../api/_fx.js";

test("sales: one display currency — the one most orders came in", () => {
    assert.equal(pickDisplayCurrency([{ currency: "DKK", orders: "9" }, { currency: "EUR", orders: "2" }]), "DKK");
    assert.equal(pickDisplayCurrency([]), "EUR");
    assert.equal(toDisplay(12345, "EUR", "EUR", FALLBACK_RATES), 123.45);
    assert.ok(Math.abs(toDisplay(10000, "EUR", "DKK", FALLBACK_RATES) - 746) < 0.01);
});

test("sales: rows in several currencies fold into one row per key", () => {
    const rows = foldByKey([
        { key: "a", currency: "DKK", orders: "2", cents: "74600" },
        { key: "a", currency: "EUR", orders: "1", cents: "10000" },
        { key: "b", currency: "DKK", orders: "5", cents: "1000" },
    ], (r) => r.key, "DKK", FALLBACK_RATES);
    assert.deepEqual(rows.map((r) => [r.key, r.orders, r.revenue]), [["a", 3, 1492], ["b", 5, 10]]);
});

test("sales: funnel keeps the share from the step before; campaign names tidy up", () => {
    assert.deepEqual(shapeFunnel([{ key: "s", sessions: 200 }, { key: "c", sessions: 50 }, { key: "p", sessions: 5 }]).map((s) => s.keptPct), [null, 25, 10]);
    assert.equal(campaignName("123", null), "Unnamed campaign (ID: 123)");
    assert.equal(campaignName("123", "Summer sale"), "Summer sale");
    assert.equal(campaignName("{campaignid}", null), "Unresolved campaign tag");
    assert.equal(CHECKOUT_STEPS.at(-1), "purchase");
});

test("sales: orders are de-duplicated by transaction id and only count registered purchases", () => {
    const sql = ordersCte("purchase");
    assert.match(sql, /DISTINCT ON \(k\)/);
    assert.match(sql, /NULLIF\(ace\.transaction_id, ''\)/);
    assert.match(sql, /d\.kind = 'purchase'/);
});

test("sales: the funnel never grows, merges steps on one page, and marks only the worst drop", () => {
    // furthest step reached: 2 sessions stopped at step 1, 1 reached step 3
    assert.deepEqual(cumulativeReach(3, [{ reached: 1, sessions: 2 }, { reached: 3, sessions: 1 }]), [3, 1, 1]);
    const merged = mergeSamePageSteps([
        { key: "view_basket", label: "Viewed basket", sessions: 10, page: "/summary" },
        { key: "begin_checkout", label: "Began checkout", sessions: 9, page: "/summary" },
        { key: "checkout", label: "Checkout", sessions: 6, page: "/contact" },
    ]);
    assert.deepEqual(merged.map((s) => [s.label, s.sessions]), [["Viewed basket + Began checkout", 9], ["Checkout", 6]]);
    const f = shapeFunnel([{ key: "s", sessions: 100 }, { key: "a", sessions: 50 }, { key: "p", sessions: 1 }]);
    assert.deepEqual(f.map((s) => [Math.round(s.dropPct ?? -1), s.worst]), [[-1, false], [50, false], [98, true]]);
});

test("sales: each period is compared with the one before and the same dates last year", () => {
    const w = periodWindows("2026-01-01", "2026-12-16");
    assert.equal(w.toExcl, "2026-12-17");
    assert.equal(w.yoyFrom, "2025-01-01");
    assert.equal(w.yoyTo, "2025-12-17");
    assert.equal(w.prevFrom, "2025-01-16");
    assert.equal(w.windowStart, "2025-01-01");
});

test("sales: coverage counts bookings from receipt URLs with an id; shared pages are listed, not counted", () => {
    const c = shapeCoverage([
        { page: "/b/:id/receipt-payment-onpay", paths: 636, views: 736, idPaths: 636 },
        { page: "/b/:id/receipt-no-payment", paths: 69, views: 72, idPaths: 69 },
        { page: "/thank-you", paths: 1, views: 1509, idPaths: 0 },
    ], [{ page: "/b/:id/receipt-no-payment", orders: 11 }], 11);
    assert.equal(c.bookings, 705);
    assert.equal(Math.round(c.pct * 10) / 10, 1.6);
    assert.equal(c.pages.find((p) => p.page === "/thank-you").counted, false);
});

test("sales: lead time buckets and median", () => {
    const l = leadTime([0, 1, 5, 20, 45, 200]);
    assert.deepEqual(l.buckets.map((b) => b.count), [2, 1, 1, 1, 1]);
    assert.equal(l.median, 12.5);
});

test("sales: an order's source falls back to the session that started checkout, then the purchase's own campaign", () => {
    const sql = attributionCte("CASE WHEN true THEN 'direct' END", true);
    assert.match(sql, /ce\.transaction_id = o\.transaction_id/);
    assert.match(sql, /WHEN c_ch IS NOT NULL AND c_ch <> 'direct' THEN 'checkout'[\s\S]*WHEN s_ch[\s\S]*WHEN o_ch <> 'direct' THEN 'order'/);
    assert.doesNotMatch(attributionCte("x", false), /analytics_click_resolutions/);
});

test("sales: campaigns nest under their platform, match tags to ads by id or name, flag clicks without tagged visits", () => {
    assert.equal(norm("Season+2026+-+Ticket+sales"), "season 2026 - ticket sales");
    const ads = { platforms: [
        { platform: "meta_ads", campaigns: [{ id: "120", name: "Season 2026 - Ticket sales", clicks: 7148, spend: 4968 }, { id: "121", name: "Presale", clicks: 10223, spend: 1990 }] },
        { platform: "google_ads", campaigns: [{ id: "241", name: "Search intent", clicks: 239, spend: 1236 }] },
    ] };
    const groups = buildCampaignGroups(
        [{ key: "241", orders: 2, revenue: 600, name: "Search intent", resolvedViaClickId: true }],
        [{ key: "Season+2026+-+Ticket+sales", sessions: 1 }, { key: "Season 2026 - Ticket sales", sessions: 274 }, { key: "241", sessions: 132 }, { key: "Booking2026", sessions: 4011 }],
        ads,
    );
    assert.deepEqual(groups.map((g) => g.platform), ["meta_ads", "google_ads", "other"]);
    const meta = groups[0];
    assert.equal(meta.rows.find((r) => r.name === "Season 2026 - Ticket sales").sessions, 275);
    assert.equal(meta.rows.find((r) => r.name === "Presale").utmMissing, true);
    assert.equal(groups[1].rows[0].orders, 2);
    assert.equal(groups[2].rows[0].clicks, null, "a tag without an ad account has no clicks");
});

test("health check: the ferry's year — OnPay receipts untracked, no line items, checkout steps without an id", () => {
    const checks = shapeHealth({
        registered: true, orders: 11,
        purchases: { raw: 11, noValue: 0, noCurrency: 0, noTxn: 0, withProducts: 0, withDates: 0 },
        lastPurchaseAt: "2026-09-02T05:56:10Z", checkoutSessions: 1175,
        coverage: { pct: 1.6, tracked: 11, bookings: 705, pages: [{ page: "/b/:id/receipt-payment-onpay", counted: true, bookings: 636, tracked: 0 }] },
        checkoutTxn: { total: 10987, withTxn: 0 }, attribution: { orders: 11, sourced: 1 },
        periodFrom: "2026-01-01", periodTo: "2026-12-16",
    });
    const by = Object.fromEntries(checks.map((c) => [c.key, c]));
    assert.equal(by.arriving.status, "warn", "sales earlier, then 104 quiet days while people check out");
    assert.equal(by.arriving.quietDays, 104);
    assert.equal(by.coverage.status, "bad");
    assert.deepEqual(by.coverage.missingPages, [{ page: "/b/:id/receipt-payment-onpay", bookings: 636 }]);
    assert.equal(by.value.status, "ok");
    assert.equal(by.products.status, "warn");
    assert.equal(by.productDates, undefined, "no dates check without line items");
    assert.equal(by.checkoutLink.status, "warn");
    assert.equal(by.sources.status, "warn");
});

test("health check: nothing registered is the only check; no orders while people check out is a problem", () => {
    assert.deepEqual(shapeHealth({ registered: false }).map((c) => [c.key, c.status]), [["registered", "bad"]]);
    const none = shapeHealth({ registered: true, orders: 0, purchases: { raw: 0 }, lastPurchaseAt: "2026-09-02", checkoutSessions: 8, periodFrom: "2026-11-17", periodTo: "2026-12-16" });
    assert.equal(none.find((c) => c.key === "arriving").status, "bad");
    const dupes = shapeHealth({ registered: true, orders: 10, purchases: { raw: 14, withProducts: 14, withDates: 14 }, periodFrom: "2026-01-01" });
    assert.equal(dupes.find((c) => c.key === "duplicates").duplicates, 4);
});

test("date picker: a whole or running year gets a name instead of 'Last N days'", () => {
    const today = new Date(2026, 11, 17);
    assert.deepEqual(namedRangeLabel(new Date(2026, 0, 1), new Date(2026, 11, 16), today), { key: "this_year" });
    assert.deepEqual(namedRangeLabel(new Date(2025, 0, 1), new Date(2025, 11, 31), today), { key: "year", year: 2025 });
    assert.equal(namedRangeLabel(new Date(2026, 0, 2), new Date(2026, 11, 16), today), null);
});

test("sales endpoint: validates dates, scopes to the member's site, reports the last purchase when a period has none", async () => {
    assert.equal((await salesReport({ query: async () => ({ rows: [] }) }, { organisationId: 1 }, { from: "x", to: "y" })).status, 400);
    const calls = [];
    const db = { query: async (sql, params) => {
        calls.push({ sql, params });
        if (/FROM analytics_sites/.test(sql)) return { rows: [{ id: "s1" }] };
        if (/FROM analytics_event_defs WHERE site_id/.test(sql)) return { rows: [{ name: "purchase", kind: "purchase", label: "Purchase" }, { name: "checkout", kind: "checkout", label: "Checkout" }] };
        if (/MAX\(ace\.received_at\)/.test(sql)) return { rows: [{ at: "2026-09-02T05:56:10Z" }] };
        if (/array_position/.test(sql)) return { rows: [{ reached: "1", sessions: "40" }] };
        if (/AS yoy\s+FROM analytics_events/.test(sql)) return { rows: [{ cur: "400", prev: "300", yoy: "200" }] };
        return { rows: [] };
    } };
    const r = await salesReport(db, { organisationId: 7 }, { domain: "ferry.dk", from: "2026-11-01", to: "2026-11-30" });
    assert.equal(r.status, 200);
    assert.deepEqual(calls[0].params, [7, "ferry.dk"]);
    assert.equal(r.body.kpis.orders.value, 0);
    assert.equal(r.body.lastPurchaseAt, "2026-09-02T05:56:10Z");
    assert.deepEqual(r.body.funnel.map((s) => [s.key, s.sessions]), [["sessions", 400], ["checkout", 40], ["purchase", 0]]);
    assert.equal(r.body.compare.yoyFrom, "2025-11-01");
    assert.ok(calls.some((c) => c.params?.includes("2026-10-02")), "previous period of the same length");
});

test("sales page: nav link only on revenue dashboards, routed and switchable by domain", () => {
    const nav = readFileSync(new URL("../src/Components/Header/SideNavLinks/index.js", import.meta.url), "utf8");
    assert.match(nav, /\.\.\.\(revenue \? \[\{\s*name: "Sales"[\s\S]*?name: "Products"/);
    const app = readFileSync(new URL("../src/App.js", import.meta.url), "utf8");
    assert.match(app, /path="\/analytics\/:handle\/sales"/);
    assert.match(app, /path="\/analytics\/:handle\/products"/);
    const paths = readFileSync(new URL("../src/Functions/domainPathSegments.js", import.meta.url), "utf8");
    assert.match(paths, /leaf === "\/sales"/);
});

test("own link tags: cleaned, matched case- and space-insensitively, and internal even without a referrer", async () => {
    const { cleanInternalTags, internalTagClause } = await import("../api/_self-referral.js");
    const { channelSql } = await import("../api/analytics-report.js");
    assert.deepEqual(cleanInternalTags([{ field: "utm_campaign", value: " Booking2026 " }, { field: "utm_campaign", value: "booking2026" }, { field: "evil", value: "x" }, { field: "utm_source", value: "" }]),
        [{ field: "utm_campaign", value: "Booking2026" }]);
    assert.equal(internalTagClause([]), "false");
    assert.equal(internalTagClause([{ field: "utm_source", value: "O'Hare" }]), "(LOWER(TRIM(utm_source)) IN ('o''hare'))", "quotes escaped");
    const { INTERNAL_UTM, CAMPAIGN } = channelSql("ferry.dk", ["booking.example"], [{ field: "utm_source", value: "header" }]);
    assert.match(INTERNAL_UTM, /NOT \(gclid IS NOT NULL/);
    assert.match(INTERNAL_UTM, /LOWER\(TRIM\(utm_source\)\) IN \('header'\)/);
    assert.match(CAMPAIGN(), /CASE WHEN .* THEN NULL ELSE NULLIF\(TRIM\(utm_campaign\), ''\) END/);
});

test("reports count every approved domain by default; ?host= narrows to one", () => {
    const src = readFileSync(new URL("../api/analytics-report.js", import.meta.url), "utf8");
    assert.doesNotMatch(src, /includeForeignHosts === "1"/);
    assert.match(src, /const hostParam = String\(req\.query\.host/);
    assert.match(src, /GROUP BY page_host, pathname ORDER BY views DESC/);
});

test("GA4 orders: one per transaction, repeated events undone, anonymous purchases kept per day", async () => {
    const { shapeOrders, dedupeItems } = await import("../api/_ga4-orders.js");
    const row = (dims, metrics) => ({ dimensionValues: dims.map((value) => ({ value })), metricValues: metrics.map((value) => ({ value: String(value) })) });
    const orders = shapeOrders([
        row(["20260714", "1562442", "google", "organic", "(organic)", "DK", "mobile"], [664, 2]),   // fired twice: 664 is two events
        row(["20260715", "1562442", "(direct)", "(none)", "(not set)", "DK", "mobile"], [200, 1]), // same order seen again
        row(["20260714", "(not set)", "header", "banner", "Booking2026", "DE", "desktop"], [300, 2]),
        row(["20260714", "(not set)", "header", "banner", "Booking2026", "DE", "desktop"], [100, 1]),
    ], [
        row(["1562442", "si-1199", "Pax", "Billetter", "(not set)"], [4, 400]),  // 2× the order's 2 tickets
        row(["1562442", "si-1205", "El-cykel", "Billetter", "(not set)"], [2, 264]),
    ], "DKK");
    const byId = orders.find((o) => o.transactionId === "1562442");
    assert.equal(byId.day, "2026-07-14", "earliest day");
    assert.equal(byId.valueCents, 33200, "one event's revenue, not the sum of repeats");
    assert.equal(byId.gaSource, "google");
    assert.deepEqual(byId.products.map((p) => [p.name, p.qty, p.price]), [["Pax", 2, 100], ["El-cykel", 1, 132]], "quantities divided back down");
    const anon = orders.find((o) => !o.transactionId);
    assert.equal(anon.orders, 3);
    assert.equal(anon.valueCents, 25000, "150 + 100");
    assert.equal(anon.gaCampaign, "Booking2026");
    assert.equal(dedupeItems([{ price: 10, qty: 3 }], 3000)[0].qty, 3, "already matching: left alone");
});

test("GA4 orders fill gaps only: our own transaction IDs and days with our own purchases win", async () => {
    const { ordersCte } = await import("../api/analytics-sales.js");
    const sql = ordersCte("purchase", { imported: true });
    assert.match(sql, /UNION ALL/);
    assert.match(sql, /io\.transaction_id NOT IN \(SELECT NULLIF\(e\.transaction_id, ''\)/);
    assert.match(sql, /ELSE io\.day NOT IN \(SELECT \(e\.received_at AT TIME ZONE 'UTC'\)::date/);
    assert.match(sql, /LOWER\(io\.ga_medium\) = 'referral' THEN io\.ga_source END\)::text AS referrer_host/, "a GA4 referral stays a referral");
    assert.doesNotMatch(ordersCte("purchase"), /analytics_imported_orders/, "off unless asked");
    assert.doesNotMatch(ordersCte("refund", { imported: true }), /analytics_imported_orders/, "purchases only");
});

test("GA4 import endpoint needs a GA4 connection", async () => {
    const { importGa4 } = await import("../api/analytics-sales.js");
    const db = { query: async (sql) => (/FROM analytics_sites/.test(sql) ? { rows: [{ id: "s1", organisation_id: 7 }] } : { rows: [] }) };
    const r = await importGa4(db, { organisationId: 7 }, { domain: "ferry.dk" });
    assert.equal(r.status, 409);
});
