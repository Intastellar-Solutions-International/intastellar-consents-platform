import { getPool } from "./_db.js";
import { requireMember } from "./_member-auth.js";
import { channelSql } from "./analytics-report.js";
import { getApprovedDomains, getInternalTags } from "./_self-referral.js";
import { getEcbRates, FALLBACK_RATES, fx } from "./_fx.js";
import { importGa4Orders, importStatus, backfillFrom } from "./_ga4-orders.js";
import { tryRefreshToken } from "./_ad-platform-fetch.js";
import {
    CHECKOUT_STEPS, pickDisplayCurrency, toDisplay, foldByKey, shapeFunnel, cumulativeReach, mergeSamePageSteps, pct, campaignName,
    periodWindows, shapeCoverage, leadTime, shapeHealth, RECEIPT_PAGE_RE, UUID_RE,
} from "./_sales.js";

/**
 * /api/analytics-sales — the Sales page (src/Pages/Analytics/Sales.js) and,
 * with view=products, the Products page (Products.js).
 *
 *   GET ?domain=&from=YYYY-MM-DD&to=YYYY-MM-DD[&view=products]
 *
 * A sale is an event registered with type Purchase (analytics_event_defs.kind);
 * a refund one registered as Refund. Orders are de-duplicated by transaction
 * id (else session + page), since a receipt page can fire its event twice.
 * Every headline figure comes for the period, the one before it and the same
 * dates a year earlier (a seasonal business compares against last season).
 *
 * Where an order came from, first match wins:
 *   1. the session that started checkout — a checkout step (begin_checkout,
 *      checkout, …) sent with the same transactionId — when it isn't direct;
 *      this survives a payment app or a receipt opened in a new browser
 *   2. the session the purchase arrived in, when it isn't direct
 *   3. the campaign / click id the tracker kept from the visitor's landing
 *      (_ia_cid, 90 days) and sent with the purchase itself
 *   4. direct.
 * Sources need a session or the click-id cookie, so they cover visitors who
 * accepted statistics cookies; revenue, orders, products and country cover all.
 * Ad spend: weekly and per-period totals from ad_daily_data (cron-ad-sync);
 * the client joins live per-campaign spend from /api/ad-campaign-report.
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
const PAGE = (col) => `regexp_replace(${col}, '${UUID_RE}', ':id', 'g')`;
// Checkout steps before the purchase — what links an order to the session that started it
const PRE_PURCHASE = CHECKOUT_STEPS.filter((k) => k !== "purchase");

/**
 * Orders of one event kind between $2 and $4, one row per order.
 * $1 site, $2 earliest window start, $3 period start, $4 period end (exclusive).
 *
 * With { imported: true } (purchases only) GA4's orders fill the gaps
 * (api/_ga4-orders.js): a GA4 transaction counts unless we tracked the same
 * transaction ID ourselves; GA4 purchases without an ID count only on days
 * without any purchase of our own. GA4's source / medium become the row's
 * UTM tags or referrer, so the channel rules (and the site's own link tags)
 * apply to them as to our own orders. `imported` marks them.
 */
export function ordersCte(kind, { imported = false } = {}) {
    const own = `SELECT DISTINCT ON (k) * FROM (
        SELECT COALESCE(NULLIF(ace.transaction_id, ''), ace.session_id || ':' || ace.pathname, ace.id::text) AS k,
               NULLIF(ace.transaction_id, '') AS transaction_id,
               ace.received_at, ace.session_id, ace.value_cents::bigint AS value_cents, ace.pathname,
               UPPER(COALESCE(NULLIF(ace.currency, ''), 'EUR')) AS currency,
               ace.country_code, ace.products,
               ace.utm_campaign, ace.utm_source, ace.utm_medium, ace.gclid, ace.msclkid, ace.fbclid,
               ace.received_at >= $3 AS cur,
               false AS imported, NULL::text AS referrer_host
          FROM analytics_custom_events ace
          JOIN analytics_event_defs d ON d.site_id = ace.site_id AND d.name = ace.name AND d.kind = '${kind}'
         WHERE ace.site_id = $1 AND ace.received_at >= $2 AND ace.received_at < $4
    ) x ORDER BY k, received_at`;
    if (!imported || kind !== "purchase") return own;
    // Our own purchases' transaction IDs and days — subqueries Postgres runs once (hashed)
    const ownPurchases = (col) => `SELECT ${col} FROM analytics_custom_events e
          JOIN analytics_event_defs ed ON ed.site_id = e.site_id AND ed.name = e.name AND ed.kind = 'purchase'
         WHERE e.site_id = $1`;
    const at = `((io.day + time '12:00') AT TIME ZONE 'UTC')`;
    return `SELECT * FROM (${own}) own
    UNION ALL
    SELECT 'ga4:' || io.order_key || ':' || g AS k,
           io.transaction_id::varchar AS transaction_id,
           ${at} AS received_at, NULL::varchar AS session_id,
           (io.value_cents / GREATEST(io.orders, 1))::bigint AS value_cents, NULL::varchar AS pathname,
           UPPER(COALESCE(io.currency, 'EUR')) AS currency,
           io.country_code, CASE WHEN g = 1 THEN io.products END AS products,
           io.ga_campaign::varchar AS utm_campaign,
           (CASE WHEN io.ga_medium IS NULL OR LOWER(io.ga_medium) = 'referral' THEN NULL ELSE io.ga_source END)::varchar AS utm_source,
           (CASE WHEN LOWER(io.ga_medium) = 'referral' THEN NULL ELSE io.ga_medium END)::varchar AS utm_medium,
           NULL::varchar AS gclid, NULL::varchar AS msclkid, NULL::varchar AS fbclid,
           ${at} >= $3 AS cur,
           true AS imported,
           (CASE WHEN LOWER(io.ga_medium) = 'referral' THEN io.ga_source END)::text AS referrer_host
      FROM analytics_imported_orders io, generate_series(1, GREATEST(io.orders, 1)) g
     WHERE io.site_id = $1 AND io.source = 'ga4'
       AND ${at} >= $2 AND ${at} < $4
       AND CASE WHEN io.transaction_id IS NOT NULL
                THEN io.transaction_id NOT IN (${ownPurchases("NULLIF(e.transaction_id, '')")} AND NULLIF(e.transaction_id, '') IS NOT NULL)
                ELSE io.day NOT IN (${ownPurchases("(e.received_at AT TIME ZONE 'UTC')::date")})
           END`;
}

/**
 * Orders of the period with their source (see the module comment), as CTEs
 * ending in `res`: k, currency, value_cents, via, channel, landing, campaign,
 * resolved_name, source, medium. Params: $1–$4 as ordersCte, $5 organisation,
 * $6 domain, $7 the pre-purchase checkout kinds.
 */
export function attributionCte(CHANNEL_CASE, withClickIds, INTERNAL_UTM = "false", { imported = false } = {}) {
    // The site's own tagged links (INTERNAL_UTM) carry no campaign
    const tag = (col) => `CASE WHEN ${INTERNAL_UTM} THEN NULL ELSE ${col} END AS ${col}`;
    const firstTouch = (sid) => `SELECT ${CHANNEL_CASE} AS channel, ${PAGE("pathname")} AS landing,
                ${tag("utm_campaign")}, ${tag("utm_source")}, ${tag("utm_medium")}, gclid
           FROM analytics_events
          WHERE site_id = $1 AND session_id = ${sid} AND received_at <= o.received_at + interval '1 minute'
          ORDER BY received_at ASC LIMIT 1`;
    // 'import': a GA4 order — its source is GA4's (as UTM tags / referrer on the row)
    const pickCol = (c, s, o) => `CASE via WHEN 'checkout' THEN ${c} WHEN 'session' THEN ${s} WHEN 'order' THEN ${o} WHEN 'import' THEN ${o} END`;
    return `WITH orders AS (${ordersCte("purchase", { imported })}),
    src AS (
        SELECT o.k, o.currency, o.value_cents,
               fc.channel AS c_ch, fc.landing AS c_land, fc.utm_campaign AS c_camp, fc.utm_source AS c_src, fc.utm_medium AS c_med, fc.gclid AS c_g,
               fo.channel AS s_ch, fo.landing AS s_land, fo.utm_campaign AS s_camp, fo.utm_source AS s_src, fo.utm_medium AS s_med, fo.gclid AS s_g,
               fp.channel AS o_ch, o.utm_campaign AS o_camp, o.utm_source AS o_src, o.utm_medium AS o_med, o.gclid AS o_g,
               o.imported AS o_imp
          FROM orders o
          LEFT JOIN LATERAL (
              SELECT ce.session_id FROM analytics_custom_events ce
                JOIN analytics_event_defs cd ON cd.site_id = ce.site_id AND cd.name = ce.name AND cd.kind = ANY($7::text[])
               WHERE ce.site_id = $1 AND ce.transaction_id = o.transaction_id AND ce.session_id IS NOT NULL
                 AND ce.received_at <= o.received_at AND ce.received_at > o.received_at - interval '30 days'
               ORDER BY ce.received_at ASC LIMIT 1
          ) cs ON o.transaction_id IS NOT NULL
          LEFT JOIN LATERAL (${firstTouch("cs.session_id")}) fc ON cs.session_id IS NOT NULL
          LEFT JOIN LATERAL (${firstTouch("o.session_id")}) fo ON o.session_id IS NOT NULL
          LEFT JOIN LATERAL (
              SELECT ${CHANNEL_CASE} AS channel FROM (
                  SELECT o.utm_source AS utm_source, o.utm_medium AS utm_medium, o.gclid AS gclid,
                         o.msclkid AS msclkid, o.fbclid AS fbclid, o.referrer_host AS referrer_host
              ) z
          ) fp ON true
         WHERE o.cur
    ),
    pick AS (
        SELECT *, CASE
            WHEN o_imp THEN 'import'
            WHEN c_ch IS NOT NULL AND c_ch <> 'direct' THEN 'checkout'
            WHEN s_ch IS NOT NULL AND s_ch <> 'direct' THEN 'session'
            WHEN o_ch <> 'direct' THEN 'order'
            WHEN c_ch IS NOT NULL THEN 'checkout'
            WHEN s_ch IS NOT NULL THEN 'session'
        END AS via FROM src
    ),
    att AS (
        SELECT k, currency, value_cents, via,
               ${pickCol("c_ch", "s_ch", "o_ch")} AS channel,
               COALESCE(${pickCol("c_land", "s_land", "NULL")}, s_land, c_land) AS landing,
               ${pickCol("c_camp", "s_camp", "o_camp")} AS camp,
               ${pickCol("c_src", "s_src", "o_src")} AS source,
               ${pickCol("c_med", "s_med", "o_med")} AS medium,
               ${pickCol("c_g", "s_g", "o_g")} AS gclid
          FROM pick
    ),
    res AS (
        SELECT a.k, a.currency, a.value_cents, a.via, a.channel, a.landing,
               NULLIF(a.source, '') AS source, NULLIF(a.medium, '') AS medium,
               ${withClickIds ? "COALESCE(r.campaign_id, NULLIF(TRIM(a.camp), ''))" : "NULLIF(TRIM(a.camp), '')"} AS campaign,
               ${withClickIds ? "r.campaign_name" : "NULL::text"} AS resolved_name
          FROM att a
          ${withClickIds ? `LEFT JOIN analytics_click_resolutions r
                 ON r.organisation_id = $5 AND r.domain = $6 AND r.platform = 'google_ads'
                AND r.click_id = a.gclid AND r.found = true` : NO_CLICK_IDS("$5", "$6")}
    )`;
}

// Without the click-id join its two parameters still have to be referenced (pg rejects unused ones)
const NO_CLICK_IDS = (org, dom) => `WHERE COALESCE(${org}::int, 0) IS NOT NULL AND COALESCE(${dom}::text, '') IS NOT NULL`;

/** Runs a query that joins analytics_click_resolutions, without it if that table is missing. */
async function withClickIdFallback(db, build, params) {
    try {
        return await db.query(build(true), params);
    } catch (err) {
        if (/analytics_click_resolutions/.test(err.message)) return db.query(build(false), params).catch(missingTable);
        return missingTable(err);
    }
}

async function ga4Connected(db, orgId, domain) {
    const { rows } = await db.query(
        `SELECT 1 FROM ad_platform_connections
          WHERE organisation_id = $1 AND LOWER(domain) = LOWER($2) AND platform = 'google_analytics'
            AND account_id IS NOT NULL AND access_token IS NOT NULL LIMIT 1`, [orgId, domain],
    ).catch(() => ({ rows: [] }));
    return rows.length > 0;
}

async function siteFor(db, member, query) {
    if (!DAY_RE.test(String(query.from || "")) || !DAY_RE.test(String(query.to || ""))) {
        return { error: { status: 400, body: { error: "from and to (YYYY-MM-DD) are required" } } };
    }
    const domain = String(query.domain || "").trim().toLowerCase();
    const { rows } = await db.query(
        "SELECT id FROM analytics_sites WHERE organisation_id = $1 AND LOWER(domain) = LOWER($2) AND active = true LIMIT 1",
        [member.organisationId, domain],
    );
    if (!rows.length) return { error: { status: 404, body: { error: "No analytics site for this domain" } } };
    return { siteId: rows[0].id, domain };
}

/** Ad spend rows (amount + currency, or EUR when synced with spend_eur) → display currency. */
function spendAmount(r, display, rates) {
    if (r.all_eur) return fx(num(r.eur), "EUR", display, rates);
    return fx(num(r.native), String(r.currency || "EUR").toUpperCase(), display, rates);
}

export async function salesReport(db, member, query, { excludeBots = true } = {}) {
    const site = await siteFor(db, member, query);
    if (site.error) return site.error;
    const { siteId, domain } = site;
    const w = periodWindows(query.from, query.to);
    const { from, toExcl } = w;
    const p = [siteId, w.windowStart, from, toExcl];
    const cmp = [...p, w.prevFrom, w.yoyFrom, w.yoyTo];
    // FILTER clauses for the three windows ($3–$4, $5–$3, $6–$7)
    const IN = { cur: "received_at >= $3", prev: "received_at >= $5 AND received_at < $3", yoy: "received_at >= $6 AND received_at < $7" };

    const { CHANNEL_CASE, INTERNAL_UTM, CAMPAIGN } = channelSql(domain, await getApprovedDomains(db, siteId).catch(() => []), await getInternalTags(db, siteId));
    const PV = `AND is_embedded = false${excludeBots ? " AND NOT (is_hosting_ip IS TRUE AND consent_level <> 'full')" : ""}`;
    // GA4 orders fill the gaps unless ?imported=0 (api/_ga4-orders.js)
    const [ga4, gaConnected] = await Promise.all([importStatus(db, siteId), ga4Connected(db, member.organisationId, domain)]);
    const useImported = !!ga4 && query.imported !== "0";
    const ORDERS = ordersCte("purchase", { imported: useImported });
    const windowTotals = (cte) => `WITH orders AS (${cte})
        SELECT currency,
               ${["cur", "prev", "yoy"].map((k) => `COUNT(*) FILTER (WHERE ${IN[k]}) AS ${k}_orders,
               COALESCE(SUM(value_cents) FILTER (WHERE ${IN[k]}), 0) AS ${k}_cents,
               COUNT(*) FILTER (WHERE ${IN[k]} AND imported) AS ${k}_imported,
               COALESCE(SUM(value_cents) FILTER (WHERE ${IN[k]} AND imported), 0) AS ${k}_imported_cents,
               COUNT(DISTINCT session_id) FILTER (WHERE ${IN[k]}) AS ${k}_sessions`).join(",\n               ")},
               COUNT(*) FILTER (WHERE cur AND value_cents IS NULL) AS without_value
          FROM orders GROUP BY 1`;

    const defsRes = await db.query("SELECT name, kind, label FROM analytics_event_defs WHERE site_id = $1", [siteId]).catch(missingTable);
    const kinds = new Map(defsRes.rows.map((d) => [d.kind, d]));
    const steps = CHECKOUT_STEPS.filter((k) => kinds.has(k));

    const [totalsRes, weeklyRes, refundsRes, sessionsRes, reachRes, stepPagesRes, attrRes, countryRes, productsRes,
        receiptRes, receiptOrdersRes, campSessionsRes, spendRes, spendWeeklyRes, rawRes, checkoutTxnRes, lastRes] = await Promise.all([
        db.query(windowTotals(ORDERS), cmp).catch(missingTable),
        db.query(`WITH orders AS (${ORDERS})
            SELECT to_char(date_trunc('week', received_at), 'YYYY-MM-DD') AS week, currency,
                   COUNT(*) AS orders, COALESCE(SUM(value_cents), 0) AS cents,
                   COUNT(*) FILTER (WHERE imported) AS imported_orders,
                   COALESCE(SUM(value_cents) FILTER (WHERE imported), 0) AS imported_cents
              FROM orders WHERE cur GROUP BY 1, 2`, p).catch(missingTable),
        db.query(windowTotals(ordersCte("refund")), cmp).catch(missingTable),
        db.query(`
            SELECT ${["cur", "prev", "yoy"].map((k) => `COUNT(DISTINCT session_id) FILTER (WHERE ${IN[k]}) AS ${k}`).join(", ")}
              FROM analytics_events
             WHERE site_id = $1 AND received_at >= $2 AND received_at < $4
               AND consent_level = 'full' AND session_id IS NOT NULL ${PV}`, cmp),
        // Furthest registered checkout step each consented session reached
        steps.length ? db.query(`
            WITH s AS (
                SELECT ace.session_id, MAX(array_position($4::text[], d.kind)) AS reached
                  FROM analytics_custom_events ace
                  JOIN analytics_event_defs d ON d.site_id = ace.site_id AND d.name = ace.name
                 WHERE ace.site_id = $1 AND ace.received_at >= $2 AND ace.received_at < $3
                   AND ace.session_id IS NOT NULL AND d.kind = ANY($4::text[])
                 GROUP BY 1)
            SELECT reached, COUNT(*) AS sessions FROM s GROUP BY 1`, [siteId, from, toExcl, steps]).catch(missingTable) : { rows: [] },
        // Where each step fires, so two similar-sounding steps can be told apart
        steps.length ? db.query(`
            SELECT d.kind, ${PAGE("ace.pathname")} AS page, COUNT(*) AS n
              FROM analytics_custom_events ace
              JOIN analytics_event_defs d ON d.site_id = ace.site_id AND d.name = ace.name
             WHERE ace.site_id = $1 AND ace.received_at >= $2 AND ace.received_at < $3 AND d.kind = ANY($4::text[])
             GROUP BY 1, 2`, [siteId, from, toExcl, steps]).catch(missingTable) : { rows: [] },
        withClickIdFallback(db, (ids) => `${attributionCte(CHANNEL_CASE, ids, INTERNAL_UTM, { imported: useImported })}
            SELECT via, channel, landing, campaign, resolved_name, source, medium, currency,
                   COUNT(*) AS orders, COALESCE(SUM(value_cents), 0) AS cents
              FROM res GROUP BY 1, 2, 3, 4, 5, 6, 7, 8`, [...p, member.organisationId, domain, PRE_PURCHASE]),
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
        // Receipt / confirmation pages seen by anyone (consent or not)
        db.query(`
            SELECT ${PAGE("pathname")} AS page, COUNT(DISTINCT pathname) AS paths, COUNT(*) AS views,
                   COUNT(DISTINCT pathname) FILTER (WHERE pathname ~ '${UUID_RE}' OR pathname ~ '/[0-9]{4,}(/|$)') AS id_paths
              FROM analytics_events
             WHERE site_id = $1 AND received_at >= $2 AND received_at < $3 AND is_embedded = false
               AND pathname ~* '${RECEIPT_PAGE_RE}'
             GROUP BY 1`, [siteId, from, toExcl]).catch(missingTable),
        db.query(`WITH orders AS (${ORDERS})
            SELECT ${PAGE("pathname")} AS page, COUNT(*) AS orders FROM orders WHERE cur GROUP BY 1`, p).catch(missingTable),
        // Consented sessions per campaign (first touch) — for clicks → sessions → orders
        withClickIdFallback(db, (ids) => `
            WITH ft AS (
                SELECT DISTINCT ON (session_id) session_id, ${CAMPAIGN()} AS utm_campaign, gclid FROM analytics_events
                 WHERE site_id = $1 AND received_at >= $2 AND received_at < $3
                   AND consent_level = 'full' AND session_id IS NOT NULL ${PV}
                 ORDER BY session_id, received_at)
            SELECT ${ids ? "COALESCE(r.campaign_id, NULLIF(TRIM(ft.utm_campaign), ''))" : "NULLIF(TRIM(ft.utm_campaign), '')"} AS k,
                   ${ids ? "MAX(r.campaign_name)" : "NULL"} AS name, COUNT(*) AS sessions
              FROM ft
              ${ids ? `LEFT JOIN analytics_click_resolutions r ON r.organisation_id = $4 AND r.domain = $5
                   AND r.platform = 'google_ads' AND r.click_id = ft.gclid AND r.found = true` : NO_CLICK_IDS("$4", "$5")}
             GROUP BY 1 HAVING ${ids ? "COALESCE(r.campaign_id, NULLIF(TRIM(ft.utm_campaign), ''))" : "NULLIF(TRIM(ft.utm_campaign), '')"} IS NOT NULL`,
            [siteId, from, toExcl, member.organisationId, domain]),
        db.query(`
            SELECT currency, BOOL_AND(spend_eur IS NOT NULL) AS all_eur,
                   ${["cur", "prev", "yoy"].map((k) => {
                       const f = k === "cur" ? "date >= $3::date AND date < $4::date" : k === "prev" ? "date >= $5::date AND date < $3::date" : "date >= $6::date AND date < $7::date";
                       return `COALESCE(SUM(spend) FILTER (WHERE ${f}), 0) AS ${k}_native, COALESCE(SUM(spend_eur) FILTER (WHERE ${f}), 0) AS ${k}_eur`;
                   }).join(", ")}
              FROM ad_daily_data
             WHERE organisation_id = $1 AND LOWER(domain) = LOWER($2) AND date >= $8::date AND date < $4::date
               AND platform NOT IN ('google_analytics', 'google_search_console') AND currency IS NOT NULL
             GROUP BY 1`, [member.organisationId, domain, from, toExcl, w.prevFrom, w.yoyFrom, w.yoyTo, w.windowStart]).catch(missingTable),
        db.query(`
            SELECT to_char(date_trunc('week', date), 'YYYY-MM-DD') AS week, currency, BOOL_AND(spend_eur IS NOT NULL) AS all_eur,
                   COALESCE(SUM(spend), 0) AS native, COALESCE(SUM(spend_eur), 0) AS eur
              FROM ad_daily_data
             WHERE organisation_id = $1 AND LOWER(domain) = LOWER($2) AND date >= $3::date AND date < $4::date
               AND platform NOT IN ('google_analytics', 'google_search_console') AND currency IS NOT NULL
             GROUP BY 1, 2`, [member.organisationId, domain, from, toExcl]).catch(missingTable),
        // Health check: what the purchase events of the period carry (before de-duplication)
        db.query(`
            SELECT COUNT(*) AS raw,
                   COUNT(*) FILTER (WHERE ace.value_cents IS NULL) AS no_value,
                   COUNT(*) FILTER (WHERE NULLIF(ace.currency, '') IS NULL) AS no_currency,
                   COUNT(*) FILTER (WHERE NULLIF(ace.transaction_id, '') IS NULL) AS no_txn,
                   COUNT(*) FILTER (WHERE jsonb_typeof(ace.products) = 'array' AND jsonb_array_length(ace.products) > 0) AS with_products,
                   COUNT(*) FILTER (WHERE jsonb_typeof(ace.products) = 'array'
                                      AND EXISTS (SELECT 1 FROM jsonb_array_elements(ace.products) pr WHERE pr ? 'date')) AS with_dates
              FROM analytics_custom_events ace
              JOIN analytics_event_defs d ON d.site_id = ace.site_id AND d.name = ace.name AND d.kind = 'purchase'
             WHERE ace.site_id = $1 AND ace.received_at >= $2 AND ace.received_at < $3`, [siteId, from, toExcl]).catch(missingTable),
        db.query(`
            SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE NULLIF(ace.transaction_id, '') IS NOT NULL) AS with_txn
              FROM analytics_custom_events ace
              JOIN analytics_event_defs d ON d.site_id = ace.site_id AND d.name = ace.name AND d.kind = ANY($4::text[])
             WHERE ace.site_id = $1 AND ace.received_at >= $2 AND ace.received_at < $3`, [siteId, from, toExcl, PRE_PURCHASE]).catch(missingTable),
        kinds.has("purchase") ? db.query(`
            SELECT MAX(ace.received_at) AS at FROM analytics_custom_events ace
              JOIN analytics_event_defs d ON d.site_id = ace.site_id AND d.name = ace.name AND d.kind = 'purchase'
             WHERE ace.site_id = $1`, [siteId]).catch(missingTable) : { rows: [] },
    ]);

    const curRows = totalsRes.rows.map((r) => ({ currency: r.currency, orders: r.cur_orders }));

    const rates = await getEcbRates().catch(() => FALLBACK_RATES);
    const display = pickDisplayCurrency(curRows);
    const money = (rows, k) => rows.reduce((s, r) => s + toDisplay(r[`${k}_cents`], r.currency, display, rates), 0);
    const count = (rows, k) => rows.reduce((s, r) => s + num(r[`${k}_orders`]), 0);
    const conv = (rows, k) => rows.reduce((s, r) => s + num(r[`${k}_sessions`]), 0);
    const sess = sessionsRes.rows[0] || {};
    const spendIn = (k) => spendRes.rows.reduce((s, r) => s + spendAmount({ ...r, native: r[`${k}_native`], eur: r[`${k}_eur`] }, display, rates), 0);

    // Each headline figure for the period, the one before it and last year
    const metric = (fn) => {
        const cur = fn("cur"), prev = fn("prev"), yoy = fn("yoy");
        return { value: cur, prev, yoy, vsPrev: cur == null ? null : pct(cur, prev), vsYoy: cur == null ? null : pct(cur, yoy) };
    };
    const T = totalsRes.rows, R = refundsRes.rows;
    const revenue = metric((k) => money(T, k));
    const orders = metric((k) => count(T, k));
    const aov = metric((k) => (count(T, k) ? money(T, k) / count(T, k) : null));
    const rate = metric((k) => (num(sess[k]) ? (conv(T, k) / num(sess[k])) * 100 : null));
    const spend = metric((k) => spendIn(k));
    const roas = metric((k) => (spendIn(k) > 0 ? money(T, k) / spendIn(k) : null));

    const res = attrRes.rows;
    const traced = res.filter((r) => r.via);
    const untraced = res.filter((r) => !r.via);

    const reach = cumulativeReach(steps.length, reachRes.rows);
    const topPage = new Map();
    for (const r of stepPagesRes.rows) {
        const best = topPage.get(r.kind);
        if (!best || num(r.n) > best.n) topPage.set(r.kind, { page: r.page, n: num(r.n) });
    }
    const funnel = steps.length >= 2
        ? shapeFunnel([
            { key: "sessions", label: "Sessions", sessions: num(sess.cur), page: null },
            ...mergeSamePageSteps(steps.map((k, i) => ({ key: k, label: kinds.get(k).label || kinds.get(k).name, sessions: reach[i], page: topPage.get(k)?.page || null }))),
        ])
        : [];

    // The health check is about our own tracking: GA4 orders don't count there
    const importedCur = T.reduce((s, r) => s + num(r.cur_imported), 0);
    const ownOrders = orders.value - importedCur;
    const coverage = shapeCoverage(
        receiptRes.rows.map((r) => ({ page: r.page, paths: r.paths, views: r.views, idPaths: r.id_paths })),
        receiptOrdersRes.rows, ownOrders,
    );
    const rawRow = rawRes.rows[0] || {};
    const health = shapeHealth({
        registered: kinds.has("purchase"),
        orders: ownOrders,
        purchases: {
            raw: num(rawRow.raw), noValue: num(rawRow.no_value), noCurrency: num(rawRow.no_currency),
            noTxn: num(rawRow.no_txn), withProducts: num(rawRow.with_products), withDates: num(rawRow.with_dates),
        },
        lastPurchaseAt: lastRes.rows[0]?.at || null,
        checkoutSessions: Math.max(0, ...reach.slice(0, Math.max(0, steps.indexOf("purchase") === -1 ? steps.length : steps.indexOf("purchase")))),
        coverage,
        checkoutTxn: { total: num(checkoutTxnRes.rows[0]?.total), withTxn: num(checkoutTxnRes.rows[0]?.with_txn) },
        attribution: {
            orders: res.filter((r) => r.via !== "import").reduce((s, r) => s + num(r.orders), 0),
            sourced: res.filter((r) => r.via && r.via !== "import" && r.channel && r.channel !== "direct").reduce((s, r) => s + num(r.orders), 0),
        },
        periodFrom: from,
        periodTo: query.to,
    });

    const weekly = new Map();
    const week = (key) => { if (!weekly.has(key)) weekly.set(key, { week: key, revenue: 0, orders: 0, spend: 0, importedRevenue: 0, importedOrders: 0 }); return weekly.get(key); };
    for (const r of weeklyRes.rows) {
        const e = week(r.week);
        e.revenue += toDisplay(r.cents, r.currency, display, rates);
        e.orders += num(r.orders);
        e.importedRevenue += toDisplay(r.imported_cents, r.currency, display, rates);
        e.importedOrders += num(r.imported_orders);
    }
    for (const r of spendWeeklyRes.rows) week(r.week).spend += spendAmount(r, display, rates);

    return {
        status: 200,
        body: {
            from, to: query.to, currency: display,
            compare: { prevFrom: w.prevFrom, yoyFrom: w.yoyFrom, yoyTo: new Date(Date.parse(w.yoyTo) - 864e5).toISOString().slice(0, 10) },
            purchaseEvent: kinds.get("purchase")?.name || null,
            lastPurchaseAt: lastRes.rows[0]?.at || null,
            // GA4 import: whether it's possible, what's in, whether it's counted here
            ga4: { connected: gaConnected, status: ga4, included: useImported },
            imported: {
                orders: importedCur,
                revenue: Math.round(T.reduce((s, r) => s + toDisplay(r.cur_imported_cents, r.currency, display, rates), 0) * 100) / 100,
            },
            kpis: { revenue, orders, aov, rate, spend, roas },
            totals: {
                withoutValue: T.reduce((s, r) => s + num(r.without_value), 0),
                refunds: count(R, "cur"), refundValue: money(R, "cur"),
                consentedSessions: num(sess.cur),
                convertedSessions: conv(T, "cur"),
                traced: traced.reduce((s, r) => s + num(r.orders), 0),
                viaCheckout: traced.filter((r) => r.via === "checkout").reduce((s, r) => s + num(r.orders), 0),
            },
            coverage,
            health,
            weekly: [...weekly.values()]
                .map((e) => ({ ...e, revenue: Math.round(e.revenue * 100) / 100, spend: Math.round(e.spend * 100) / 100, importedRevenue: Math.round(e.importedRevenue * 100) / 100 }))
                .sort((a, b) => a.week.localeCompare(b.week)),
            funnel,
            byChannel: foldByKey(traced, (r) => r.channel, display, rates),
            byCampaign: foldByKey(traced.filter((r) => r.campaign), (r) => r.campaign, display, rates, (r) => ({
                name: campaignName(r.campaign, r.resolved_name),
                resolvedViaClickId: !!r.resolved_name,
                source: r.source, medium: r.medium,
            })),
            campaignSessions: campSessionsRes.rows.map((r) => ({ key: r.k, name: r.name || null, sessions: num(r.sessions) })),
            byLanding: foldByKey(traced, (r) => r.landing || "", display, rates).slice(0, 15),
            byCountry: foldByKey(countryRes.rows, (r) => r.country, display, rates).slice(0, 15),
            notTraceable: { orders: untraced.reduce((s, r) => s + num(r.orders), 0), revenue: Math.round(untraced.reduce((s, r) => s + toDisplay(r.cents, r.currency, display, rates), 0) * 100) / 100 },
            products: foldByKey(productsRes.rows, (r) => r.id, display, rates, (r) => ({ name: r.name, category: r.category }))
                .map((x) => ({ ...x, units: productsRes.rows.filter((r) => r.id === x.key).reduce((s, r) => s + num(r.units), 0) }))
                .slice(0, 8),
        },
    };
}

/**
 * view=products: per product units, orders, revenue, share and the change
 * against the same dates last year; what's bought together; days from booking
 * to the line item's date (products[].date, e.g. a departure); channel and
 * country per product.
 */
export async function productsReport(db, member, query) {
    const site = await siteFor(db, member, query);
    if (site.error) return site.error;
    const { siteId, domain } = site;
    const w = periodWindows(query.from, query.to);
    // The orders CTE here spans last year's window and this period only
    const p = [siteId, w.yoyFrom, w.from, w.toExcl];
    const { CHANNEL_CASE, INTERNAL_UTM } = channelSql(domain, await getApprovedDomains(db, siteId).catch(() => []), await getInternalTags(db, siteId));
    const ITEMS = `jsonb_array_elements(CASE WHEN jsonb_typeof(o.products) = 'array' THEN o.products ELSE '[]'::jsonb END) pr`;
    const imported = !!(await importStatus(db, siteId)) && query.imported !== "0";
    const ID = "COALESCE(NULLIF(pr->>'id', ''), pr->>'name')";

    const [itemsRes, yoyRes, attrRes] = await Promise.all([
        db.query(`WITH orders AS (${ordersCte("purchase", { imported })})
            SELECT o.k, ${ID} AS id, pr->>'name' AS name, pr->>'cat' AS category, pr->>'var' AS variant,
                   o.currency, COALESCE(o.country_code, '') AS country,
                   COALESCE((pr->>'qty')::numeric, 1) AS qty,
                   ROUND(COALESCE((pr->>'price')::numeric, 0) * COALESCE((pr->>'qty')::numeric, 1) * 100) AS cents,
                   CASE WHEN pr->>'date' ~ '^\\d{4}-\\d{2}-\\d{2}$' THEN (pr->>'date')::date - o.received_at::date END AS lead_days
              FROM orders o, ${ITEMS}
             WHERE o.cur AND ${ID} IS NOT NULL
             LIMIT 20000`, p).catch(missingTable),
        db.query(`WITH orders AS (${ordersCte("purchase", { imported })})
            SELECT ${ID} AS id, o.currency, SUM(COALESCE((pr->>'qty')::numeric, 1)) AS units,
                   ROUND(SUM(COALESCE((pr->>'price')::numeric, 0) * COALESCE((pr->>'qty')::numeric, 1)) * 100) AS cents
              FROM orders o, ${ITEMS}
             WHERE o.received_at < $5 AND ${ID} IS NOT NULL
             GROUP BY 1, 2`, [...p, w.yoyTo]).catch(missingTable),
        withClickIdFallback(db, (ids) => `${attributionCte(CHANNEL_CASE, ids, INTERNAL_UTM, { imported })} SELECT k, channel FROM res`,
            [...p, member.organisationId, domain, PRE_PURCHASE]),
    ]);

    const rates = await getEcbRates().catch(() => FALLBACK_RATES);
    const display = pickDisplayCurrency(itemsRes.rows.map((r) => ({ currency: r.currency, orders: 1 })));
    const channelOf = new Map(attrRes.rows.map((r) => [r.k, r.channel]));
    const byId = new Map();
    const ordersById = new Map();
    for (const r of itemsRes.rows) {
        let e = byId.get(r.id);
        if (!e) {
            e = { key: r.id, name: r.name, category: r.category, units: 0, revenue: 0, orders: 0, lead: [], channels: new Map(), countries: new Map() };
            byId.set(r.id, e);
            ordersById.set(r.id, new Set());
        }
        const amount = toDisplay(r.cents, r.currency, display, rates);
        e.units += num(r.qty);
        e.revenue += amount;
        if (!ordersById.get(r.id).has(r.k)) { ordersById.get(r.id).add(r.k); e.orders += 1; }
        if (r.lead_days != null) e.lead.push(num(r.lead_days));
        const ch = channelOf.get(r.k) || "untraced";
        e.channels.set(ch, (e.channels.get(ch) || 0) + amount);
        e.countries.set(r.country, (e.countries.get(r.country) || 0) + amount);
    }
    const yoy = new Map();
    for (const r of yoyRes.rows) {
        const e = yoy.get(r.id) || { units: 0, revenue: 0 };
        e.units += num(r.units);
        e.revenue += toDisplay(r.cents, r.currency, display, rates);
        yoy.set(r.id, e);
    }
    const total = [...byId.values()].reduce((s, e) => s + e.revenue, 0);
    const top = (m, n) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([key, revenue]) => ({ key, revenue: Math.round(revenue * 100) / 100 }));
    const products = [...byId.values()].map((e) => {
        const ly = yoy.get(e.key);
        return {
            key: e.key, name: e.name, category: e.category,
            units: e.units, orders: e.orders, revenue: Math.round(e.revenue * 100) / 100,
            share: total ? (e.revenue / total) * 100 : 0,
            lastYear: ly ? { units: ly.units, revenue: Math.round(ly.revenue * 100) / 100 } : null,
            vsYoy: ly ? pct(e.revenue, ly.revenue) : null,
            leadTime: leadTime(e.lead),
            channels: top(e.channels, 4),
            countries: top(e.countries, 4),
        };
    }).sort((a, b) => b.revenue - a.revenue);

    // Bought together: product pairs in the same order
    const itemsByOrder = new Map();
    for (const r of itemsRes.rows) {
        if (!itemsByOrder.has(r.k)) itemsByOrder.set(r.k, new Set());
        itemsByOrder.get(r.k).add(r.id);
    }
    const pairs = new Map();
    for (const ids of itemsByOrder.values()) {
        const list = [...ids].sort();
        for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
            const key = `${list[i]}\u0000${list[j]}`;
            pairs.set(key, (pairs.get(key) || 0) + 1);
        }
    }
    const nameOf = (id) => byId.get(id)?.name || id;
    const together = [...pairs.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([key, n]) => {
        const [a, b] = key.split("\u0000");
        return { a: nameOf(a), b: nameOf(b), orders: n, ofA: ordersById.get(a)?.size ? (n / ordersById.get(a).size) * 100 : null };
    });

    return {
        status: 200,
        body: {
            from: w.from, to: query.to, currency: display, importedIncluded: imported,
            compare: { yoyFrom: w.yoyFrom, yoyTo: new Date(Date.parse(w.yoyTo) - 864e5).toISOString().slice(0, 10) },
            orders: itemsByOrder.size,
            revenue: Math.round(total * 100) / 100,
            lastYearRevenue: Math.round([...yoy.values()].reduce((s, e) => s + e.revenue, 0) * 100) / 100,
            hasLeadTimes: products.some((x) => x.leadTime.count > 0),
            leadTime: leadTime(itemsRes.rows.filter((r) => r.lead_days != null).map((r) => num(r.lead_days))),
            products: products.slice(0, 100),
            together,
        },
    };
}

/**
 * POST ?action=import-ga4&domain=[&range=full|recent] — fetch purchases from
 * the site's GA4 connection: the whole backfill window (default) or the last
 * 30 days. Returns what was imported and the import status.
 */
export async function importGa4(db, member, query, { today = new Date().toISOString().slice(0, 10), fetchImpl } = {}) {
    const domain = String(query.domain || "").trim().toLowerCase();
    const { rows: sites } = await db.query(
        "SELECT id, organisation_id FROM analytics_sites WHERE organisation_id = $1 AND LOWER(domain) = LOWER($2) AND active = true LIMIT 1",
        [member.organisationId, domain],
    );
    if (!sites.length) return { status: 404, body: { error: "No analytics site for this domain" } };
    const { rows: conns } = await db.query(
        `SELECT * FROM ad_platform_connections
          WHERE organisation_id = $1 AND LOWER(domain) = LOWER($2) AND platform = 'google_analytics'
            AND account_id IS NOT NULL AND access_token IS NOT NULL LIMIT 1`,
        [member.organisationId, domain],
    );
    if (!conns.length) return { status: 409, body: { error: "Connect Google Analytics for this domain first (Analytics settings → Connections)." } };
    const conn = await tryRefreshToken(db, conns[0]).catch(() => conns[0]);
    const from = query.range === "recent"
        ? new Date(Date.parse(today) - 30 * 864e5).toISOString().slice(0, 10)
        : backfillFrom(today);
    const site = { id: sites[0].id, organisationId: sites[0].organisation_id };
    try {
        const result = await importGa4Orders(db, site, conn, from, today, { fetchImpl });
        return { status: 200, body: { result, status: await importStatus(db, site.id) } };
    } catch (err) {
        return { status: 502, body: { error: `Google Analytics: ${err.message}` } };
    }
}

export default async function handler(req, res) {
    const origin = req.headers.origin || "";
    if (ALLOWED_ORIGINS.includes(origin)) {
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Vary", "Origin");
    }
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Organisation, X-User-Email, ExcludeBots, Content-Type");
    res.setHeader("Cache-Control", "no-store");
    if (req.method === "OPTIONS") return res.status(204).end();
    const isImport = req.method === "POST" && (req.query || {}).action === "import-ga4";
    if (req.method !== "GET" && !isImport) {
        res.setHeader("Allow", "GET, POST");
        return res.status(405).json({ error: "Method not allowed" });
    }
    const member = await requireMember(req);
    if (member.error) return res.status(member.status).json({ error: member.error });
    try {
        const q = req.query || {};
        const excludeBots = String(req.headers.excludebots ?? "1") !== "0";
        const out = isImport
            ? await importGa4(getPool(), member, q)
            : q.view === "products"
            ? await productsReport(getPool(), member, q)
            : await salesReport(getPool(), member, q, { excludeBots });
        return res.status(out.status).json(out.body);
    } catch (err) {
        console.error("[analytics-sales]", err.message);
        return res.status(500).json({ error: "Request failed" });
    }
}
