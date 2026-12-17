import { getPool } from "./_db.js";
import { requireMember } from "./_member-auth.js";
import { channelSql } from "./analytics-report.js";
import { getApprovedDomains } from "./_self-referral.js";
import { getEcbRates, FALLBACK_RATES } from "./_fx.js";
import {
    CHECKOUT_STEPS, pickDisplayCurrency, toDisplay, foldByKey, shapeFunnel, pct, campaignName,
} from "./_sales.js";

/**
 * /api/analytics-sales — the Sales page: revenue, orders, average order value,
 * refunds, the checkout funnel, and what brought the sales (channel, campaign,
 * landing page, country) plus top products. Ad spend per campaign is joined on
 * the client from /api/ad-campaign-report (live from the ad platforms), using
 * `campaign` here as the join key — the same keys ConversionCampaigns.js uses.
 *
 *   GET ?domain=&from=YYYY-MM-DD&to=YYYY-MM-DD
 *
 * A sale is an event registered with type Purchase (analytics_event_defs.kind);
 * a refund one registered as Refund. Orders are de-duplicated by transaction
 * id (else session + page), since a receipt page can fire its event twice.
 * Sources need a session, so they cover visitors who accepted statistics
 * cookies; revenue, orders, products and country cover everyone.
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

/**
 * Orders of one event kind between $2 and $4, one row per order.
 * $1 site, $2 previous-period start, $3 period start, $4 period end (exclusive).
 */
export function ordersCte(kind) {
    return `SELECT DISTINCT ON (k) * FROM (
        SELECT COALESCE(NULLIF(ace.transaction_id, ''), ace.session_id || ':' || ace.pathname, ace.id::text) AS k,
               ace.received_at, ace.session_id, ace.value_cents,
               UPPER(COALESCE(NULLIF(ace.currency, ''), 'EUR')) AS currency,
               ace.country_code, ace.products,
               ace.received_at >= $3 AS cur
          FROM analytics_custom_events ace
          JOIN analytics_event_defs d ON d.site_id = ace.site_id AND d.name = ace.name AND d.kind = '${kind}'
         WHERE ace.site_id = $1 AND ace.received_at >= $2 AND ace.received_at < $4
    ) x ORDER BY k, received_at`;
}

const orders0 = (res) => !res.rows.some((r) => r.cur && num(r.orders) > 0);

export async function salesReport(db, member, query, { excludeBots = true } = {}) {
    if (!DAY_RE.test(String(query.from || "")) || !DAY_RE.test(String(query.to || ""))) {
        return { status: 400, body: { error: "from and to (YYYY-MM-DD) are required" } };
    }
    const domain = String(query.domain || "").trim().toLowerCase();
    const { rows: sites } = await db.query(
        "SELECT id FROM analytics_sites WHERE organisation_id = $1 AND LOWER(domain) = LOWER($2) AND active = true LIMIT 1",
        [member.organisationId, domain],
    );
    if (!sites.length) return { status: 404, body: { error: "No analytics site for this domain" } };
    const siteId = sites[0].id;

    const from = query.from;
    const toExcl = new Date(Date.parse(query.to) + 864e5).toISOString().slice(0, 10);
    const days = Math.round((Date.parse(toExcl) - Date.parse(from)) / 864e5);
    const prevFrom = new Date(Date.parse(from) - days * 864e5).toISOString().slice(0, 10);
    const p = [siteId, prevFrom, from, toExcl];

    const { CHANNEL_CASE } = channelSql(domain, await getApprovedDomains(db, siteId).catch(() => []));
    const PV = `AND is_embedded = false${excludeBots ? " AND NOT (is_hosting_ip IS TRUE AND consent_level <> 'full')" : ""}`;
    const ORDERS = ordersCte("purchase");

    // Each order's session start (first page view up to the sale): channel,
    // campaign tag or Google click id, landing page.
    const attributionSql = (withClickIds) => `
        WITH orders AS (${ORDERS})
        SELECT ft.channel, ft.landing,
               ${withClickIds ? "COALESCE(r.campaign_id, NULLIF(TRIM(ft.utm_campaign), ''))" : "NULLIF(TRIM(ft.utm_campaign), '')"} AS campaign,
               ${withClickIds ? "r.campaign_name" : "NULL"} AS resolved_name,
               NULLIF(ft.utm_source, '') AS source, NULLIF(ft.utm_medium, '') AS medium,
               ft.channel IS NOT NULL AS traced,
               o.currency, COUNT(*) AS orders, COALESCE(SUM(o.value_cents), 0) AS cents
          FROM orders o
          LEFT JOIN LATERAL (
              SELECT ${CHANNEL_CASE} AS channel,
                     regexp_replace(pathname, '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}', ':id', 'g') AS landing, utm_campaign, utm_source, utm_medium, gclid
                FROM analytics_events
               WHERE site_id = $1 AND session_id = o.session_id
                 AND received_at <= o.received_at + interval '1 minute'
               ORDER BY received_at ASC LIMIT 1
          ) ft ON o.session_id IS NOT NULL
          ${withClickIds ? `LEFT JOIN analytics_click_resolutions r
                 ON r.organisation_id = $5 AND r.domain = $6 AND r.platform = 'google_ads'
                AND r.click_id = ft.gclid AND r.found = true` : ""}
         WHERE o.cur
         GROUP BY 1, 2, 3, 4, 5, 6, 7, 8`;

    const [defsRes, totalsRes, dailyRes, refundsRes, sessionsRes, funnelRes, attrRes, countryRes, productsRes] = await Promise.all([
        db.query("SELECT name, kind, label FROM analytics_event_defs WHERE site_id = $1", [siteId]).catch(missingTable),
        db.query(`WITH orders AS (${ORDERS})
            SELECT cur, currency, COUNT(*) AS orders, COALESCE(SUM(value_cents), 0) AS cents,
                   COUNT(*) FILTER (WHERE value_cents IS NULL) AS without_value
              FROM orders GROUP BY 1, 2`, p).catch(missingTable),
        db.query(`WITH orders AS (${ORDERS})
            SELECT to_char(date_trunc('day', received_at), 'YYYY-MM-DD') AS day, currency,
                   COUNT(*) AS orders, COALESCE(SUM(value_cents), 0) AS cents
              FROM orders WHERE cur GROUP BY 1, 2 ORDER BY 1`, p).catch(missingTable),
        db.query(`WITH orders AS (${ordersCte("refund")})
            SELECT cur, currency, COUNT(*) AS orders, COALESCE(SUM(value_cents), 0) AS cents
              FROM orders GROUP BY 1, 2`, p).catch(missingTable),
        db.query(`
            SELECT received_at >= $3 AS cur, COUNT(DISTINCT session_id) AS sessions FROM analytics_events
             WHERE site_id = $1 AND received_at >= $2 AND received_at < $4
               AND consent_level = 'full' AND session_id IS NOT NULL ${PV}
             GROUP BY 1`, p),
        // Consented sessions reaching each registered checkout step
        db.query(`
            SELECT d.kind, COUNT(DISTINCT ace.session_id) AS sessions
              FROM analytics_custom_events ace
              JOIN analytics_event_defs d ON d.site_id = ace.site_id AND d.name = ace.name
             WHERE ace.site_id = $1 AND ace.received_at >= $2 AND ace.received_at < $3
               AND ace.session_id IS NOT NULL AND d.kind = ANY($4)
             GROUP BY 1`, [siteId, from, toExcl, CHECKOUT_STEPS]).catch(missingTable),
        db.query(attributionSql(true), [...p, member.organisationId, domain])
            .catch((err) => (/analytics_click_resolutions/.test(err.message) ? db.query(attributionSql(false), p) : Promise.reject(err)))
            .catch(missingTable),
        db.query(`WITH orders AS (${ORDERS})
            SELECT COALESCE(country_code, '') AS country, currency, COUNT(*) AS orders, COALESCE(SUM(value_cents), 0) AS cents
              FROM orders WHERE cur GROUP BY 1, 2`, p).catch(missingTable),
        db.query(`WITH orders AS (${ORDERS})
            SELECT COALESCE(NULLIF(pr->>'id', ''), pr->>'name') AS id, MAX(pr->>'name') AS name, MAX(pr->>'cat') AS category,
                   o.currency, COUNT(DISTINCT o.k) AS orders,
                   SUM(COALESCE((pr->>'qty')::numeric, 1)) AS units,
                   ROUND(SUM(COALESCE((pr->>'price')::numeric, 0) * COALESCE((pr->>'qty')::numeric, 1)) * 100) AS cents
              FROM orders o, jsonb_array_elements(CASE WHEN jsonb_typeof(o.products) = 'array' THEN o.products ELSE '[]'::jsonb END) pr
             WHERE o.cur
             GROUP BY 1, 4`, p).catch(missingTable),
    ]);

    // When a period has none, when did a sale last arrive? (a receipt page
    // that stopped firing its event shows up here first)
    const lastRes = orders0(totalsRes) ? await db.query(`
        SELECT MAX(ace.received_at) AS at FROM analytics_custom_events ace
          JOIN analytics_event_defs d ON d.site_id = ace.site_id AND d.name = ace.name AND d.kind = 'purchase'
         WHERE ace.site_id = $1`, [siteId]).catch(missingTable) : { rows: [] };
    const rates = await getEcbRates().catch(() => FALLBACK_RATES);
    const display = pickDisplayCurrency(totalsRes.rows.filter((r) => r.cur));
    const sum = (rows) => rows.reduce((s, r) => s + toDisplay(r.cents, r.currency, display, rates), 0);
    const count = (rows) => rows.reduce((s, r) => s + num(r.orders), 0);
    const cur = totalsRes.rows.filter((r) => r.cur), prev = totalsRes.rows.filter((r) => !r.cur);
    const revenue = sum(cur), prevRevenue = sum(prev);
    const orders = count(cur), prevOrders = count(prev);
    const refundsCur = refundsRes.rows.filter((r) => r.cur);
    const sessions = num(sessionsRes.rows.find((r) => r.cur)?.sessions);
    const prevSessions = num(sessionsRes.rows.find((r) => !r.cur)?.sessions);

    const traced = attrRes.rows.filter((r) => r.traced);
    const untraced = attrRes.rows.filter((r) => !r.traced);
    const tracedOrders = count(traced);
    const rate = (o, s) => (s ? (o / s) * 100 : null);

    const kinds = new Map(defsRes.rows.map((d) => [d.kind, d]));
    const stepSessions = new Map(funnelRes.rows.map((r) => [r.kind, num(r.sessions)]));
    const funnel = CHECKOUT_STEPS.filter((k) => kinds.has(k))
        .map((k) => ({ key: k, label: kinds.get(k).label || kinds.get(k).name, sessions: stepSessions.get(k) || 0 }));
    const funnelSteps = funnel.length >= 2
        ? shapeFunnel([{ key: "sessions", sessions }, ...funnel]).map((s, i) => ({ ...s, label: i ? funnel[i - 1].label : "Sessions" }))
        : [];

    return {
        status: 200,
        body: {
            from, to: query.to, currency: display,
            purchaseEvent: kinds.get("purchase")?.name || null,
            lastPurchaseAt: lastRes.rows[0]?.at || null,
            totals: {
                revenue, prevRevenue, revenueTrend: pct(revenue, prevRevenue),
                orders, prevOrders, ordersTrend: pct(orders, prevOrders),
                aov: orders ? revenue / orders : null,
                prevAov: prevOrders ? prevRevenue / prevOrders : null,
                withoutValue: cur.reduce((s, r) => s + num(r.without_value), 0),
                refunds: count(refundsCur), refundValue: sum(refundsCur),
                consentedSessions: sessions,
                rate: rate(tracedOrders, sessions),
                prevConsentedSessions: prevSessions,
                traced: tracedOrders,
            },
            daily: foldByKey(dailyRes.rows, (r) => r.day, display, rates)
                .map((d) => ({ date: d.key, orders: d.orders, revenue: d.revenue }))
                .sort((a, b) => a.date.localeCompare(b.date)),
            funnel: funnelSteps,
            byChannel: foldByKey(traced, (r) => r.channel, display, rates),
            byCampaign: foldByKey(traced.filter((r) => r.campaign), (r) => r.campaign, display, rates, (r) => ({
                name: campaignName(r.campaign, r.resolved_name),
                resolvedViaClickId: !!r.resolved_name,
                source: r.source, medium: r.medium,
            })),
            byLanding: foldByKey(traced, (r) => r.landing || "", display, rates).slice(0, 15),
            byCountry: foldByKey(countryRes.rows, (r) => r.country, display, rates).slice(0, 15),
            notTraceable: { orders: count(untraced), revenue: Math.round(sum(untraced) * 100) / 100 },
            products: foldByKey(productsRes.rows, (r) => r.id, display, rates, (r) => ({ name: r.name, category: r.category, units: 0 }))
                .map((x) => ({ ...x, units: productsRes.rows.filter((r) => r.id === x.key).reduce((s, r) => s + num(r.units), 0) }))
                .slice(0, 20),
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
        const out = await salesReport(getPool(), member, req.query || {}, { excludeBots });
        return res.status(out.status).json(out.body);
    } catch (err) {
        console.error("[analytics-sales]", err.message);
        return res.status(500).json({ error: "Request failed" });
    }
}
