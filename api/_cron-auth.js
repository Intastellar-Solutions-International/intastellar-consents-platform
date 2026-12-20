import { timingSafeEqual } from "node:crypto";

/**
 * Is this request Vercel's cron (Authorization: Bearer <CRON_SECRET>)?
 * Fails closed: without CRON_SECRET set, nothing is a cron call (a plain
 * `!== \`Bearer ${process.env.CRON_SECRET}\`` would accept "Bearer undefined").
 */
export function isCronCall(req) {
    const secret = process.env.CRON_SECRET;
    if (!secret) return false;
    const got = Buffer.from(String(req.headers?.authorization || ""));
    const want = Buffer.from(`Bearer ${secret}`);
    return got.length === want.length && timingSafeEqual(got, want);
}
