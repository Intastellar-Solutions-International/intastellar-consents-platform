// api/_schema-once.js: the tracker's DDL used to run on every hit and queued
// tracker inserts behind ALTER TABLE locks (15 s timeouts). These pin down
// that it now runs once per schema version, bounded by a lock timeout.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "./_harness.mjs";
import { schemaOnce, schemaVersion, _resetSchemaOnce } from "../api/_schema-once.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

function fakeDb({ applied = [], failSelect = false } = {}) {
    const log = [];
    const versions = new Set(applied);
    const client = {
        released: 0,
        async query(sql, params) {
            log.push(sql.trim().split(/\s+/).slice(0, 4).join(" "));
            if (/^INSERT INTO app_schema_versions/.test(sql.trim())) versions.add(`${params[0]}@${params[1]}`);
            return { rows: [] };
        },
        release() { this.released++; },
    };
    return {
        log, versions, client,
        async query(sql, params) {
            if (failSelect) throw new Error("relation \"app_schema_versions\" does not exist");
            return { rows: versions.has(`${params[0]}@${params[1]}`) ? [{ "?column?": 1 }] : [] };
        },
        async connect() { return client; },
    };
}

test("schema once: runs the setup once, records the version, then skips", async () => {
    _resetSchemaOnce();
    const db = fakeDb({ failSelect: false });
    let runs = 0;
    const apply = async () => { runs++; return []; };
    await Promise.all([schemaOnce(db, "t", apply, { version: "v1" }), schemaOnce(db, "t", apply, { version: "v1" })]);
    await schemaOnce(db, "t", apply, { version: "v1" });
    assert.equal(runs, 1);
    assert.ok(db.versions.has("t@v1"));
    assert.equal(db.log[0], "SET lock_timeout = 2000");
    assert.equal(db.log.at(-1), "RESET lock_timeout");
    assert.equal(db.client.released, 1);

    _resetSchemaOnce(); // a cold instance: one SELECT finds the version, no DDL
    await schemaOnce(db, "t", apply, { version: "v1" });
    assert.equal(runs, 1);
    await schemaOnce(db, "t", apply, { version: "v2" }); // DDL changed
    assert.equal(runs, 2);
});

test("schema once: a failed batch isn't recorded and is retried after 5 minutes", async () => {
    _resetSchemaOnce();
    const db = fakeDb();
    let t = 0, runs = 0;
    const apply = async () => { runs++; return runs === 1 ? ["canceling statement due to lock timeout"] : []; };
    const warn = console.warn; console.warn = () => {};
    try {
        await schemaOnce(db, "t", apply, { version: "v1", now: () => t });
        assert.equal(db.versions.has("t@v1"), false);
        t = 60_000;
        await schemaOnce(db, "t", apply, { version: "v1", now: () => t });
        assert.equal(runs, 1, "no retry storm within 5 minutes");
        t = 5 * 60_000 + 1;
        await schemaOnce(db, "t", apply, { version: "v1", now: () => t });
        assert.equal(runs, 2);
        assert.ok(db.versions.has("t@v1"));
        assert.equal(db.client.released, 2);
    } finally { console.warn = warn; }
});

test("schema once: never rejects, and still releases the client", async () => {
    _resetSchemaOnce();
    const db = fakeDb();
    const err = console.error; console.error = () => {};
    try {
        await schemaOnce(db, "t", async () => { throw new Error("boom"); }, { version: "v1" });
        assert.equal(db.client.released, 1);
        assert.equal(db.log.at(-1), "RESET lock_timeout");
    } finally { console.error = err; }
});

test("schema once: the version follows the DDL text", () => {
    assert.equal(schemaVersion("a"), schemaVersion("a"));
    assert.notEqual(schemaVersion("ALTER x"), schemaVersion("ALTER y"));
});

test("schema once: the tracker and ab-test-active don't run DDL per request", () => {
    for (const [file, name] of [["api/a.js", "tracker"], ["api/ab-test-active.js", "ab-test-active"]]) {
        const s = fs.readFileSync(path.join(ROOT, file), "utf8");
        assert.match(s, new RegExp(`await schemaOnce\\(db, "${name}", ensureTables`), file);
        assert.doesNotMatch(s, /await ensureTables\(db\)/, file);
        const fn = s.slice(s.indexOf("async function ensureTables("), s.indexOf("\n}\n", s.indexOf("async function ensureTables(")));
        assert.doesNotMatch(fn, /\.catch\(\(\) => \{\}\)/, `${file}: failures must reach schemaOnce`);
        assert.match(fn, /return failed;/, file);
    }
});

test("tracker: booking IDs in paths are redacted before storing", async () => {
    const { redactPathIds } = await import("../api/a.js");
    assert.equal(redactPathIds("/my-booking/bookings/3f2b8c1e-9a4d-4e2b-8f1a-0c5d6e7f8a9b/receipt-payment-onpay"), "/my-booking/bookings/:id/receipt-payment-onpay");
    assert.equal(redactPathIds("/order/a3f9b2c4d5e6f7a8b9c0d1e2"), "/order/:id");
    for (const keep of ["/", "/new-booking/contact", "/anmeldelser", "/product/blue-shirt-2024", "/2026/12/21/news", "/deadbeef"]) assert.equal(redactPathIds(keep), keep);
});
