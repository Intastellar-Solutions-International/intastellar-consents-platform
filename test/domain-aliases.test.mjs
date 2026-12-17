// Domain aliases: one website under several addresses (api/cmp-domain-aliases.js,
// src/Functions/domainAliasLogic.js).
import assert from "node:assert/strict";
import { test } from "./_harness.mjs";
import { normaliseDomain, planAliases, aliasesHandler } from "../api/cmp-domain-aliases.js";
import { domainKey, foldDomainList, mainOf, suggestMerges } from "../src/Functions/domainAliasLogic.js";

test("aliases: domains are stored as ASCII without www, scheme or path", () => {
    assert.equal(normaliseDomain("https://www.Cykelfærgen.dk/booking?x=1"), "xn--cykelfrgen-i6a.dk");
    assert.equal(normaliseDomain("fahrradfaehre.info."), "fahrradfaehre.info");
    assert.equal(normaliseDomain("not a domain"), null);
    assert.equal(domainKey("www.cykelfærgen.dk"), "xn--cykelfrgen-i6a.dk");
});

test("aliases: no chains, no self-alias, and a main domain can't become an alias", () => {
    const existing = [{ alias: "fahrradfaehre.info", main: "cykelfaergen.info" }];
    assert.deepEqual(planAliases({ main: "cykelfaergen.info", aliases: ["bicycleferry.com", "BICYCLEFERRY.com"] }, existing),
        { main: "cykelfaergen.info", aliases: ["bicycleferry.com"] });
    assert.match(planAliases({ main: "x.dk", aliases: ["x.dk"] }, []).error, /itself/);
    assert.match(planAliases({ main: "fahrradfaehre.info", aliases: ["a.dk"] }, existing).error, /is itself an alias of cykelfaergen\.info/);
    assert.match(planAliases({ main: "other.dk", aliases: ["cykelfaergen.info"] }, existing).error, /main domain of other aliases/);
});

test("aliases: a PUT replaces the main domain's aliases in one transaction, scoped to the organisation", async () => {
    const calls = [];
    const client = { query: async (sql, params) => { calls.push({ sql, params }); return { rows: [] }; }, release() {} };
    const db = {
        query: async (sql, params) => { calls.push({ sql, params }); return { rows: [] }; },
        connect: async () => client,
    };
    const r = await aliasesHandler(db, { organisationId: 7, email: "a@b.c" }, "PUT", {}, { main: "cykelfaergen.info", aliases: ["fahrradfaehre.info", "bicycleferry.com"] });
    assert.equal(r.status, 200);
    const sqls = calls.map((c) => c.sql.trim().split(/\s+/)[0]);
    assert.ok(sqls.includes("BEGIN") && sqls.includes("COMMIT"));
    assert.equal(calls.filter((c) => /INSERT INTO cmp_domain_aliases/.test(c.sql)).length, 2);
    assert.ok(calls.filter((c) => /cmp_domain_aliases/.test(c.sql) && c.params).every((c) => c.params[0] === 7), "every query scoped to the organisation");
});

test("aliases: the domain list folds into one entry per site; an alias opens its main domain", () => {
    const rows = [{ alias: "fahrradfaehre.info", main: "cykelfaergen.info" }, { alias: "xn--cykelfrgen-i6a.dk", main: "cykelfaergen.info" }];
    const folded = foldDomainList([{ domain: "combined view" }, { domain: "cykelfaergen.info" }, { domain: "fahrradfaehre.info" }, { domain: "cykelfærgen.dk" }, { domain: "waterless.dk" }], rows);
    assert.deepEqual(folded.map((d) => d.domain), ["combined view", "cykelfaergen.info", "waterless.dk"]);
    assert.deepEqual(folded[1].aliases, ["fahrradfaehre.info", "xn--cykelfrgen-i6a.dk"]);
    assert.equal(mainOf("cykelfærgen.dk", rows), "cykelfaergen.info");
    assert.equal(mainOf("waterless.dk", rows), "waterless.dk");
});

test("aliases: suggestions from Analytics and from the same name and icon, never for a different site of the same company", () => {
    const d = (ascii, company, icon, seen) => ({ ascii, company, icon, lastSeen: seen ? new Date(seen) : null });
    const list = [
        d("cykelfaergen.info", "Foreningen Cykelfaergens Venner", "ferry.png", "2026-12-16"),
        d("fahrradfaehre.info", "Foreningen Cykelfaergens Venner", "ferry.png", "2026-12-10"),
        d("xn--cykelfrgen-i6a.dk", "Foreningen Cykelfaergens Venner", "ferry.png", "2026-12-01"),
        d("consentsplatform.com", "Intastellar Solutions, International", "i.png", "2026-12-16"),
        d("intastellarsolutions.com", "Intastellar Solutions, International", "planet.png", "2026-12-16"),
    ];
    const server = [{ main: "cykelfaergen.info", aliases: ["fahrradfaehre.info", "alsturbaade.teambooking.dk"] }];
    const s = suggestMerges(list, [], server, []);
    assert.equal(s.length, 1, "Intastellar's two sites have different icons");
    assert.equal(s[0].main, "cykelfaergen.info");
    assert.deepEqual(s[0].aliases, ["fahrradfaehre.info", "xn--cykelfrgen-i6a.dk"], "teambooking.dk isn't a CMP domain");
    assert.equal(suggestMerges(list, [], server, ["cykelfaergen.info"]).length, 0, "dismissed");
    assert.equal(suggestMerges(list, [{ alias: "fahrradfaehre.info", main: "cykelfaergen.info" }, { alias: "xn--cykelfrgen-i6a.dk", main: "cykelfaergen.info" }], server, []).length, 0, "already merged");
});

test("aliases: the header's domain picker shows merged addresses once, also right after a merge", async () => {
    const { readFileSync } = await import("node:fs");
    const header = readFileSync(new URL("../src/Components/Header/header.js", import.meta.url), "utf8");
    assert.match(header, /const domains = useMemo\(\(\) => \(Array\.isArray\(rawDomains\) \? foldDomainList\(rawDomains\)/);
    assert.match(header, /window\.addEventListener\(ALIASES_EVENT/);
    assert.match(header, /const allowedDomains = foldDomainList\(data\)/, "the cached list is folded too");
    const app = readFileSync(new URL("../src/App.js", import.meta.url), "utf8");
    assert.match(app, /window\.addEventListener\(ALIASES_EVENT, \(\) => \{\s*setDomains\(foldDomainList\(cleaned\)\)/);
});
