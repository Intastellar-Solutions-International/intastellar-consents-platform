/**
 * Ad platforms × first-party analytics: the pure part of
 * api/analytics-ad-compare.js. What each ad platform claims (its own
 * conversion counts, click-through and view-through) next to the conversions
 * the site's analytics tracked from that platform's clicks, counted the
 * platform's way: within a window after the click.
 *
 * "Ours" only ever covers visitors who accepted statistics: click IDs are
 * stored with full-consent events only. Visitors who declined appear in the
 * platform's own (modelled) count, which is what the "declined" part of the
 * gap stands for.
 */

export const PLATFORMS = ["google_ads", "meta_ads", "microsoft_ads"];
export const WINDOWS = { visit: 0, "7d": 7, "28d": 28 };

/** Fewer ad landings than this: no ad-cookie rate. */
export const MIN_LANDINGS = 20;
/** Fewer of your conversions than this: no verdict. */
export const MIN_CONVERSIONS = 6;
/** Platform ÷ yours up to this ratio still "holds up". */
export const HOLDS_UP = 1.6;
const STRONGLY = 3;

const num = (v) => Number(v) || 0;
const round1 = (v) => Math.round(v * 10) / 10;

/**
 * Verdict for one campaign or platform.
 * → { verdict: "holds" | "over" | "strong" | "few", ratio }
 */
export function verdict(claimed, ours, { min = MIN_CONVERSIONS } = {}) {
    const c = num(claimed), o = num(ours);
    const ratio = o > 0 ? c / o : null;
    if (o < min) return { verdict: "few", ratio };
    if (ratio <= HOLDS_UP) return { verdict: "holds", ratio };
    return { verdict: ratio <= STRONGLY ? "over" : "strong", ratio };
}

/**
 * What a platform's claim is made of.
 *   conversions  the platform's click-through conversions (incl. its modelling)
 *   viewThrough  its view-through conversions
 *   matched      conversions your analytics sent back and the platform accepted
 *   acceptShare  share of this platform's ad visitors who accepted ad cookies (or null)
 *   measuredDeclined  conversions of visitors without ad consent that happened
 *              in the page load they arrived on from this platform's ad: counted,
 *              with no identifier (the platform name only)
 * → { claimed, matched, declined, declinedMeasured, untracked, viewThrough }:
 *   declined   the conversions of visitors who declined ad cookies, which the
 *              platform models: estimated as matched × (1 − a) / a — the same
 *              conversion rate on the visitors you can't see — and never less
 *              than the measured ones. null with neither.
 *   declinedMeasured  the measured part of declined.
 *   untracked  the rest of the click-through count: conversions your analytics
 *              doesn't track (another site, another conversion action) — or,
 *              without a, declined ones too.
 */
export function splitClaim({ conversions, viewThrough, matched, acceptShare = null, measuredDeclined = 0 }) {
    const conv = Math.max(0, num(conversions));
    const vt = Math.max(0, num(viewThrough));
    const m = Math.min(Math.max(0, num(matched)), conv);
    const unmatched = conv - m;
    const a = acceptShare == null ? null : Math.min(1, Math.max(0, Number(acceptShare)));
    const measured = Math.min(unmatched, Math.max(0, num(measuredDeclined)));
    const estimate = a == null || a === 0 ? null : (m * (1 - a)) / a;
    const declined = estimate == null && !measured ? null : Math.min(unmatched, Math.max(estimate || 0, measured));
    return {
        claimed: round1(conv + vt),
        matched: m,
        declined: declined == null ? null : round1(declined),
        declinedMeasured: round1(measured),
        untracked: round1(unmatched - (declined || 0)),
        viewThrough: round1(vt),
    };
}

/** Is a conversion inside the window after its click? deltaSec: conversion − click; sameVisit: same session. */
export function inWindow({ deltaSec, sameVisit }, window) {
    if (window === "visit") return !!sameVisit;
    const days = WINDOWS[window] ?? 7;
    return num(deltaSec) >= 0 && num(deltaSec) <= days * 86400;
}

const norm = (v) => String(v ?? "").trim().toLowerCase();

/**
 * The platform campaign a conversion belongs to. Google: the click's campaign
 * from click_view (gclidCampaign), else the landing's campaign tag; Meta and
 * Microsoft: the campaign tag, matched to a campaign id or name.
 * → campaign id or null.
 */
export function matchCampaign(campaigns, { utmCampaign, utmContent, gclidCampaign }) {
    if (gclidCampaign && campaigns.some((c) => String(c.id) === String(gclidCampaign))) return String(gclidCampaign);
    for (const tag of [utmCampaign, utmContent]) {
        const t = norm(tag);
        if (!t) continue;
        const hit = campaigns.find((c) => norm(c.id) === t || norm(c.name) === t);
        if (hit) return String(hit.id);
    }
    return null;
}

/** 7-day buckets from `from` (the platforms' own reports start on `from` too). */
export function bucketOf(day, from) {
    return Math.floor((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / (7 * 86400000));
}

/**
 * Week by week, how much each platform overstates.
 *   platformDaily { platform: { day: { conversions, viewThrough } } }
 *   oursByDay     { platform: { day: n } } (by click day)
 * → [{ start, platforms: { platform: { claimed, ours, ratio } } }]
 */
export function weeklyRatios(platformDaily, oursByDay, from, to) {
    const n = bucketOf(to, from) + 1;
    const weeks = Array.from({ length: Math.max(n, 0) }, (_, i) => ({
        start: new Date(Date.parse(`${from}T00:00:00Z`) + i * 7 * 86400000).toISOString().slice(0, 10),
        platforms: {},
    }));
    for (const p of Object.keys({ ...platformDaily, ...oursByDay })) {
        const sums = weeks.map(() => ({ claimed: 0, ours: 0 }));
        for (const [day, v] of Object.entries(platformDaily?.[p] || {})) {
            const b = bucketOf(day, from);
            if (sums[b]) sums[b].claimed += num(v.conversions) + num(v.viewThrough);
        }
        for (const [day, v] of Object.entries(oursByDay?.[p] || {})) {
            const b = bucketOf(day, from);
            if (sums[b]) sums[b].ours += num(v);
        }
        sums.forEach((s, i) => {
            weeks[i].platforms[p] = { claimed: round1(s.claimed), ours: s.ours, ratio: s.ours > 0 && s.claimed > 0 ? round1(s.claimed / s.ours) : null };
        });
    }
    return weeks;
}

/** Cost per conversion, or null without conversions. */
export const costPer = (spend, n) => (num(n) > 0 ? num(spend) / num(n) : null);

/**
 * Everything per platform and campaign from:
 *   platformRows [{ platform, supported, error, currency, campaigns: [{ id, name, spend, conversions, viewThrough }] }]
 *                (spend already in the display currency)
 *   conversions  [{ platform, campaignId|null, sameVisit, deltaSec, clickDay, consentAdv, pushStatus, pushError, pushDelaySec }]
 *   consent      { platform: { landings, accepted } }
 */
export function compareAds({ platformRows, conversions, consent = {}, window = "7d" }) {
    const counted = (conversions || []).filter((c) => inWindow(c, window));
    const by = (pred) => counted.filter(pred).length;

    const platforms = [];
    const campaigns = [];
    for (const row of platformRows || []) {
        const p = row.platform;
        const camps = row.campaigns || [];
        const spend = camps.reduce((s, c) => s + num(c.spend), 0);
        const conv = camps.reduce((s, c) => s + num(c.conversions), 0);
        const vt = camps.reduce((s, c) => s + num(c.viewThrough), 0);
        const ours = by((c) => c.platform === p);
        const sent = by((c) => c.platform === p && c.pushStatus === "sent");
        const cons = consent[p];
        const acceptShare = cons && num(cons.landings) >= MIN_LANDINGS ? num(cons.accepted) / num(cons.landings) : null;
        const split = splitClaim({ conversions: conv, viewThrough: vt, matched: sent, acceptShare, measuredDeclined: num(cons?.declinedConversions) });
        const v = verdict(split.claimed, ours);
        platforms.push({
            platform: p,
            supported: row.supported !== false,
            error: row.error || null,
            spend,
            ...split,
            ours,
            sent,
            // Conversions went back, yet the platform counts none: its
            // conversion action probably isn't counted (Google: not primary)
            sentButNone: split.claimed === 0 && sent >= 3,
            unmatchedCampaign: by((c) => c.platform === p && !c.campaignId),
            verdict: v.verdict,
            ratio: split.claimed > 0 ? v.ratio : null,
            cpaPlatform: costPer(spend, split.claimed),
            cpaOurs: costPer(spend, ours),
            adConsent: acceptShare != null ? { share: acceptShare, landings: num(cons.landings) } : null,
        });
        for (const c of camps) {
            const claimed = round1(num(c.conversions) + num(c.viewThrough));
            const o = by((x) => x.platform === p && x.campaignId === String(c.id));
            if (!num(c.spend) && !claimed && !o) continue;
            campaigns.push({
                platform: p, id: String(c.id), name: c.name, spend: num(c.spend),
                // All domains: which domain's account the campaign belongs to
                ...(c.domain ? { domain: c.domain } : {}),
                clicks: num(c.clicks), impressions: num(c.impressions),
                claimed, viewThrough: round1(num(c.viewThrough)), ours: o,
                cpaPlatform: costPer(c.spend, claimed), cpaOurs: costPer(c.spend, o),
                verdict: verdict(claimed, o).verdict,
                ratio: claimed > 0 && o > 0 ? claimed / o : null,
            });
        }
    }
    campaigns.sort((a, b) => b.spend - a.spend);

    const sum = (k) => platforms.reduce((s, p) => s + num(p[k]), 0);
    const spend = sum("spend");
    const claimed = round1(sum("claimed"));
    const ours = sum("ours");
    const landings = platforms.reduce((s, p) => s + num(p.adConsent?.landings), 0);
    const accepted = platforms.reduce((s, p) => s + num(p.adConsent?.share) * num(p.adConsent?.landings), 0);

    // Sent back: every counted conversion, by what happened to it
    const failedReasons = {};
    for (const c of counted.filter((x) => x.pushStatus === "failed")) {
        const key = `${c.platform}|${c.pushError || ""}`;
        failedReasons[key] = (failedReasons[key] || 0) + 1;
    }
    const delays = counted.filter((c) => c.pushStatus === "sent" && c.pushDelaySec != null).map((c) => num(c.pushDelaySec));
    const sentBack = {
        total: counted.length,
        sent: by((c) => c.pushStatus === "sent"),
        pending: by((c) => c.pushStatus === "pending"),
        failed: by((c) => c.pushStatus === "failed"),
        noAdConsent: by((c) => !c.pushStatus && !c.consentAdv),
        notSent: by((c) => !c.pushStatus && c.consentAdv),
        failedReasons: Object.entries(failedReasons).map(([k, n]) => {
            const [platform, error] = k.split("|");
            return { platform, error: error || null, n };
        }).sort((a, b) => b.n - a.n),
        medianDelaySec: delays.length ? delays.sort((a, b) => a - b)[Math.floor(delays.length / 2)] : null,
    };

    return {
        totals: {
            spend,
            claimed,
            matched: sum("matched"),
            declined: round1(sum("declined")),
            declinedMeasured: round1(sum("declinedMeasured")),
            untracked: round1(sum("untracked")),
            // Every platform with a gap has its ad-cookie rate: declined is an estimate, not unknown
            splitKnown: platforms.every((p) => p.adConsent != null || num(p.claimed) - num(p.viewThrough) - num(p.matched) <= 0),
            viewThrough: round1(sum("viewThrough")),
            ours,
            ratio: ours >= MIN_CONVERSIONS && claimed > 0 ? claimed / ours : null,
            cpaPlatform: costPer(spend, claimed),
            cpaOurs: costPer(spend, ours),
            adConsent: landings > 0 ? { share: accepted / landings, landings } : null,
            byWindow: Object.fromEntries(Object.keys(WINDOWS).map((w) => [w, (conversions || []).filter((c) => inWindow(c, w)).length])),
        },
        platforms,
        campaigns,
        sentBack,
    };
}

/**
 * Paid clicks that arrived: landings from each ad platform (every landing
 * page view with the platform's click or campaign tag, declined visitors
 * included) against the platform's clicks on the same days — counted only
 * from the first day landings were recorded, so a partly measured period
 * isn't compared with all of its clicks.
 *   landRows   [{ ad_platform, landings, since }]
 *   dailyRows  [{ date, byPlatform: { platform: { clicks } } }]
 * → { platform: { landings, clicks, share, since } }
 */
export function landingsVsClicks(landRows, dailyRows) {
    const out = {};
    for (const r of landRows || []) {
        const since = new Date(r.since).toISOString().slice(0, 10);
        const clicks = (dailyRows || [])
            .filter((d) => d.date >= since)
            .reduce((s, d) => s + num(d.byPlatform?.[r.ad_platform]?.clicks), 0);
        const landings = num(r.landings);
        out[r.ad_platform] = { landings, clicks, share: clicks > 0 ? Math.min(1, landings / clicks) : null, since };
    }
    return out;
}

/** Sync health per connected platform: stale when the latest day with data is over 2 days before `to` (or today). */
export function syncHealth(rows, to, today = new Date().toISOString().slice(0, 10)) {
    const end = to < today ? to : today;
    const staleBefore = new Date(Date.parse(`${end}T00:00:00Z`) - 2 * 86400000).toISOString().slice(0, 10);
    return (rows || []).map((r) => {
        // A plain "YYYY-MM-DD" (TO_CHAR in SQL): a DATE parsed by pg is local midnight and shifts a day
        const lastDay = r.last_day ? String(r.last_day instanceof Date ? r.last_day.toISOString() : r.last_day).slice(0, 10) : null;
        const authFailed = /authenticat|invalid_grant|expired|revoked|reconnect|permission/i.test(r.last_sync_error || "");
        return {
            platform: r.platform,
            lastSyncAt: r.last_sync_at ? new Date(r.last_sync_at).toISOString() : null,
            status: r.last_sync_status || null,
            error: r.last_sync_error ? String(r.last_sync_error).slice(0, 200) : null,
            lastDay,
            stale: !lastDay || lastDay < staleBefore,
            authFailed: r.last_sync_status === "error" && authFailed,
        };
    });
}
