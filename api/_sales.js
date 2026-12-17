// Pure helpers for the Sales page (api/analytics-sales.js). The SQL groups
// everything by currency as well, and these fold the rows into one display
// currency with ECB rates (_fx.js), so a shop selling in DKK and EUR still
// gets one revenue figure.
import { fx } from "./_fx.js";

// Checkout steps in the order a visitor takes them. Only the ones a site has
// registered (Conversions → event types) show up in its funnel.
export const CHECKOUT_STEPS = Object.freeze([
    "view_item", "add_to_cart", "view_basket", "begin_checkout", "checkout", "payment_info", "purchase",
]);

/** The currency most of the revenue arrived in, else EUR. */
export function pickDisplayCurrency(rows) {
    const byCur = new Map();
    for (const r of rows) {
        const c = String(r.currency || "").toUpperCase();
        if (!/^[A-Z]{3}$/.test(c)) continue;
        byCur.set(c, (byCur.get(c) || 0) + (Number(r.orders) || 0));
    }
    let best = null;
    for (const [c, n] of byCur) if (!best || n > best[1]) best = [c, n];
    return best ? best[0] : "EUR";
}

/** Cents in `currency` → a display-currency amount (not cents). */
export function toDisplay(cents, currency, display, rates) {
    const amount = (Number(cents) || 0) / 100;
    const from = String(currency || display).toUpperCase();
    if (from === display) return amount;
    return fx(amount, from, display, rates);
}

/**
 * Rows of { <keys...>, currency, orders, cents } → one row per key with
 * orders and revenue in the display currency, biggest revenue first.
 */
export function foldByKey(rows, keyOf, display, rates, extra = () => ({})) {
    const out = new Map();
    for (const r of rows) {
        const key = keyOf(r);
        let e = out.get(key);
        if (!e) { e = { key, orders: 0, revenue: 0, ...extra(r) }; out.set(key, e); }
        e.orders += Number(r.orders) || 0;
        e.revenue += toDisplay(r.cents, r.currency, display, rates);
    }
    return [...out.values()]
        .map((e) => ({ ...e, revenue: Math.round(e.revenue * 100) / 100 }))
        .sort((a, b) => b.revenue - a.revenue || b.orders - a.orders);
}

/**
 * Funnel step counts (sessions) → steps with the share kept from the step
 * before and the share lost (dropPct); `worst` marks the step that loses the
 * most, the one place the page uses red.
 */
export function shapeFunnel(steps) {
    const out = steps.map((s, i) => {
        const count = Number(s.sessions) || 0;
        const before = i ? Number(steps[i - 1].sessions) || 0 : null;
        const keptPct = before ? Math.min(100, (count / before) * 100) : null;
        return { ...s, key: s.key, sessions: count, keptPct, dropPct: keptPct == null ? null : 100 - keptPct, worst: false };
    });
    const drops = out.filter((s) => s.dropPct != null && s.dropPct > 0);
    if (drops.length) drops.reduce((a, b) => (b.dropPct > a.dropPct ? b : a)).worst = true;
    return out;
}

/**
 * Sessions per step from "furthest step reached" counts: a session that got
 * to step i also passed every step before it, so the funnel never grows.
 * `reached` rows: { reached: 1-based step index, sessions }.
 */
export function cumulativeReach(stepCount, reachedRows) {
    const at = new Array(stepCount).fill(0);
    for (const r of reachedRows) {
        const i = Number(r.reached) - 1;
        if (i >= 0 && i < stepCount) at[i] += Number(r.sessions) || 0;
    }
    for (let i = stepCount - 2; i >= 0; i--) at[i] += at[i + 1];
    return at;
}

/** The three windows a period is compared in: itself, the one before, the same dates a year earlier. */
export function periodWindows(from, to) {
    const day = 864e5;
    const toExcl = new Date(Date.parse(to) + day).toISOString().slice(0, 10);
    const days = Math.round((Date.parse(toExcl) - Date.parse(from)) / day);
    const prevFrom = new Date(Date.parse(from) - days * day).toISOString().slice(0, 10);
    const yearBack = (iso) => { const d = new Date(iso + "T00:00:00Z"); d.setUTCFullYear(d.getUTCFullYear() - 1); return d.toISOString().slice(0, 10); };
    const yoyFrom = yearBack(from), yoyTo = yearBack(toExcl);
    return { from, toExcl, days, prevFrom, yoyFrom, yoyTo, windowStart: prevFrom < yoyFrom ? prevFrom : yoyFrom };
}

// Pages a visitor sees once a booking or order is done. Each booking's
// receipt usually has its own id in the URL, so distinct URLs ≈ bookings.
export const RECEIPT_PAGE_RE = "(receipt|kvittering|confirmation|confirmed|bestaetigung|bestätigung|thank-?you|thanks|tak-for|danke|order-(received|complete|success)|checkout/(success|complete))";
export const UUID_RE = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";

/**
 * Receipt-page rows ({ page, paths, views, idPaths }) and tracked orders per
 * page → coverage. Only pages with an id per booking in the URL estimate
 * bookings (distinct URLs); a shared page such as /thank-you is listed with
 * its views but not counted, since a reload or another form lands there too.
 */
export function shapeCoverage(pageRows, ordersByPage, totalOrders) {
    const tracked = new Map(ordersByPage.map((r) => [r.page, Number(r.orders) || 0]));
    const pages = pageRows.map((r) => {
        const counted = Number(r.idPaths) > 0;
        const t = tracked.get(r.page) || 0;
        return {
            page: r.page, counted, tracked: t,
            bookings: counted ? Math.max(Number(r.paths) || 0, t) : null,
            views: Number(r.views) || 0,
        };
    }).sort((a, b) => (b.bookings ?? -1) - (a.bookings ?? -1) || b.views - a.views);
    const onCounted = pages.filter((p) => p.counted).reduce((s, p) => s + p.tracked, 0);
    const counted = pages.filter((p) => p.counted).reduce((s, p) => s + p.bookings, 0);
    const bookings = counted + Math.max(0, totalOrders - onCounted);
    return { tracked: totalOrders, bookings, pct: counted ? (totalOrders / bookings) * 100 : null, pages: pages.slice(0, 8) };
}

/**
 * Adjacent funnel steps that fire on the same page are one step for the
 * visitor ("Viewed basket" and "Began checkout" both on /summary): keep one,
 * with both names, and the later step's sessions.
 */
export function mergeSamePageSteps(steps) {
    const out = [];
    for (const s of steps) {
        const last = out[out.length - 1];
        if (last && s.page && last.page === s.page) {
            out[out.length - 1] = { ...s, label: `${last.label} + ${s.label}`, merged: [...(last.merged || [last.key]), s.key] };
        } else out.push(s);
    }
    return out;
}

export const LEAD_BUCKETS = [
    { key: "0to1", max: 1 }, { key: "2to7", max: 7 }, { key: "8to30", max: 30 },
    { key: "31to90", max: 90 }, { key: "over90", max: Infinity },
];

/** Days from booking to the line item's date → buckets + median. */
export function leadTime(daysList) {
    const v = daysList.map(Number).filter((d) => Number.isFinite(d) && d >= 0).sort((a, b) => a - b);
    const buckets = LEAD_BUCKETS.map((b) => ({ key: b.key, count: 0 }));
    for (const d of v) buckets[LEAD_BUCKETS.findIndex((b) => d <= b.max)].count += 1;
    const mid = Math.floor(v.length / 2);
    const median = !v.length ? null : v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
    return { median, count: v.length, buckets };
}

export const pct = (cur, prev) => (prev > 0 ? ((cur - prev) / prev) * 100 : null);

/** Shown for a campaign key: Google's own name, else the tag, tidied. */
export function campaignName(raw, resolved) {
    if (resolved) return resolved;
    const v = String(raw || "").trim();
    if (!v) return null;
    if (/[{}]/.test(v) || /%7[bB]/.test(v)) return "Unresolved campaign tag";
    if (/^\d+$/.test(v)) return `Unnamed campaign (ID: ${v})`;
    return v;
}
