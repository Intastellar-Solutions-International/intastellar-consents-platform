import assert from "node:assert/strict";
import { test } from "./_harness.mjs";
import { evidenceCoverage, vendorCoverage, vendorRegion, reviewState } from "../api/_evidence-coverage.js";
import { reviewEmail } from "../api/cron-evidence-reviews.js";

const NOW = Date.parse("2026-12-25T12:00:00Z");
const doc = (id, vendor, doc_type, extra = {}) => ({ id, vendor, doc_type, superseded_at: null, archived_at: null, ...extra });

test("coverage: a US vendor with only a DPA misses its transfer basis and TIA", () => {
    const c = vendorCoverage("HubSpot", [doc(1, "HubSpot", "dpa")], {}, NOW);
    assert.strictEqual(c.region, "non-eu");
    assert.deepStrictEqual([c.dpa.status, c.transfer.status, c.tia.status], ["present", "missing", "missing"]);
    assert.strictEqual(c.dpa.document_id, 1);
});

test("coverage: SCCs inside the DPA count as the transfer basis", () => {
    const c = vendorCoverage("HubSpot", [doc(1, "HubSpot", "dpa", { includes_sccs: true })], {}, NOW);
    assert.strictEqual(c.transfer.status, "present");
    assert.strictEqual(c.transfer.note, "SCCs in the DPA");
    assert.strictEqual(c.tia.status, "missing", "SCCs still need a TIA");
});

test("coverage: the Data Privacy Framework needs its certificate but no TIA", () => {
    const missing = vendorCoverage("Google Analytics & Tag Manager", [doc(1, "Google Analytics & Tag Manager", "dpa")], { mechanism: "dpf" }, NOW);
    assert.deepStrictEqual([missing.transfer.status, missing.transfer.note, missing.tia.status], ["missing", "DPF certificate or link", "not_needed"]);
    const done = vendorCoverage("Google Analytics & Tag Manager", [doc(2, "Google Analytics & Tag Manager", "dpf")], { mechanism: "dpf" }, NOW);
    assert.strictEqual(done.transfer.status, "present");
});

test("coverage: EU vendors and adequacy need no transfer basis or TIA; a DPA can be recorded as not needed", () => {
    const eu = vendorCoverage("Intastellar Solutions", [], {}, NOW);
    assert.strictEqual(vendorRegion("Intastellar Solutions"), "eu");
    assert.deepStrictEqual([eu.dpa.status, eu.transfer.status, eu.tia.status], ["missing", "not_needed", "not_needed"]);
    const adequacy = vendorCoverage("Hotjar", [], { mechanism: "adequacy", dpa_status: "not_required" }, NOW);
    assert.deepStrictEqual([adequacy.dpa.status, adequacy.transfer.status, adequacy.tia.status], ["not_needed", "not_needed", "not_needed"]);
    assert.strictEqual(vendorRegion("Some Unknown Vendor"), "unknown");
    assert.strictEqual(vendorCoverage("Some Unknown Vendor", [], {}, NOW).transfer.status, "missing", "unknown is treated as outside the EU");
});

test("coverage: review dates make a present document due, then overdue", () => {
    assert.strictEqual(reviewState({ review_on: "2027-03-01" }, NOW), null);
    assert.strictEqual(reviewState({ review_on: "2027-01-20" }, NOW), "due");
    assert.strictEqual(reviewState({ review_on: "2026-12-24" }, NOW), "overdue");
    assert.strictEqual(vendorCoverage("HubSpot", [doc(1, "HubSpot", "dpa", { review_on: "2026-12-01" })], {}, NOW).dpa.status, "overdue");
});

test("coverage: organisation checklist, vendors from records and uploads, archived and replaced skipped", () => {
    const docs = [
        doc(1, null, "privacy_policy"),
        doc(2, null, "cookie_policy", { archived_at: "2026-12-01" }),
        doc(3, "Google Analytics", "dpa"),
        doc(4, "Google Analytics", "dpa", { superseded_at: "2026-11-01" }),
    ];
    const c = evidenceCoverage(docs, { HubSpot: { dpa_status: "signed" } }, NOW);
    assert.deepStrictEqual(c.vendors.map((v) => v.vendor), ["Google Analytics & Tag Manager", "HubSpot"]);
    assert.strictEqual(c.vendors[0].dpa.document_id, 3);
    assert.deepStrictEqual(c.organisation.map((o) => [o.type, o.status]), [["privacy_policy", "present"], ["cookie_policy", "missing"], ["dpia", "missing"], ["ropa", "missing"], ["toms", "missing"]]);
    assert.ok(c.gaps.missing >= 5);
});

test("review reminder: names each document and says when it is overdue", () => {
    const mail = reviewEmail([{ title: "HubSpot <DPA>", review_on: "2026-12-01" }, { title: "Privacy policy", review_on: "2027-01-10" }], NOW);
    assert.match(mail.subject, /overdue/);
    assert.match(mail.html, /HubSpot &lt;DPA&gt;/);
    assert.match(mail.html, /Overdue since 1 December 2026/);
    assert.match(mail.html, /Review by 10 January 2027/);
});

test("coverage: a DPF list link with the date it was checked proves the DPF, and is due a year on", () => {
    const record = { mechanism: "dpf", evidence_url: "https://www.dataprivacyframework.gov/participant/5666", mechanism_confirmed_at: "2026-06-01" };
    const c = vendorCoverage("Cloudflare", [doc(1, "Cloudflare", "dpa")], record, NOW);
    assert.deepStrictEqual([c.transfer.status, c.transfer.note, c.transfer.checked_on, c.tia.status], ["present", "DPF list entry", "2026-06-01", "not_needed"]);
    assert.strictEqual(vendorCoverage("Cloudflare", [], { ...record, mechanism_confirmed_at: "2026-01-10" }, NOW).transfer.status, "due");
    assert.strictEqual(vendorCoverage("Cloudflare", [], { ...record, mechanism_confirmed_at: "2025-11-01" }, NOW).transfer.status, "overdue");
    // The vendor's own page counts where the record says DPF (the list has no link for every entry)
    const own = vendorCoverage("Meta", [], { ...record, evidence_url: "https://www.facebook.com/privacy/policies/dpf" }, NOW).transfer;
    assert.deepStrictEqual([own.status, own.note], ["present", "Vendor's DPF statement"]);
    // Without a recorded mechanism only the official list counts; never without a date or https
    assert.strictEqual(vendorCoverage("Meta", [], { ...record, mechanism: null, evidence_url: "https://www.facebook.com/privacy/policies/dpf" }, NOW).transfer.status, "missing");
    assert.strictEqual(vendorCoverage("Meta", [], { ...record, mechanism: null }, NOW).transfer.status, "present");
    assert.strictEqual(vendorCoverage("Meta", [], { ...record, mechanism: null, evidence_url: "https://dataprivacyframework.gov.evil.example/x" }, NOW).transfer.status, "missing");
    assert.strictEqual(vendorCoverage("Cloudflare", [], { ...record, mechanism_confirmed_at: null }, NOW).transfer.status, "missing");
    assert.strictEqual(vendorCoverage("Cloudflare", [], { ...record, evidence_url: "http://example.com/dpf" }, NOW).transfer.status, "missing");
    // Recorded as SCCs: a DPF link doesn't change that
    assert.strictEqual(vendorCoverage("Cloudflare", [], { ...record, mechanism: "sccs" }, NOW).transfer.status, "missing");
});

test("coverage: a record saved under an Intastellar hostname counts for Intastellar Solutions", () => {
    const c = evidenceCoverage([doc(9, "Intastellar Solutions", "dpa")], { "apis.intastellaraccounts.com": { mechanism: "sccs" } }, NOW);
    assert.deepStrictEqual(c.vendors.map((v) => v.vendor), ["Intastellar Solutions"]);
    assert.deepStrictEqual([c.vendors[0].dpa.status, c.vendors[0].transfer.status, c.vendors[0].tia.status], ["present", "not_needed", "not_needed"]);
});
