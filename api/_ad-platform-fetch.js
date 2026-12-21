/**
 * Shared ad-platform fetch utilities.
 * Not exposed as a Vercel route (underscore prefix).
 *
 * fetchPlatformData(conn, from, to)        → aggregate { clicks, impressions, spend, currency, sessions }
 * fetchPlatformDataDaily(conn, from, to)   → { [YYYY-MM-DD]: { clicks, impressions, spend, currency } }
 * tryRefreshToken(db, conn)                → conn (possibly with updated access_token)
 * fetchGoogleAdsUtmSources(conn)           → string[] of literal utm_source values found in this
 *                                            Google Ads account's tracking templates/custom params
 * fetchGoogleAdsCampaigns(conn, from, to)   → [{id, name, status, channelType, clicks, impressions,
 *                                            spend, currency}] per-campaign, live (not cached)
 * fetchMetaAdsPixels(conn)                  → [{resourceName, name, type}] Pixels on the connection's
 *                                            ad account — for the conversion-destination picker,
 *                                            same shape as fetchGoogleAdsConversionActions
 * fetchMetaAdsCampaigns(conn, from, to)     → [{id, name, status, channelType, clicks, impressions,
 *                                            spend, currency}] per-campaign, live (not cached);
 *                                            status/channelType are always null (no Meta equivalent
 *                                            surfaced by the insights endpoint at this level)
 * fetchMicrosoftAdsAccounts(accessToken)    → [{id, name, currency}] via the SOAP Customer Management
 *                                            Service (v13) — untested against a live account, see the
 *                                            function's own doc comment
 * fetchMicrosoftAdsCampaigns(conn, from, to) → [{id, name, status, channelType, clicks, impressions,
 *                                            spend, currency}] via the SOAP Reporting Service (v13) —
 *                                            untested against a live account, see the function's own
 *                                            doc comment
 * inspectGscUrl(accessToken, siteUrl, url)  → { verdict, coverageState, indexingState, robotsTxtState,
 *                                            lastCrawlTime, googleCanonical, userCanonical } | null —
 *                                            single-URL Search Console indexing status, shared between
 *                                            the live top-pages panel (api/ad-daily-data.js) and the
 *                                            full-site coverage cron (api/cron-gsc-index-coverage.js)
 * fetchGoogleAdsClicksByGclid(conn, gclids, date) → Map<gclid, {campaignId, campaignName, adGroupId,
 *                                            adGroupName}> — resolves raw gclids to the real campaign/ad
 *                                            group that produced them via the click_view resource, one
 *                                            calendar day at a time. Used by cron-ad-click-resolve.js to
 *                                            populate analytics_click_resolutions.
 */

import zlib from "zlib";
import { gscProperties, sumDaily } from "./_gsc-properties.js";

// Hard limits on how far back each platform's API returns reliable data.
// Used to clamp user-requested date ranges on manual syncs, and as the
// default import window when no range is given.
export const PLATFORM_MAX_DAYS = {
    google_ads:            1095, // 3 years
    meta_ads:              1095, // ~37 months
    linkedin_ads:           730, // 2 years
    microsoft_ads:         1095, // 3 years
    google_search_console:  500, // GSC retains ~16 months
    google_analytics:       365, // GA4 standard retention
    openai_ads:             180, // OpenAI Ads API — conservative limit (API is new, retention unconfirmed)
};

export async function tryRefreshToken(db, conn) {
    if (!conn.token_expires_at) return conn;
    const expiresAt = new Date(conn.token_expires_at).getTime();
    if (Date.now() < expiresAt - 60_000) return conn;
    if (!conn.refresh_token) return conn;

    let refreshUrl, clientId, clientSecret;
    switch (conn.platform) {
        case "google_ads":
        case "google_analytics":
        case "google_search_console":
            refreshUrl    = "https://oauth2.googleapis.com/token";
            clientId      = process.env.GOOGLE_CLIENT_ID;
            clientSecret  = process.env.GOOGLE_CLIENT_SECRET;
            break;
        case "linkedin_ads":
            refreshUrl    = "https://www.linkedin.com/oauth/v2/accessToken";
            clientId      = process.env.LINKEDIN_CLIENT_ID;
            clientSecret  = process.env.LINKEDIN_CLIENT_SECRET;
            break;
        case "microsoft_ads":
            refreshUrl    = "https://login.microsoftonline.com/common/oauth2/v2.0/token";
            clientId      = process.env.MICROSOFT_ADS_CLIENT_ID;
            clientSecret  = process.env.MICROSOFT_ADS_CLIENT_SECRET;
            break;
        case "meta_ads": {
            const resp = await fetch(
                `https://graph.facebook.com/v26.0/oauth/access_token?grant_type=fb_exchange_token&client_id=${process.env.META_ADS_CLIENT_ID}&client_secret=${process.env.META_ADS_CLIENT_SECRET}&fb_exchange_token=${conn.access_token}`
            ).catch(() => null);
            if (!resp?.ok) return conn;
            const data = await resp.json().catch(() => null);
            if (!data?.access_token) return conn;
            const newExpiry = data.expires_in ? new Date(Date.now() + data.expires_in * 1000).toISOString() : null;
            await db.query(
                `UPDATE ad_platform_connections SET access_token=$1, token_expires_at=$2, updated_at=NOW()
                 WHERE organisation_id=$3 AND domain=$4 AND platform=$5`,
                [data.access_token, newExpiry, conn.organisation_id, conn.domain, conn.platform]
            );
            return { ...conn, access_token: data.access_token, token_expires_at: newExpiry };
        }
        default:
            return conn;
    }

    if (!clientId || !clientSecret) return conn;
    try {
        const body = new URLSearchParams({
            client_id: clientId, client_secret: clientSecret,
            grant_type: "refresh_token", refresh_token: conn.refresh_token,
        });
        const resp = await fetch(refreshUrl, {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: body.toString(),
        });
        if (!resp.ok) return conn;
        const data = await resp.json();
        if (!data.access_token) return conn;
        const newExpiry = data.expires_in ? new Date(Date.now() + data.expires_in * 1000).toISOString() : null;
        await db.query(
            `UPDATE ad_platform_connections
             SET access_token=$1, refresh_token=COALESCE($2, refresh_token), token_expires_at=$3, updated_at=NOW()
             WHERE organisation_id=$4 AND domain=$5 AND platform=$6`,
            [data.access_token, data.refresh_token || null, newExpiry,
             conn.organisation_id, conn.domain, conn.platform]
        );
        return { ...conn, access_token: data.access_token, token_expires_at: newExpiry };
    } catch { return conn; }
}

// ── Aggregate fetch (single call, any date range) ─────────────────────────────

async function fetchGoogleAds(conn, fromDate, toDate, db) {
    if (!conn.account_id) throw new Error("No Google Ads customer ID linked.");
    const customerId = conn.account_id.replace(/\D/g, "");
    const devToken = process.env.GOOGLE_ADS_DEVELOPER_TOKEN || "";

    const headers = {
        Authorization: `Bearer ${conn.access_token}`,
        "developer-token": devToken,
        "Content-Type": "application/json",
    };
    if (conn.login_customer_id) headers["login-customer-id"] = String(conn.login_customer_id).replace(/\D/g, "");

    const post = (query) => fetch(
        `https://googleads.googleapis.com/v25/customers/${customerId}/googleAds:search`,
        { method: "POST", headers, body: JSON.stringify({ query }) }
    );

    const resp = await post(`
        SELECT customer.currency_code, metrics.clicks, metrics.cost_micros, metrics.impressions
        FROM campaign
        WHERE segments.date BETWEEN '${fromDate}' AND '${toDate}'
          AND campaign.status != 'REMOVED'
    `);

    if (!resp.ok) {
        const raw = await resp.text().catch(() => "");
        let err = {};
        try { err = JSON.parse(raw); } catch {}
        const msg = err?.error?.message || `Google Ads API error (${resp.status}): ${raw.slice(0, 200)}`;
        throw new Error(msg);
    }
    const data = await resp.json();
    let clicks = 0, spendMicros = 0, impressions = 0;
    let currency = conn.account_currency || null;
    for (const row of (data.results || [])) {
        clicks      += Number(row.metrics?.clicks || 0);
        spendMicros += Number(row.metrics?.costMicros ?? row.metrics?.cost_micros ?? 0);
        impressions += Number(row.metrics?.impressions || 0);
        if (!currency) currency = row.customer?.currencyCode || null;
    }
    if (currency && currency !== conn.account_currency && db && conn.id) {
        db.query(
            `UPDATE ad_platform_connections SET account_currency=$1, updated_at=NOW() WHERE id=$2`,
            [currency, conn.id]
        ).catch(() => {});
        db.query(
            `UPDATE ad_daily_data SET currency=$1, spend_eur=NULL
             WHERE organisation_id=$2 AND domain=$3 AND platform='google_ads' AND currency IS DISTINCT FROM $1`,
            [currency, conn.organisation_id, conn.domain]
        ).catch(() => {});
    }
    return { clicks, spend: +(spendMicros / 1_000_000).toFixed(2), currency: currency || "USD", impressions };
}

// ── Google Ads UTM-source discovery (campaign tracking templates) ────────────
// Google Ads has no "utm_source" field — utm parameters live embedded as raw
// strings in a campaign's (or the whole account's) tracking template, final
// URL suffix, or custom-parameter list. This fetches those raw strings and
// extracts literal utm_source values, for use ALONGSIDE (never instead of)
// the hardcoded google_ads match pattern in the reconciliation UI — some
// campaigns may still use conventional naming even when others don't.
// Accounts that only use ValueTrack placeholders (e.g. {campaignid}) yield
// nothing; that's an honest dead end, not a bug — those aren't fixed values
// to match on, they resolve differently per click.
function extractUtmSources(text) {
    if (!text) return [];
    const out = [];
    const re = /utm_source=([^&{}]+)/gi;
    let m;
    while ((m = re.exec(text))) {
        try {
            const v = decodeURIComponent(m[1]).trim().toLowerCase();
            if (v) out.push(v);
        } catch { /* malformed encoding — skip this match */ }
    }
    return out;
}

function collectUtmSourcesFrom(resource, into) {
    if (!resource) return;
    extractUtmSources(resource.trackingUrlTemplate).forEach(s => into.add(s));
    extractUtmSources(resource.finalUrlSuffix).forEach(s => into.add(s));
    for (const p of (resource.urlCustomParameters || [])) {
        const key = String(p?.key || "").toLowerCase();
        const value = p?.value;
        if (key === "utm_source" && value && !/[{}]/.test(value)) {
            into.add(String(value).trim().toLowerCase());
        }
    }
}

// ad-conversion-push.js's pushGoogleAds uploads a conversion keyed by gclid
// (adIdentifiers.gclid) with eventSource: "WEB" — per Google's Data Manager
// API docs this combination requires an UPLOAD_CLICKS conversion action
// ("Website (Import from clicks)" conversion source in the Google Ads UI).
// WEBPAGE-type actions (the default tag-tracked "Website" conversions) are
// for on-page-tag attribution, not gclid-keyed server-side upload, and are
// rejected with "The conversion action type is not valid." Filtering here,
// rather than just in the picker UI, means a user can never select an
// incompatible one in the first place.
export async function fetchGoogleAdsConversionActions(conn) {
    if (!conn.account_id) throw new Error("No Google Ads customer ID linked.");
    const customerId = conn.account_id.replace(/\D/g, "");
    const devToken = process.env.GOOGLE_ADS_DEVELOPER_TOKEN || "";
    const headers = {
        Authorization: `Bearer ${conn.access_token}`,
        "developer-token": devToken,
        "Content-Type": "application/json",
    };
    if (conn.login_customer_id) headers["login-customer-id"] = String(conn.login_customer_id).replace(/\D/g, "");

    const resp = await fetch(
        `https://googleads.googleapis.com/v25/customers/${customerId}/googleAds:search`,
        {
            method: "POST",
            headers,
            body: JSON.stringify({
                query: `
                    SELECT conversion_action.resource_name,
                           conversion_action.name,
                           conversion_action.status,
                           conversion_action.type
                    FROM conversion_action
                    WHERE conversion_action.status != 'REMOVED'
                      AND conversion_action.type = 'UPLOAD_CLICKS'
                    ORDER BY conversion_action.name ASC
                `,
            }),
        }
    );
    if (!resp.ok) {
        const raw = await resp.text().catch(() => "");
        let err = {};
        try { err = JSON.parse(raw); } catch {}
        throw new Error(err?.error?.message || `Google Ads API error (${resp.status}): ${raw.slice(0, 200)}`);
    }
    const data = await resp.json();
    return (data.results || [])
        .map(row => {
            const ca = row.conversionAction || row.conversion_action || {};
            return {
                resourceName: ca.resourceName || ca.resource_name || "",
                name:         ca.name         || "",
                type:         ca.type         || "",
            };
        })
        .filter(a => a.resourceName && a.name);
}

// Meta Pixels live under the ad account, not the user — distinct from
// account_id (the act_... ad account used for reading spend) which is what
// pushMetaAds in ad-conversion-push.js was incorrectly reusing as a pixel ID
// before this existed. conn.account_id is the ad account here deliberately;
// the pixel the user picks from this list is stored in conversion_action,
// the same generic "where to send conversions" slot Google Ads already uses.
export async function fetchMetaAdsPixels(conn) {
    const accountId = String(conn.account_id || "").replace(/^act_/, "");
    if (!accountId) throw new Error("No Meta Ad Account linked.");

    const resp = await fetch(
        `https://graph.facebook.com/v26.0/act_${accountId}/adspixels?fields=id,name&limit=100`,
        { headers: { Authorization: `Bearer ${conn.access_token}` } }
    );
    if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        throw new Error(err?.error?.message || `Meta API error (${resp.status})`);
    }
    const data = await resp.json();
    return (data.data || [])
        .map(p => ({ resourceName: p.id, name: p.name || p.id, type: "PIXEL" }))
        .filter(p => p.resourceName);
}

export async function fetchGoogleAdsUtmSources(conn) {
    if (!conn.account_id) throw new Error("No Google Ads customer ID linked.");
    const customerId = conn.account_id.replace(/\D/g, "");
    const devToken = process.env.GOOGLE_ADS_DEVELOPER_TOKEN || "";

    const headers = {
        Authorization: `Bearer ${conn.access_token}`,
        "developer-token": devToken,
        "Content-Type": "application/json",
    };
    if (conn.login_customer_id) headers["login-customer-id"] = String(conn.login_customer_id).replace(/\D/g, "");

    const post = (query) => fetch(
        `https://googleads.googleapis.com/v25/customers/${customerId}/googleAds:search`,
        { method: "POST", headers, body: JSON.stringify({ query }) }
    );

    const found = new Set();

    // Account-level fallback — a shared tracking template/suffix, if set,
    // applies to every campaign that doesn't override it.
    const acctResp = await post(
        "SELECT customer.tracking_url_template, customer.final_url_suffix FROM customer LIMIT 1"
    ).catch(() => null);
    if (acctResp?.ok) {
        const d = await acctResp.json().catch(() => ({}));
        collectUtmSourcesFrom(d?.results?.[0]?.customer, found);
    }

    // Campaign-level — overrides the account-level template per-campaign
    // when a campaign sets its own.
    const campResp = await post(`
        SELECT campaign.id, campaign.tracking_url_template, campaign.final_url_suffix, campaign.url_custom_parameters
        FROM campaign
        WHERE campaign.status != 'REMOVED'
    `);
    if (!campResp.ok) {
        const raw = await campResp.text().catch(() => "");
        let err = {};
        try { err = JSON.parse(raw); } catch {}
        throw new Error(err?.error?.message || `Google Ads API error (${campResp.status}): ${raw.slice(0, 200)}`);
    }
    const campData = await campResp.json();
    for (const row of (campData.results || [])) {
        collectUtmSourcesFrom(row.campaign, found);
    }

    return Array.from(found);
}

// ── Google Ads per-campaign performance (real campaign names, not UTM guesses) ─
// Unlike fetchGoogleAds/fetchGoogleAdsDaily (account-wide totals) this groups
// by campaign.id so callers get actual campaign names + metrics straight from
// the platform, for the "campaign data from ad channels" panel — a strictly
// more trustworthy source than matching utm_campaign strings from consent/
// analytics rows, since it can't be broken by inconsistent UTM tagging.
export async function fetchGoogleAdsCampaigns(conn, fromDate, toDate) {
    if (!conn.account_id) throw new Error("No Google Ads customer ID linked.");
    const customerId = conn.account_id.replace(/\D/g, "");
    const devToken = process.env.GOOGLE_ADS_DEVELOPER_TOKEN || "";
    const headers = {
        Authorization: `Bearer ${conn.access_token}`,
        "developer-token": devToken,
        "Content-Type": "application/json",
    };
    if (conn.login_customer_id) headers["login-customer-id"] = String(conn.login_customer_id).replace(/\D/g, "");

    const resp = await fetch(
        `https://googleads.googleapis.com/v25/customers/${customerId}/googleAds:search`,
        {
            method: "POST",
            headers,
            body: JSON.stringify({
                query: `
                    SELECT campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type,
                           metrics.clicks, metrics.cost_micros, metrics.impressions,
                           metrics.conversions, metrics.view_through_conversions, metrics.conversions_value
                    FROM campaign
                    WHERE segments.date BETWEEN '${fromDate}' AND '${toDate}'
                      AND campaign.status != 'REMOVED'
                `,
            }),
        }
    );
    if (!resp.ok) {
        const raw = await resp.text().catch(() => "");
        let err = {};
        try { err = JSON.parse(raw); } catch {}
        throw new Error(err?.error?.message || `Google Ads API error (${resp.status}): ${raw.slice(0, 200)}`);
    }
    const data = await resp.json();
    const byCampaign = new Map();
    for (const row of (data.results || [])) {
        const id = row.campaign?.id;
        if (id == null) continue;
        const key = String(id);
        if (!byCampaign.has(key)) {
            byCampaign.set(key, {
                id: key,
                name: row.campaign?.name || `Campaign ${key}`,
                status: row.campaign?.status || null,
                channelType: row.campaign?.advertisingChannelType ?? row.campaign?.advertising_channel_type ?? null,
                clicks: 0,
                impressions: 0,
                spendMicros: 0,
                conversions: 0,
                viewThrough: 0,
                conversionValue: 0,
            });
        }
        const c = byCampaign.get(key);
        // Platform-reported conversions (what Google claims): click-through
        // conversions incl. Google's own modelling, and view-through apart.
        c.conversions     += Number(row.metrics?.conversions || 0);
        c.viewThrough     += Number(row.metrics?.viewThroughConversions ?? row.metrics?.view_through_conversions ?? 0);
        c.conversionValue += Number(row.metrics?.conversionsValue ?? row.metrics?.conversions_value ?? 0);
        c.clicks      += Number(row.metrics?.clicks || 0);
        c.spendMicros += Number(row.metrics?.costMicros ?? row.metrics?.cost_micros ?? 0);
        c.impressions += Number(row.metrics?.impressions || 0);
    }

    const currency = conn.account_currency || "EUR";
    return Array.from(byCampaign.values())
        .map(c => ({
            id: c.id,
            name: c.name,
            status: c.status,
            channelType: c.channelType,
            clicks: c.clicks,
            impressions: c.impressions,
            spend: +(c.spendMicros / 1_000_000).toFixed(2),
            conversions: c.conversions,
            viewThrough: c.viewThrough,
            conversionValue: c.conversionValue,
            currency,
        }))
        .sort((a, b) => b.spend - a.spend);
}

function googleAdsHeaders(conn) {
    const headers = {
        Authorization: `Bearer ${conn.access_token}`,
        "developer-token": process.env.GOOGLE_ADS_DEVELOPER_TOKEN || "",
        "Content-Type": "application/json",
    };
    if (conn.login_customer_id) headers["login-customer-id"] = String(conn.login_customer_id).replace(/\D/g, "");
    return headers;
}

async function googleAdsSearch(conn, query) {
    const customerId = String(conn.account_id || "").replace(/\D/g, "");
    if (!customerId) throw new Error("No Google Ads customer ID linked.");
    const results = [];
    let pageToken;
    for (let page = 0; page < 20; page++) {
        const resp = await fetch(`https://googleads.googleapis.com/v25/customers/${customerId}/googleAds:search`, {
            method: "POST",
            headers: googleAdsHeaders(conn),
            body: JSON.stringify(pageToken ? { query, pageToken } : { query }),
        });
        if (!resp.ok) {
            const raw = await resp.text().catch(() => "");
            let err = {};
            try { err = JSON.parse(raw); } catch {}
            throw new Error(err?.error?.message || `Google Ads API error (${resp.status}): ${raw.slice(0, 200)}`);
        }
        const data = await resp.json();
        results.push(...(data.results || []));
        pageToken = data.nextPageToken;
        if (!pageToken) break;
    }
    return results;
}

// Where a conversion action's numbers come from, in words for the Ad platforms page
const GOOGLE_ACTION_SOURCES = {
    UPLOAD_CLICKS: "upload", WEBPAGE: "website_tag", WEBPAGE_CODELESS: "website_tag",
    GOOGLE_ANALYTICS_4_PURCHASE: "ga4", GOOGLE_ANALYTICS_4_CUSTOM: "ga4", UNIVERSAL_ANALYTICS_GOAL: "ga4", UNIVERSAL_ANALYTICS_TRANSACTION: "ga4",
    AD_CALL: "calls", WEBSITE_CALL: "calls", CLICK_TO_CALL: "calls", GOOGLE_HOSTED: "google", STORE_VISITS: "google", STORE_SALES: "google",
    FLOODLIGHT_ACTION: "floodlight", FLOODLIGHT_TRANSACTION: "floodlight",
};

/**
 * Google Ads' conversions per conversion action — what the "claimed" number is
 * made of → [{ id, name, category, type, source, primary, conversions, value }],
 * biggest first. source: upload (what Intastellar sends) | website_tag | ga4 |
 * calls | google | floodlight | other.
 */
export async function fetchGoogleAdsConversionsByAction(conn, fromDate, toDate) {
    const [rows, actions] = await Promise.all([
        googleAdsSearch(conn, `
            SELECT segments.conversion_action, segments.conversion_action_name, segments.conversion_action_category,
                   metrics.conversions, metrics.conversions_value
            FROM customer
            WHERE segments.date BETWEEN '${fromDate}' AND '${toDate}'`),
        googleAdsSearch(conn, `
            SELECT conversion_action.resource_name, conversion_action.type, conversion_action.primary_for_goal
            FROM conversion_action`).catch(() => []),
    ]);
    const meta = new Map(actions.map((r) => [r.conversionAction?.resourceName, r.conversionAction]));
    const by = new Map();
    for (const r of rows) {
        const id = r.segments?.conversionAction;
        if (!id) continue;
        const a = meta.get(id) || {};
        const cur = by.get(id) || by.set(id, {
            id: String(id).split("/").pop(),
            name: r.segments?.conversionActionName || "Conversion action",
            category: r.segments?.conversionActionCategory || null,
            type: a.type || null,
            source: GOOGLE_ACTION_SOURCES[a.type] || "other",
            primary: a.primaryForGoal ?? null,
            conversions: 0, value: 0,
        }).get(id);
        cur.conversions += Number(r.metrics?.conversions || 0);
        cur.value += Number(r.metrics?.conversionsValue || 0);
    }
    return [...by.values()].filter((a) => a.conversions > 0).sort((x, y) => y.conversions - x.conversions);
}

/** Google Ads' own conversions per day → { "YYYY-MM-DD": { conversions, viewThrough } }. */
export async function fetchGoogleAdsDailyConversions(conn, fromDate, toDate) {
    const rows = await googleAdsSearch(conn, `
        SELECT segments.date, metrics.conversions, metrics.view_through_conversions
        FROM customer
        WHERE segments.date BETWEEN '${fromDate}' AND '${toDate}'`);
    const out = {};
    for (const r of rows) {
        const d = r.segments?.date;
        if (!d) continue;
        const cur = out[d] || (out[d] = { conversions: 0, viewThrough: 0 });
        cur.conversions += Number(r.metrics?.conversions || 0);
        cur.viewThrough += Number(r.metrics?.viewThroughConversions ?? r.metrics?.view_through_conversions ?? 0);
    }
    return out;
}

/**
 * The campaign of each Google click ID, via click_view (one query per click
 * day; Google keeps click_view for 90 days). days: "YYYY-MM-DD"[]; only the
 * gclids asked for are returned → { gclid: campaignId }.
 */
export async function fetchGoogleAdsClickCampaigns(conn, days, gclids) {
    const wanted = new Set(gclids || []);
    const out = {};
    if (!wanted.size) return out;
    const oldest = new Date(Date.now() - 89 * 86400000).toISOString().slice(0, 10);
    const list = [...new Set(days || [])].filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && d >= oldest).slice(0, 120);
    for (let i = 0; i < list.length; i += 5) {
        const pages = await Promise.all(list.slice(i, i + 5).map((day) => googleAdsSearch(conn, `
            SELECT click_view.gclid, campaign.id
            FROM click_view
            WHERE segments.date = '${day}'`).catch(() => [])));
        for (const r of pages.flat()) {
            const g = r.clickView?.gclid ?? r.click_view?.gclid;
            if (g && wanted.has(g)) out[g] = String(r.campaign?.id ?? "");
        }
    }
    return out;
}

// ── Microsoft Advertising: Customer Management Service (SOAP) ────────────────
// Unlike every other platform here, Microsoft Advertising has no REST
// endpoint for account discovery — only the SOAP-based Customer Management
// Service (v13). No XML parsing library is added for this (matches the rest
// of this file's dependency-light style, e.g. fetchGoogleAdsUtmSources'
// regex-based parsing above); responses are picked apart with targeted
// regexes for the documented v13 response shape instead. This has NOT been
// verified against a live account — Microsoft's SOAP APIs are notoriously
// strict about exact envelope/namespace formatting, so the first real call
// against a connected account may need a debugging pass. Errors are
// deliberately surfaced with the raw fault text (never silently swallowed to
// an empty array) so that pass has something to go on.
const MS_ADS_SOAP_NS = "https://bingads.microsoft.com/Customer/v13";
// WCF serializes array/complex-type request elements (e.g. Predicate,
// Paging) into this companion namespace, distinct from MS_ADS_SOAP_NS which
// covers the top-level request type itself and its scalar fields.
const MS_ADS_ENTITIES_NS = "https://bingads.microsoft.com/Customer/v13/Entities";
const MS_ADS_ENDPOINT = "https://clientcenter.api.bingads.microsoft.com/Api/CustomerManagement/v13/CustomerManagementService.svc";

async function msAdsSoapCall(action, bodyXml, accessToken) {
    const devToken = process.env.MICROSOFT_ADS_DEVELOPER_TOKEN || "";
    // SOAP 1.1, text/xml. WCF's ContractFilter routes on the <Action> SOAP
    // header element (in the service's own v13 namespace), and expects the
    // short operation name there ("GetUser"), not a fully-qualified action
    // URI — omitting this header, or using the long URI form, produces a
    // "ContractFilter mismatch at the EndpointDispatcher" fault even though
    // the transport-level request itself is accepted. The SOAPAction HTTP
    // header takes the same short name.
    const envelope = `<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" xmlns:i="http://www.w3.org/2001/XMLSchema-instance">
  <soap:Header>
    <Action mustUnderstand="1" xmlns="${MS_ADS_SOAP_NS}">${action}</Action>
    <ApplicationToken i:nil="true" xmlns="${MS_ADS_SOAP_NS}"/>
    <AuthenticationToken xmlns="${MS_ADS_SOAP_NS}">${accessToken}</AuthenticationToken>
    <DeveloperToken xmlns="${MS_ADS_SOAP_NS}">${devToken}</DeveloperToken>
  </soap:Header>
  <soap:Body>${bodyXml}</soap:Body>
</soap:Envelope>`;

    const resp = await fetch(MS_ADS_ENDPOINT, {
        method: "POST",
        headers: {
            "Content-Type": "text/xml; charset=utf-8",
            SOAPAction: `"${action}"`,
        },
        body: envelope,
    });
    const text = await resp.text();
    // WCF SOAP faults commonly come back as HTTP 200 with a <s:Fault> body,
    // not just non-2xx — check for a fault envelope even on an "ok" response.
    const faultMatch = /<(?:\w+:)?Reason>[\s\S]*?<(?:\w+:)?Text[^>]*>([^<]*)<|<faultstring>([^<]*)<\/faultstring>/i.exec(text);
    if (!resp.ok || faultMatch) {
        const faultMsg = faultMatch?.[1] || faultMatch?.[2]
            || /<(?:\w+:)?Message>([^<]*)<\/(?:\w+:)?Message>/i.exec(text)?.[1]
            || `Microsoft Ads API error (${resp.status}): ${text.slice(0, 300)}`;
        // The top-level Reason/faultstring is often a generic wrapper (e.g.
        // "Invalid client data. Check the SOAP fault details for more
        // information.") — the actionable error code/message lives in the
        // fault's <detail> block (ApiFaultDetail/AdApiFaultDetail ->
        // OperationError/BatchError entries), so surface that too.
        const detailBlock = /<(?:\w+:)?[Dd]etail[^>]*>([\s\S]*?)<\/(?:\w+:)?[Dd]etail>/i.exec(text)?.[1];
        const codeMsgPairs = detailBlock
            // Sibling elements (e.g. an empty <a:Details/>) can sit between
            // Code and Message, so allow anything short of the error's close tag.
            ? [...detailBlock.matchAll(/<(?:\w+:)?Code>([^<]*)<\/(?:\w+:)?Code>(?:(?!<\/(?:\w+:)?(?:Operation|Batch)Error>)[\s\S])*?<(?:\w+:)?Message>([^<]*)<\/(?:\w+:)?Message>/gi)]
                .map((m) => `${m[1]}: ${m[2]}`)
            : [];
        const detailInfo = codeMsgPairs.length > 0
            ? codeMsgPairs.join("; ")
            : detailBlock?.slice(0, 500);
        throw new Error(detailInfo ? `${faultMsg} | Detail: ${detailInfo}` : faultMsg);
    }
    return text;
}

function xmlTag(xml, tag) {
    const m = new RegExp(`<(?:\\w+:)?${tag}(?:\\s[^>]*)?>([^<]*)<\\/(?:\\w+:)?${tag}>`, "i").exec(xml);
    return m ? m[1] : null;
}

export async function fetchMicrosoftAdsAccounts(accessToken) {
    // 1. Resolve the authenticated user's UserId (required by SearchAccounts below)
    const userXml = await msAdsSoapCall(
        "GetUser",
        `<GetUserRequest xmlns="${MS_ADS_SOAP_NS}"><UserId i:nil="true"/></GetUserRequest>`,
        accessToken
    );
    // User's members serialize alphabetically, so ContactInfo (whose Address
    // carries its own <Id>) comes before the User's Id — strip it first, or
    // the address id gets passed to SearchAccounts and fails with 1310
    // "The user id not found".
    const userBlock = (/<(?:\w+:)?User\b[^>]*>([\s\S]*?)<\/(?:\w+:)?User>/i.exec(userXml)?.[1] || userXml)
        .replace(/<(?:\w+:)?ContactInfo\b[\s\S]*?<\/(?:\w+:)?ContactInfo>/i, "");
    const userId = xmlTag(userBlock, "Id");
    if (!userId) throw new Error(`Could not resolve Microsoft Advertising user from GetUser response: ${userXml.slice(0, 300)}`);

    // 2. Every account this user has access to
    // Predicates must come before PageInfo (WCF deserializes positionally,
    // matching the order in SearchAccountsRequest's data contract), and both
    // their contents live in the Entities namespace, not the default one.
    const searchXml = await msAdsSoapCall(
        "SearchAccounts",
        `<SearchAccountsRequest xmlns="${MS_ADS_SOAP_NS}">
            <Predicates xmlns:e="${MS_ADS_ENTITIES_NS}">
                <e:Predicate><e:Field>UserId</e:Field><e:Operator>Equals</e:Operator><e:Value>${userId}</e:Value></e:Predicate>
            </Predicates>
            <PageInfo xmlns:e="${MS_ADS_ENTITIES_NS}">
                <e:Index>0</e:Index>
                <e:Size>1000</e:Size>
            </PageInfo>
        </SearchAccountsRequest>`,
        accessToken
    );

    const accounts = [];
    const accountBlocks = searchXml.match(/<(?:\w+:)?AdvertiserAccount\b[^>]*>[\s\S]*?<\/(?:\w+:)?AdvertiserAccount>/gi) || [];
    for (const rawBlock of accountBlocks) {
        // Same trap as GetUser above: members serialize alphabetically, so
        // BusinessAddress (with its own <Id>) precedes the account's Id.
        // Reading the address id here makes every later report fail with
        // 2003 "insufficient privileges".
        const block = rawBlock.replace(/<(?:\w+:)?BusinessAddress\b[\s\S]*?<\/(?:\w+:)?BusinessAddress>/i, "");
        const id = xmlTag(block, "Id");
        if (!id) continue;
        const name = xmlTag(block, "Name");
        const number = xmlTag(block, "AccountNumber") || xmlTag(block, "Number");
        const currency = xmlTag(block, "CurrencyCode");
        accounts.push({
            id,
            name: name || (number ? `Account ${number}` : `Account ${id}`),
            currency: currency || null,
            // Stored as login_customer_id; Reporting sends it as the CustomerId header.
            loginCustomerId: xmlTag(block, "ParentCustomerId") || null,
        });
    }
    if (accounts.length === 0) {
        // Zero accounts on an otherwise-successful call is more likely a
        // parsing mismatch than a genuinely account-less user — log the raw
        // shape so a live debugging pass has something concrete to work from.
        console.warn("[fetchMicrosoftAdsAccounts] SearchAccounts returned no parseable AdvertiserAccount blocks:", searchXml.slice(0, 500));
    }
    return accounts;
}

// ── Microsoft Advertising: Reporting Service (SOAP, async report flow) ───────
// Unlike Google/Meta, Bing Ads has no synchronous "run this query, get JSON
// back" endpoint for performance metrics — campaign spend/clicks/impressions
// only come out of the Reporting Service's async report flow: submit a
// report request, poll until it's ready, then download a ZIP containing a
// CSV. All three steps, plus the ZIP/CSV parsing, are implemented here by
// hand (no zip or XML library — same dependency-light style as the rest of
// this file). This has NOT been verified against a live account (none is
// connected as of writing) — the request/response shapes follow Microsoft's
// documented v13 schema as closely as possible, but exact element order,
// namespace placement, and required SOAP headers for this service have a
// real chance of needing a debugging pass on the first live call, same as
// fetchMicrosoftAdsAccounts above. Errors are surfaced with raw response
// text (never silently swallowed) so that pass has something to go on.
const MS_ADS_REPORTING_NS = "https://bingads.microsoft.com/Reporting/v13";
// Unlike Customer Management, Reporting has no separate Entities namespace:
// every ReportRequest member (Columns, Scope, Time and their children) lives
// in MS_ADS_REPORTING_NS. WCF reads members in alphabetical order and drops
// out-of-order or wrong-namespace elements silently — e.g. CustomDateRangeEnd
// must precede CustomDateRangeStart, or the request fails with 2008.
const MS_ADS_ARRAYS_NS = "http://schemas.microsoft.com/2003/10/Serialization/Arrays";
const MS_ADS_REPORTING_ENDPOINT = "https://reporting.api.bingads.microsoft.com/Api/Advertiser/Reporting/v13/ReportingService.svc";

async function msAdsReportingSoapCall(action, bodyXml, accessToken, accountId, customerId) {
    const devToken = process.env.MICROSOFT_ADS_DEVELOPER_TOKEN || "";
    const envelope = `<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" xmlns:i="http://www.w3.org/2001/XMLSchema-instance">
  <soap:Header>
    <Action mustUnderstand="1" xmlns="${MS_ADS_REPORTING_NS}">${action}</Action>
    <ApplicationToken i:nil="true" xmlns="${MS_ADS_REPORTING_NS}"/>
    <AuthenticationToken xmlns="${MS_ADS_REPORTING_NS}">${accessToken}</AuthenticationToken>
    <CustomerAccountId xmlns="${MS_ADS_REPORTING_NS}">${accountId}</CustomerAccountId>
    ${customerId ? `<CustomerId xmlns="${MS_ADS_REPORTING_NS}">${customerId}</CustomerId>` : ""}
    <DeveloperToken xmlns="${MS_ADS_REPORTING_NS}">${devToken}</DeveloperToken>
  </soap:Header>
  <soap:Body>${bodyXml}</soap:Body>
</soap:Envelope>`;

    const resp = await fetch(MS_ADS_REPORTING_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "text/xml; charset=utf-8", SOAPAction: `"${action}"` },
        body: envelope,
    });
    const text = await resp.text();
    const faultMatch = /<(?:\w+:)?Reason>[\s\S]*?<(?:\w+:)?Text[^>]*>([^<]*)<|<faultstring>([^<]*)<\/faultstring>/i.exec(text);
    if (!resp.ok || faultMatch) {
        const faultMsg = faultMatch?.[1] || faultMatch?.[2]
            || /<(?:\w+:)?Message>([^<]*)<\/(?:\w+:)?Message>/i.exec(text)?.[1]
            || `Microsoft Ads Reporting API error (${resp.status}): ${text.slice(0, 300)}`;
        const detailBlock = /<(?:\w+:)?[Dd]etail[^>]*>([\s\S]*?)<\/(?:\w+:)?[Dd]etail>/i.exec(text)?.[1];
        const codeMsgPairs = detailBlock
            // Sibling elements (e.g. an empty <a:Details/>) can sit between
            // Code and Message, so allow anything short of the error's close tag.
            ? [...detailBlock.matchAll(/<(?:\w+:)?Code>([^<]*)<\/(?:\w+:)?Code>(?:(?!<\/(?:\w+:)?(?:Operation|Batch)Error>)[\s\S])*?<(?:\w+:)?Message>([^<]*)<\/(?:\w+:)?Message>/gi)]
                .map((m) => `${m[1]}: ${m[2]}`)
            : [];
        const detailInfo = codeMsgPairs.length > 0 ? codeMsgPairs.join("; ") : detailBlock?.slice(0, 500);
        throw new Error(detailInfo ? `${faultMsg} | Detail: ${detailInfo}` : faultMsg);
    }
    return text;
}

// Text content comes back XML-escaped — notably ReportDownloadUrl, whose
// signed query string has every "&" as "&amp;"; fetching it undecoded fails
// with 409.
function msAdsXmlTag(xml, tag) {
    const m = new RegExp(`<(?:\\w+:)?${tag}(?:\\s[^>]*)?>([^<]*)<\\/(?:\\w+:)?${tag}>`, "i").exec(xml);
    if (!m) return null;
    return m[1]
        .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'")
        .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
        .replace(/&amp;/g, "&");
}

function toBingDateParts(isoDate) {
    const [year, month, day] = isoDate.split("-").map(Number);
    return { day, month, year };
}

// Minimal hand-rolled ZIP reader — Bing report downloads are a ZIP containing
// exactly one CSV entry, so this reads the End Of Central Directory record
// (searched from the end, since a comment field can precede it) to locate
// the central directory, follows its first entry to the entry's local file
// header, and inflates (or passes through, if stored uncompressed) just
// that one entry. Not a general-purpose unzip — deliberately narrow to what
// a single-file report archive needs.
function readUInt16LE(buf, o) { return buf[o] | (buf[o + 1] << 8); }
function readUInt32LE(buf, o) { return (buf[o] | (buf[o + 1] << 8) | (buf[o + 2] << 16) | (buf[o + 3] << 24)) >>> 0; }

function unzipFirstEntry(buf) {
    const EOCD_SIG = 0x06054b50;
    let eocdOffset = -1;
    const searchStart = Math.max(0, buf.length - 22 - 65536);
    for (let i = buf.length - 22; i >= searchStart; i--) {
        if (readUInt32LE(buf, i) === EOCD_SIG) { eocdOffset = i; break; }
    }
    if (eocdOffset === -1) throw new Error("Report download is not a valid ZIP (no End Of Central Directory record found)");
    const cdOffset = readUInt32LE(buf, eocdOffset + 16);

    const CD_SIG = 0x02014b50;
    if (readUInt32LE(buf, cdOffset) !== CD_SIG) throw new Error("Malformed ZIP central directory in report download");
    const compMethod = readUInt16LE(buf, cdOffset + 10);
    const compSize    = readUInt32LE(buf, cdOffset + 20);
    const lfhOffset   = readUInt32LE(buf, cdOffset + 42);

    const LFH_SIG = 0x04034b50;
    if (readUInt32LE(buf, lfhOffset) !== LFH_SIG) throw new Error("Malformed ZIP local file header in report download");
    const lfhNameLen  = readUInt16LE(buf, lfhOffset + 26);
    const lfhExtraLen = readUInt16LE(buf, lfhOffset + 28);
    const dataStart = lfhOffset + 30 + lfhNameLen + lfhExtraLen;
    const compressed = buf.slice(dataStart, dataStart + compSize);

    if (compMethod === 0) return compressed;
    if (compMethod === 8) return zlib.inflateRawSync(compressed);
    throw new Error(`Unsupported ZIP compression method in report download: ${compMethod}`);
}

// Bing's CSV reports include a couple of preamble/footer lines around the
// actual data by default (report title, date-range line, blank lines) —
// rather than depending on exact line positions, this finds the header row
// by content (the first line starting with a quoted "CampaignId") and reads
// until a blank line or EOF. Handles the common case of no embedded commas/
// quotes needing escaping in campaign names; a campaign name containing a
// comma would need full CSV-quote-aware parsing, which this simple split
// does not do.
// Splits one CSV line, keeping commas inside quoted cells (campaign names)
// and unescaping doubled quotes.
function splitCsvLine(line) {
    const cells = [];
    let cur = "", quoted = false;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (quoted) {
            if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
            else if (ch === '"') quoted = false;
            else cur += ch;
        } else if (ch === '"') quoted = true;
        else if (ch === ",") { cells.push(cur.trim()); cur = ""; }
        else cur += ch;
    }
    cells.push(cur.trim());
    return cells;
}

function parseSimpleCsv(text) {
    const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
    // Matched by presence, not position — the requested Columns order isn't
    // guaranteed to be the order the report actually comes back in.
    const headerIdx = lines.findIndex(l => /(^|,)"?CampaignId"?(,|$)/i.test(l.trim()));
    if (headerIdx === -1) return [];
    const headers = splitCsvLine(lines[headerIdx]);
    const rows = [];
    for (let i = headerIdx + 1; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line) break;
        const cells = splitCsvLine(line);
        const row = {};
        headers.forEach((h, idx) => { row[h] = cells[idx]; });
        rows.push(row);
    }
    return rows;
}

export async function fetchMicrosoftAdsCampaigns(conn, fromDate, toDate) {
    if (!conn.account_id) throw new Error("No Microsoft Advertising account linked.");
    const { day: sd, month: sm, year: sy } = toBingDateParts(fromDate);
    const { day: ed, month: em, year: ey } = toBingDateParts(toDate);

    const submitBody = `
        <SubmitGenerateReportRequest xmlns="${MS_ADS_REPORTING_NS}">
            <ReportRequest i:type="CampaignPerformanceReportRequest">
                <Format>Csv</Format>
                <ReportName>ConversionsCampaignPerformance</ReportName>
                <ReturnOnlyCompleteData>false</ReturnOnlyCompleteData>
                <Aggregation>Summary</Aggregation>
                <Columns>
                    <CampaignPerformanceReportColumn>CampaignId</CampaignPerformanceReportColumn>
                    <CampaignPerformanceReportColumn>CampaignName</CampaignPerformanceReportColumn>
                    <CampaignPerformanceReportColumn>CampaignStatus</CampaignPerformanceReportColumn>
                    <CampaignPerformanceReportColumn>CampaignType</CampaignPerformanceReportColumn>
                    <CampaignPerformanceReportColumn>Impressions</CampaignPerformanceReportColumn>
                    <CampaignPerformanceReportColumn>Clicks</CampaignPerformanceReportColumn>
                    <CampaignPerformanceReportColumn>Spend</CampaignPerformanceReportColumn>
                    <CampaignPerformanceReportColumn>Conversions</CampaignPerformanceReportColumn>
                    <CampaignPerformanceReportColumn>ViewThroughConversions</CampaignPerformanceReportColumn>
                    <CampaignPerformanceReportColumn>Revenue</CampaignPerformanceReportColumn>
                </Columns>
                <Scope>
                    <AccountIds xmlns:a="${MS_ADS_ARRAYS_NS}"><a:long>${conn.account_id}</a:long></AccountIds>
                </Scope>
                <Time>
                    <CustomDateRangeEnd><Day>${ed}</Day><Month>${em}</Month><Year>${ey}</Year></CustomDateRangeEnd>
                    <CustomDateRangeStart><Day>${sd}</Day><Month>${sm}</Month><Year>${sy}</Year></CustomDateRangeStart>
                    <ReportTimeZone>GreenwichMeanTimeDublinEdinburghLisbonLondon</ReportTimeZone>
                </Time>
            </ReportRequest>
        </SubmitGenerateReportRequest>`;

    const submitXml = await msAdsReportingSoapCall("SubmitGenerateReport", submitBody, conn.access_token, conn.account_id, conn.login_customer_id);
    const reportRequestId = msAdsXmlTag(submitXml, "ReportRequestId");
    if (!reportRequestId) throw new Error(`Could not read ReportRequestId from SubmitGenerateReport response: ${submitXml.slice(0, 300)}`);

    const pollBody = `<PollGenerateReportRequest xmlns="${MS_ADS_REPORTING_NS}"><ReportRequestId>${reportRequestId}</ReportRequestId></PollGenerateReportRequest>`;

    // Reports typically finish in a few seconds but there's no push
    // notification here, only polling — cap total wait so a slow/stuck
    // report fails the request instead of hanging it indefinitely.
    let downloadUrl = null;
    const maxAttempts = 10;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
        await new Promise(r => setTimeout(r, attempt === 0 ? 1500 : 3000));
        const pollXml = await msAdsReportingSoapCall("PollGenerateReport", pollBody, conn.access_token, conn.account_id, conn.login_customer_id);
        const status = msAdsXmlTag(pollXml, "Status");
        if (status === "Success") {
            downloadUrl = msAdsXmlTag(pollXml, "ReportDownloadUrl");
            // Success without a URL means the range has no data at all
            if (!downloadUrl) return [];
            break;
        }
        if (status === "Error") {
            throw new Error(`Microsoft Ads report generation failed: ${pollXml.slice(0, 300)}`);
        }
        // status === "Pending" (or unrecognized) — keep polling
    }
    if (!downloadUrl) throw new Error("Microsoft Ads report did not complete within the polling window.");

    const zipResp = await fetch(downloadUrl);
    if (!zipResp.ok) throw new Error(`Could not download Microsoft Ads report (${zipResp.status}).`);
    const zipBuf = Buffer.from(await zipResp.arrayBuffer());
    const csvBuf = unzipFirstEntry(zipBuf);
    const rows = parseSimpleCsv(csvBuf.toString("utf8"));

    const currency = conn.account_currency || "USD";
    return rows
        .filter(r => r.CampaignId)
        .map(r => ({
            id: r.CampaignId,
            name: r.CampaignName || `Campaign ${r.CampaignId}`,
            status: r.CampaignStatus || null,
            channelType: r.CampaignType || null,
            clicks: Number(r.Clicks || 0),
            impressions: Number(r.Impressions || 0),
            spend: Number(String(r.Spend || "0").replace(/[^0-9.-]/g, "")) || 0,
            conversions: Number(String(r.Conversions || "0").replace(/[^0-9.-]/g, "")) || 0,
            viewThrough: Number(String(r.ViewThroughConversions || "0").replace(/[^0-9.-]/g, "")) || 0,
            conversionValue: Number(String(r.Revenue || "0").replace(/[^0-9.-]/g, "")) || 0,
            currency,
        }))
        .sort((a, b) => b.spend - a.spend);
}

export async function fetchMetaAdsCampaigns(conn, fromDate, toDate) {
    const accountId = String(conn.account_id || "").replace(/^act_/, "");
    if (!accountId) throw new Error("No Meta Ad Account linked.");
    // level: "campaign" with no time_increment returns one row per campaign
    // already aggregated over the whole time_range, unlike Google Ads' query
    // above which returns one row per campaign per day and needs summing.
    const params = new URLSearchParams({
        fields: "campaign_id,campaign_name,clicks,spend,impressions,account_currency,actions,action_values",
        time_range: JSON.stringify({ since: fromDate, until: toDate }),
        level: "campaign",
        action_attribution_windows: JSON.stringify(["7d_click", "1d_view"]),
        limit: "500",
        access_token: conn.access_token,
    });
    const resp = await fetch(`https://graph.facebook.com/v26.0/act_${accountId}/insights?${params}`);
    if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        throw new Error(err?.error?.message || `Meta API error (${resp.status})`);
    }
    const data = await resp.json();
    const fallbackCurrency = conn.account_currency || "USD";
    return (data.data || [])
        .filter(row => row.campaign_id)
        .map(row => ({
            id: row.campaign_id,
            name: row.campaign_name || `Campaign ${row.campaign_id}`,
            status: null,
            channelType: null,
            clicks: Number(row.clicks || 0),
            impressions: Number(row.impressions || 0),
            spend: Number(row.spend || 0),
            ...metaConversions(row),
            currency: row.account_currency || fallbackCurrency,
        }))
        .sort((a, b) => b.spend - a.spend);
}

// Meta's website conversions: the pixel's standard conversion events and
// custom conversions. Meta also returns rolled-up types (purchase,
// omni_purchase, lead…) for the same events, so only the offsite_conversion.*
// entries are counted, never both.
const META_CONVERSION_TYPES = new Set([
    "offsite_conversion.fb_pixel_purchase", "offsite_conversion.fb_pixel_lead",
    "offsite_conversion.fb_pixel_complete_registration", "offsite_conversion.fb_pixel_submit_application",
    "offsite_conversion.fb_pixel_contact", "offsite_conversion.fb_pixel_schedule",
    "offsite_conversion.fb_pixel_start_trial", "offsite_conversion.fb_pixel_subscribe",
]);
const isMetaConversion = (type) => META_CONVERSION_TYPES.has(type) || String(type || "").startsWith("offsite_conversion.custom.");

/** { conversions (7-day click), viewThrough (1-day view), conversionValue } from an insights row. */
export function metaConversions(row) {
    let conversions = 0, viewThrough = 0, conversionValue = 0;
    for (const a of row?.actions || []) {
        if (!isMetaConversion(a.action_type)) continue;
        conversions += Number(a["7d_click"] || 0);
        viewThrough += Number(a["1d_view"] || 0);
    }
    for (const a of row?.action_values || []) {
        if (!isMetaConversion(a.action_type)) continue;
        conversionValue += Number(a["7d_click"] || 0) + Number(a["1d_view"] || 0);
    }
    return { conversions, viewThrough, conversionValue };
}

/** Meta's own conversions per day → { "YYYY-MM-DD": { conversions, viewThrough } }. */
export async function fetchMetaAdsDailyConversions(conn, fromDate, toDate) {
    const accountId = String(conn.account_id || "").replace(/^act_/, "");
    if (!accountId) throw new Error("No Meta Ad Account linked.");
    const params = new URLSearchParams({
        fields: "actions",
        time_range: JSON.stringify({ since: fromDate, until: toDate }),
        time_increment: "1",
        level: "account",
        limit: "500",
        action_attribution_windows: JSON.stringify(["7d_click", "1d_view"]),
        access_token: conn.access_token,
    });
    const resp = await fetch(`https://graph.facebook.com/v26.0/act_${accountId}/insights?${params}`);
    if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        throw new Error(err?.error?.message || `Meta API error (${resp.status})`);
    }
    const data = await resp.json();
    const out = {};
    for (const row of data.data || []) {
        if (!row.date_start) continue;
        const { conversions, viewThrough } = metaConversions(row);
        out[row.date_start] = { conversions, viewThrough };
    }
    return out;
}

async function fetchMetaAds(conn, fromDate, toDate) {
    const accountId = String(conn.account_id || "").replace(/^act_/, "");
    if (!accountId) throw new Error("No Meta Ad Account linked.");
    const params = new URLSearchParams({
        fields: "clicks,spend,impressions,account_currency",
        time_range: JSON.stringify({ since: fromDate, until: toDate }),
        level: "account",
        access_token: conn.access_token,
    });
    const resp = await fetch(`https://graph.facebook.com/v26.0/act_${accountId}/insights?${params}`);
    if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        throw new Error(err?.error?.message || `Meta API error (${resp.status})`);
    }
    const data = await resp.json();
    const row = data.data?.[0];
    if (!row) return { clicks: 0, spend: 0, currency: "USD", impressions: 0 };
    return {
        clicks: Number(row.clicks || 0),
        spend: Number(row.spend || 0),
        currency: row.account_currency || "USD",
        impressions: Number(row.impressions || 0),
    };
}

// LinkedIn retires each monthly API version after about a year, and requests
// then fail with "Requested version … is not active" (426). 202611 was active
// on 2026-12-20 (202601–202611 were; 202512 and older retired). Bump yearly.
export const LINKEDIN_VERSION = "202611";
export const linkedInHeaders = (token) => ({ Authorization: `Bearer ${token}`, "LinkedIn-Version": LINKEDIN_VERSION });

// Spend in the account's own currency (costInLocalCurrency), like the other
// platforms; costInUsd is LinkedIn's conversion and was labelled USD even for
// DKK accounts. The currency comes from the ad account, once per connection.
async function linkedInCurrency(conn) {
    if (conn.account_currency) return conn.account_currency;
    const r = await fetch(`https://api.linkedin.com/rest/adAccounts/${encodeURIComponent(conn.account_id)}`, {
        headers: linkedInHeaders(conn.access_token),
    }).catch(() => null);
    const currency = r?.ok ? (await r.json().catch(() => ({}))).currency || null : null;
    if (currency) conn.account_currency = currency;
    return currency;
}

function linkedInSpend(row, currency) {
    return currency
        ? { spend: Number(row.costInLocalCurrency || 0), currency }
        : { spend: Number(row.costInUsd || 0), currency: "USD" };
}

async function fetchLinkedInAds(conn, fromDate, toDate) {
    if (!conn.account_id) throw new Error("No LinkedIn Ads account linked.");
    const [fy, fm, fd] = fromDate.split("-").map(Number);
    const [ty, tm, td] = toDate.split("-").map(Number);
    const params = new URLSearchParams({
        q: "analytics",
        "dateRange.start.year": fy, "dateRange.start.month": fm, "dateRange.start.day": fd,
        "dateRange.end.year": ty,   "dateRange.end.month": tm,   "dateRange.end.day": td,
        pivot: "ACCOUNT",
        timeGranularity: "ALL",
        fields: "clicks,costInUsd,costInLocalCurrency,impressions",
    });
    params.append("accounts", `urn:li:sponsoredAccount:${conn.account_id}`);
    const resp = await fetch(`https://api.linkedin.com/rest/adAnalytics?${params}`, {
        headers: linkedInHeaders(conn.access_token),
    });
    if (!resp.ok) {
        const raw = await resp.text().catch(() => "");
        let err = {};
        try { err = JSON.parse(raw); } catch {}
        throw new Error(err?.message || `LinkedIn API error (${resp.status}): ${raw.slice(0, 200)}`);
    }
    const data = await resp.json();
    const currency = await linkedInCurrency(conn);
    const row = data.elements?.[0];
    if (!row) return { clicks: 0, spend: 0, currency: currency || "USD", impressions: 0 };
    return {
        clicks: Number(row.clicks || 0),
        ...linkedInSpend(row, currency),
        impressions: Number(row.impressions || 0),
    };
}

async function fetchGoogleAnalytics(conn, fromDate, toDate) {
    if (!conn.account_id) throw new Error("No GA4 property linked.");
    const resp = await fetch(
        `https://analyticsdata.googleapis.com/v1beta/properties/${conn.account_id}:runReport`,
        {
            method: "POST",
            headers: { Authorization: `Bearer ${conn.access_token}`, "Content-Type": "application/json" },
            body: JSON.stringify({
                dateRanges: [{ startDate: fromDate, endDate: toDate }],
                metrics: [{ name: "sessions" }],
            }),
        }
    );
    if (!resp.ok) {
        const raw = await resp.text().catch(() => "");
        let err = {};
        try { err = JSON.parse(raw); } catch {}
        throw new Error(err?.error?.message || `GA4 API error (${resp.status}): ${raw.slice(0, 200)}`);
    }
    const data = await resp.json();
    const sessions = Number(data.rows?.[0]?.metricValues?.[0]?.value || 0);
    return { clicks: sessions, sessions, spend: 0, currency: null, impressions: 0 };
}

// Account-level totals via the same per-campaign report, summed — avoids
// standing up a second (AccountPerformanceReportRequest) report shape for
// an aggregate that the campaign-level report already contains.
async function fetchMicrosoftAds(conn, fromDate, toDate) {
    const campaigns = await fetchMicrosoftAdsCampaigns(conn, fromDate, toDate);
    const totals = campaigns.reduce((acc, c) => ({
        clicks: acc.clicks + c.clicks,
        impressions: acc.impressions + c.impressions,
        spend: acc.spend + c.spend,
    }), { clicks: 0, impressions: 0, spend: 0 });
    return { ...totals, spend: +totals.spend.toFixed(2), currency: conn.account_currency || "USD" };
}

export async function fetchPlatformData(conn, fromDate, toDate, db) {
    switch (conn.platform) {
        case "google_ads":       return fetchGoogleAds(conn, fromDate, toDate, db);
        case "meta_ads":         return fetchMetaAds(conn, fromDate, toDate);
        case "linkedin_ads":     return fetchLinkedInAds(conn, fromDate, toDate);
        case "google_analytics": return fetchGoogleAnalytics(conn, fromDate, toDate);
        case "microsoft_ads":    return fetchMicrosoftAds(conn, fromDate, toDate);
        case "openai_ads":       return fetchOpenAIAds(conn, fromDate, toDate);
        default:
            throw new Error(`Unsupported platform: ${conn.platform}`);
    }
}

// ── Daily granularity fetch (one API call, returns per-day map) ───────────────

async function fetchGoogleAdsDaily(conn, fromDate, toDate, db) {
    const customerId = conn.account_id.replace(/\D/g, "");
    const devToken = process.env.GOOGLE_ADS_DEVELOPER_TOKEN || "";
    const headers = {
        Authorization: `Bearer ${conn.access_token}`,
        "developer-token": devToken,
        "Content-Type": "application/json",
    };
    if (conn.login_customer_id) headers["login-customer-id"] = String(conn.login_customer_id).replace(/\D/g, "");

    const post = (query) => fetch(
        `https://googleads.googleapis.com/v25/customers/${customerId}/googleAds:search`,
        { method: "POST", headers, body: JSON.stringify({ query }) }
    );

    const resp = await post(`
        SELECT customer.currency_code, segments.date, metrics.clicks, metrics.cost_micros, metrics.impressions
        FROM campaign
        WHERE segments.date BETWEEN '${fromDate}' AND '${toDate}'
          AND campaign.status != 'REMOVED'
    `);
    if (!resp.ok) {
        const raw = await resp.text().catch(() => "");
        let err = {};
        try { err = JSON.parse(raw); } catch {}
        throw new Error(err?.error?.message || `Google Ads API error (${resp.status}): ${raw.slice(0, 200)}`);
    }
    const data = await resp.json();
    const byDay = {};
    let currency = conn.account_currency || null;
    for (const row of (data.results || [])) {
        const date = row.segments?.date;
        if (!date) continue;
        if (!byDay[date]) byDay[date] = { clicks: 0, impressions: 0, spendMicros: 0 };
        byDay[date].clicks      += Number(row.metrics?.clicks || 0);
        byDay[date].spendMicros += Number(row.metrics?.costMicros ?? row.metrics?.cost_micros ?? 0);
        byDay[date].impressions += Number(row.metrics?.impressions || 0);
        if (!currency) currency = row.customer?.currencyCode || null;
    }
    if (currency && currency !== conn.account_currency && db && conn.id) {
        db.query(
            `UPDATE ad_platform_connections SET account_currency=$1, updated_at=NOW() WHERE id=$2`,
            [currency, conn.id]
        ).catch(() => {});
        db.query(
            `UPDATE ad_daily_data SET currency=$1, spend_eur=NULL
             WHERE organisation_id=$2 AND domain=$3 AND platform='google_ads' AND currency IS DISTINCT FROM $1`,
            [currency, conn.organisation_id, conn.domain]
        ).catch(() => {});
    }
    const resolvedCurrency = currency || "USD";
    const result = {};
    for (const [date, v] of Object.entries(byDay)) {
        result[date] = {
            clicks: v.clicks,
            impressions: v.impressions,
            spend: +(v.spendMicros / 1_000_000).toFixed(4),
            currency: resolvedCurrency,
        };
    }
    return result;
}

async function fetchMetaAdsDaily(conn, fromDate, toDate) {
    const accountId = String(conn.account_id || "").replace(/^act_/, "");
    const params = new URLSearchParams({
        fields: "clicks,spend,impressions,account_currency,date_start",
        time_range: JSON.stringify({ since: fromDate, until: toDate }),
        level: "account",
        time_increment: "1",
        access_token: conn.access_token,
    });
    const resp = await fetch(`https://graph.facebook.com/v26.0/act_${accountId}/insights?${params}`);
    if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        throw new Error(err?.error?.message || `Meta API error (${resp.status})`);
    }
    const data = await resp.json();
    const result = {};
    for (const row of (data.data || [])) {
        const date = row.date_start;
        if (!date) continue;
        result[date] = {
            clicks: Number(row.clicks || 0),
            spend: Number(row.spend || 0),
            currency: row.account_currency || "USD",
            impressions: Number(row.impressions || 0),
        };
    }
    return result;
}

async function fetchLinkedInAdsDaily(conn, fromDate, toDate) {
    const [fy, fm, fd] = fromDate.split("-").map(Number);
    const [ty, tm, td] = toDate.split("-").map(Number);
    const params = new URLSearchParams({
        q: "analytics",
        "dateRange.start.year": fy, "dateRange.start.month": fm, "dateRange.start.day": fd,
        "dateRange.end.year": ty,   "dateRange.end.month": tm,   "dateRange.end.day": td,
        pivot: "ACCOUNT",
        timeGranularity: "DAILY",
        fields: "clicks,costInUsd,costInLocalCurrency,impressions,dateRange",
    });
    params.append("accounts", `urn:li:sponsoredAccount:${conn.account_id}`);
    const resp = await fetch(`https://api.linkedin.com/rest/adAnalytics?${params}`, {
        headers: linkedInHeaders(conn.access_token),
    });
    if (!resp.ok) {
        const raw = await resp.text().catch(() => "");
        let err = {};
        try { err = JSON.parse(raw); } catch {}
        throw new Error(err?.message || `LinkedIn API error (${resp.status}): ${raw.slice(0, 200)}`);
    }
    const data = await resp.json();
    const currency = await linkedInCurrency(conn);
    const result = {};
    for (const el of (data.elements || [])) {
        const s = el.dateRange?.start;
        if (!s) continue;
        const date = `${s.year}-${String(s.month).padStart(2, "0")}-${String(s.day).padStart(2, "0")}`;
        result[date] = {
            clicks: Number(el.clicks || 0),
            ...linkedInSpend(el, currency),
            impressions: Number(el.impressions || 0),
        };
    }
    return result;
}

async function fetchGoogleAnalyticsDaily(conn, fromDate, toDate) {
    const resp = await fetch(
        `https://analyticsdata.googleapis.com/v1beta/properties/${conn.account_id}:runReport`,
        {
            method: "POST",
            headers: { Authorization: `Bearer ${conn.access_token}`, "Content-Type": "application/json" },
            body: JSON.stringify({
                dateRanges: [{ startDate: fromDate, endDate: toDate }],
                dimensions: [{ name: "date" }],
                metrics: [{ name: "sessions" }],
            }),
        }
    );
    if (!resp.ok) {
        const raw = await resp.text().catch(() => "");
        let err = {};
        try { err = JSON.parse(raw); } catch {}
        throw new Error(err?.error?.message || `GA4 API error (${resp.status}): ${raw.slice(0, 200)}`);
    }
    const data = await resp.json();
    const result = {};
    for (const row of (data.rows || [])) {
        const raw = row.dimensionValues?.[0]?.value;
        if (!raw || raw.length !== 8) continue;
        const date = `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`;
        result[date] = {
            clicks: Number(row.metricValues?.[0]?.value || 0),
            spend: 0,
            currency: null,
            impressions: 0,
        };
    }
    return result;
}

// GSC has no "spend" concept (clicks/impressions/ctr/position only) — spend
// stays 0/null like fetchGoogleAnalyticsDaily above, and ad-spend-report.js
// excludes this platform from spend totals the same way it already excludes
// google_analytics. `avg_position` isn't part of the shared
// fetchPlatformDataDaily shape (see doc comment at the top of this file) —
// callers that need it read `avgPosition` off each day's result directly;
// ad_daily_data has its own `avg_position` column for the cached path.
// Every property of the connection (main + extra_account_ids, see
// _gsc-properties.js), days added up — properties never overlap.
async function fetchSearchConsoleDaily(conn, fromDate, toDate) {
    if (!conn.account_id) throw new Error("No Search Console property linked.");
    const maps = await Promise.all(gscProperties(conn).map((p) => fetchSearchConsoleDailyOne(conn, p, fromDate, toDate)));
    return maps.length === 1 ? maps[0] : sumDaily(maps);
}

async function fetchSearchConsoleDailyOne(conn, siteUrl, fromDate, toDate) {
    const resp = await fetch(
        `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`,
        {
            method: "POST",
            headers: { Authorization: `Bearer ${conn.access_token}`, "Content-Type": "application/json" },
            body: JSON.stringify({
                startDate: fromDate,
                endDate: toDate,
                dimensions: ["date"],
                rowLimit: 25000,
                // "all" includes GSC's fresh/not-yet-finalized data for the
                // most recent few days — the default ("final" only) silently
                // drops them, so a date range ending "today" would otherwise
                // look like a dip that isn't real, just not finalized yet.
                dataState: "all",
            }),
        }
    );
    if (!resp.ok) {
        const raw = await resp.text().catch(() => "");
        let err = {};
        try { err = JSON.parse(raw); } catch {}
        throw new Error(err?.error?.message || `Search Console API error (${resp.status}): ${raw.slice(0, 200)}`);
    }
    const data = await resp.json();
    const result = {};
    for (const row of (data.rows || [])) {
        const date = row.keys?.[0];
        if (!date) continue;
        result[date] = {
            clicks: Number(row.clicks || 0),
            impressions: Number(row.impressions || 0),
            spend: 0,
            currency: null,
            avgPosition: Number.isFinite(row.position) ? row.position : null,
        };
    }
    return result;
}

// Single-URL indexing status via GSC's URL Inspection API — note this is a
// genuinely different quota bucket from searchAnalytics.query above (2,000
// inspections/day/property, 600/minute), so callers need their own batching/
// rate-limit discipline; this function itself does no batching, it's a
// one-shot per call. Returns null on any failure (unreachable, not owned by
// this property, quota exceeded, ...) rather than throwing, so a caller
// iterating many URLs can just skip a failed one instead of aborting the
// whole batch.
export async function inspectGscUrl(accessToken, siteUrl, url) {
    try {
        const resp = await fetch(
            `https://searchconsole.googleapis.com/v1/urlInspection/index:inspect`,
            {
                method: "POST",
                headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
                body: JSON.stringify({ inspectionUrl: url, siteUrl }),
                // One slow inspection mustn't eat the cron's whole time budget
                signal: AbortSignal.timeout(20_000),
            }
        );
        if (!resp.ok) return null;
        const data = await resp.json().catch(() => null);
        const result = data?.inspectionResult?.indexStatusResult;
        if (!result) return null;
        return {
            verdict:         result.verdict || "UNKNOWN",
            coverageState:   result.coverageState || null,
            indexingState:   result.indexingState || null,
            robotsTxtState:  result.robotsTxtState || null,
            lastCrawlTime:   result.lastCrawlTime || null,
            googleCanonical: result.googleCanonical || null,
            userCanonical:   result.userCanonical || null,
        };
    } catch {
        return null;
    }
}

// Same Reporting Service flow as fetchMicrosoftAdsCampaigns, with
// Aggregation: Daily and a TimePeriod column instead of Summary — one row
// per campaign per day, summed here into an account-level daily total to
// match every other platform's fetchPlatformDataDaily shape. Same
// live-account caveat as fetchMicrosoftAdsCampaigns above.
async function fetchMicrosoftAdsDaily(conn, fromDate, toDate) {
    if (!conn.account_id) throw new Error("No Microsoft Advertising account linked.");
    const { day: sd, month: sm, year: sy } = toBingDateParts(fromDate);
    const { day: ed, month: em, year: ey } = toBingDateParts(toDate);

    const submitBody = `
        <SubmitGenerateReportRequest xmlns="${MS_ADS_REPORTING_NS}">
            <ReportRequest i:type="CampaignPerformanceReportRequest">
                <Format>Csv</Format>
                <ReportName>ConversionsCampaignPerformanceDaily</ReportName>
                <ReturnOnlyCompleteData>false</ReturnOnlyCompleteData>
                <Aggregation>Daily</Aggregation>
                <Columns>
                    <CampaignPerformanceReportColumn>CampaignId</CampaignPerformanceReportColumn>
                    <CampaignPerformanceReportColumn>TimePeriod</CampaignPerformanceReportColumn>
                    <CampaignPerformanceReportColumn>Impressions</CampaignPerformanceReportColumn>
                    <CampaignPerformanceReportColumn>Clicks</CampaignPerformanceReportColumn>
                    <CampaignPerformanceReportColumn>Spend</CampaignPerformanceReportColumn>
                </Columns>
                <Scope>
                    <AccountIds xmlns:a="${MS_ADS_ARRAYS_NS}"><a:long>${conn.account_id}</a:long></AccountIds>
                </Scope>
                <Time>
                    <CustomDateRangeEnd><Day>${ed}</Day><Month>${em}</Month><Year>${ey}</Year></CustomDateRangeEnd>
                    <CustomDateRangeStart><Day>${sd}</Day><Month>${sm}</Month><Year>${sy}</Year></CustomDateRangeStart>
                    <ReportTimeZone>GreenwichMeanTimeDublinEdinburghLisbonLondon</ReportTimeZone>
                </Time>
            </ReportRequest>
        </SubmitGenerateReportRequest>`;

    const submitXml = await msAdsReportingSoapCall("SubmitGenerateReport", submitBody, conn.access_token, conn.account_id, conn.login_customer_id);
    const reportRequestId = msAdsXmlTag(submitXml, "ReportRequestId");
    if (!reportRequestId) throw new Error(`Could not read ReportRequestId from SubmitGenerateReport response: ${submitXml.slice(0, 300)}`);

    const pollBody = `<PollGenerateReportRequest xmlns="${MS_ADS_REPORTING_NS}"><ReportRequestId>${reportRequestId}</ReportRequestId></PollGenerateReportRequest>`;
    let downloadUrl = null;
    for (let attempt = 0; attempt < 10; attempt++) {
        await new Promise(r => setTimeout(r, attempt === 0 ? 1500 : 3000));
        const pollXml = await msAdsReportingSoapCall("PollGenerateReport", pollBody, conn.access_token, conn.account_id, conn.login_customer_id);
        const status = msAdsXmlTag(pollXml, "Status");
        if (status === "Success") {
            downloadUrl = msAdsXmlTag(pollXml, "ReportDownloadUrl");
            // Success without a URL means the range has no data at all
            if (!downloadUrl) return {};
            break;
        }
        if (status === "Error") throw new Error(`Microsoft Ads report generation failed: ${pollXml.slice(0, 300)}`);
    }
    if (!downloadUrl) throw new Error("Microsoft Ads report did not complete within the polling window.");

    const zipResp = await fetch(downloadUrl);
    if (!zipResp.ok) throw new Error(`Could not download Microsoft Ads report (${zipResp.status}).`);
    const csvBuf = unzipFirstEntry(Buffer.from(await zipResp.arrayBuffer()));
    const rows = parseSimpleCsv(csvBuf.toString("utf8"));
    const currency = conn.account_currency || "USD";

    const result = {};
    for (const r of rows) {
        // TimePeriod is documented as MM/DD/YYYY, but v13 Csv reports can
        // also return ISO YYYY-MM-DD — accept both, or every row is dropped
        // and the sync "succeeds" with zero days saved.
        const tp = String(r.TimePeriod || "").trim();
        const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(tp);
        const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(tp);
        if (!us && !iso) {
            console.warn("[fetchMicrosoftAdsDaily] unparseable TimePeriod:", tp);
            continue;
        }
        const date = iso
            ? `${iso[1]}-${iso[2]}-${iso[3]}`
            : `${us[3]}-${us[1].padStart(2, "0")}-${us[2].padStart(2, "0")}`;
        if (!result[date]) result[date] = { clicks: 0, impressions: 0, spend: 0, currency };
        result[date].clicks      += Number(r.Clicks || 0);
        result[date].impressions += Number(r.Impressions || 0);
        result[date].spend       += Number(String(r.Spend || "0").replace(/[^0-9.-]/g, "")) || 0;
    }
    for (const date of Object.keys(result)) {
        result[date].spend = +result[date].spend.toFixed(2);
    }
    return result;
}

// ── Object lookup by numeric ID ───────────────────────────────────────────────
// Used by /api/ad-id-resolve to turn UTM-embedded platform IDs
// (e.g. {campaignid} / {{campaign.id}}) into human-readable names.

/**
 * Resolve a Google Ads numeric ID to the object it belongs to.
 * Tries campaign → ad group → ad in sequence and returns on first match.
 * Returns { type, id, name, parentName? } or null if not found.
 */
export async function fetchGoogleAdsObjectById(conn, id) {
    const customerId = conn.account_id.replace(/\D/g, "");
    const devToken   = process.env.GOOGLE_ADS_DEVELOPER_TOKEN || "";
    const headers    = {
        Authorization:    `Bearer ${conn.access_token}`,
        "developer-token": devToken,
        "Content-Type":   "application/json",
    };
    if (conn.login_customer_id) headers["login-customer-id"] = String(conn.login_customer_id).replace(/\D/g, "");

    const search = (query) => fetch(
        `https://googleads.googleapis.com/v25/customers/${customerId}/googleAds:search`,
        { method: "POST", headers, body: JSON.stringify({ query }) }
    ).then(async r => {
        if (!r.ok) return null;
        const d = await r.json().catch(() => null);
        return d?.results || null;
    }).catch(() => null);

    const numId = String(id).replace(/\D/g, "");

    // Campaign
    const campRows = await search(
        `SELECT campaign.id, campaign.name, campaign.status FROM campaign WHERE campaign.id = ${numId}`
    );
    if (campRows?.length) {
        const c = campRows[0].campaign || campRows[0].Campaign || {};
        return { type: "campaign", id: numId, name: c.name || c.Name || `Campaign ${numId}` };
    }

    // Ad group
    const agRows = await search(
        `SELECT ad_group.id, ad_group.name, campaign.name FROM ad_group WHERE ad_group.id = ${numId}`
    );
    if (agRows?.length) {
        const ag = agRows[0].adGroup   || agRows[0].ad_group  || {};
        const cp = agRows[0].campaign  || {};
        return { type: "ad_group", id: numId, name: ag.name || `Ad group ${numId}`, parentName: cp.name || null };
    }

    // Ad creative
    const adRows = await search(
        `SELECT ad_group_ad.ad.id, ad_group_ad.ad.name, ad_group.name, campaign.name
         FROM ad_group_ad WHERE ad_group_ad.ad.id = ${numId}`
    );
    if (adRows?.length) {
        const ad = adRows[0].adGroupAd?.ad || adRows[0].ad_group_ad?.ad || {};
        const ag = adRows[0].adGroup        || adRows[0].ad_group        || {};
        const cp = adRows[0].campaign       || {};
        return {
            type: "ad", id: numId,
            name: ad.name || `Ad ${numId}`,
            parentName: ag.name || null,
            campaignName: cp.name || null,
        };
    }

    return null;
}

// ── Google Ads: resolve gclid → campaign/ad group via click_view ────────────
// click_view is Google Ads' click-level reporting resource — unlike every
// other fetch* function in this file (which goes account/campaign -> metrics),
// this goes the OTHER direction: given a raw gclid our own tracking script
// captured, ask Google which campaign/ad group actually produced that specific
// click. That's a lookup, not a guess — strictly more reliable than matching
// utm_campaign strings, which can be a stale/wrong literal, an unsubstituted
// ValueTrack placeholder like "{campaignid}", or simply absent (Google's
// default auto-tagging appends only gclid to the landing URL; an advertiser
// who never set up a manual UTM tracking template sends no utm_* at all).
//
// Constraints, per Google's click_view docs:
//   - Must filter by segments.date — queried here one calendar day at a time
//     (click_view is documented as a per-day resource; a wide date range is
//     not the intended usage even though GAQL's BETWEEN would parse).
//   - Only the last ~90 days of clicks are available.
//   - Read-only; click_view.gclid IN (...) filtering is supported, used here
//     to resolve a whole day's gclids in one call instead of one-per-click.
//   - NOT verified against a live account with click_view access as of
//     writing — the GAQL shape follows Google's documented schema as closely
//     as possible, but the first real call may need a debugging pass, same
//     caveat fetchMicrosoftAdsAccounts/fetchMicrosoftAdsCampaigns carry above.
//
// Returns Map<gclid, {campaignId, campaignName, adGroupId, adGroupName}>.
// A gclid with no matching row (not found, belongs to a different connected
// account, or outside the 90-day window) is simply absent from the map —
// callers (cron-ad-click-resolve.js) decide how to record that.
export async function fetchGoogleAdsClicksByGclid(conn, gclids, date) {
    if (!conn.account_id) throw new Error("No Google Ads customer ID linked.");
    const out = new Map();
    if (!gclids.length) return out;

    const customerId = conn.account_id.replace(/\D/g, "");
    const devToken = process.env.GOOGLE_ADS_DEVELOPER_TOKEN || "";
    const headers = {
        Authorization: `Bearer ${conn.access_token}`,
        "developer-token": devToken,
        "Content-Type": "application/json",
    };
    if (conn.login_customer_id) headers["login-customer-id"] = String(conn.login_customer_id).replace(/\D/g, "");

    // gclid is an opaque Google-generated token (base64url-ish), never
    // user-supplied free text that reaches this query untrusted — still
    // stripped of quotes defensively before interpolation into the GAQL IN
    // list, same caution fetchGoogleAdsObjectById's numeric-only id applies.
    const idList = gclids.map(g => `'${String(g).replace(/'/g, "")}'`).join(",");

    const resp = await fetch(
        `https://googleads.googleapis.com/v25/customers/${customerId}/googleAds:search`,
        {
            method: "POST",
            headers,
            body: JSON.stringify({
                query: `
                    SELECT click_view.gclid, campaign.id, campaign.name, ad_group.id, ad_group.name
                    FROM click_view
                    WHERE segments.date = '${date}'
                      AND click_view.gclid IN (${idList})
                `,
            }),
        }
    );
    if (!resp.ok) {
        const raw = await resp.text().catch(() => "");
        let err = {};
        try { err = JSON.parse(raw); } catch {}
        throw new Error(err?.error?.message || `Google Ads API error (${resp.status}): ${raw.slice(0, 200)}`);
    }
    const data = await resp.json();
    for (const row of (data.results || [])) {
        const clickView = row.clickView || row.click_view || {};
        const gclid = clickView.gclid;
        if (!gclid) continue;
        const adGroup = row.adGroup || row.ad_group || {};
        out.set(gclid, {
            campaignId:   row.campaign?.id   != null ? String(row.campaign.id)   : null,
            campaignName: row.campaign?.name || null,
            adGroupId:    adGroup.id   != null ? String(adGroup.id) : null,
            adGroupName:  adGroup.name || null,
        });
    }
    return out;
}

/**
 * Resolve a Meta numeric ID (campaign, ad set, or ad) via the Graph API.
 * Meta automatically returns the object type alongside the fields.
 * Returns { type, id, name, parentName? } or null if not found / no access.
 */

// --- Microsoft Ads: Campaign Management Service ---------------------------------

const MS_ADS_CAMPAIGN_NS       = "https://bingads.microsoft.com/CampaignManagement/v13";
const MS_ADS_CAMPAIGN_ENDPOINT = "https://campaign.api.bingads.microsoft.com/Api/Advertiser/CampaignManagement/v13/CampaignManagementService.svc";

async function msAdsCampaignSoapCall(action, bodyXml, accessToken, accountId) {
    const devToken = process.env.MICROSOFT_ADS_DEVELOPER_TOKEN || "";
    const envelope = `<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" xmlns:i="http://www.w3.org/2001/XMLSchema-instance">
  <soap:Header>
    <Action mustUnderstand="1" xmlns="${MS_ADS_CAMPAIGN_NS}">${action}</Action>
    <ApplicationToken i:nil="true" xmlns="${MS_ADS_CAMPAIGN_NS}"/>
    <AuthenticationToken xmlns="${MS_ADS_CAMPAIGN_NS}">${accessToken}</AuthenticationToken>
    <CustomerAccountId xmlns="${MS_ADS_CAMPAIGN_NS}">${accountId}</CustomerAccountId>
    <DeveloperToken xmlns="${MS_ADS_CAMPAIGN_NS}">${devToken}</DeveloperToken>
  </soap:Header>
  <soap:Body>${bodyXml}</soap:Body>
</soap:Envelope>`;
    const resp = await fetch(MS_ADS_CAMPAIGN_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "text/xml; charset=utf-8", SOAPAction: `"${action}"` },
        body: envelope,
    }).catch(() => null);
    if (!resp?.ok) return null;
    const text = await resp.text().catch(() => null);
    if (!text) return null;
    const fault = /<(?:\w+:)?Reason>[\s\S]*?<(?:\w+:)?Text[^>]*>([^<]*)<|<faultstring>([^<]*)<\/faultstring>/i.exec(text);
    if (fault) {
        console.warn(`[msAdsCampaignSoapCall] ${action} fault:`, fault[1] || fault[2]);
        return null;
    }
    return text;
}

export async function fetchMicrosoftAdsObjectById(conn, id) {
    if (!conn.account_id) return null;

    // GetCampaignsByIds — omit ReturnAdditionalFields entirely (passing "None"
    // is not a valid enum value and causes a SOAP deserialization fault).
    // CampaignType covers the common types; PerformanceMax omitted as it is
    // not available in all markets/API versions and would also fault there.
    const campaignXml = await msAdsCampaignSoapCall(
        "GetCampaignsByIds",
        `<GetCampaignsByIdsRequest xmlns="${MS_ADS_CAMPAIGN_NS}">
          <AccountId>${conn.account_id}</AccountId>
          <CampaignIds i:nil="false" xmlns:a="${MS_ADS_ARRAYS_NS}">
            <a:long>${id}</a:long>
          </CampaignIds>
          <CampaignType>Search DynamicSearchAds Shopping Audience</CampaignType>
        </GetCampaignsByIdsRequest>`,
        conn.access_token, conn.account_id
    );

    if (campaignXml) {
        // Match <Name> inside the first non-nil Campaign element
        const m = /<(?:\w+:)?Campaign(?:\s[^>]*)?>[\s\S]*?<(?:\w+:)?Name>([^<]+)<\/(?:\w+:)?Name>/i.exec(campaignXml);
        if (m) return { type: "campaign", id: String(id), name: m[1] };
    }

    // GetAdGroupsByIds requires a known CampaignId — we can't pass 0.
    // Instead search all campaigns for one that contains this ad group ID.
    // First fetch all campaign IDs for the account, then call GetAdGroupsByIds
    // for each until a match is found.
    const campaignListXml = await msAdsCampaignSoapCall(
        "GetCampaignsByAccountId",
        `<GetCampaignsByAccountIdRequest xmlns="${MS_ADS_CAMPAIGN_NS}">
          <AccountId>${conn.account_id}</AccountId>
          <CampaignType>Search DynamicSearchAds Shopping Audience</CampaignType>
        </GetCampaignsByAccountIdRequest>`,
        conn.access_token, conn.account_id
    );

    if (campaignListXml) {
        const campaignIds = [...campaignListXml.matchAll(/<(?:\w+:)?Id>(\d+)<\/(?:\w+:)?Id>/gi)].map(m => m[1]);
        for (const cid of campaignIds.slice(0, 20)) {
            const agXml = await msAdsCampaignSoapCall(
                "GetAdGroupsByIds",
                `<GetAdGroupsByIdsRequest xmlns="${MS_ADS_CAMPAIGN_NS}">
                  <AccountId>${conn.account_id}</AccountId>
                  <CampaignId>${cid}</CampaignId>
                  <AdGroupIds i:nil="false" xmlns:a="${MS_ADS_ARRAYS_NS}">
                    <a:long>${id}</a:long>
                  </AdGroupIds>
                </GetAdGroupsByIdsRequest>`,
                conn.access_token, conn.account_id
            );
            if (!agXml) continue;
            const m = /<(?:\w+:)?AdGroup(?:\s[^>]*)?>[\s\S]*?<(?:\w+:)?Name>([^<]+)<\/(?:\w+:)?Name>/i.exec(agXml);
            if (m) return { type: "ad_group", id: String(id), name: m[1] };
        }
    }

    return null;
}

export async function fetchMetaAdsObjectById(conn, id) {
    const token = conn.access_token;

    async function metaGet(fields) {
        const r = await fetch(
            `https://graph.facebook.com/v26.0/${id}?fields=${fields}&access_token=${encodeURIComponent(token)}`
        ).catch(() => null);
        if (!r?.ok) return null;
        const d = await r.json().catch(() => null);
        return d?.error ? null : d;
    }

    // Try progressively simpler field sets — some campaign types reject effective_status
    let data = await metaGet("id,name,objective,adset_id,campaign_id,effective_status");
    if (!data) data = await metaGet("id,name,objective,adset_id,campaign_id");
    if (!data) data = await metaGet("id,name");
    if (!data) return null;

    // Determine type from which parent-ID fields are present (use != null, not !== undefined,
    // because Meta sometimes returns null for inapplicable fields)
    let type = "unknown";
    if (data.objective != null)    type = "campaign";
    else if (data.adset_id != null) type = "ad";
    else if (data.campaign_id != null) type = "ad_set";

    let parentName = null;
    if (data.campaign_id) {
        const pr = await fetch(
            `https://graph.facebook.com/v26.0/${data.campaign_id}?fields=name&access_token=${encodeURIComponent(token)}`
        ).then(r => r.ok ? r.json() : null).catch(() => null);
        parentName = pr?.name || null;
    }

    return { type, id: String(data.id), name: data.name || `Object ${id}`, parentName };
}

// ── OpenAI Ads (static API key, no OAuth) ────────────────────────────────────
// Base URL: https://api.ads.openai.com/v1/
// Authentication: Authorization: Bearer <api_key>
// The insights endpoint is per-ad; we list all ads first, then aggregate.

const OPENAI_ADS_BASE = "https://api.ads.openai.com/v1";

async function openAIAdsRequest(apiKey, path, params = {}) {
    const url = new URL(`${OPENAI_ADS_BASE}/${path}`);
    Object.entries(params).forEach(([k, v]) => { if (v != null) url.searchParams.set(k, String(v)); });
    const resp = await fetch(url.toString(), {
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    });
    if (!resp.ok) {
        const raw = await resp.text().catch(() => "");
        throw new Error(`OpenAI Ads ${path} → ${resp.status}: ${raw.slice(0, 200)}`);
    }
    return resp.json();
}

// Paginate through all ads in the account.
async function listAllOpenAIAds(apiKey) {
    const ads = [];
    let after;
    while (true) {
        const data = await openAIAdsRequest(apiKey, "ads", { limit: 100, ...(after ? { after } : {}) });
        ads.push(...(data.data || []));
        if (!data.has_more) break;
        after = data.last_id;
    }
    return ads;
}

// Fetch daily insights for one ad, returning items within [fromUnix, toUnixExclusive).
// Insights are newest-first; we paginate backward until we've consumed the range.
async function fetchOpenAIAdInsightsInRange(apiKey, adId, fromUnix, toUnixExclusive) {
    const byDay = {};
    let before;
    while (true) {
        const data = await openAIAdsRequest(apiKey, `ads/${adId}/insights`, {
            time_granularity: "daily",
            limit: 100,
            ...(before ? { before } : {}),
        });
        const rows = data.data || [];
        for (const row of rows) {
            if (row.start_time >= fromUnix && row.start_time < toUnixExclusive) {
                const day = row.readable_time; // "YYYY-MM-DD"
                if (!byDay[day]) byDay[day] = { clicks: 0, impressions: 0, spend: 0 };
                byDay[day].clicks      += Number(row.clicks      || 0);
                byDay[day].impressions += Number(row.impressions || 0);
                byDay[day].spend       += Number(row.spend       || 0);
            }
        }
        if (!data.has_more) break;
        // Oldest row in this page — if it's already before our range, stop
        const oldest = rows.at(-1);
        if (oldest && oldest.start_time < fromUnix) break;
        before = data.last_id;
    }
    return byDay;
}

async function fetchOpenAIAdsDaily(conn, fromDate, toDate) {
    const apiKey = conn.access_token;
    if (!apiKey) throw new Error("No OpenAI Ads API key stored.");
    const currency = conn.account_currency || "USD";

    const fromUnix      = Math.floor(new Date(fromDate + "T00:00:00Z").getTime() / 1000);
    const toUnixExclusive = Math.floor(new Date(toDate + "T00:00:00Z").getTime() / 1000) + 86400;

    const ads = await listAllOpenAIAds(apiKey);
    const perAd = await Promise.all(
        ads.map(ad => fetchOpenAIAdInsightsInRange(apiKey, ad.id, fromUnix, toUnixExclusive).catch(() => ({})))
    );

    const result = {};
    for (const dayMap of perAd) {
        for (const [day, m] of Object.entries(dayMap)) {
            if (!result[day]) result[day] = { clicks: 0, impressions: 0, spend: 0, currency };
            result[day].clicks      += m.clicks;
            result[day].impressions += m.impressions;
            result[day].spend       += m.spend;
        }
    }
    for (const day of Object.keys(result)) result[day].spend = +result[day].spend.toFixed(2);
    return result;
}

async function fetchOpenAIAds(conn, fromDate, toDate) {
    const daily    = await fetchOpenAIAdsDaily(conn, fromDate, toDate);
    const currency = conn.account_currency || "USD";
    const totals   = Object.values(daily).reduce(
        (acc, d) => ({ clicks: acc.clicks + d.clicks, impressions: acc.impressions + d.impressions, spend: acc.spend + d.spend }),
        { clicks: 0, impressions: 0, spend: 0 }
    );
    return { ...totals, spend: +totals.spend.toFixed(2), currency };
}

// Returns { [YYYY-MM-DD]: { clicks, impressions, spend, currency } }
export async function fetchPlatformDataDaily(conn, fromDate, toDate, db) {
    switch (conn.platform) {
        case "google_ads":       return fetchGoogleAdsDaily(conn, fromDate, toDate, db);
        case "meta_ads":         return fetchMetaAdsDaily(conn, fromDate, toDate);
        case "linkedin_ads":     return fetchLinkedInAdsDaily(conn, fromDate, toDate);
        case "google_analytics": return fetchGoogleAnalyticsDaily(conn, fromDate, toDate);
        case "google_search_console": return fetchSearchConsoleDaily(conn, fromDate, toDate);
        case "microsoft_ads":    return fetchMicrosoftAdsDaily(conn, fromDate, toDate);
        case "openai_ads":       return fetchOpenAIAdsDaily(conn, fromDate, toDate);
        default:
            return {};
    }
}
