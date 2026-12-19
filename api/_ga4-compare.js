/**
 * Google Analytics 4 × first-party analytics: the pure part of
 * api/analytics-ga4-compare.js (GA4 report parsing, channel mapping, the
 * "why GA4 sees less" reconciliation and the per-dimension joins).
 *
 * "Ours" is always the whole site's traffic: consenting sessions plus the
 * modelled sessions of visitors who declined (_modelled-traffic.js).
 */

const num = (v) => Number(v) || 0;

/** A GA4 runReport response → [{ <dimension>: value, <metric>: number }] by header name. */
export function parseGa4(body) {
    const dims = (body?.dimensionHeaders || []).map((h) => h.name);
    const mets = (body?.metricHeaders || []).map((h) => h.name);
    return (body?.rows || []).map((row) => {
        const r = {};
        dims.forEach((d, i) => { r[d] = row.dimensionValues?.[i]?.value ?? ""; });
        mets.forEach((m, i) => { r[m] = num(row.metricValues?.[i]?.value); });
        return r;
    });
}

/** GA4 "20261219" → "2026-12-19". */
export const ga4Day = (v) => (/^\d{8}$/.test(String(v)) ? `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}` : String(v || ""));

// Our five channels (analytics-report.js channelSql) for GA4's default channel
// groups. Email and other tagged links count as paid in our rules (a UTM source
// that isn't organic), social referrals as referral.
const GA_TO_OURS = {
    "organic search": "organic",
    "paid search": "paid", "display": "paid", "cross-network": "paid", "paid shopping": "paid",
    "paid video": "paid", "paid other": "paid", "email": "paid", "affiliates": "paid", "sms": "paid",
    "mobile push notifications": "paid", "audio": "paid",
    "paid social": "paid_social",
    "referral": "referral", "organic social": "referral", "organic video": "referral", "organic shopping": "referral",
    "direct": "direct", "unassigned": "direct", "(other)": "direct",
};
export const CHANNELS = ["organic", "paid", "paid_social", "referral", "direct"];
export function mapGaChannel(name) {
    return GA_TO_OURS[String(name || "").trim().toLowerCase()] || "direct";
}

/**
 * Where the difference between our sessions and GA4's goes.
 *   ours          modelled sessions (consenting + declining visitors)
 *   observed      consenting sessions
 *   gaSessions    GA4's sessions
 *   blockedShare  share of checked consenting sessions where GA4 didn't load
 *                 (null: not enough checked yet)
 * → { ours, ga, visibleShare, declined, blockers, other, gaAbove }
 *   declined: visitors who said no (GA4 gets at most a cookieless ping)
 *   blockers: consenting visitors whose GA4 an ad blocker stopped
 *   other:    what's left (bots filtered differently, session rules);
 *   gaAbove:  GA4 counts this many more than the explained rest (never both)
 */
export function reconcileGa4({ ours, observed, gaSessions, blockedShare }) {
    const o = num(ours), obs = Math.min(num(observed), o), ga = num(gaSessions);
    const declined = Math.max(0, o - obs);
    const blockers = blockedShare == null ? null : Math.round(obs * blockedShare);
    const rest = o - ga - declined - (blockers || 0);
    return {
        ours: Math.round(o),
        ga,
        visibleShare: o > 0 ? ga / o : null,
        declined: Math.round(declined),
        blockers,
        other: rest > 0 ? Math.round(rest) : 0,
        gaAbove: rest < 0 ? Math.round(-rest) : 0,
    };
}

/** Share of checked sessions where GA4 was blocked; null under `min` checked. */
export function blockedShareOf({ checked, blocked }, min = 30) {
    const c = num(checked);
    return c >= min ? num(blocked) / c : null;
}

/**
 * Our channels next to GA4's, GA4's groups summed into ours.
 *   gaRows   [{ sessionDefaultChannelGroup, sessions, keyEvents, engagementRate, purchaseRevenue }]
 *   model    modelSessions().channels: { ch: { observed, modelled } }
 *   convs    { ch: conversions } (first touch, consenting sessions)
 */
export function compareChannels(gaRows, model, convs = {}) {
    const out = Object.fromEntries(CHANNELS.map((ch) => [ch, {
        channel: ch, gaSessions: 0, gaKeyEvents: 0, gaRevenue: 0, engagedWeight: 0, gaGroups: [],
        sessions: Math.round(num(model?.[ch]?.modelled)), observedSessions: num(model?.[ch]?.observed),
        conversions: num(convs[ch]),
    }]));
    for (const r of gaRows || []) {
        const c = out[mapGaChannel(r.sessionDefaultChannelGroup)];
        c.gaSessions += r.sessions;
        c.gaKeyEvents += r.keyEvents || 0;
        c.gaRevenue += r.purchaseRevenue || 0;
        c.engagedWeight += (r.engagementRate || 0) * r.sessions;
        if (r.sessionDefaultChannelGroup) c.gaGroups.push(r.sessionDefaultChannelGroup);
    }
    return CHANNELS.map((ch) => {
        const c = out[ch];
        return {
            channel: ch,
            gaGroups: c.gaGroups,
            gaSessions: c.gaSessions,
            gaKeyEvents: c.gaKeyEvents,
            gaRevenue: c.gaRevenue,
            gaEngagementRate: c.gaSessions > 0 ? c.engagedWeight / c.gaSessions : null,
            sessions: c.sessions,
            observedSessions: c.observedSessions,
            conversions: c.conversions,
            gaShare: c.sessions > 0 ? c.gaSessions / c.sessions : null,
        };
    }).filter((c) => c.gaSessions > 0 || c.sessions > 0)
        .sort((a, b) => b.sessions - a.sessions || b.gaSessions - a.gaSessions);
}

/**
 * One dimension (country, device) side by side. `ours` rows carry
 * { key, views, fullViews, sessions (consenting) }; modelled sessions =
 * consenting sessions ÷ the dimension's consent rate (as modelPageSessions).
 */
export function compareDimension(gaRows, gaKey, ours, { minViews = 20, minRate = 0.05, siteRate = null } = {}) {
    const map = new Map();
    const row = (k) => {
        if (!map.has(k)) map.set(k, { key: k, gaSessions: 0, views: 0, fullViews: 0, observedSessions: 0 });
        return map.get(k);
    };
    for (const r of gaRows || []) {
        const k = String(r[gaKey] || "").trim();
        if (!k || k === "(not set)") continue;
        row(normKey(gaKey, k)).gaSessions += r.sessions;
    }
    for (const r of ours || []) {
        if (!r.key) continue;
        const x = row(normKey(gaKey, r.key));
        x.views += num(r.views); x.fullViews += num(r.fullViews); x.observedSessions += num(r.sessions);
    }
    return [...map.values()].map((x) => {
        const rate = x.views >= minViews && x.fullViews > 0 ? x.fullViews / x.views : siteRate;
        const sessions = x.observedSessions > 0 ? Math.round(x.observedSessions / Math.max(rate || 0, minRate)) : 0;
        return {
            key: x.key,
            gaSessions: x.gaSessions,
            sessions,
            consentRate: x.views > 0 ? x.fullViews / x.views : null,
            gaShare: sessions > 0 ? x.gaSessions / sessions : null,
        };
    }).filter((x) => x.gaSessions > 0 || x.sessions > 0)
        .sort((a, b) => b.sessions - a.sessions || b.gaSessions - a.gaSessions);
}

function normKey(gaKey, k) {
    if (gaKey === "countryId") return k.toUpperCase();
    if (gaKey === "deviceCategory") return k.toLowerCase();
    return k;
}

/** "/pricing/" and "/pricing" are one page; GA4's pagePath has no query string. */
export function pagePathKey(p) {
    let s = String(p || "/").split(/[?#]/)[0] || "/";
    if (s.length > 1) s = s.replace(/\/+$/, "") || "/";
    return s;
}

/** Page views side by side: GA4's screenPageViews and ours (every view, all consent levels). */
export function comparePages(gaRows, ours) {
    const map = new Map();
    const row = (k) => {
        if (!map.has(k)) map.set(k, { path: k, gaViews: 0, views: 0 });
        return map.get(k);
    };
    for (const r of gaRows || []) row(pagePathKey(r.pagePath)).gaViews += r.screenPageViews;
    for (const r of ours || []) row(pagePathKey(r.path)).views += num(r.views);
    return [...map.values()]
        .map((x) => ({ ...x, gaShare: x.views > 0 ? x.gaViews / x.views : null }))
        .sort((a, b) => b.views - a.views || b.gaViews - a.gaViews);
}

/** Daily sessions from both sides over every day of [from, to]. */
export function compareDaily(gaRows, oursDaily, from, to) {
    const ga = new Map((gaRows || []).map((r) => [ga4Day(r.date), r.sessions]));
    const out = [];
    for (let d = new Date(`${from}T00:00:00Z`); d <= new Date(`${to}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) {
        const day = d.toISOString().slice(0, 10);
        out.push({ date: day, ga: ga.get(day) || 0, ours: Math.round(num(oursDaily?.[day])) });
    }
    return out;
}
