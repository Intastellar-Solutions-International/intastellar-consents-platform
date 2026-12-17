// Tests for docs/analytics-audit-plan.md item 9: resolveRetryStatuses()
// (api/ad-conversion-push.js) and summarizeFailureReasons() (api/analytics-
// attribution.js).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "./_harness.mjs";
import { resolveRetryStatuses } from "../api/ad-conversion-push.js";
import { summarizeFailureReasons } from "../api/analytics-attribution.js";

test("resolveRetryStatuses defaults to ['pending'] only when nothing is passed — the cron's safety net", () => {
    assert.deepEqual(resolveRetryStatuses(undefined), ["pending"]);
    assert.deepEqual(resolveRetryStatuses(null), ["pending"]);
    assert.deepEqual(resolveRetryStatuses([]), ["pending"]);
});

test("resolveRetryStatuses includes 'failed' only when explicitly requested — the exact bug this item fixes", () => {
    assert.deepEqual(resolveRetryStatuses(["pending", "failed"]), ["pending", "failed"]);
    assert.deepEqual(resolveRetryStatuses(["failed"]), ["failed"]);
});

test("resolveRetryStatuses never allows retrying an already-'sent' row", () => {
    assert.deepEqual(resolveRetryStatuses(["sent"]), ["pending"]);
    assert.deepEqual(resolveRetryStatuses(["sent", "failed"]), ["failed"]);
});

test("resolveRetryStatuses dedupes", () => {
    assert.deepEqual(resolveRetryStatuses(["failed", "failed", "pending"]).sort(), ["failed", "pending"]);
});

test("summarizeFailureReasons groups failed pushes by error_message, sorted by count descending", () => {
    const pushes = [
        { status: "failed", error_message: "No ad platform connection found for this domain" },
        { status: "failed", error_message: "No ad platform connection found for this domain" },
        { status: "failed", error_message: "No Meta Pixel configured" },
        { status: "sent",   error_message: null },
        { status: "pending", error_message: null },
    ];
    assert.deepEqual(summarizeFailureReasons(pushes), [
        { message: "No ad platform connection found for this domain", count: 2 },
        { message: "No Meta Pixel configured", count: 1 },
    ]);
});

test("summarizeFailureReasons caps at the top 5 reasons", () => {
    const pushes = Array.from({ length: 6 }, (_, i) => ({
        status: "failed",
        error_message: `reason-${i}`,
    }));
    assert.strictEqual(summarizeFailureReasons(pushes).length, 5);
});

test("summarizeFailureReasons ignores rows with no error_message or non-failed status", () => {
    assert.deepEqual(summarizeFailureReasons([{ status: "sent" }, { status: "pending" }]), []);
});

test("summarizeFailureReasons groups Google errors that only differ by an embedded requestId", () => {
    const googleError = (requestId) =>
        `There was a problem with the request. — INVALID_ARGUMENT | {"@type":"type.googleapis.com/google.rpc.RequestInfo","requestId":"${requestId}"} | destinations[0].product_destination_id: The conversion action type is not valid.`;
    const pushes = [
        { status: "failed", error_message: googleError("t-aaa") },
        { status: "failed", error_message: googleError("t-bbb") },
        { status: "failed", error_message: googleError("t-ccc") },
    ];
    const result = summarizeFailureReasons(pushes);
    assert.strictEqual(result.length, 1);
    assert.strictEqual(result[0].count, 3);
    assert.ok(!result[0].message.includes("requestId"));
});

test("conversion push: a conversion older than the platform accepts isn't sent, with a fixed reason that groups", async () => {
    const { tooOldReason } = await import("../api/ad-conversion-push.js");
    const now = Date.parse("2026-12-17T12:00:00Z");
    const meta = (iso) => tooOldReason({ platform: "meta_ads", conversion_time: iso }, now);
    assert.equal(meta("2026-12-12T12:00:00Z"), null, "5 days old is fine for Meta");
    assert.match(meta("2026-12-01T12:00:00Z"), /Meta only accepts conversions up to 7 days/);
    assert.equal(meta("2026-12-01T12:00:00Z"), meta("2026-11-01T12:00:00Z"), "same text, so the failure summary groups them");
    assert.equal(tooOldReason({ platform: "google_ads", conversion_time: "2026-10-01T00:00:00Z" }, now), null, "Google takes 90 days");
});

test("conversion push: saving the pixel / conversion action re-queues failures it caused", () => {
    const src = readFileSync(new URL("../api/ad-connections.js", import.meta.url), "utf8");
    assert.match(src, /SET status = 'pending'[\s\S]*CONFIG_ERROR_PREFIXES/);
});

test("conversion push: Meta gets standard events, and nothing that isn't a sale is sent as Purchase", async () => {
    const { metaEventName } = await import("../api/ad-conversion-push.js");
    assert.equal(metaEventName("purchase"), "Purchase");
    assert.equal(metaEventName("begin_checkout"), "InitiateCheckout");
    assert.equal(metaEventName("form_submit"), "Lead");
    assert.equal(metaEventName("view_basket"), "view_basket", "no standard event — sent under its own name");
    assert.notEqual(metaEventName("demo_booked"), "Purchase");
});

test("conversion push: Google and Microsoft get purchases and leads only; Meta also gets checkout steps", async () => {
    const { pushesTo } = await import("../api/_conversions.js");
    assert.equal(pushesTo("google_ads", "purchase", "purchase"), true);
    assert.equal(pushesTo("google_ads", "form_submit", null), true, "a form submission is a lead");
    assert.equal(pushesTo("google_ads", "begin_checkout", "begin_checkout"), false);
    assert.equal(pushesTo("microsoft_ads", "view_basket", "view_basket"), false);
    assert.equal(pushesTo("meta_ads", "begin_checkout", "begin_checkout"), true);
    assert.equal(pushesTo("meta_ads", "scroll_depth", null), false);
    assert.equal(pushesTo("google_ads", "clicked_book_demo", "click"), false, "a CTA click isn't a conversion");
});
