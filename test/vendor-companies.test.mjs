import assert from "node:assert/strict";
import { test } from "./_harness.mjs";
import { vendorCompany, companyNames, recordsByCompany, recordFor, sameCompany } from "../api/_vendor-companies.js";
import * as SCAN from "../api/_scan-core.js";
const { VENDOR_META, TRACKERS } = SCAN;
import { validateRecord } from "../api/vendor-compliance.js";
import { validateUpload } from "../api/_evidence.js";

test("Google products are grouped by the agreement that covers them", () => {
    for (const name of ["Google Analytics", "Google Tag Manager", "Google Marketing Platform"]) assert.strictEqual(vendorCompany(name), "Google Analytics & Tag Manager", name);
    for (const name of ["Google Ads", "Google Inc.", "google llc", "Google Reviews"]) assert.strictEqual(vendorCompany(name), "Google Ads", name);
    // No Google data processing terms cover these
    for (const name of ["Google Fonts", "YouTube", "Google reCAPTCHA", "Google Sign-In"]) assert.strictEqual(vendorCompany(name), name);
    for (const name of ["Microsoft Clarity", "Facebook / Meta Pixel", "Hotjar"]) assert.strictEqual(vendorCompany(name), name);
    assert.ok(!companyNames("Google Analytics").includes("Google Inc."));
});

test("every grouped product name is one the scanner gives", () => {
    const scanner = new Set([...Object.keys(VENDOR_META), ...TRACKERS.map((t) => t.service), ...Object.values(SCAN).filter(Array.isArray).flat().map((x) => x?.service)]);
    for (const group of ["Google Analytics & Tag Manager", "Google Ads", "Salesforce", "HubSpot", "Cloudflare", "Adobe", "Reddit Ads"]) {
        for (const name of companyNames(group).slice(1)) assert.ok(scanner.has(name), name);
    }
});

test("older product records collapse to the company's best one", () => {
    const records = recordsByCompany([
        { vendor: "Google Tag Manager", mechanism: "dpf", dpa_status: "unknown", updated_at: "2026-12-01" },
        { vendor: "Google Analytics", mechanism: "dpf", dpa_status: "signed", updated_at: "2026-10-01" },
        { vendor: "HubSpot", dpa_status: "signed" },
    ]);
    const ga = "Google Analytics & Tag Manager";
    assert.deepStrictEqual(Object.keys(records).sort(), [ga, "HubSpot"]);
    assert.strictEqual(records[ga].dpa_status, "signed");
    assert.strictEqual(recordFor(records, "Google Tag Manager"), records[ga]);
    assert.strictEqual(recordFor(records, "Google Ads"), undefined);
    // A record saved under the group wins over any product one
    const own = recordsByCompany([{ vendor: "Google Analytics", dpa_status: "signed" }, { vendor: ga, dpa_status: "requested" }]);
    assert.strictEqual(own[ga].dpa_status, "requested");
});

test("records and uploads are saved under the company", () => {
    assert.strictEqual(validateRecord({ vendor: "Google Analytics", dpa_status: "signed" }).vendor, "Google Analytics & Tag Manager");
    const pdf = Buffer.from("%PDF-1.4 test").toString("base64");
    assert.strictEqual(validateUpload({ vendor: "Google Inc.", doc_type: "dpa", content_type: "application/pdf", filename: "a.pdf", data: pdf }).vendor, "Google Ads");
});

test("one DPA matches every product of the company (evidenceClient vendorDocuments)", () => {
    assert.ok(sameCompany("Google Analytics", "Google Tag Manager"));
    assert.ok(sameCompany("Google Ads", "Google Inc."));
    assert.ok(!sameCompany("Google Analytics", "Google Ads"));
    assert.ok(!sameCompany("Google Analytics", "YouTube"));
    assert.ok(!sameCompany("Hotjar", "Hotjar Ltd"));
});

test("intastellaraccounts.com is Intastellar Solutions, in the EU", () => {
    for (const host of ["apis.intastellaraccounts.com", "my.intastellaraccounts.com", "intastellaraccounts.com"]) {
        const hit = SCAN.classifyHost(host);
        assert.strictEqual(hit?.service, "Intastellar Accounts", host);
        assert.strictEqual(hit.dataRegion, "eu");
    }
    assert.strictEqual(SCAN.classifyHost("intastellaraccounts.com.evil.example"), null);
    assert.strictEqual(vendorCompany("Intastellar Accounts"), "Intastellar Solutions");
});

test("hostnames saved as vendor names map to the vendor, only for whole domains", () => {
    assert.strictEqual(vendorCompany("apis.intastellaraccounts.com"), "Intastellar Solutions");
    assert.strictEqual(vendorCompany("intastellaraccounts.com"), "Intastellar Solutions");
    assert.strictEqual(vendorCompany("evil-intastellaraccounts.com"), "evil-intastellaraccounts.com");
    const merged = recordsByCompany([{ vendor: "apis.intastellaraccounts.com", mechanism: "sccs", dpa_status: "unknown" }, { vendor: "Intastellar Consents", dpa_status: "signed" }]);
    assert.deepStrictEqual(Object.keys(merged), ["Intastellar Solutions"]);
    assert.strictEqual(merged["Intastellar Solutions"].dpa_status, "signed");
});

test("splash.simply.com is Simply.com, a Danish host, in the EU", () => {
    const hit = SCAN.classifyHost("splash.simply.com");
    assert.deepStrictEqual([hit?.service, hit?.dataRegion, hit?.dataCountry], ["Simply.com", "eu", "DK"]);
    assert.strictEqual(SCAN.VENDOR_META["Simply.com"].transferMechanism, "EEA");
    assert.strictEqual(SCAN.classifyHost("simply.com.example.net"), null);
});

test("issue breakdown: labelled counts, tracking before consent first, zeros left out", async () => {
    const { issueBreakdownParts } = await import("../api/_transfer-compliance.js");
    assert.deepStrictEqual(issueBreakdownParts({ dpa: 11, mechanism: 3, unconfirmed: 3, consent: 1 }).map((p) => [p.kind, p.count]),
        [["consent", 1], ["mechanism", 3], ["unconfirmed", 3], ["dpa", 11]]);
    assert.deepStrictEqual(issueBreakdownParts({ consent: 0, dpa: 2 }).map((p) => p.label), ["No confirmed DPA"]);
    assert.deepStrictEqual(issueBreakdownParts(null), []);
});
