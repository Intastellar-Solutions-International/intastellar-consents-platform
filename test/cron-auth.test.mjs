// Every cron endpoint is reachable from the internet; only Vercel's cron call
// (Authorization: Bearer <CRON_SECRET>) may run it. Four once had no check at
// all (alerts, scheduled reports, Shield alerts, recording cleanup), so anyone
// could make them send emails and pushes.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "./_harness.mjs";
import { isCronCall } from "../api/_cron-auth.js";

const API = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "api");

test("cron auth: only the exact secret passes, and nothing without one", () => {
    const old = process.env.CRON_SECRET;
    try {
        delete process.env.CRON_SECRET;
        assert.equal(isCronCall({ headers: { authorization: "Bearer undefined" } }), false);
        assert.equal(isCronCall({ headers: {} }), false);
        process.env.CRON_SECRET = "s3cret";
        assert.equal(isCronCall({ headers: { authorization: "Bearer s3cret" } }), true);
        assert.equal(isCronCall({ headers: { authorization: "Bearer s3cre" } }), false);
        assert.equal(isCronCall({ headers: {} }), false);
    } finally {
        if (old === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = old;
    }
});

test("cron auth: every api/cron-*.js checks the caller", () => {
    const files = fs.readdirSync(API).filter((f) => /^cron-.*\.js$/.test(f));
    assert.ok(files.length > 5);
    const unguarded = files.filter((f) => {
        const s = fs.readFileSync(path.join(API, f), "utf8");
        return !/isCronCall\(req\)/.test(s) && !/secret && req\.headers\.authorization === `Bearer \$\{secret\}`/.test(s);
    });
    assert.deepEqual(unguarded, []);
});
