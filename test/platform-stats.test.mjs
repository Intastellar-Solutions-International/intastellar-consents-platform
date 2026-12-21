// The admin Platform page: dates from getDomains, site status and platform shares.
import assert from "node:assert/strict";
import vm from "node:vm";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "./_harness.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC = fs.readFileSync(path.join(__dirname, "..", "src", "Functions", "platformStats.js"), "utf8").replace(/^export /gm, "");
const ctx = vm.createContext({});
vm.runInContext(SRC, ctx);
const { parseSiteDate, siteStatus, toSites, platformShares, installsByMonth } = ctx;
const NOW = Date.UTC(2026, 10, 9);
const daysAgo = (n) => new Date(NOW - n * 86400000);

test("platform: dates are read as day, month, year", () => {
    assert.strictEqual(parseSiteDate("09. 11 2026").getTime(), NOW);
});

test("platform: a missing database date is unknown, not 1970", () => {
    assert.strictEqual(parseSiteDate("01. 01 1970"), null);
    assert.strictEqual(parseSiteDate(null), null);
});

test("platform: status follows the last activity", () => {
    assert.deepStrictEqual([3, 7, 8, 30, 31].map((n) => siteStatus(daysAgo(n), NOW)), ["active", "active", "quiet", "quiet", "inactive"]);
    assert.strictEqual(siteStatus(null, NOW), "unknown");
});

test("platform: a domain listed twice is one site, the newest row", () => {
    const sites = toSites([{ domain: "a.com", companyName: "New", installed: "01. 11 2026" }, { domain: "a.com", companyName: "Old" }, { domain: "" }], NOW);
    assert.strictEqual(sites.length, 1);
    assert.strictEqual(sites[0].company, "New");
});

test("platform: sites without a stored platform are shown as unknown", () => {
    const s = platformShares({ JS: 0, WP: 20.69 });
    assert.strictEqual(s.unknown, 79.31);
    assert.strictEqual(platformShares({ JS: 60, WP: 45 }).unknown, 0);
});

test("platform: installs are grouped by month and end with this month", () => {
    const sites = toSites([{ domain: "a.com", installed: "02. 11 2026" }, { domain: "b.com", installed: "30. 10 2026" }, { domain: "c.com", installed: "01. 01 2020" }], NOW);
    const months = Array.from(installsByMonth(sites, NOW));
    assert.strictEqual(months.length, 12);
    assert.strictEqual(months[11].key, "2026-11");
    assert.deepStrictEqual([months[10].count, months[11].count], [1, 1]);
    assert.strictEqual(months.reduce((n, m) => n + m.count, 0), 2);
});

test("parseDomainDate reads the domains API's '21. 12 2026' format (Domains page showed 0 live)", async () => {
    const { parseDomainDate } = await import("../src/Functions/platformStats.js");
    assert.equal(parseDomainDate("21. 12 2026")?.toISOString(), "2026-12-21T00:00:00.000Z");
    assert.equal(parseDomainDate("2026-12-21 10:00:00")?.getUTCFullYear(), 2026);
    for (const none of ["", null, "0000-00-00 00:00:00", "Invalid Date", "garbage"]) assert.equal(parseDomainDate(none), null, String(none));
});

test("compliance: GTM and cookieless Intastellar Analytics before consent aren't Critical; GA still is", async () => {
    const { complianceFindings, complianceStatus } = await import("../api/_transfer-compliance.js");
    const v = (vendor, category) => ({ vendor, category, consentPhase: "pre", region: "eu", hosts: [{ host: "x", consentPhase: "pre" }] });
    const exempt = complianceFindings([v("Google Tag Manager", "analytics"), v("Intastellar Analytics", "analytics")], {}, { phaseKnown: true });
    assert.equal(exempt.filter((f) => f.kind === "consent").length, 0);
    const ga = complianceFindings([v("Google Analytics", "analytics")], {}, { phaseKnown: true });
    assert.equal(complianceStatus(ga).level, "critical");
});
