// Which login an expired session goes to (session.js loginPathFor):
// /login/<service> for product pages, plain /login for shared ones.
import assert from "node:assert/strict";
import vm from "node:vm";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "./_harness.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(__dirname, "../src/Functions/session.js"), "utf8").replace(/^export /gm, "");
const ctx = vm.createContext({ window: { location: { pathname: "/" } } });
vm.runInContext(src, ctx);

test("expired sessions go to the login of the page's product", () => {
    const at = (p) => ctx.loginPathFor(p);
    assert.equal(at("/analytics"), "/login/analytics");
    assert.equal(at("/analytics/example.com/audience"), "/login/analytics");
    assert.equal(at("/shield/rules"), "/login/shield");
    assert.equal(at("/consents/dashboard"), "/login/consents");
    assert.equal(at("/gdpr/dashboard"), "/login/consents");
    assert.equal(at("/settings/plans"), "/login");
    assert.equal(at("/analyticsfoo"), "/login");
    assert.equal(at("/shielded"), "/login");
});

test("product login pages count as login pages for the return path", () => {
    assert.equal(ctx.isSafeReturnPath("/login/shield"), false);
    assert.equal(ctx.isSafeReturnPath("/auth-login/analytics"), false);
    assert.equal(ctx.isSafeReturnPath("/shield/rules"), true);
});
