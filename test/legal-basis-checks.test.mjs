// Legal basis checks on the Compliance page (api/_legal-basis-checks.js).
import assert from "node:assert/strict";
import { test } from "./_harness.mjs";
import { legalBasisChecks, hostCovers } from "../api/_legal-basis-checks.js";

const gdpr = (row) => ({ GDPR: { analytics: "consent", marketing: "consent", advertising: "consent", functional: "legitimate_interest", ...row } });
const forms = { id: "hubspot-forms", name: "HubSpot Forms", purpose: "functional", basis: "legitimate_interest", hosts: ["hsforms.net", "hsforms.com"] };
const scan = [
    { host: "js.hsforms.net", service: "HubSpot", category: "functional", consentPhase: "pre" },
    { host: "js.hs-scripts.com", service: "HubSpot", category: "advertising", consentPhase: "pre" },
    { host: "www.google-analytics.com", service: "Google Analytics", category: "analytics", consentPhase: "pre" },
    { host: "connect.facebook.net", service: "Meta Pixel", category: "advertising", consentPhase: "post" },
];
const kinds = (f) => f.map((x) => x.kind).sort().join(",");

test("legal basis checks: a consistent setup has no findings", () => {
    const clean = scan.filter((t) => t.service !== "Google Analytics");
    assert.deepEqual(legalBasisChecks({ matrix: gdpr(), services: [forms] }, clean, { phaseKnown: true }), []);
});

test("legal basis checks: analytics on legitimate interest while analytics loads before consent", () => {
    const f = legalBasisChecks({ matrix: gdpr({ analytics: "legitimate_interest" }), services: [forms] }, scan, { phaseKnown: true });
    assert.equal(kinds(f), "tracking_on_li");
    assert.match(f[0].title, /Analytics & Performance is on legitimate interest, and Google Analytics loads before consent/);
    assert.deepEqual(f[0].hosts, ["www.google-analytics.com"]);
    assert.equal(legalBasisChecks({ matrix: gdpr({ analytics: "legitimate_interest" }) }, scan, { phaseKnown: false }).length, 0, "needs phase tags");
    const loaderOnly = legalBasisChecks({ matrix: gdpr({ advertising: "consent", marketing: "consent" }) }, scan.slice(0, 2), { phaseKnown: true });
    assert.equal(loaderOnly.length, 0, "HubSpot's loader isn't tracking");
});

test("legal basis checks: marketing on legitimate interest, only where consent is the norm", () => {
    const f = legalBasisChecks({ matrix: { ...gdpr({ marketing: "legitimate_interest" }), CDPA: { marketing: "legitimate_interest" } } }, null);
    assert.equal(kinds(f), "ads_on_li");
    assert.equal(f[0].framework, "GDPR");
});

test("legal basis checks: a service without consent whose purpose the table puts on consent", () => {
    const f = legalBasisChecks({ matrix: { ...gdpr({ functional: "consent" }), CCPA: { functional: "service_provider" } }, services: [forms] }, null);
    assert.equal(kinds(f), "service_vs_table");
    assert.match(f[0].title, /HubSpot Forms runs without consent, but Functional \/ Preferences is on consent under GDPR/);
});

test("legal basis checks: a hostname the scan never saw, with what it probably meant", () => {
    const typo = { ...forms, hosts: ["js.hsforms.com", "js.hubspotforms.com"] };
    const f = legalBasisChecks({ matrix: gdpr(), services: [typo] }, scan, { phaseKnown: true });
    assert.equal(kinds(f), "host_not_seen", "one finding per service");
    assert.deepEqual(f[0].suggestions, ["js.hsforms.net"], "same name, other ending");
    assert.match(f[0].title, /HubSpot Forms: none of its hostnames \(js\.hsforms\.com and js\.hubspotforms\.com\)/);
    assert.match(f[0].detail, /The scan saw js\.hsforms\.net\. If one of those is the service, add that exact hostname/);
    assert.equal(f.every((x) => x.severity === "info"), true);
    assert.equal(legalBasisChecks({ services: [typo] }, null).length, 0, "no scan, no host check");
    const oneSeen = { ...forms, hosts: ["hsforms.net", "forms.hsforms.com"] };
    assert.equal(legalBasisChecks({ matrix: gdpr(), services: [oneSeen] }, scan, { phaseKnown: true }).length, 0, "the form host is only used on submit");
});

test("legal basis checks: hostnames match themselves and their subdomains only", () => {
    assert.equal(hostCovers("hsforms.net", "js-eu1.hsforms.net"), true);
    assert.equal(hostCovers("https://JS.hsforms.net/x", "js.hsforms.net"), true);
    assert.equal(hostCovers("hsforms.net", "evilhsforms.net"), false);
});

test("legal basis checks: a long list of regulations stays short, GDPR first", () => {
    const row = { functional: "consent" };
    const matrix = Object.fromEntries(["LGPD", "PDPA", "GDPR", "POPIA", "PDPL"].map((f) => [f, row]));
    const f = legalBasisChecks({ matrix, services: [forms] }, null);
    assert.match(f[0].title, /on consent under GDPR, LGPD and 3 more$/);
});

