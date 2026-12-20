import { isCronCall } from "./_cron-auth.js";
/**
 * Cron: 05:00 daily (see vercel.json).
 *
 * 1. Flips stale `status='active'` recordings (no update in >2h — crashed tab
 *    or a final beacon that never landed) to 'abandoned'.
 * 2. Hard-deletes click rows past each site's `heatmap_retention_days`.
 * 3. Hard-deletes recordings past each site's `recording_retention_days`,
 *    including their Blob objects (within a time budget; the rest next run).
 */

import { getPool } from "./_db.js";
import { delPrivate } from "./_blob-stores.js";

const BUDGET_MS = 40_000;        // of the 60 s maxDuration (vercel.json)
const PARALLEL_RECORDINGS = 5;
export default async function handler(req, res) {
    if (!isCronCall(req)) return res.status(401).json({ error: "Unauthorized" });
    const db = getPool();
    const started = Date.now();

    // ── 1. Reap abandoned recordings ──────────────────────────────────────────
    await db.query(`
        UPDATE analytics_recordings SET status = 'abandoned'
        WHERE status = 'active' AND started_at < NOW() - INTERVAL '2 hours'
    `).catch(() => {});

    // ── 2. Delete click rows past their site's heatmap retention window ───────
    // (first: one cheap statement, so a slow Blob run below can't skip it)
    const { rowCount: deletedClicks } = await db.query(`
        DELETE FROM analytics_clicks c
        USING analytics_sites s
        WHERE s.id = c.site_id
          AND c.received_at < NOW() - (COALESCE(s.heatmap_retention_days, 90) || ' days')::interval
    `).catch(() => ({ rowCount: 0 }));

    // ── 3. Delete recordings past their site's retention window ───────────────
    // Chunks one by one used to run past the 60 s limit, so expired recordings
    // piled up instead of being deleted. Now: a recording's chunks in
    // parallel, a few recordings at a time, within a time budget — whatever is
    // left goes on the next run. A row is only deleted once all its chunks are,
    // so no chunk is ever left without a record pointing at it.
    const { rows: expiredRecordings } = await db.query(`
        SELECT r.id, r.chunk_urls
        FROM analytics_recordings r
        JOIN analytics_sites s ON s.id = r.site_id
        WHERE r.started_at < NOW() - (COALESCE(s.recording_retention_days, 30) || ' days')::interval
        ORDER BY r.started_at
        LIMIT 500
    `).catch(() => ({ rows: [] }));

    let deletedRecordings = 0, keptForRetry = 0;
    for (let i = 0; i < expiredRecordings.length; i += PARALLEL_RECORDINGS) {
        if (Date.now() - started > BUDGET_MS) break;
        await Promise.all(expiredRecordings.slice(i, i + PARALLEL_RECORDINGS).map(async (rec) => {
            // A recording's chunks can span both stores mid-migration (see
            // api/_blob-stores.js), and each store needs its own token.
            const urls = Array.isArray(rec.chunk_urls) ? rec.chunk_urls : [];
            const results = await Promise.allSettled(urls.map((url) => delPrivate(url)));
            if (results.some((r) => r.status === "rejected")) { keptForRetry++; return; }
            await db.query(`DELETE FROM analytics_recordings WHERE id = $1`, [rec.id]).catch(() => {});
            deletedRecordings++;
        }));
    }
    const remaining = expiredRecordings.length - deletedRecordings;
    if (remaining) console.warn(`[cron-cleanup-recordings] ${remaining} expired recording(s) left for the next run (${keptForRetry} with chunk delete errors)`);

    return res.status(200).json({ ok: true, deletedRecordings, deletedClicks: deletedClicks || 0 });
}
