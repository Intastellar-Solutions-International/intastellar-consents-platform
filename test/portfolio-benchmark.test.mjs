import assert from "node:assert/strict";
import { test } from "./_harness.mjs";
import { portfolioBenchmark, normalizePortfolioDomains, MIN_BENCHMARK_RECORDS } from "../api/_portfolio-benchmark.js";
import { buildReportHtml, REPORT_TYPES } from "../api/_report-html.js";

const consent = (total, accept, decline, extra = {}) => ({
    Total: total,
    interactions_number: { accept, decline, marketing: extra.marketing ?? accept, functional: extra.functional ?? accept, statics: extra.statics ?? accept },
    device_type: { mobile: extra.mobile ?? total, desktop: extra.desktop ?? 0, tablet: 0 },
    bannerStyle: extra.style,
});

test("portfolio rates pool every record, and each domain gets its difference in points", () => {
    const b = portfolioBenchmark([
        { name: "a.com", consent: consent(300, 240, 60) },   // 80%
        { name: "b.com", consent: consent(100, 40, 50) },    // 40%
    ]);
    assert.equal(b.portfolio.counts.total, 400);
    assert.equal(b.portfolio.rates.accept, 70);               // 280 / 400, not the mean of 80 and 40
    const near = (a, e) => assert.ok(Math.abs(a - e) < 1e-9, `${a} ≈ ${e}`);
    near(b.portfolio.rates.essential, 27.5);
    near(b.portfolio.rates.partial, 2.5);
    const [a, bb] = b.domains;
    near(a.diff.accept, 10);
    near(bb.diff.accept, -30);
    assert.ok(a.highest && !a.lowest);
    assert.ok(bb.lowest && !bb.highest);
    assert.equal(b.comparable, 2);
});

test("domains with too little data are shown but not ranked", () => {
    const b = portfolioBenchmark([
        { name: "big.com", consent: consent(500, 300, 200) },
        { name: "tiny.com", consent: consent(MIN_BENCHMARK_RECORDS - 1, 29, 0) },
    ]);
    const tiny = b.domains.find((d) => d.name === "tiny.com");
    assert.ok(tiny.lowData);
    assert.ok(!tiny.highest && !tiny.lowest);
    assert.ok(!b.domains.some((d) => d.highest), "one rankable domain has no highest");
    assert.equal(b.comparable, 1);
});

test("a domain without records has no rates and no difference", () => {
    const b = portfolioBenchmark([{ name: "a.com", consent: consent(100, 50, 50) }, { name: "empty.com", consent: { Total: 0 } }]);
    const empty = b.domains[1];
    assert.equal(empty.rates.accept, null);
    assert.equal(empty.diff.accept, null);
    assert.equal(b.portfolio.rates.accept, 50);
});

test("equal acceptance gives no highest or lowest", () => {
    const b = portfolioBenchmark([{ name: "a.com", consent: consent(100, 50, 50) }, { name: "b.com", consent: consent(200, 100, 100) }]);
    assert.ok(!b.domains.some((d) => d.highest || d.lowest));
});

test("the request's domain list is cleaned and capped at five", () => {
    assert.deepEqual(normalizePortfolioDomains([" A.com ", "a.com", "", "combined view", "b.com", "c.com", "d.com", "e.com", "f.com"]), ["a.com", "b.com", "c.com", "d.com", "e.com"]);
    assert.deepEqual(normalizePortfolioDomains("a.com"), []);
});

test("the portfolio PDF lists every domain, the portfolio row and escapes names", () => {
    assert.ok(REPORT_TYPES.portfolio);
    const html = buildReportHtml("portfolio", {
        domain: "2 domains",
        domains: ["a.com", "<b>.com"],
        consents: [{ name: "a.com", consent: consent(300, 240, 60, { style: "Modal" }) }, { name: "<b>.com", consent: consent(100, 40, 50, { style: "Bar" }) }],
        fromDate: "2026-12-01", toDate: "2026-12-24", generatedAt: new Date("2026-12-25T00:00:00Z"), excludeBots: true,
    });
    assert.match(html, /Portfolio benchmark/);
    assert.match(html, /a\.com/);
    assert.match(html, /&lt;b&gt;\.com/);
    assert.ok(!html.includes("<b>.com"));
    assert.match(html, /Highest acceptance: a\.com/);
    assert.match(html, /Lowest acceptance: &lt;b&gt;\.com/);
    assert.match(html, /class="total"><td>Portfolio/);
    assert.match(html, /70%/);
});
