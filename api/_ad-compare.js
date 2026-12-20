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
 * → { claimed, matched, declined, viewThrough }: declined = the click-through
 *   conversions the platform counts beyond what you sent back — mostly
 *   visitors who declined ad cookies, which it models (Consent Mode).
 */
export function splitClaim({ conversions, viewThrough, matched }) {
    const conv = Math.max(0, num(conversions));
    const vt = Math.max(0, num(viewThrough));
    const m = Math.min(Math.max(0, num(matched)), conv);
    return { claimed: round1(conv + vt), matched: m, declined: round1(conv - m), viewThrough: round1(vt) };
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
            weeks[i].platforms[p] = { claimed: round1(s.claimed), ours: s.ours, ratio: s.ours > 0 ? round1(s.claimed / s.ours) : null };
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
        const matched = by((c) => c.platform === p && c.pushStatus === "sent");
        const split = splitClaim({ conversions: conv, viewThrough: vt, matched });
        const cons = consent[p];
        platforms.push({
            platform: p,
            supported: row.supported !== false,
            error: row.error || null,
            spend,
            ...split,
            ours,
            unmatchedCampaign: by((c) => c.platform === p && !c.campaignId),
            ...verdict(split.claimed, ours),
            cpaPlatform: costPer(spend, split.claimed),
            cpaOurs: costPer(spend, ours),
            adConsent: cons && num(cons.landings) > 0 ? { share: num(cons.accepted) / num(cons.landings), landings: num(cons.landings) } : null,
        });
        for (const c of camps) {
            const claimed = round1(num(c.conversions) + num(c.viewThrough));
            const o = by((x) => x.platform === p && x.campaignId === String(c.id));
            if (!num(c.spend) && !claimed && !o) continue;
            campaigns.push({
                platform: p, id: String(c.id), name: c.name, spend: num(c.spend),
                claimed, viewThrough: round1(num(c.viewThrough)), ours: o,
                cpaPlatform: costPer(c.spend, claimed), cpaOurs: costPer(c.spend, o),
                ...verdict(claimed, o),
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
            viewThrough: round1(sum("viewThrough")),
            ours,
            ratio: ours > 0 ? claimed / ours : null,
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
