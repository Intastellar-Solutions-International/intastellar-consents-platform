import { createHash } from "node:crypto";

/**
 * Runs an endpoint's CREATE … / ALTER … IF NOT EXISTS setup once per schema
 * version instead of on every request.
 *
 * Why: ALTER TABLE takes an ACCESS EXCLUSIVE lock before it checks whether the
 * column exists. The tracker (api/a.js) ran ~90 such statements on every hit
 * (27M calls in 54 days); whenever a long report was reading analytics_events,
 * the ALTER waited and every tracker insert queued behind it — the bursts of
 * 15-second "Task timed out" errors.
 *
 * How:
 * - version = hash of the setup's source text, so editing the DDL re-runs it
 *   with no version to bump by hand;
 * - app_schema_versions remembers which (name, version) pairs were applied,
 *   so a cold instance only does one small SELECT;
 * - the DDL runs with a lock_timeout: if a table is busy it gives up quickly
 *   instead of queueing everyone behind it, and is retried later;
 * - `apply(client)` may return a list of failure messages (statements it
 *   tolerated); a version is recorded only when nothing failed.
 * Never rejects: callers continue with whatever schema exists.
 */
const RETRY_MS = 5 * 60 * 1000;
const state = new Map();

export const schemaVersion = (...sources) =>
    createHash("sha256").update(sources.join("\n")).digest("hex").slice(0, 16);

export function schemaOnce(db, name, apply, { version = schemaVersion(apply.toString()), lockTimeoutMs = 2000, now = Date.now } = {}) {
    const key = `${name}@${version}`;
    const current = state.get(key);
    if (current && !(current.retryAt && now() >= current.retryAt)) return current.promise;

    const entry = { promise: null, retryAt: 0 };
    entry.promise = run(db, name, version, apply, lockTimeoutMs).then(
        (ok) => { if (!ok) entry.retryAt = now() + RETRY_MS; },
        (err) => {
            entry.retryAt = now() + RETRY_MS;
            console.error(`[schema] ${name}: setup failed, retrying in 5 min: ${err.message}`);
        },
    );
    state.set(key, entry);
    return entry.promise;
}

async function run(db, name, version, apply, lockTimeoutMs) {
    const applied = await db
        .query(`SELECT 1 FROM app_schema_versions WHERE name = $1 AND version = $2`, [name, version])
        .then((r) => r.rows.length > 0, () => false);
    if (applied) return true;

    const client = await db.connect();
    try {
        await client.query(`SET lock_timeout = ${Math.max(100, Math.floor(lockTimeoutMs))}`);
        const failed = (await apply(client)) || [];
        if (failed.length) {
            console.warn(`[schema] ${name}: ${failed.length} statement batch(es) failed, retrying in 5 min: ${failed[0]}`);
            return false;
        }
        await client.query(`
            CREATE TABLE IF NOT EXISTS app_schema_versions (
                name       TEXT        NOT NULL,
                version    TEXT        NOT NULL,
                applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                PRIMARY KEY (name, version)
            )`);
        await client.query(
            `INSERT INTO app_schema_versions (name, version) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
            [name, version],
        );
        return true;
    } finally {
        await client.query("RESET lock_timeout").catch(() => {});
        client.release();
    }
}

/** For tests. */
export function _resetSchemaOnce() {
    state.clear();
}
