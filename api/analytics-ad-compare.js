/**
 * GET /api/analytics-ad-compare?domain=&from=YYYY-MM-DD&to=YYYY-MM-DD&window=visit|7d|28d[&displayCurrency=EUR][&platforms=google_ads,meta_ads]
 *
 * Ad platforms: what they claim vs. what you tracked. Per connected ad
 * platform (Google Ads, Meta Ads, Microsoft Ads) and campaign: the
 * platform's own conversions (click-through and view-through) next to the
 * conversions the site's analytics tracked from that platform's clicks,
 * counted the platform's way — by click date, within `window` after the click.
 *
 * Ours come from conversion events carrying a click ID (full consent only);
 * the click is the first page view with that click ID. Google click IDs are
 * tied to their campaign through click_view, Meta and Microsoft ones through
 * the landing's campaign tag. Ad-cookie acceptance comes from the landing's
 * ad_platform, recorded on every landing page view incl. declined ones.
 *
 * Signed in: Authorization + Organisation (requireMember).
 */
import { getPool } from "./_db.js";
import { requireMember } from "./_member-auth.js";
import { isHeadlineConversionSql } from "./_conversions.js";
import { getEcbRates, fx } from "./_fx.js";
import {
    tryRefreshToken,
    fetchGoogleAdsCampaigns, fetchMetaAdsCampaigns, fetchMicrosoftAdsCampaigns,
    fetchGoogleAdsDailyConversions, fetchMetaAdsDailyConversions, fetchGoogleAdsClickCampaigns,
    fetchGoogleAdsConversionsByAction,
} from "./_ad-platform-fetch.js";
import { PLATFORMS, WINDOWS, compareAds, matchCampaign, weeklyRatios } from "./_ad-compare.js";
import { saveCampaignNames } from "./_campaign-names.js";

const ALLOWED_ORIGINS = [
    "https://www.intastellarconsents.com",
    "https://www.consentsmanagement.com",
    "https://consentsplatform.com",
    "http://localhost:8080",
    "http://localhost:3000",
];
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const VALID_CURRENCIES = new Set(["EUR", "USD", "GBP", "DKK", "SEK", "NOK", "CHF", "PLN", "AUD", "CAD", "SGD"]);
const CAMPAIGNS = { google_ads: fetchGoogleAdsCampaigns, meta_ads: fetchMetaAdsCampaigns, microsoft_ads: fetchMicrosoftAdsCampaigns };
const DAILY = { google_ads: fetchGoogleAdsDailyConversions, meta_ads: fetchMetaAdsDailyConversions };
const CLICK_COL = { google_ads: "gclid", microsoft_ads: "msclkid", meta_ads: "fbclid" };
const missingTable = (err) => { if (/does not exist/.test(err.message)) return { rows: [] }; throw err; };
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

/**
 * Our conversions from ad clicks made in [from, to], one record per
 * conversion and platform, each with its click: when, which session, which
 * campaign tag — and what happened when it was sent back.
 */
export async function oursFromAdClicks(db, siteId, from, toExcl) {
    const maxDays = Math.max(...Object.values(WINDOWS));
    const convTo = addDays(toExcl, maxDays);
    const { rows: convs } = await db.query(
        `SELECT ace.id, ace.received_at, ace.session_id, ace.consent_adv, ace.gclid, ace.msclkid, ace.fbclid,
                ace.utm_campaign, ace.utm_content
           FROM analytics_custom_events ace
           LEFT JOIN analytics_event_defs d ON d.site_id = ace.site_id AND d.name = ace.name
          WHERE ace.site_id = $1 AND ace.received_at >= $2 AND ace.received_at < $3
            AND ace.consent_level = 'full' AND ${isHeadlineConversionSql("ace", "d")}
            AND (ace.gclid IS NOT NULL OR ace.msclkid IS NOT NULL OR ace.fbclid IS NOT NULL)`,
        [siteId, from, convTo],
    );
    if (!convs.length) return [];

    // The click: the first page view carrying each click ID. Looked back a
    // window before `from`, so a click just before the range isn't taken as
    // one inside it.
    const ids = Object.fromEntries(PLATFORMS.map((p) => [p, [...new Set(convs.map((c) => c[CLICK_COL[p]]).filter(Boolean))]]));
    const clickRows = await Promise.all(PLATFORMS.map((p) => ids[p].length
        ? db.query(
            `SELECT ${CLICK_COL[p]} AS id, MIN(received_at) AS at,
                    (ARRAY_AGG(session_id ORDER BY received_at))[1] AS session_id,
                    (ARRAY_AGG(utm_campaign ORDER BY received_at))[1] AS utm_campaign,
                    (ARRAY_AGG(utm_content ORDER BY received_at))[1] AS utm_content
               FROM analytics_events
              WHERE site_id = $1 AND received_at >= $2 AND received_at < $3 AND consent_level = 'full'
                AND ${CLICK_COL[p]} = ANY($4)
              GROUP BY 1`,
            [siteId, addDays(from, -maxDays), convTo, ids[p]],
        ).then((r) => r.rows)
        : []));
    const clicks = Object.fromEntries(PLATFORMS.map((p, i) => [p, new Map(clickRows[i].map((r) => [r.id, r]))]));

    const { rows: pushes } = await db.query(
        `SELECT custom_event_id, platform, status, error_message,
                EXTRACT(EPOCH FROM (pushed_at - conversion_time)) AS delay_sec
           FROM analytics_conversion_pushes
          WHERE site_id = $1 AND custom_event_id = ANY($2)`,
        [siteId, convs.map((c) => c.id)],
    ).catch(missingTable);
    const pushOf = new Map(pushes.map((r) => [`${r.custom_event_id}|${r.platform}`, r]));

    const out = [];
    for (const c of convs) {
        for (const p of PLATFORMS) {
            const id = c[CLICK_COL[p]];
            const click = id && clicks[p].get(id);
            if (!click) continue;
            const clickAt = new Date(click.at);
            if (clickAt.toISOString().slice(0, 10) < from || clickAt >= new Date(`${toExcl}T00:00:00Z`)) continue;
            const push = pushOf.get(`${c.id}|${p}`);
            out.push({
                platform: p,
                clickId: id,
                clickDay: clickAt.toISOString().slice(0, 10),
                deltaSec: (new Date(c.received_at) - clickAt) / 1000,
                sameVisit: !!c.session_id && c.session_id === click.session_id,
                utmCampaign: click.utm_campaign || c.utm_campaign,
                utmContent: click.utm_content || c.utm_content,
                consentAdv: !!c.consent_adv,
                pushStatus: push?.status || null,
                pushError: push?.error_message ? String(push.error_message).slice(0, 120) : null,
                pushDelaySec: push?.delay_sec != null ? Number(push.delay_sec) : null,
            });
        }
    }
    return out;
}

/** Landing page views from each ad platform, and how many accepted ad cookies. */
export async function adConsentByPlatform(db, siteId, from, toExcl) {
    const { rows } = await db.query(
        // A visitor who accepts sends the landing twice: an anonymous row before
        // the choice, then a full one flagged after_minimal. Count it once, or
        // the acceptance rate reads too low.
        `SELECT ad_platform,
                COUNT(*) - COUNT(*) FILTER (WHERE consent_level = 'full' AND after_minimal IS TRUE) AS landings,
                COUNT(*) FILTER (WHERE consent_adv) AS accepted, MIN(received_at) AS since
           FROM analytics_events
          WHERE site_id = $1 AND received_at >= $2 AND received_at < $3 AND ad_platform IS NOT NULL
            AND is_embedded = false AND NOT (is_hosting_ip IS TRUE AND consent_level <> 'full')
          GROUP BY 1`,
        [siteId, from, toExcl],
    ).catch((err) => { if (/column .* does not exist/.test(err.message)) return { rows: [] }; return missingTable(err); });
    return Object.fromEntries(rows.map((r) => [r.ad_platform, { landings: Number(r.landings), accepted: Number(r.accepted), since: r.since }]));
}

/**
 * Conversions of visitors without ad consent that happened in the page load
 * they arrived on from an ad: the tracker sends the platform name only (from
 * the arrival URL, held in memory), no session and no click ID.
 */
export async function declinedSamePage(db, siteId, from, toExcl) {
    const { rows } = await db.query(
        `SELECT ace.ad_platform, COUNT(*) AS n
           FROM analytics_custom_events ace
           LEFT JOIN analytics_event_defs d ON d.site_id = ace.site_id AND d.name = ace.name
          WHERE ace.site_id = $1 AND ace.received_at >= $2 AND ace.received_at < $3
            AND ace.ad_platform IS NOT NULL AND ace.consent_adv IS NOT TRUE AND ace.is_embedded IS NOT TRUE
            AND ${isHeadlineConversionSql("ace", "d")}
          GROUP BY 1`,
        [siteId, from, toExcl],
    ).catch((err) => { if (/column .* does not exist/.test(err.message)) return { rows: [] }; return missingTable(err); });
    return Object.fromEntries(rows.map((r) => [r.ad_platform, Number(r.n)]));
}

// "combined view" (all domains in the header): every domain with an ad connection
export const ALL_DOMAINS = "combined view";

/**
 * One domain's raw inputs for the comparison: the platforms' campaigns and
 * daily claims, our conversions from their ad clicks, ad-cookie consent, and
 * Google's conversion actions. Spend is still in each campaign's own currency.
 * null when the domain has no ad connection (in the platform filter).
 */
async function gatherDomain(db, member, domain, { from, to, toExcl, only }, { fetchers, daily, clickCampaigns, byAction }) {
    const { rows: conns } = await db.query(
        `SELECT * FROM ad_platform_connections
          WHERE organisation_id = $1 AND LOWER(domain) = LOWER($2)
            AND account_id IS NOT NULL AND access_token IS NOT NULL
            AND platform NOT IN ('google_analytics', 'google_search_console')`,
        [member.organisationId, domain],
    ).catch(missingTable);
    if (!conns.length) return null;
    const picked = only.length ? conns.filter((c) => only.includes(c.platform)) : conns;

    const { rows: sites } = await db.query(
        "SELECT id FROM analytics_sites WHERE organisation_id = $1 AND LOWER(domain) = LOWER($2) AND active = true LIMIT 1",
        [member.organisationId, domain],
    );
    const siteId = sites[0]?.id || null;

    const fresh = await Promise.all(picked.map((c) => tryRefreshToken(db, c).catch(() => c)));
    const googleConn = fresh.find((c) => c.platform === "google_ads");
    const [platformRows, dailyRows, ours, consent, declinedConv, googleActions] = await Promise.all([
        Promise.all(fresh.map(async (conn) => {
            const fetcher = fetchers[conn.platform];
            if (!fetcher) return { platform: conn.platform, supported: false, campaigns: [] };
            try {
                return { platform: conn.platform, supported: true, campaigns: await fetcher(conn, from, to) };
            } catch (err) {
                console.error(`[analytics-ad-compare] ${conn.platform}:`, err.message);
                return { platform: conn.platform, supported: true, campaigns: [], error: "The platform didn't answer. Try again, or reconnect it in settings." };
            }
        })),
        Promise.all(fresh.map((conn) => daily[conn.platform]
            ? daily[conn.platform](conn, from, to).then((d) => [conn.platform, d]).catch(() => [conn.platform, null])
            : [conn.platform, null])),
        siteId ? oursFromAdClicks(db, siteId, from, toExcl).then((rows) => rows.filter((r) => picked.some((c) => c.platform === r.platform))) : [],
        siteId ? adConsentByPlatform(db, siteId, from, toExcl) : {},
        siteId ? declinedSamePage(db, siteId, from, toExcl) : {},
        // What Google's claimed number is made of: an imported GA4 goal counts
        // whatever event GA4 marks, which our tracking can never match
        googleConn ? byAction(googleConn, from, to).catch(() => null) : null,
    ]);
    const ourActionId = String(googleConn?.conversion_action || "").split("/").pop();
    const actions = (googleActions || []).map((a) => ({ ...a, domain, ours: !!ourActionId && a.id === ourActionId }));
    for (const [p, n] of Object.entries(declinedConv)) consent[p] = { ...(consent[p] || { landings: 0, accepted: 0 }), declinedConversions: n };

    // Keep campaign names for pages that only see an ID (Live View)
    for (const r of platformRows) {
        if (r.campaigns.length) saveCampaignNames(db, member.organisationId, domain, r.platform, r.campaigns).catch(() => {});
    }

    // Which campaign each of our conversions belongs to
    const googleOurs = ours.filter((o) => o.platform === "google_ads");
    const gclidCampaigns = googleConn && googleOurs.length
        ? await clickCampaigns(googleConn, googleOurs.map((o) => o.clickDay), googleOurs.map((o) => o.clickId)).catch(() => ({}))
        : {};
    const campaignsOf = Object.fromEntries(platformRows.map((r) => [r.platform, r.campaigns]));
    const conversions = ours.map((o) => ({
        ...o,
        campaignId: matchCampaign(campaignsOf[o.platform] || [], {
            utmCampaign: o.utmCampaign, utmContent: o.utmContent, gclidCampaign: o.platform === "google_ads" ? gclidCampaigns[o.clickId] : null,
        }),
    }));
    return { domain, siteId, conns, platformRows, dailyRows, conversions, consent, actions: googleActions ? actions : null };
}

/**
 * Several domains' inputs as one: a platform's campaigns from every domain in
 * one row (ids prefixed with the domain, so two accounts' campaign ids can't
 * collide), conversions and consent added up, daily claims summed per day.
 * With one part, its inputs unchanged.
 */
export function mergeDomainParts(parts) {
    if (parts.length === 1) {
        const [p] = parts;
        return { ...p, platformDaily: Object.fromEntries(p.dailyRows.filter(([, d]) => d)), domains: [p.domain] };
    }
    const rows = new Map();
    const conversions = [];
    const consent = {};
    const platformDaily = {};
    for (const part of parts) {
        const tag = (id) => (id == null ? id : `${part.domain}:${id}`);
        for (const r of part.platformRows) {
            const row = rows.get(r.platform) || rows.set(r.platform, { platform: r.platform, supported: false, campaigns: [], error: null }).get(r.platform);
            row.supported = row.supported || r.supported !== false;
            row.error = row.error || r.error || null;
            row.campaigns.push(...r.campaigns.map((c) => ({ ...c, id: tag(c.id), domain: part.domain })));
        }
        conversions.push(...part.conversions.map((c) => ({ ...c, campaignId: tag(c.campaignId), domain: part.domain })));
        for (const [p, c] of Object.entries(part.consent)) {
            const cur = consent[p] || (consent[p] = { landings: 0, accepted: 0 });
            cur.landings += Number(c.landings || 0);
            cur.accepted += Number(c.accepted || 0);
            if (c.declinedConversions != null) cur.declinedConversions = (cur.declinedConversions || 0) + Number(c.declinedConversions);
            if (c.since && (!cur.since || new Date(c.since) < new Date(cur.since))) cur.since = c.since;
        }
        for (const [p, days] of part.dailyRows) {
            if (!days) continue;
            const out = platformDaily[p] || (platformDaily[p] = {});
            for (const [day, v] of Object.entries(days)) {
                const cur = out[day] || (out[day] = { conversions: 0, viewThrough: 0 });
                cur.conversions += Number(v.conversions || 0);
                cur.viewThrough += Number(v.viewThrough || 0);
            }
        }
    }
    const actionParts = parts.map((p) => p.actions).filter(Boolean);
    return {
        domains: parts.map((p) => p.domain),
        siteId: parts.find((p) => p.siteId)?.siteId || null,
        conns: parts.flatMap((p) => p.conns),
        platformRows: [...rows.values()],
        conversions, consent, platformDaily,
        actions: actionParts.length ? actionParts.flat().sort((a, b) => b.conversions - a.conversions) : null,
    };
}

export async function adCompareReport(db, member, query, { fetchers = CAMPAIGNS, daily = DAILY, clickCampaigns = fetchGoogleAdsClickCampaigns, byAction = fetchGoogleAdsConversionsByAction } = {}) {
    const domain = String(query.domain || "").trim().toLowerCase();
    if (!domain) return { status: 400, body: { error: "domain is required" } };
    const today = new Date().toISOString().slice(0, 10);
    const to = DAY_RE.test(query.to || "") ? query.to : today;
    const from = DAY_RE.test(query.from || "") ? query.from : addDays(to, -29);
    if (from > to) return { status: 400, body: { error: "from must be before to" } };
    const toExcl = addDays(to, 1);
    const window = Object.hasOwn(WINDOWS, query.window) ? query.window : "7d";
    // Only these platforms (the page's platform filter); unknown names are ignored
    const only = String(query.platforms || "").split(",").map((p) => p.trim()).filter((p) => /^[a-z_]{2,32}$/.test(p));

    // All domains: every domain of the organisation with an ad connection
    // (?domains= narrows it to the header's workspace)
    let domainList = [domain];
    if (domain === ALL_DOMAINS) {
        const { rows } = await db.query(
            `SELECT DISTINCT LOWER(domain) AS domain FROM ad_platform_connections
              WHERE organisation_id = $1 AND account_id IS NOT NULL AND access_token IS NOT NULL
                AND platform NOT IN ('google_analytics', 'google_search_console')
              ORDER BY 1`,
            [member.organisationId],
        ).catch(missingTable);
        const wanted = new Set(String(query.domains || "").split(",").map((d) => d.trim().toLowerCase()).filter(Boolean));
        domainList = rows.map((r) => r.domain).filter((d) => !wanted.size || wanted.has(d));
    }
    const deps = { fetchers, daily, clickCampaigns, byAction };
    const parts = (await Promise.all(domainList.map((d) => gatherDomain(db, member, d, { from, to, toExcl, only }, deps)))).filter(Boolean);
    if (!parts.length) return { status: 200, body: { connected: false } };
    const merged = mergeDomainParts(parts);
    const { platformRows, conversions, consent, platformDaily } = merged;

    // Spend in one currency
    const currencies = [...new Set(platformRows.flatMap((r) => r.campaigns.map((c) => c.currency)).filter(Boolean))];
    const asked = String(query.displayCurrency || "").toUpperCase();
    const currency = VALID_CURRENCIES.has(asked) ? asked : currencies[0] || "EUR";
    if (currencies.some((c) => c !== currency)) {
        const rates = await getEcbRates();
        for (const r of platformRows) {
            r.campaigns = r.campaigns.map((c) => ({ ...c, spend: fx(c.spend, c.currency, currency, rates), currency }));
        }
    }

    const report = compareAds({ platformRows, conversions, consent, window });

    const oursByDay = {};
    for (const c of conversions) {
        if (!platformDaily[c.platform]) continue;
        if (window === "visit" ? !c.sameVisit : c.deltaSec > WINDOWS[window] * 86400 || c.deltaSec < 0) continue;
        const m = oursByDay[c.platform] || (oursByDay[c.platform] = {});
        m[c.clickDay] = (m[c.clickDay] || 0) + 1;
    }
    for (const p of Object.keys(platformDaily)) oursByDay[p] = oursByDay[p] || {};

    const consentSince = Object.values(consent).map((c) => c.since).filter(Boolean).sort()[0] || null;
    return {
        status: 200,
        body: {
            connected: true,
            noSite: !merged.siteId,
            domain, from, to, window, currency,
            // Which domains this covers (several for all domains)
            domains: merged.domains,
            platformsConnected: [...new Set(merged.conns.map((c) => c.platform))],
            // The last days' clicks haven't had the whole window to convert yet
            openDays: Math.max(0, Math.min(WINDOWS[window], WINDOWS[window] - Math.round((Date.parse(today) - Date.parse(to)) / 86400000))),
            consentSince,
            conversionActions: merged.actions ? { google_ads: merged.actions } : {},
            ...report,
            weekly: weeklyRatios(platformDaily, oursByDay, from, to),
        },
    };
}

export default async function handler(req, res) {
    const origin = req.headers.origin || "";
    if (ALLOWED_ORIGINS.includes(origin)) {
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Vary", "Origin");
    }
    res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Organisation, X-User-Email, ExcludeBots, Content-Type");
    res.setHeader("Cache-Control", "no-store");
    if (req.method === "OPTIONS") return res.status(204).end();
    if (req.method !== "GET") {
        res.setHeader("Allow", "GET");
        return res.status(405).json({ error: "Method not allowed" });
    }
    const member = await requireMember(req);
    if (member.error) return res.status(member.status).json({ error: member.error });
    try {
        const out = await adCompareReport(getPool(), member, req.query || {});
        return res.status(out.status).json(out.body);
    } catch (err) {
        console.error("[analytics-ad-compare]", err.message);
        return res.status(500).json({ error: "Request failed" });
    }
}
