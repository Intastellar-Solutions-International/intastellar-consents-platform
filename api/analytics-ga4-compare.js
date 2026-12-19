import { getPool } from "./_db.js";
import { requireMember } from "./_member-auth.js";
import { isHeadlineConversionSql, tierCaseSql } from "./_conversions.js";
import { channelSql } from "./analytics-report.js";
import { getApprovedDomains, getInternalTags } from "./_self-referral.js";
import { tryRefreshToken } from "./_ad-platform-fetch.js";
import { runReport } from "./_ga4-import.js";
import { modelSiteTraffic, referrerGroupSql } from "./_modelled-traffic.js";
import {
    parseGa4, reconcileGa4, blockedShareOf, compareChannels, compareDimension, comparePages, compareDaily, CHANNELS,
} from "./_ga4-compare.js";

/**
 * /api/analytics-ga4-compare — the Google Analytics 4 page: GA4's numbers next
 * to the site's own analytics (consenting sessions plus the modelled sessions
 * of visitors who declined), and where the difference goes: declined cookies,
 * ad blockers (tracker reports whether GA4 loaded, see gaState in a.js), and
 * the rest.
 *
 *   GET ?domain=&from=YYYY-MM-DD&to=YYYY-MM-DD
 *
 * Signed in: Authorization + Organisation (requireMember).
 */
const ALLOWED_ORIGINS = [
    "https://www.intastellarconsents.com",
    "https://www.consentsmanagement.com",
    "https://consentsplatform.com",
    "http://localhost:8080",
    "http://localhost:3000",
];
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const num = (v) => Number(v) || 0;
const missingTable = (err) => { if (/does not exist/.test(err.message)) return { rows: [] }; throw err; };
const NOT_ASSET = `pathname !~* '^/api/' AND pathname !~* '\\.(js|css|json|xml|txt|map|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|eot|pdf)$'`;

/** All GA4 reports the page needs, in parallel. */
export async function ga4Reports(conn, from, to, fetchImpl) {
    const range = [{ startDate: from, endDate: to }];
    const report = (body) => runReport(conn, { dateRanges: range, ...body }, fetchImpl);
    const m = (...names) => names.map((name) => ({ name }));
    const d = (name) => [{ name }];
    const [summary, daily, channels, countries, devices, pages] = await Promise.all([
        report({ metrics: m("sessions", "totalUsers", "newUsers", "screenPageViews", "engagementRate", "averageSessionDuration", "bounceRate", "keyEvents", "purchaseRevenue") }),
        report({ dimensions: d("date"), metrics: m("sessions", "keyEvents"), limit: 1000 }),
        report({ dimensions: d("sessionDefaultChannelGroup"), metrics: m("sessions", "keyEvents", "engagementRate", "purchaseRevenue"), limit: 50 }),
        report({ dimensions: d("countryId"), metrics: m("sessions"), limit: 250 }),
        report({ dimensions: d("deviceCategory"), metrics: m("sessions", "engagementRate"), limit: 10 }),
        report({ dimensions: d("pagePath"), metrics: m("screenPageViews"), limit: 200, orderBys: [{ metric: { metricName: "screenPageViews" }, desc: true }] }),
    ]);
    const s = parseGa4(summary)[0] || {};
    return {
        currency: summary?.metadata?.currencyCode || null,
        summary: {
            sessions: num(s.sessions), users: num(s.totalUsers), newUsers: num(s.newUsers), pageViews: num(s.screenPageViews),
            engagementRate: num(s.engagementRate), avgSessionDuration: num(s.averageSessionDuration), bounceRate: num(s.bounceRate),
            keyEvents: num(s.keyEvents), revenue: num(s.purchaseRevenue),
        },
        daily: parseGa4(daily),
        channels: parseGa4(channels),
        countries: parseGa4(countries),
        devices: parseGa4(devices),
        pages: parseGa4(pages),
    };
}

/** The site's own side: modelled traffic, conversions, revenue, engagement, ad blockers. */
export async function oursForGa4(db, siteId, domain, from, toExcl, { excludeBots = true } = {}) {
    const { SELF_REFERRAL, NOISE_REFERRAL, CHANNEL_CASE } = channelSql(domain, await getApprovedDomains(db, siteId).catch(() => []), await getInternalTags(db, siteId));
    const PV = `AND is_embedded = false${excludeBots ? " AND NOT (is_hosting_ip IS TRUE AND consent_level <> 'full')" : ""}`;
    const base = [siteId, from, toExcl];
    const RANGE = "site_id = $1 AND received_at >= $2 AND received_at < $3";
    const CONV = `FROM analytics_custom_events ace
        LEFT JOIN analytics_event_defs d ON d.site_id = ace.site_id AND d.name = ace.name
        WHERE ace.site_id = $1 AND ace.received_at >= $2 AND ace.received_at < $3 AND ${isHeadlineConversionSql("ace", "d")}`;

    const [pagesRes, countriesRes, devicesRes, convRes, convChannelRes, revenueRes, engagedRes, blockedRes] = await Promise.all([
        db.query(`SELECT pathname AS path, COUNT(*) AS views FROM analytics_events
                   WHERE ${RANGE} ${PV} AND ${NOT_ASSET} GROUP BY 1 ORDER BY 2 DESC LIMIT 200`, base),
        db.query(`SELECT country_code AS key, COUNT(*) AS views, COUNT(*) FILTER (WHERE consent_level = 'full') AS full_views,
                         COUNT(DISTINCT session_id) FILTER (WHERE consent_level = 'full') AS sessions
                    FROM analytics_events WHERE ${RANGE} ${PV} AND country_code IS NOT NULL GROUP BY 1`, base),
        db.query(`SELECT device_type AS key, COUNT(*) AS views, COUNT(*) FILTER (WHERE consent_level = 'full') AS full_views,
                         COUNT(DISTINCT session_id) FILTER (WHERE consent_level = 'full') AS sessions
                    FROM analytics_events WHERE ${RANGE} ${PV} AND device_type IS NOT NULL GROUP BY 1`, base),
        db.query(`SELECT COUNT(*) AS n ${CONV}`, base).catch(missingTable),
        // First touch: the channel of the session's first page view
        db.query(`
            WITH conv AS (SELECT ace.session_id AS sid, COUNT(*) AS n ${CONV} AND ace.session_id IS NOT NULL GROUP BY 1),
            firsts AS (
                SELECT DISTINCT ON (session_id) session_id, ${CHANNEL_CASE} AS channel
                  FROM analytics_events
                 WHERE ${RANGE} AND consent_level = 'full' AND session_id IN (SELECT sid FROM conv)
                 ORDER BY session_id, received_at)
            SELECT f.channel, SUM(c.n) AS n FROM conv c JOIN firsts f ON f.session_id = c.sid GROUP BY 1`, base).catch(missingTable),
        db.query(`SELECT ace.currency, SUM(ace.value_cents) AS cents ${CONV}
                     AND ${tierCaseSql("ace", "d")} = 'sale' AND ace.value_cents IS NOT NULL AND ace.currency IS NOT NULL
                   GROUP BY 1 ORDER BY 2 DESC`, base).catch(missingTable),
        // GA4's definition: longer than 10 s or 2+ page views (key events aside)
        db.query(`SELECT COUNT(*) AS sessions, COUNT(*) FILTER (WHERE n >= 2 OR dur >= 10) AS engaged FROM (
                    SELECT session_id, COUNT(*) AS n, COALESCE(SUM(duration_sec), 0) AS dur FROM analytics_events
                     WHERE ${RANGE} ${PV} AND consent_level = 'full' AND session_id IS NOT NULL GROUP BY 1) s`, base),
        db.query(`SELECT COUNT(DISTINCT session_id) FILTER (WHERE ga_blocked IS NOT NULL) AS checked,
                         COUNT(DISTINCT session_id) FILTER (WHERE ga_blocked) AS blocked
                    FROM analytics_events WHERE ${RANGE} ${PV} AND consent_level = 'full'`, base).catch(missingTable),
    ]);

    const model = await modelSiteTraffic(db, {
        siteId, from, toExclusive: toExcl, filter: PV,
        groupSql: referrerGroupSql(SELF_REFERRAL, NOISE_REFERRAL),
        channelSql: CHANNEL_CASE,
    });
    const shape = (rows) => rows.map((r) => ({ key: r.key, views: num(r.views), fullViews: num(r.full_views), sessions: num(r.sessions) }));
    const currencies = revenueRes.rows;
    const e = engagedRes.rows[0] || {};
    const b = blockedRes.rows[0] || {};
    return {
        model,
        pages: pagesRes.rows.map((r) => ({ path: r.path, views: num(r.views) })),
        countries: shape(countriesRes.rows),
        devices: shape(devicesRes.rows),
        conversions: num(convRes.rows[0]?.n),
        conversionsByChannel: Object.fromEntries(convChannelRes.rows.map((r) => [r.channel, num(r.n)])),
        revenueCents: currencies.length === 1 ? num(currencies[0].cents) : null,
        currency: currencies.length === 1 ? currencies[0].currency : null,
        mixedCurrencies: currencies.length > 1,
        engagementRate: num(e.sessions) > 0 ? num(e.engaged) / num(e.sessions) : null,
        adBlock: { checked: num(b.checked), blocked: num(b.blocked) },
    };
}

export async function ga4CompareReport(db, member, query, { excludeBots = true, fetchImpl } = {}) {
    if (!DAY_RE.test(String(query.from || "")) || !DAY_RE.test(String(query.to || ""))) {
        return { status: 400, body: { error: "from and to (YYYY-MM-DD) are required" } };
    }
    const domain = String(query.domain || "").trim().toLowerCase();
    const { from, to } = query;
    const toExcl = new Date(Date.parse(to) + 864e5).toISOString().slice(0, 10);

    const { rows: conns } = await db.query(
        `SELECT * FROM ad_platform_connections
          WHERE organisation_id = $1 AND domain = $2 AND platform = 'google_analytics'
            AND account_id IS NOT NULL LIMIT 1`,
        [member.organisationId, domain],
    ).catch(missingTable);
    if (!conns.length) return { status: 200, body: { connected: false } };
    // A property was picked, but Google's grant is gone: ask to reconnect
    if (!conns[0].access_token) return { status: 200, body: { connected: false, reconnect: true } };
    const { rows: sites } = await db.query(
        "SELECT id FROM analytics_sites WHERE organisation_id = $1 AND LOWER(domain) = LOWER($2) AND active = true LIMIT 1",
        [member.organisationId, domain],
    );

    const conn = await tryRefreshToken(db, conns[0]).catch(() => conns[0]);
    // A GA4 failure (expired grant, missing permission) is the user's to fix;
    // anything failing on our side is a 500.
    const gaFailed = Symbol("ga4");
    const [ga, ours] = await Promise.all([
        ga4Reports(conn, from, to, fetchImpl).catch((err) => { console.error("[analytics-ga4-compare] GA4:", err.message); return gaFailed; }),
        sites.length ? oursForGa4(db, sites[0].id, domain, from, toExcl, { excludeBots }) : null,
    ]);
    if (ga === gaFailed) {
        return { status: 502, body: { error: "Google Analytics didn't answer. Try again, or reconnect it in settings." } };
    }

    const model = ours?.model || null;
    const blockedShare = ours ? blockedShareOf(ours.adBlock) : null;
    return {
        status: 200,
        body: {
            connected: true,
            noSite: !sites.length,
            property: conn.account_id,
            from, to,
            ga: { ...ga.summary, currency: ga.currency },
            ours: ours && {
                sessions: model ? model.sessions : 0,
                observedSessions: model ? model.observedSessions : 0,
                consentRate: model ? model.siteRate : null,
                modelCoverage: model ? model.coverage : null,
                conversions: ours.conversions,
                revenueCents: ours.revenueCents,
                currency: ours.currency,
                mixedCurrencies: ours.mixedCurrencies,
                engagementRate: ours.engagementRate,
            },
            visibility: ours && model ? reconcileGa4({ ours: model.sessions, observed: model.observedSessions, gaSessions: ga.summary.sessions, blockedShare }) : null,
            adBlock: ours ? { ...ours.adBlock, share: blockedShare } : null,
            daily: compareDaily(ga.daily, model?.daily, from, to),
            channels: compareChannels(ga.channels, model?.channels, ours?.conversionsByChannel),
            gaChannels: ga.channels.map((r) => ({ name: r.sessionDefaultChannelGroup, sessions: r.sessions, keyEvents: r.keyEvents, engagementRate: r.engagementRate, revenue: r.purchaseRevenue })),
            countries: compareDimension(ga.countries, "countryId", ours?.countries, { siteRate: model?.siteRate }),
            devices: compareDimension(ga.devices, "deviceCategory", ours?.devices, { siteRate: model?.siteRate }),
            pages: comparePages(ga.pages, ours?.pages).slice(0, 100),
            channelKeys: CHANNELS,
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
        const excludeBots = String(req.headers.excludebots ?? "1") !== "0";
        const out = await ga4CompareReport(getPool(), member, req.query || {}, { excludeBots });
        return res.status(out.status).json(out.body);
    } catch (err) {
        console.error("[analytics-ga4-compare]", err.message);
        return res.status(500).json({ error: "Request failed" });
    }
}
