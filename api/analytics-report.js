/**
 * GET /api/analytics-report?domain=<domain>&from=<YYYY-MM-DD>&to=<YYYY-MM-DD>
 *
 * Returns aggregated first-party analytics for a domain over a date range.
 * Requires: Authorization: Bearer <token>   Organisation: <org_id>
 */

import { INDUSTRY_BENCHMARKS } from "./_industry-benchmarks.js";
import { getPool } from "./_db.js";
import { selfReferralClause, noiseReferralClause, getApprovedDomains, isValidHostname, getInternalTags, internalTagClause } from "./_self-referral.js";
import { isHeadlineConversionSql, classifyTier, formLeadTypeSql, excludedFormSql } from "./_conversions.js";
import { validateJwt, withMembership } from "./_member-auth.js";
import { modelSiteTraffic, referrerGroupSql } from "./_modelled-traffic.js";
import { importedHistory } from "./_ga4-import.js";
import pg from "pg";
const ALLOWED_ORIGINS = [
    "https://www.intastellarconsents.com",
    "https://www.consentsmanagement.com",
    "https://analytics.consentsmanagement.com",
    "https://consentsplatform.com",
    "http://localhost:8080",
    "http://localhost:3000",
];

function setCors(req, res) {
    const origin = req.headers.origin || "";
    if (ALLOWED_ORIGINS.includes(origin)) res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Access-Control-Allow-Methods", "GET,OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Authorization,Organisation,Content-Type,ExcludeBots");
}

function safeDate(str, fallback) {
    const d = new Date(str);
    return isNaN(d.getTime()) ? fallback : d.toISOString().slice(0, 10);
}

// Bare SQL clause (no "AND" prefix) excluding embedded-context pageviews by
// default — see docs/analytics-audit-plan.md item 1. Exported so the one
// rule behind both the EMBED_FILTER string and the segClauses entry below
// can be tested directly instead of duplicated as two magic strings.
export function embeddedClause(includeEmbedded) {
    return includeEmbedded ? null : "is_embedded = false";
}

// Estimates the "true" unfiltered visitor count from the full-consent
// fraction. Not derived from the consent platform's own DB (which lives on
// a separate server); computed entirely from the consent_level field
// captured in analytics_events at event time. Exported (and extracted out
// of the inline IIFE it used to be) so the percent-vs-fraction scale is
// directly testable — see docs/analytics-audit-plan.md item 6: this used
// to return `consentRate` as a raw 0-1 fraction while every other consumer
// of formatPercent() expects a 0-100 percent, so the estimator rendered
// "0.3%" instead of "27.3%" for the exact same underlying ratio the KPI
// card showed correctly.
export function computeConsentImpact(totalsRow, dailyRows) {
    const t = totalsRow || {};
    const full = Number(t.full_count || 0);
    const totalObs = Number(t.total || 0);
    // Fraction (0-1) — used for the estimation math below, which needs a
    // divisor, not a display value.
    const consentRateFraction = totalObs > 0 ? full / totalObs : 0;
    const uniqueSess = Number(t.unique_sessions || 0);
    return {
        // Percent-scaled (0-100), matching totals.consentRate's contract.
        consentRate: Math.round(consentRateFraction * 1000) / 10,
        observedSessions: uniqueSess,
        estimatedTrue: consentRateFraction > 0 ? Math.round(uniqueSess / consentRateFraction) : null,
        dailyEstimates: (dailyRows || []).map(r => {
            const d_full = Number(r.full_count || 0);
            const d_total = Number(r.minimal || 0) + d_full;
            const d_rate = d_total > 0 ? d_full / d_total : consentRateFraction;
            return {
                date: r.date,
                estimated: d_rate > 0 ? Math.round(d_full / d_rate) : d_total,
            };
        }),
    };
}

/**
 * The channel rules (organic / paid / paid_social / referral / direct) for a
 * site, as SQL over analytics_events columns — one definition for this
 * report, the traffic model and analytics-explain.js.
 */
export function channelSql(domain, approvedDomains, internalTags = []) {
    // Channel segment maps to UTM+referrer conditions (no user text in SQL).
    const META_SOURCE_PATTERN = `'^(fb|facebook|ig|instagram|msg|messenger|an)$'`;
    // The site's own domain (any subdomain) and any explicitly-approved
    // cross-site domain (e.g. a booking widget host) is never a real
    // "referral" — see docs/analytics-audit-plan.md item 2. Nor is dev/local
    // or referrer-spam noise — see item 3.
    const SELF_REFERRAL = selfReferralClause(domain, approvedDomains);
    const NOISE_REFERRAL = noiseReferralClause();
    // Google/Microsoft/Meta auto-append a click ID to the landing URL on
    // every ad click regardless of whether the advertiser also set UTM
    // tags (captured into analytics_events by api/a.js). Without this,
    // UTM-less ad clicks fall through to "organic" (Google Ads search
    // clicks commonly still carry referrer_host=google.com with no UTM,
    // matching the organic referrer regex below) or "direct" — silently
    // undercounting paid. See MarketingReconciliationPanel.js's identical
    // "gclid-unmatched" problem on the UTM-only reconciliation side.
    const HAS_CLICK_ID = `(gclid IS NOT NULL OR msclkid IS NOT NULL OR fbclid IS NOT NULL)`;
    // UTM tags on the site's own links (a header banner tagged "Booking2026",
    // a link from the main site to its booking portal): the page was reached
    // from the site itself or an approved domain, with no ad click id. Such a
    // tag says which link was clicked, not where the visitor came from — it
    // isn't a campaign and counts as direct.
    // Also any of the tags listed in settings (internalTagClause) — those arrive
    // without a referrer when the site sends no-referrer.
    const INTERNAL_UTM = `(NOT ${HAS_CLICK_ID} AND ((COALESCE(referrer_host,'')!='' AND ${SELF_REFERRAL}) OR ${internalTagClause(internalTags)}))`;
    const CHANNEL_SQL = {
        organic:     `(NOT ${HAS_CLICK_ID} AND NOT ${INTERNAL_UTM} AND (utm_medium = 'organic' OR (COALESCE(utm_medium,'')='' AND COALESCE(utm_source,'')='' AND referrer_host ~* '(google|bing|duckduckgo|yahoo|baidu|yandex|ecosia)\\.')))`,
        paid:        `(NOT ${INTERNAL_UTM} AND (utm_medium ~* '^(cpc|ppc|paid|cpm|display)' OR (COALESCE(utm_source,'')!='' AND COALESCE(utm_medium,'') NOT IN ('organic','') AND utm_source !~* ${META_SOURCE_PATTERN}) OR (COALESCE(utm_source,'')='' AND (gclid IS NOT NULL OR msclkid IS NOT NULL))))`,
        paid_social: `(NOT ${INTERNAL_UTM} AND (utm_source ~* ${META_SOURCE_PATTERN} OR (COALESCE(utm_source,'')='' AND fbclid IS NOT NULL)))`,
        referral:    `(COALESCE(referrer_host,'')!='' AND COALESCE(utm_source,'')='' AND COALESCE(utm_medium,'')='' AND NOT ${HAS_CLICK_ID} AND NOT ${SELF_REFERRAL} AND NOT ${NOISE_REFERRAL})`,
        direct:      `(${INTERNAL_UTM} OR ((COALESCE(referrer_host,'')='' OR ${SELF_REFERRAL} OR ${NOISE_REFERRAL}) AND COALESCE(utm_source,'')='' AND COALESCE(utm_medium,'')='' AND NOT ${HAS_CLICK_ID}))`,
    };
    // The campaign tag of a row, unless it's one of the site's own links
    const CAMPAIGN = (col = "utm_campaign") => `(CASE WHEN ${INTERNAL_UTM} THEN NULL ELSE NULLIF(TRIM(${col}), '') END)`;

    // A row's channel — one definition for the Channels table and the
    // traffic model (_modelled-traffic.js), so the two can't drift apart.
    const CHANNEL_CASE = `CASE
                    WHEN ${CHANNEL_SQL.organic}     THEN 'organic'
                    WHEN ${CHANNEL_SQL.paid_social} THEN 'paid_social'
                    WHEN ${CHANNEL_SQL.paid}         THEN 'paid'
                    WHEN ${CHANNEL_SQL.referral}     THEN 'referral'
                    ELSE 'direct'
                END`;
    return { SELF_REFERRAL, NOISE_REFERRAL, CHANNEL_SQL, CHANNEL_CASE, INTERNAL_UTM, CAMPAIGN };
}

/**
 * A custom-dimension segment (seg_dim_key / seg_dim_value) → SQL clause or
 * null. The key must be a dimension name (a-z, 0-9, _); the value is quoted
 * with pg's escapeLiteral — this clause joins text-built SQL (segAnd).
 */
export function dimensionClause(key, value) {
    const k = String(key || "");
    const v = String(value ?? "");
    if (!/^[a-z0-9_]{1,32}$/.test(k) || !v || v.length > 100) return null;
    return `custom_dims->>'${k}' = ${pg.escapeLiteral(v)}`;
}

// The estimator's figures from the stratified model when it ran (same totals
// the Channels / Top pages columns use), so the dashboard shows one number.
export function withModel(impact, modelled) {
    if (!modelled) return { ...impact, method: "site-rate" };
    return {
        ...impact,
        method: modelled.method,
        observedSessions: modelled.observedSessions,
        estimatedTrue: modelled.sessions,
        coverage: Math.round(modelled.coverage * 1000) / 10,
        dailyEstimates: impact.dailyEstimates.map(d => ({ date: d.date, estimated: modelled.daily[d.date] ?? 0 })),
    };
}

// utm_campaign is whatever literal text was in the visitor's landing URL —
// we only capture it, never generate or template it ourselves. Two common
// garbage-in cases from misconfigured ad platforms: (1) an unsubstituted
// tracking-template macro like Google/Bing ValueTrack's "{campaignname}"
// (the advertiser's own ad platform failed to fill it in before appending it
// to the destination URL — nothing on our side to "fix", it's already
// broken by the time it reaches us), and (2) a bare numeric platform
// campaign ID used in place of a name. Neither is meaningful to a human
// reading this table, so label both instead of showing the raw value.
function humanizeCampaign(raw) {
    const v = (raw || "").trim();
    if (!v) return null;
    if (/[{}]/.test(v) || /%7[bB]/.test(v)) return "Unresolved campaign tag";
    if (/^\d+$/.test(v)) return `Unnamed campaign (ID: ${v})`;
    return v;
}

async function handler(req, res) {
    try {
        return await _handler(req, res);
    } catch (err) {
        console.error("[analytics-report] unhandled error:", err?.message, err?.stack);
        return res.status(500).json({ error: "Internal server error", message: err?.message });
    }
}

async function _handler(req, res) {
    setCors(req, res);
    if (req.method === "OPTIONS") return res.status(204).end();
    if (req.method !== "GET") return res.status(405).end();

    const jwt = validateJwt(req.headers.authorization);
    if (!jwt) return res.status(401).json({ error: "Unauthorized" });

    const orgId = parseInt(req.headers.organisation || "", 10);
    if (!orgId) return res.status(400).json({ error: "Organisation header required" });

    const domain = (req.query.domain || "").trim().toLowerCase();
    if (!domain) return res.status(400).json({ error: "domain is required" });

    const today = new Date().toISOString().slice(0, 10);
    const thirtyAgo = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
    const fromDate = safeDate(req.query.from, thirtyAgo);
    const toDate   = safeDate(req.query.to,   today);

    // Inclusive end: add 1 day so "toDate" includes the full day
    const toDateExclusive = new Date(new Date(toDate).getTime() + 86400000).toISOString().slice(0, 10);

    const db = getPool();

    // Look up site key for this org+domain
    const { rows: siteRows } = await db.query(
        `SELECT id, lead_quality_enabled, lead_require_engaged, lead_qualifying_pages, lead_qualifying_events, industry
         FROM analytics_sites WHERE organisation_id = $1 AND LOWER(domain) = LOWER($2) AND active = true LIMIT 1`,
        [orgId, domain]
    ).catch(() => ({ rows: [] }));

    if (!siteRows.length) {
        return res.status(200).json({ noSiteKey: true });
    }

    const siteId = siteRows[0].id;
    const approvedDomains = await getApprovedDomains(db, siteId);
    const leadQualityEnabled = siteRows[0].lead_quality_enabled === true;
    const leadRequireEngaged = siteRows[0].lead_require_engaged !== false;
    const leadQualifyingPages = Array.isArray(siteRows[0].lead_qualifying_pages) ? siteRows[0].lead_qualifying_pages : [];
    const leadQualifyingEvents = Array.isArray(siteRows[0].lead_qualifying_events) ? siteRows[0].lead_qualifying_events : [];
    const industry = siteRows[0].industry || null;
    const industryBenchmark = industry && INDUSTRY_BENCHMARKS[industry]
        ? { industry, label: INDUSTRY_BENCHMARKS[industry].label, consentRatePct: INDUSTRY_BENCHMARKS[industry].consentRatePct }
        : null;

    // Optional segment filters — validated against fixed enums so string interpolation
    // into SQL is safe (no user-controlled text reaches the query string).
    const VALID_DEVICES  = new Set(["desktop", "tablet", "mobile", "other"]);
    const VALID_CHANNELS = new Set(["organic", "paid", "paid_social", "direct", "referral"]);
    const VALID_CONSENTS = new Set(["full", "minimal"]);
    const rawCountry = (req.query.seg_country || "").trim().toUpperCase();

    const segDevice  = VALID_DEVICES.has(req.query.seg_device)  ? req.query.seg_device  : null;
    const segCountry = /^[A-Z]{2}$/.test(rawCountry)           ? rawCountry             : null;
    const segChannel = VALID_CHANNELS.has(req.query.seg_channel) ? req.query.seg_channel : null;
    const segConsent = VALID_CONSENTS.has(req.query.seg_consent) ? req.query.seg_consent : null;
    // Custom dimension (consented page views only — see a.js sanitizeDims).
    const segDim = dimensionClause(req.query.seg_dim_key, req.query.seg_dim_value);

    const { SELF_REFERRAL, NOISE_REFERRAL, CHANNEL_SQL, CHANNEL_CASE } = channelSql(domain, approvedDomains, await getInternalTags(db, siteId));

    // Embedded-context pageviews (a booking widget or similar preloaded as an
    // iframe on every page, firing its own pageviews under the same site key)
    // are excluded from pageview/session/bounce/time-on-page by default — see
    // docs/analytics-audit-plan.md item 1. ?includeEmbedded=1 opts back in for
    // before/after comparison; the row itself is never dropped from the DB.
    const includeEmbedded = req.query.includeEmbedded === "1";
    const embedClause = embeddedClause(includeEmbedded);
    // Shared "Exclude suspected bots" preference (src/Functions/botFilter.js,
    // ExcludeBots header, on unless "0"). A suspected bot = a pageview from a
    // hosting / data-centre IP *without* full consent: crawlers on Google,
    // AWS, Tencent, Hetzner… never accept the banner, while people behind
    // iCloud Private Relay or a VPN (Cloudflare, Akamai, M247 exits) often
    // do — accepting is a human action, so those stay counted. Rides along
    // with EMBED_FILTER, which every analytics_events aggregate already
    // carries (custom events and clicks have no is_hosting_ip and stay as-is).
    const excludeBots = String(req.headers.excludebots ?? "1") !== "0";
    const botClause = excludeBots ? "NOT (is_hosting_ip IS TRUE AND consent_level <> 'full')" : null;
    const rowFilters = [embedClause, botClause].filter(Boolean);
    const EMBED_FILTER = rowFilters.length ? `AND ${rowFilters.join(" AND ")}` : "";

    // Every report counts the whole site by default: its own host, its
    // subdomains and every *approved* foreign domain (a booking portal, other
    // language domains) — the same traffic Sales and Conversions count, so a
    // session total means one thing on every page. Top pages keep the host
    // apart (the same path can exist on several domains). ?host=<one host>
    // narrows every query to that host. (Before, the default was the site's
    // own host only and ?includeForeignHosts=1 opted in to the rest — that
    // made Overview show 3,142 sessions where Sales showed 20,370.)
    const hostParam = String(req.query.host || "").trim().toLowerCase();
    const ownHostClause = hostParam && isValidHostname(hostParam)
        ? `page_host = '${hostParam}'`
        : null;
    const OWN_HOST_FILTER = ownHostClause ? `AND ${ownHostClause}` : "";

    // Extra WHERE clauses injected into analytics_events queries.
    const segClauses = [
        segDevice  ? `device_type = '${segDevice}'`   : null,
        segCountry ? `country_code = '${segCountry}'` : null,
        segConsent ? `consent_level = '${segConsent}'` : null,
        segChannel ? CHANNEL_SQL[segChannel]           : null,
        segDim,
        embedClause,
        botClause,
        ownHostClause,
    ].filter(Boolean);
    const segAnd = segClauses.length ? "AND " + segClauses.join(" AND ") : "";

    // Run all aggregations in parallel
    const [totalsRes, dailyRes, pagesRes, countriesRes, devicesRes,
           browsersRes, consentRes, utmRes, referrersRes, hostsRes, conversionsRes, eventDefsRes,
           conversionCountriesRes, convertedSessionsRes,
           osRes, screensRes, languagesRes, timezonesRes, engagedRes, leadRes,
           pageEngagementRes, newVsReturningRes, lastTouchByChannelRes,
           revenueRes, dailyEngagedRes, funnelRes, channelsRes] = await Promise.all([

        // Sessions count consenting visitors only (consent_level 'full'). Rows
        // without consent carried a session id until 2026-11-12 and don't since,
        // so counting them made any comparison across that date fall (-59%)
        // while page views rose. The Sessions card shows the modelled figure
        // (modelled.sessions), which adds the visitors who declined.
        db.query(`
            SELECT
                COUNT(*)                                                        AS total,
                COUNT(*) FILTER (WHERE consent_level = 'minimal')              AS minimal,
                COUNT(*) FILTER (WHERE consent_level = 'full')                 AS full_count,
                COUNT(DISTINCT session_id) FILTER (WHERE session_id IS NOT NULL AND consent_level = 'full') AS unique_sessions,
                COUNT(*) FILTER (WHERE consent_stat = true)                    AS stat_yes,
                COUNT(*) FILTER (WHERE consent_stat = false OR consent_stat IS NULL) AS stat_no
            FROM analytics_events
            WHERE site_id = $1 AND received_at >= $2 AND received_at < $3 ${segAnd}`,
            [siteId, fromDate, toDateExclusive]
        ),

        db.query(`
            SELECT
                TO_CHAR(DATE_TRUNC('day', received_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS date,
                COUNT(*) FILTER (WHERE consent_level = 'minimal')  AS minimal,
                COUNT(*) FILTER (WHERE consent_level = 'full')     AS full_count,
                COUNT(DISTINCT session_id) FILTER (WHERE session_id IS NOT NULL AND consent_level = 'full') AS unique_sessions
            FROM analytics_events
            WHERE site_id = $1 AND received_at >= $2 AND received_at < $3 ${segAnd}
            GROUP BY 1 ORDER BY 1`,
            [siteId, fromDate, toDateExclusive]
        ),

        // Excludes /api/* and static-asset paths — a tracking beacon can end up
        // logging a non-content pathname (e.g. a visitor landing on
        // /api/ab-test-proxy while a url_split Page Experiment variant proxies
        // their real page through that route) which otherwise pollutes "top
        // pages" with routes nobody actually reads as a page.
        db.query(`
            SELECT
                page_host,
                pathname,
                COUNT(*)                                                          AS views,
                COUNT(DISTINCT session_id) FILTER (WHERE session_id IS NOT NULL AND consent_level = 'full') AS sessions
            FROM analytics_events
            WHERE site_id = $1 AND received_at >= $2 AND received_at < $3 ${segAnd}
              AND pathname !~* '^/api/'
              AND pathname !~* '\\.(js|css|json|xml|txt|map|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|eot|pdf)$'
            GROUP BY page_host, pathname ORDER BY views DESC LIMIT 20`,
            [siteId, fromDate, toDateExclusive]
        ),

        db.query(`
            SELECT country_code, COUNT(*) AS events
            FROM analytics_events
            WHERE site_id = $1 AND received_at >= $2 AND received_at < $3 ${segAnd}
              AND country_code IS NOT NULL
            GROUP BY country_code ORDER BY events DESC LIMIT 15`,
            [siteId, fromDate, toDateExclusive]
        ),

        db.query(`
            SELECT device_type, COUNT(*) AS events
            FROM analytics_events
            WHERE site_id = $1 AND received_at >= $2 AND received_at < $3 ${segAnd}
              AND device_type IS NOT NULL
            GROUP BY device_type ORDER BY events DESC`,
            [siteId, fromDate, toDateExclusive]
        ),

        db.query(`
            SELECT browser_family, COUNT(*) AS events
            FROM analytics_events
            WHERE site_id = $1 AND consent_level = 'full'
              AND received_at >= $2 AND received_at < $3 ${segAnd}
              AND browser_family IS NOT NULL AND browser_family != 'other'
            GROUP BY browser_family ORDER BY events DESC LIMIT 8`,
            [siteId, fromDate, toDateExclusive]
        ),

        db.query(`
            SELECT
                COUNT(*) FILTER (WHERE consent_stat = true)  AS stat_yes,
                COUNT(*) FILTER (WHERE consent_stat = false) AS stat_no,
                COUNT(*) FILTER (WHERE consent_func = true)  AS func_yes,
                COUNT(*) FILTER (WHERE consent_func = false) AS func_no,
                COUNT(*) FILTER (WHERE consent_adv  = true)  AS adv_yes,
                COUNT(*) FILTER (WHERE consent_adv  = false) AS adv_no
            FROM analytics_events
            WHERE site_id = $1 AND received_at >= $2 AND received_at < $3 ${EMBED_FILTER}`,
            [siteId, fromDate, toDateExclusive]
        ),

        db.query(`
            SELECT utm_source, utm_medium, utm_campaign, COUNT(*) AS events
            FROM analytics_events
            WHERE site_id = $1 AND consent_level = 'full'
              AND received_at >= $2 AND received_at < $3 ${segAnd}
              AND utm_source IS NOT NULL AND utm_source != ''
            GROUP BY utm_source, utm_medium, utm_campaign ORDER BY events DESC LIMIT 20`,
            [siteId, fromDate, toDateExclusive]
        ),

        // Referrers — where visitors came from regardless of UTM tagging (a
        // third-party site linking in, a social share, a search result with
        // no UTM, etc). Un-referred traffic is grouped as "(direct)", same
        // convention most analytics tools use, so this one table gives the
        // full referral/direct picture rather than just the tagged slice.
        // Self-referrals (the site's own domain/subdomains, or an approved
        // cross-site domain) fold into "(direct)" too, instead of showing up
        // as if a third party had linked in — see item 2.
        db.query(`
            SELECT CASE WHEN COALESCE(referrer_host, '') = '' OR ${SELF_REFERRAL} OR ${NOISE_REFERRAL}
                        THEN '(direct)' ELSE referrer_host END AS referrer,
                   COUNT(*)                                                          AS events,
                   COUNT(DISTINCT session_id) FILTER (WHERE session_id IS NOT NULL AND consent_level = 'full')  AS sessions
            FROM analytics_events
            WHERE site_id = $1
              AND received_at >= $2 AND received_at < $3 ${segAnd}
            GROUP BY referrer ORDER BY events DESC LIMIT 20`,
            [siteId, fromDate, toDateExclusive]
        ).catch((err) => {
            if (err?.message?.includes("does not exist")) return { rows: [] };
            throw err;
        }),

        // Hosts — the hostname the embed actually ran on (location.hostname),
        // not the site's registered domain. Normally a single row matching
        // `domain`, but a site key embedded on a booking widget / white-label
        // subdomain (e.g. a booking system on a different host than the main
        // site) shows up here as separate cross-site traffic under the same
        // site key, which referrer_host/topPages alone wouldn't surface.
        db.query(`
            SELECT COALESCE(page_host, '(unknown)') AS host,
                   COUNT(*)                                                          AS events,
                   COUNT(DISTINCT session_id) FILTER (WHERE session_id IS NOT NULL AND consent_level = 'full')  AS sessions
            FROM analytics_events
            WHERE site_id = $1 AND received_at >= $2 AND received_at < $3
            GROUP BY host ORDER BY events DESC LIMIT 20`,
            [siteId, fromDate, toDateExclusive]
        ).catch((err) => {
            if (err?.message?.includes("does not exist")) return { rows: [] };
            throw err;
        }),

        // Form submits are split by their form's goal (analytics_form_goals):
        // one row per lead type ("Demo", "Trial"), one for forms marked "not
        // a lead", and the rest as plain form submissions.
        db.query(`
            SELECT
                ace.name,
                ${formLeadTypeSql("ace")}                                         AS lead_type,
                (ace.name = 'form_submit' AND ${excludedFormSql("ace")})         AS excluded_form,
                COUNT(*)                                                          AS count,
                COUNT(*) FILTER (WHERE ace.consent_level = 'full')               AS linked_count,
                COALESCE(SUM(ace.value_cents), 0)                                 AS value_cents,
                (ARRAY_AGG(ace.currency) FILTER (WHERE ace.currency IS NOT NULL))[1] AS currency
            FROM analytics_custom_events ace
            WHERE ace.site_id = $1 AND ace.received_at >= $2 AND ace.received_at < $3
            GROUP BY 1, 2, 3 ORDER BY count DESC LIMIT 40`,
            [siteId, fromDate, toDateExclusive]
        ).catch((err) => {
            if (err?.message?.includes("does not exist")) return { rows: [] };
            throw err;
        }),

        db.query(`
            SELECT name, kind, label FROM analytics_event_defs WHERE site_id = $1`,
            [siteId]
        ).catch((err) => {
            if (err?.message?.includes("does not exist")) return { rows: [] };
            throw err;
        }),

        // Where conversions happen geographically — same {code, events} shape
        // as the general `countries` query so AnalyticsWorldMap can reuse it.
        db.query(`
            SELECT country_code, COUNT(*) AS events
            FROM analytics_custom_events
            WHERE site_id = $1 AND received_at >= $2 AND received_at < $3
              AND country_code IS NOT NULL
            GROUP BY country_code ORDER BY events DESC LIMIT 15`,
            [siteId, fromDate, toDateExclusive]
        ).catch((err) => {
            if (err?.message?.includes("does not exist")) return { rows: [] };
            throw err;
        }),

        // Distinct sessions that fired at least one headline conversion
        // (tier 'lead' or 'sale') — the numerator for conversion rate
        // (denominator is unique_sessions above). Previously counted a
        // session as "converted" for firing ANY custom event at all,
        // including auto-collected telemetry like scroll_depth/page_load —
        // see docs/analytics-audit-plan.md item 5.
        db.query(`
            SELECT COUNT(DISTINCT ace.session_id) AS converted
            FROM analytics_custom_events ace
            LEFT JOIN analytics_event_defs d ON d.site_id = ace.site_id AND d.name = ace.name
            WHERE ace.site_id = $1 AND ace.session_id IS NOT NULL
              AND ace.received_at >= $2 AND ace.received_at < $3
              AND ${isHeadlineConversionSql("ace", "d")}`,
            [siteId, fromDate, toDateExclusive]
        ).catch((err) => {
            if (err?.message?.includes("does not exist")) return { rows: [] };
            throw err;
        }),

        db.query(`
            SELECT os_family, COUNT(*) AS events
            FROM analytics_events
            WHERE site_id = $1 AND consent_level = 'full'
              AND received_at >= $2 AND received_at < $3 ${EMBED_FILTER}
              AND os_family IS NOT NULL AND os_family != 'other'
            GROUP BY os_family ORDER BY events DESC LIMIT 8`,
            [siteId, fromDate, toDateExclusive]
        ),

        db.query(`
            SELECT screen_width, screen_height, COUNT(*) AS events
            FROM analytics_events
            WHERE site_id = $1 AND consent_level = 'full'
              AND received_at >= $2 AND received_at < $3 ${EMBED_FILTER}
              AND screen_width IS NOT NULL
            GROUP BY screen_width, screen_height ORDER BY events DESC LIMIT 10`,
            [siteId, fromDate, toDateExclusive]
        ),

        db.query(`
            SELECT language, COUNT(*) AS events
            FROM analytics_events
            WHERE site_id = $1 AND consent_level = 'full'
              AND received_at >= $2 AND received_at < $3 ${EMBED_FILTER}
              AND language IS NOT NULL AND language != ''
            GROUP BY language ORDER BY events DESC LIMIT 15`,
            [siteId, fromDate, toDateExclusive]
        ),

        db.query(`
            SELECT timezone, COUNT(*) AS events
            FROM analytics_events
            WHERE site_id = $1 AND consent_level = 'full'
              AND received_at >= $2 AND received_at < $3 ${EMBED_FILTER}
              AND timezone IS NOT NULL AND timezone != ''
            GROUP BY timezone ORDER BY events DESC LIMIT 15`,
            [siteId, fromDate, toDateExclusive]
        ),

        // "Active users" — distinct sessions that actually engaged, not just
        // showed up: lasted >=10s (the standard "engaged session" threshold),
        // viewed more than one page, or clicked something. Filters out instant
        // bounces / bot-like single-ping visits that slipped past detectBot().
        db.query(`
            WITH session_stats AS (
                SELECT session_id, MAX(duration_sec) AS max_duration, COUNT(*) AS pageviews
                FROM analytics_events
                WHERE site_id = $1 AND consent_level = 'full'
                  AND received_at >= $2 AND received_at < $3 ${EMBED_FILTER} ${OWN_HOST_FILTER}
                  AND session_id IS NOT NULL
                GROUP BY session_id
            )
            SELECT COUNT(*) AS engaged
            FROM session_stats s
            WHERE s.max_duration >= 10
               OR s.pageviews > 1
               OR EXISTS (
                    SELECT 1 FROM analytics_clicks c
                    WHERE c.site_id = $1 AND c.session_id = s.session_id
                      AND c.received_at >= $2 AND c.received_at < $3
               )`,
            [siteId, fromDate, toDateExclusive]
        ).catch((err) => {
            if (err?.message?.includes("does not exist")) return { rows: [] };
            throw err;
        }),

        // "Quality leads" — only computed when the site has configured it
        // (see Settings > Analytics Script > Lead quality). A session counts
        // when it's engaged (same criteria as engagedUsers, skipped if the
        // site didn't require it) AND it either visited one of the
        // configured pages or fired one of the configured events. Empty
        // page/event lists mean "no sessions qualify" here, not "everyone
        // qualifies" — lead quality has to actually be configured to count.
        leadQualityEnabled
            ? db.query(`
                WITH session_stats AS (
                    SELECT session_id, MAX(duration_sec) AS max_duration, COUNT(*) AS pageviews
                    FROM analytics_events
                    WHERE site_id = $1 AND consent_level = 'full'
                      AND received_at >= $2 AND received_at < $3 ${EMBED_FILTER} ${OWN_HOST_FILTER}
                      AND session_id IS NOT NULL
                    GROUP BY session_id
                )
                SELECT COUNT(*) AS leads
                FROM session_stats s
                WHERE ($4::boolean = false
                       OR s.max_duration >= 10
                       OR s.pageviews > 1
                       OR EXISTS (SELECT 1 FROM analytics_clicks c
                                  WHERE c.site_id = $1 AND c.session_id = s.session_id
                                    AND c.received_at >= $2 AND c.received_at < $3))
                  AND (
                    (cardinality($5::text[]) > 0 AND EXISTS (
                        SELECT 1 FROM analytics_events pe
                        WHERE pe.site_id = $1 AND pe.session_id = s.session_id
                          AND pe.pathname = ANY($5) AND pe.received_at >= $2 AND pe.received_at < $3 ${EMBED_FILTER}))
                    OR
                    (cardinality($6::text[]) > 0 AND EXISTS (
                        SELECT 1 FROM analytics_custom_events ce
                        WHERE ce.site_id = $1 AND ce.session_id = s.session_id
                          AND ce.name = ANY($6) AND ce.received_at >= $2 AND ce.received_at < $3))
                  )`,
                [siteId, fromDate, toDateExclusive, leadRequireEngaged, leadQualifyingPages, leadQualifyingEvents]
            ).catch((err) => {
                if (err?.message?.includes("does not exist")) return { rows: [] };
                throw err;
            })
            : Promise.resolve({ rows: [] }),

        // Per-page engagement — bounce rate, exit rate, avg time on page.
        // Session-linked (full-consent) events only, same as Campaigns/
        // Referrers/Hosts above — minimal pageviews carry no session_id, so
        // there's no way to tell whether one was the only page a visitor saw
        // (bounce) or the last one before they left (exit) without a session
        // to reconstruct that sequence from.
        //
        // bounce_sessions used to mean ONLY "session had exactly one
        // pageview" — a different, narrower definition than engagedRes'
        // sitewide "engaged" criteria (>=10s OR >1 pageview OR a click).
        // That mismatch is exactly why Overview's "no engagement" % and a
        // page's own "bounce rate" could read as contradictory for the
        // same traffic (a 45s single-pageview session with a click counted
        // as "engaged" sitewide but "bounced" on its page). bounce_sessions
        // here is now literally 1 - engaged (same session-level criteria as
        // engagedRes, same methodology GA4 itself uses for "bounce rate"
        // post-2023), so the two numbers are directly comparable.
        db.query(`
            WITH session_stats AS (
                SELECT session_id, MAX(duration_sec) AS max_duration, COUNT(*) AS pageviews
                FROM analytics_events
                WHERE site_id = $1 AND received_at >= $2 AND received_at < $3 ${EMBED_FILTER} ${OWN_HOST_FILTER}
                  AND session_id IS NOT NULL
                GROUP BY session_id
            ),
            session_engaged AS (
                SELECT s.session_id,
                       (s.max_duration >= 10 OR s.pageviews > 1 OR EXISTS (
                           SELECT 1 FROM analytics_clicks c
                           WHERE c.site_id = $1 AND c.session_id = s.session_id
                             AND c.received_at >= $2 AND c.received_at < $3
                       )) AS engaged
                FROM session_stats s
            ),
            session_pageviews AS (
                SELECT session_id, page_host, pathname, duration_sec,
                       ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY received_at DESC) AS rn_from_end
                FROM analytics_events
                WHERE site_id = $1 AND session_id IS NOT NULL
                  AND received_at >= $2 AND received_at < $3 ${EMBED_FILTER} ${OWN_HOST_FILTER}
                  AND pathname !~* '^/api/'
                  AND pathname !~* '\\.(js|css|json|xml|txt|map|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|eot|pdf)$'
            )
            SELECT
                sp.page_host,
                sp.pathname,
                COUNT(DISTINCT sp.session_id)                                       AS sessions,
                COUNT(DISTINCT sp.session_id) FILTER (WHERE NOT se.engaged)         AS bounce_sessions,
                COUNT(DISTINCT sp.session_id) FILTER (WHERE sp.rn_from_end = 1)      AS exit_sessions,
                AVG(sp.duration_sec) FILTER (WHERE sp.duration_sec IS NOT NULL AND sp.duration_sec > 0) AS avg_duration_sec
            FROM session_pageviews sp
            JOIN session_engaged se ON se.session_id = sp.session_id
            GROUP BY sp.page_host, sp.pathname`,
            [siteId, fromDate, toDateExclusive]
        ).catch((err) => {
            if (err?.message?.includes("does not exist")) return { rows: [] };
            throw err;
        }),

        // New vs returning — one row per session showing whether its FIRST event
        // had is_new_visitor = true (just set _ia_v) or false (cookie existed).
        // Sessions from before this column was added will have NULL and are
        // excluded from both counts rather than misclassified.
        db.query(`
            SELECT
                COUNT(*) FILTER (WHERE is_new) AS new_sessions,
                COUNT(*) FILTER (WHERE NOT is_new) AS returning_sessions
            FROM (
                SELECT BOOL_OR(is_new_visitor) AS is_new
                FROM analytics_events
                WHERE site_id = $1 AND consent_level = 'full'
                  AND received_at >= $2 AND received_at < $3 ${EMBED_FILTER} ${OWN_HOST_FILTER}
                  AND session_id IS NOT NULL
                  AND is_new_visitor IS NOT NULL
                GROUP BY session_id
            ) s`,
            [siteId, fromDate, toDateExclusive]
        ).catch(() => ({ rows: [] })),

        // Last-touch attribution — for each converting session, the LAST analytics
        // event before the conversion fires tells us the channel the visitor came
        // from most recently. Paired with first-touch (conversionsByChannel above),
        // this surfaces assist vs closing channel differences: a channel that
        // appears heavily in first-touch but barely in last-touch is an awareness
        // channel; one that dominates last-touch is a closing channel.
        // Scoped to tier 'lead'/'sale' via isHeadlineConversionSql — otherwise any
        // session that merely fired auto-collected telemetry (page_perf,
        // scroll_depth, etc.) counts as "converting" here. Same headline
        // conversion definition used elsewhere (see docs/analytics-audit-plan.md
        // item 5 and api/_conversions.js).
        db.query(`
            WITH last_touch AS (
                SELECT DISTINCT ON (ce.session_id)
                    ce.session_id,
                    ae.utm_medium,
                    ae.utm_source,
                    ae.referrer_host,
                    ae.gclid,
                    ae.msclkid,
                    ae.fbclid
                FROM analytics_custom_events ce
                LEFT JOIN analytics_event_defs d ON d.site_id = ce.site_id AND d.name = ce.name
                JOIN analytics_events ae
                    ON ae.session_id = ce.session_id
                    AND ae.site_id = $1
                    AND ae.received_at >= $2 AND ae.received_at < $3
                WHERE ce.site_id = $1 AND ce.received_at >= $2 AND ce.received_at < $3
                  AND ${isHeadlineConversionSql("ce", "d")}
                ORDER BY ce.session_id, ae.received_at DESC
            )
            SELECT
                CASE
                    WHEN COALESCE(utm_source,'') = '' AND fbclid IS NOT NULL                          THEN 'paid_social'
                    WHEN utm_source ~* '^(fb|facebook|ig|instagram|msg|messenger|an)$'                THEN 'paid_social'
                    WHEN COALESCE(utm_source,'') = '' AND (gclid IS NOT NULL OR msclkid IS NOT NULL)  THEN 'paid'
                    WHEN utm_medium ~* '^(cpc|ppc|paid|cpm|display)'                                  THEN 'paid'
                    WHEN utm_medium = 'organic'
                         OR (COALESCE(utm_medium,'')='' AND COALESCE(utm_source,'')=''
                             AND referrer_host ~* '(google|bing|duckduckgo|yahoo|baidu|yandex|ecosia)\\.') THEN 'organic'
                    WHEN COALESCE(referrer_host,'') != '' AND NOT ${SELF_REFERRAL} AND NOT ${NOISE_REFERRAL} THEN 'referral'
                    WHEN COALESCE(utm_source,'') != ''                                                 THEN 'paid'
                    ELSE 'direct'
                END AS channel,
                COUNT(DISTINCT session_id) AS sessions
            FROM last_touch
            GROUP BY 1`,
            [siteId, fromDate, toDateExclusive]
        ).catch(() => ({ rows: [] })),

        // Revenue totals — sum of value_cents for events registered as
        // kind='purchase' in analytics_event_defs, or literally named 'purchase'.
        db.query(`
            SELECT
                COALESCE(SUM(ace.value_cents), 0)                                AS total_cents,
                COUNT(*)                                                          AS transactions,
                (ARRAY_AGG(ace.currency) FILTER (WHERE ace.currency IS NOT NULL))[1] AS currency
            FROM analytics_custom_events ace
            WHERE ace.site_id = $1 AND ace.received_at >= $2 AND ace.received_at < $3
              AND ace.value_cents IS NOT NULL
              AND (
                ace.name = 'purchase'
                OR ace.name IN (
                    SELECT name FROM analytics_event_defs
                    WHERE site_id = $1 AND kind = 'purchase'
                )
              )`,
            [siteId, fromDate, toDateExclusive]
        ).catch(() => ({ rows: [] })),

        // Daily engaged-users breakdown — same engagement criteria as
        // engagedRes above (>=10s, >1 pageview, or a click), just grouped by
        // the session's first-seen day instead of collapsed to one total.
        // Powers the Phase 4 Overview hero's "Active users" tab chart.
        db.query(`
            WITH session_stats AS (
                SELECT session_id,
                       DATE_TRUNC('day', MIN(received_at) AT TIME ZONE 'UTC') AS day,
                       MAX(duration_sec) AS max_duration,
                       COUNT(*) AS pageviews
                FROM analytics_events
                WHERE site_id = $1 AND consent_level = 'full'
                  AND received_at >= $2 AND received_at < $3 ${EMBED_FILTER} ${OWN_HOST_FILTER}
                  AND session_id IS NOT NULL
                GROUP BY session_id
            )
            SELECT TO_CHAR(day, 'YYYY-MM-DD') AS date, COUNT(*) AS engaged
            FROM session_stats s
            WHERE s.max_duration >= 10
               OR s.pageviews > 1
               OR EXISTS (
                    SELECT 1 FROM analytics_clicks c
                    WHERE c.site_id = $1 AND c.session_id = s.session_id
                      AND c.received_at >= $2 AND c.received_at < $3
               )
            GROUP BY 1 ORDER BY 1`,
            [siteId, fromDate, toDateExclusive]
        ).catch((err) => {
            if (err?.message?.includes("does not exist")) return { rows: [] };
            throw err;
        }),

        // Distinct sessions reaching each step of the fixed e-commerce funnel
        // (view_item → add_to_cart → view_basket → begin_checkout → checkout
        // → payment_info → purchase) — same kind list as ConversionFunnel.js's
        // own FUNNEL_ORDER. Powers the Phase 4 Overview "where we lose them"
        // panel; stays empty for accounts that haven't registered any of
        // these event kinds (ConversionFunnel.js already handles that case).
        db.query(`
            SELECT d.kind, COUNT(DISTINCT ace.session_id) AS sessions
            FROM analytics_custom_events ace
            JOIN analytics_event_defs d ON d.site_id = ace.site_id AND d.name = ace.name
            WHERE ace.site_id = $1 AND ace.received_at >= $2 AND ace.received_at < $3
              AND ace.session_id IS NOT NULL
              AND d.kind = ANY($4::text[])
            GROUP BY d.kind`,
            [siteId, fromDate, toDateExclusive,
             ["view_item", "add_to_cart", "view_basket", "begin_checkout", "checkout", "payment_info", "purchase"]]
        ).catch((err) => {
            if (err?.message?.includes("does not exist")) return { rows: [] };
            throw err;
        }),

        // Total traffic (all events, not just conversion-linked sessions —
        // contrast with lastTouchByChannelRes above) bucketed into the same
        // organic/paid/paid_social/referral/direct channels CHANNEL_SQL
        // already defines for the seg_channel filter — "which channel
        // caused how much traffic" for the Acquisition page.
        db.query(`
            SELECT
                ${CHANNEL_CASE} AS channel,
                COUNT(*)                                                          AS events,
                COUNT(DISTINCT session_id) FILTER (WHERE session_id IS NOT NULL AND consent_level = 'full')  AS sessions
            FROM analytics_events
            WHERE site_id = $1 AND received_at >= $2 AND received_at < $3 ${segAnd}
            GROUP BY channel ORDER BY events DESC`,
            [siteId, fromDate, toDateExclusive]
        ).catch((err) => {
            if (err?.message?.includes("does not exist")) return { rows: [] };
            throw err;
        }),

    ]).catch((err) => {
        // Schema not yet migrated, connection limit hit, or other transient DB
        // error — return empty rows for every query so the response stays a
        // valid (if empty) 200 instead of crashing with a 500.
        console.error("[analytics-report] batch error:", err?.message);
        return Array(27).fill({ rows: [] });
    });

    const t = totalsRes.rows[0] || {};
    const total = Number(t.total || 0);

    // Sessions including visitors who declined (see _modelled-traffic.js).
    // Not for a consent or channel segment: anonymous rows carry no UTM /
    // click id, so a channel filter would split them unlike consenting rows.
    const modelled = total > 0 && !segConsent && !segChannel && !segDim
        ? await modelSiteTraffic(db, {
            siteId, from: fromDate, toExclusive: toDateExclusive, filter: segAnd,
            groupSql: referrerGroupSql(SELF_REFERRAL, NOISE_REFERRAL),
            channelSql: CHANNEL_CASE,
            pathnames: pagesRes.rows.map(r => r.pathname),
        }).catch((err) => { console.error("[analytics-report] traffic model failed:", err?.message); return null; })
        : null;

    // Imported Google Analytics 4 numbers for days before our own tracking
    // started (_ga4-import.js) — kept apart from our figures, never mixed in.
    const history = !segConsent && !segChannel && !segDevice && !segCountry && !segDim
        ? await importedHistory(db, siteId, fromDate, toDate).catch((err) => { console.error("[analytics-report] history failed:", err?.message); return null; })
        : null;

    return res.status(200).json({
        excludeBots,
        siteId,
        domain,
        from: fromDate,
        to: toDate,
        noData: total === 0,
        history,
        industryBenchmark,
        totals: {
            total,
            minimal:        Number(t.minimal     || 0),
            full:           Number(t.full_count  || 0),
            uniqueSessions: Number(t.unique_sessions || 0),
            engagedUsers:   Number(engagedRes.rows[0]?.engaged || 0),
            qualityLeads:   leadQualityEnabled ? Number(leadRes.rows[0]?.leads || 0) : null,
            consentRate:    total > 0
                ? Math.round((Number(t.full_count || t.stat_yes || 0) / total) * 1000) / 10
                : 0,
            convertedSessions: Number(convertedSessionsRes.rows[0]?.converted || 0),
            conversionRate: Number(t.unique_sessions || 0) > 0
                ? Math.round((Number(convertedSessionsRes.rows[0]?.converted || 0) / Number(t.unique_sessions)) * 1000) / 10
                : 0,
            revenue:         Number(revenueRes.rows[0]?.total_cents || 0) / 100 || null,
            revenueCurrency: revenueRes.rows[0]?.currency || null,
            transactions:    Number(revenueRes.rows[0]?.transactions || 0) || null,
        },
        daily: (() => {
            // dailyEngagedRes is a separate query (session-level, consent_level
            // = 'full' only — a different shape from dailyRes' plain event
            // count) joined back in by date. Phase 4: powers the Overview
            // hero's Active users/Unique sessions tab charts.
            const engagedByDate = new Map(dailyEngagedRes.rows.map(r => [r.date, Number(r.engaged || 0)]));
            return dailyRes.rows.map(r => ({
                date:           r.date,
                minimal:        Number(r.minimal         || 0),
                full:           Number(r.full_count      || 0),
                uniqueSessions: Number(r.unique_sessions  || 0),
                engaged:        engagedByDate.get(r.date) || 0,
            }));
        })(),
        topPages: (() => {
            const key = (r) => `${r.page_host || ""}\u0000${r.pathname}`;
            const engagementByPath = new Map(pageEngagementRes.rows.map(r => [key(r), r]));
            return pagesRes.rows.map(r => {
                const e = engagementByPath.get(key(r));
                const sessions = e ? Number(e.sessions || 0) : 0;
                return {
                    pathname: r.pathname,
                    // The same path can exist on several of the site's domains
                    host:     r.page_host || null,
                    views:    Number(r.views    || 0),
                    sessions: Number(r.sessions || 0),
                    modelledSessions: modelled?.pages[r.pathname] ?? null,
                    // null (not 0) when there's no session-linked data for this
                    // page yet — a page with only minimal-consent traffic has
                    // no bounce/exit/duration signal to report, which reads
                    // very differently from "0% bounce rate".
                    bounceRate:    sessions > 0 ? (Number(e.bounce_sessions || 0) / sessions) * 100 : null,
                    exitRate:      sessions > 0 ? (Number(e.exit_sessions   || 0) / sessions) * 100 : null,
                    avgDurationSec: e?.avg_duration_sec != null ? Number(e.avg_duration_sec) : null,
                };
            });
        })(),
        newVsReturning: (() => {
            const r = newVsReturningRes.rows[0] || {};
            const n   = Number(r.new_sessions       || 0);
            const ret = Number(r.returning_sessions  || 0);
            return { newSessions: n, returningSessions: ret, tracked: n + ret };
        })(),
        // Consent impact — estimates the "true" unfiltered visitor count from the
        // full-consent fraction. Not derived from the consent platform's own DB
        // (which lives on a separate server); computed entirely from the consent_level
        // field captured in analytics_events at event time.
        consentImpact: withModel(computeConsentImpact(totalsRes.rows[0], dailyRes.rows), modelled),
        modelled: modelled && {
            method: modelled.method, sessions: modelled.sessions,
            observedSessions: modelled.observedSessions, coverage: Math.round(modelled.coverage * 1000) / 10,
        },
        lastTouchByChannel: lastTouchByChannelRes.rows.map(r => ({
            channel:  r.channel,
            sessions: Number(r.sessions || 0),
        })),
        channels: channelsRes.rows.map(r => {
            // The channel's own scale (modelled ÷ consenting landing sessions)
            // applied to the sessions shown, so the column never reads lower.
            const m = modelled?.channels[r.channel];
            const sessions = Number(r.sessions || 0);
            return {
                channel:  r.channel,
                events:   Number(r.events   || 0),
                sessions,
                modelledSessions: m?.observed ? Math.round(sessions * (m.modelled / m.observed)) : null,
            };
        }),
        segment: { device: segDevice, country: segCountry, channel: segChannel, consent: segConsent,
                   dimension: segDim ? { key: req.query.seg_dim_key, value: req.query.seg_dim_value } : null },
        countries: countriesRes.rows.map(r => ({
            code:   r.country_code,
            events: Number(r.events || 0),
        })),
        conversionCountries: conversionCountriesRes.rows.map(r => ({
            code:   r.country_code,
            events: Number(r.events || 0),
        })),
        devices: devicesRes.rows.map(r => ({
            type:   r.device_type,
            events: Number(r.events || 0),
        })),
        browsers: browsersRes.rows.map(r => ({
            name:   r.browser_family,
            events: Number(r.events || 0),
        })),
        os: osRes.rows.map(r => ({
            name:   r.os_family,
            events: Number(r.events || 0),
        })),
        screens: screensRes.rows.map(r => ({
            width:  Number(r.screen_width),
            height: Number(r.screen_height),
            events: Number(r.events || 0),
        })),
        languages: languagesRes.rows.map(r => ({
            lang:   r.language,
            events: Number(r.events || 0),
        })),
        timezones: timezonesRes.rows.map(r => ({
            tz:     r.timezone,
            events: Number(r.events || 0),
        })),
        consent: (() => {
            const c = consentRes.rows[0] || {};
            return {
                stat: { yes: Number(c.stat_yes || 0), no: Number(c.stat_no || 0) },
                func: { yes: Number(c.func_yes || 0), no: Number(c.func_no || 0) },
                adv:  { yes: Number(c.adv_yes  || 0), no: Number(c.adv_no  || 0) },
            };
        })(),
        utmSources: utmRes.rows.map(r => ({
            source:      r.utm_source,
            medium:      r.utm_medium,
            campaign:    humanizeCampaign(r.utm_campaign),
            campaignRaw: r.utm_campaign || null,
            events:      Number(r.events || 0),
        })),
        referrers: referrersRes.rows.map(r => ({
            referrer: r.referrer,
            events:   Number(r.events   || 0),
            sessions: Number(r.sessions || 0),
        })),
        hosts: hostsRes.rows.map(r => ({
            host:     r.host,
            events:   Number(r.events   || 0),
            sessions: Number(r.sessions || 0),
        })),
        conversions: (() => {
            const defsByName = new Map(eventDefsRes.rows.map(d => [d.name, d]));
            const seen = new Set();
            const rows = conversionsRes.rows.map(r => {
                seen.add(r.name);
                const def = defsByName.get(r.name);
                const kind = def?.kind || "custom";
                return {
                    name:        r.name,
                    // A form's lead type ("Demo") names the row; same event name otherwise
                    label:       r.lead_type || def?.label || r.name,
                    leadType:    r.lead_type || null,
                    excludedForm: !!r.excluded_form,
                    kind,
                    tier:        classifyTier(r.name, kind, { excludedForm: !!r.excluded_form }),
                    count:       Number(r.count || 0),
                    linkedCount: Number(r.linked_count || 0),
                    value:       Number(r.value_cents || 0) / 100,
                    currency:    r.currency || null,
                };
            });
            // Registered events with zero occurrences in this window still show up
            eventDefsRes.rows
                .filter(d => !seen.has(d.name))
                .forEach(d => rows.push({
                    name: d.name, label: d.label || d.name, kind: d.kind,
                    tier: classifyTier(d.name, d.kind),
                    count: 0, linkedCount: 0, value: 0, currency: null,
                }));
            return rows;
        })(),
        funnel: funnelRes.rows.map(r => ({
            kind:     r.kind,
            sessions: Number(r.sessions || 0),
        })),
    });
}

export default withMembership(handler);
