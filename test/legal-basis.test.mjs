import assert from "node:assert/strict";
import { test } from "./_harness.mjs";
import { bannerLegalBasis, hostPattern, normalizeHost, validateServices } from "../api/_legal-basis.js";

const hubspot = { name: "HubSpot Forms", purpose: "functional", basis: "legitimate_interest", hosts: "https://js.hsforms.net/forms, forms.hsforms.com" };

test("normalizeHost keeps only the hostname and refuses anything broader", () => {
    assert.strictEqual(normalizeHost("https://JS.hsforms.net/forms/v2.js"), "js.hsforms.net");
    assert.strictEqual(normalizeHost("*.hsforms.net"), "hsforms.net");
    assert.strictEqual(normalizeHost("js.hsforms.net:443"), "js.hsforms.net");
    for (const raw of [".*", "com", "hsforms", "", "a b.com", "(.*)"]) assert.strictEqual(normalizeHost(raw), null, raw);
});

test("hostPattern matches the host and its subdomains but no look-alike", () => {
    const re = new RegExp(hostPattern("hsforms.net"), "i");
    for (const yes of ["https://hsforms.net/x.js", "https://js.hsforms.net/x.js", "//JS.HSFORMS.NET/x", "s.src='https://js.hsforms.net/v2.js'"]) {
        assert.ok(re.test(yes), yes);
    }
    for (const no of ["https://evilhsforms.net/x.js", "https://hsforms.net.attacker.com/x.js", "https://js-hsforms.net/x", "https://hsforms.network/x"]) {
        assert.ok(!re.test(no), no);
    }
});

test("validateServices turns the form into stored services", () => {
    const { services, error } = validateServices([hubspot]);
    assert.strictEqual(error, undefined);
    assert.deepStrictEqual(services, [{
        id: "hubspot-forms", name: "HubSpot Forms", purpose: "functional", basis: "legitimate_interest",
        hosts: ["js.hsforms.net", "forms.hsforms.com"], deviceAccess: false,
    }]);
});

test("validateServices refuses consent, bad hosts and duplicate names", () => {
    assert.ok(validateServices([{ ...hubspot, basis: "consent" }]).error);
    assert.ok(validateServices([{ ...hubspot, hosts: ".*" }]).error);
    assert.ok(validateServices([{ ...hubspot, hosts: "" }]).error);
    assert.ok(validateServices([hubspot, hubspot]).error);
    assert.ok(validateServices("nope").error);
});

test("bannerLegalBasis leaves out services that store or read on the device", () => {
    const { services } = validateServices([hubspot, { ...hubspot, name: "HubSpot Tracking", hosts: "js.hs-scripts.com", deviceAccess: true }]);
    const banner = bannerLegalBasis(services);
    assert.deepStrictEqual(banner.services.map((s) => s.id), ["hubspot-forms"]);
    assert.ok(new RegExp(banner.services[0].match[0], "i").test("https://js.hsforms.net/forms/v2.js"));
});

test("bannerLegalBasis carries the purpose table, cleaned, and only when there is one", () => {
    const banner = bannerLegalBasis([], {
        GDPR: { analytics: "legitimate_interest", marketing: "consent", bogus: "x", functional: "<script>" },
        CCPA: { analytics: "opt_out" },
        "bad key": { analytics: "consent" },
        LGPD: {},
    });
    assert.deepEqual(banner.purposes, { GDPR: { analytics: "legitimate_interest", marketing: "consent" }, CCPA: { analytics: "opt_out" } });
    assert.deepEqual(banner.services, []);
    assert.equal("purposes" in bannerLegalBasis([], {}), false);
    assert.equal("purposes" in bannerLegalBasis([]), false);
});

test("jurisdiction for the banner: auto unless managed, all 13 regulations, known types only", async () => {
    const { jurisdictionForBanner, readJurisdictionForBanner, JURISDICTION_FRAMEWORKS } = await import("../api/_jurisdiction.js");
    assert.deepEqual(jurisdictionForBanner(undefined), { mode: "auto" });
    assert.deepEqual(jurisdictionForBanner({ managed: false, config: { GDPR: { enabled: true } } }), { mode: "auto" });
    const j = jurisdictionForBanner({ managed: true, config: { GDPR: { enabled: true, bannerType: "opt-in" }, CCPA: { enabled: true, bannerType: "sometimes" }, LGPD: { enabled: "yes" } } });
    assert.equal(j.mode, "managed");
    assert.equal(Object.keys(j.frameworks).length, JURISDICTION_FRAMEWORKS.length);
    assert.deepEqual(j.frameworks.GDPR, { enabled: true, bannerType: "opt-in" });
    assert.deepEqual(j.frameworks.CCPA, { enabled: true, bannerType: "auto" });
    assert.equal(j.frameworks.LGPD.enabled, false, "only true enables");
    assert.equal(j.frameworks.LAW25.enabled, false, "not saved: off in managed mode");
    const failing = { query: async () => { throw new Error('relation "jurisdiction_config" does not exist'); } };
    assert.deepEqual(await readJurisdictionForBanner(failing, 7), { mode: "auto" }, "no table yet: auto");
});

test("jurisdiction: a save keeps only known regulations and banner types", async () => {
    const { validateJurisdictionConfig } = await import("../api/_jurisdiction.js");
    assert.deepEqual(validateJurisdictionConfig({ managed: true, config: { GDPR: { enabled: true, bannerType: "opt-in" }, CCPA: { enabled: "yes" } } }), { managed: true, config: { GDPR: { enabled: true, bannerType: "opt-in" }, CCPA: { enabled: false, bannerType: "auto" } } });
    assert.equal(validateJurisdictionConfig({ managed: "true" }).managed, false, "only true turns managed on");
    assert.match(validateJurisdictionConfig({ config: { MARS: {} } }).error, /Unknown regulation/);
    assert.match(validateJurisdictionConfig({ config: { GDPR: { bannerType: "<script>" } } }).error, /Unknown banner type/);
    assert.ok(validateJurisdictionConfig(null).error);
});

test("acting for a client: only Intastellar Solutions, and the owner comes from the domain lookup", async () => {
    const { actingFor } = await import("../api/_acting-for.js");
    const me = { organisationId: 1, email: "a@intastellar.com" };
    assert.deepEqual(await actingFor({ query: {}, headers: {} }, me), { member: me, client: null });
    assert.equal((await actingFor({ query: { client: "asasoftware.aero" }, headers: {} }, { ...me, organisationId: 13 })).status, 403);
    const owner = async () => ({ status: 200, text: async () => JSON.stringify({ organisationId: 13 }) });
    const acting = await actingFor({ query: { client: "www.asasoftware.aero" }, headers: { authorization: "Bearer x" } }, me, owner);
    assert.deepEqual(acting, { member: { ...me, organisationId: 13 }, client: { domain: "asasoftware.aero", organisationId: 13 } });
    const unknown = async () => ({ status: 404, text: async () => "{}" });
    assert.equal((await actingFor({ query: { client: "nobody.example" }, headers: {} }, me, unknown)).status, 404);
});

test("agency clients: only Agency Pro, only the agency's own workspaces", async () => {
    const { agencyWorkspace, workspaceView } = await import("../api/_client-settings.js");
    const member = { organisationId: 42, email: "a@agency.dk" };
    const req = { headers: { authorization: "Bearer x" } };
    const list = (workspaces, status = 200) => async (url, opts) => {
        assert.equal(opts.headers.Organisation, "42", "asks for the signed-in organisation's workspaces");
        return { ok: status === 200, status, json: async () => ({ workspaces }) };
    };
    const agency = { hasPlan: async () => true };
    const ws = { id: "7", name: "Bakery", domains: [{ domain: "https://www.Bakery.dk/" }, { domain: "shop.bakery.dk" }, { domain: "bakery.dk" }] };
    assert.deepEqual(await agencyWorkspace(null, req, member, "7", { ...agency, fetchImpl: list([ws]) }), { workspace: { id: 7, name: "Bakery", domains: ["bakery.dk", "shop.bakery.dk"] } });
    assert.equal((await agencyWorkspace(null, req, member, "8", { ...agency, fetchImpl: list([ws]) })).status, 404, "another organisation's workspace");
    assert.equal((await agencyWorkspace(null, req, member, "7", { hasPlan: async () => false, fetchImpl: list([ws]) })).code, "plan_required");
    assert.equal((await agencyWorkspace(null, req, member, "abc", { ...agency, fetchImpl: list([ws]) })).status, 400);
    assert.equal((await agencyWorkspace(null, req, member, "7", { ...agency, fetchImpl: list([], 500) })).status, 502);
    assert.equal(workspaceView({ id: 0 }), null);
});

test("agency clients: the banner gets the client's settings for its domains, the organisation's otherwise", async () => {
    const { clientSettingsForDomain } = await import("../api/_client-settings.js");
    const asked = [];
    const db = { query: async (sql, params) => { asked.push(params); return { rows: params[1] === "bakery.dk" ? [{ workspace_id: 7, legal_basis: { services: [] }, jurisdiction: null }] : [] }; } };
    assert.equal((await clientSettingsForDomain(db, 42, "www.bakery.dk")).workspace_id, 7);
    assert.deepEqual(asked[0], [42, "bakery.dk"], "only this organisation's clients, normalised domain");
    assert.equal(await clientSettingsForDomain(db, 42, "other.dk"), null);
    assert.equal(await clientSettingsForDomain({ query: async () => { throw new Error("no table"); } }, 42, "bakery.dk"), null);
});
