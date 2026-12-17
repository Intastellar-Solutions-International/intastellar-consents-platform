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

/** Funnel step counts (sessions) → steps with the share kept from the step before. */
export function shapeFunnel(steps) {
    return steps.map((s, i) => {
        const count = Number(s.sessions) || 0;
        const before = i ? Number(steps[i - 1].sessions) || 0 : null;
        return { key: s.key, sessions: count, keptPct: before ? Math.min(100, (count / before) * 100) : null };
    });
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
