// The CMP's address segment: /consents/… (was /gdpr/…). src/Functions/cmpPlatform.js
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "./_harness.mjs";
import { cmpSlug, isCmp, legacyCmpPath, CMP_SLUG } from "../src/Functions/cmpPlatform.js";

test("cmp slug: gdpr becomes consents, other values stay", () => {
    assert.equal(CMP_SLUG, "consents");
    assert.equal(cmpSlug("gdpr"), "consents");
    assert.equal(cmpSlug("consents"), "consents");
    assert.equal(cmpSlug(null), "consents");
    assert.equal(cmpSlug("ferry"), "ferry");
    assert.equal(isCmp("gdpr"), true);
    assert.equal(isCmp("consents"), true);
    assert.equal(isCmp("ferry"), false);
});

test("cmp slug: old /gdpr addresses redirect with query and hash", () => {
    assert.equal(legacyCmpPath({ pathname: "/gdpr/reports/view/example.com/compliance", search: "?x=1", hash: "#open-issues" }),
        "/consents/reports/view/example.com/compliance?x=1#open-issues");
    assert.equal(legacyCmpPath({ pathname: "/gdpr" }), "/consents");
    assert.equal(legacyCmpPath({ pathname: "/gdprx/a" }), "/gdprx/a", "only the whole segment");
});

test("cmp slug: API alias, redirect route, stored value and no gdpr defaults left", () => {
    const api = readFileSync(new URL("../src/API/api.js", import.meta.url), "utf8");
    assert.match(api, /API\.consents = API\.gdpr;/);
    const app = readFileSync(new URL("../src/App.js", import.meta.url), "utf8");
    assert.match(app, /<Route path="\/gdpr" render=\{\(\{ location \}\) => <Redirect to=\{legacyCmpPath\(location\)\} \/>\} \/>/);
    assert.match(app, /migrateStoredPlatform\(\);/);
    for (const f of ["src/Login/Login.js", "src/Login/Signup.js", "src/Pages/AppHandoff/index.js"]) {
        assert.doesNotMatch(readFileSync(new URL(`../${f}`, import.meta.url), "utf8"), /setItem\("platform", "gdpr"\)/, f);
    }
});

test("domains page: in the CMP menu, at /consents/domains", () => {
    const nav = readFileSync(new URL("../src/Components/Header/SideNavLinks/index.js", import.meta.url), "utf8");
    assert.match(nav, /name: "Domains", path: `\/\$\{platform\}\/domains`/);
});

test("domain verification: one cache key however the domain is written", async () => {
    const src = readFileSync(new URL("../src/Functions/domainVerification.js", import.meta.url), "utf8");
    const logic = readFileSync(new URL("../src/Functions/domainAliasLogic.js", import.meta.url), "utf8");
    assert.match(logic, /export function domainKey\(domain\)/);
    assert.match(logic, /punycode\.toASCII/);
    assert.match(src, /export \{ domainKey \} from "\.\/domainAliasLogic\.js";/);
    assert.match(src, /return `\$\{organisationId\}:\$\{domainKey\(domain\)\}`;/);
    assert.match(src, /export async function loadVerificationStatuses/);
});

test("domain verification: loaded from the server for every page, not only Workspaces", () => {
    const app = readFileSync(new URL("../src/App.js", import.meta.url), "utf8");
    assert.match(app, /loadVerificationStatuses\(cleaned\.map\(\(d\) => d\.domain\), Authentication\.getOrganisation\(\)\)/);
    const domains = readFileSync(new URL("../src/Pages/Domains/index.js", import.meta.url), "utf8");
    assert.match(domains, /useDomainVerification\(/);
    assert.doesNotMatch(domains, /getVerificationStatusLabel/);
    const ws = readFileSync(new URL("../src/Pages/Settings/Workspaces/index.js", import.meta.url), "utf8");
    assert.doesNotMatch(ws, /openVerifyModal|checkDomainVerification|settings-workspace__verify-btn/, "verification left Workspaces");
    assert.match(ws, /domains\/verify/, "and points to the new page");
    const app2 = app;
    assert.match(app2, /<Route path="\/:id\/domains\/verify" exact>/);
});

test("parseHandleFromPath: organisation-wide analytics pages aren't domains", async () => {
    const { parseHandleFromPath } = await import("../src/Functions/pathHandle.js");
    for (const page of ["getting-started", "digest", "ad-spend", "marketing", "forms"]) assert.equal(parseHandleFromPath(`/analytics/${page}`), null, page);
    assert.equal(parseHandleFromPath("/analytics/cykelfaergen%2Einfo"), "cykelfaergen%2Einfo");
    assert.equal(parseHandleFromPath("/analytics/cykelfaergen%2Einfo/audience"), "cykelfaergen%2Einfo");
    assert.equal(parseHandleFromPath("/analytics/cykelfaergen.info"), "cykelfaergen.info");
});
