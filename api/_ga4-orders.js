// Purchases imported from Google Analytics 4, to fill the gaps in the Sales
// and Products pages where Intastellar's own purchase tracking missed orders
// (a receipt page without the event, the months before it was set up).
//
// One row per GA4 transaction (with its line items), from the site's existing
// GA4 connection. Purchases GA4 recorded without a transaction ID can't be
// matched to anything, so they're kept per day and source as an aggregate row
// (`orders` > 1) and only counted on days without any order of our own — see
// importedOrdersSql(). An order Intastellar tracked itself always wins: a GA4
// transaction with the same ID is left out.
//
// Stored apart from our own events (analytics_imported_orders) and always
// labelled "from GA4" on the pages; ?imported=0 leaves them out.
import { createHash } from "crypto";
import { runReport, gaDate, addDays } from "./_ga4-import.js";

export const ORDER_SOURCE = "ga4";
// Two seasons back, so "vs same dates last year" has something to compare
export const BACKFILL_DAYS = 760;
const PAGE = 100000;

export async function ensureOrdersTable(db) {
    await db.query(`
        CREATE TABLE IF NOT EXISTS analytics_imported_orders (
            site_id         VARCHAR(32)  NOT NULL,
            organisation_id INTEGER      NOT NULL,
            source          VARCHAR(16)  NOT NULL,
            order_key       VARCHAR(200) NOT NULL,
            transaction_id  VARCHAR(100),
            day             DATE         NOT NULL,
            orders          INTEGER      NOT NULL DEFAULT 1,
            value_cents     BIGINT       NOT NULL DEFAULT 0,
            currency        VARCHAR(3),
            ga_source       VARCHAR(255),
            ga_medium       VARCHAR(255),
            ga_campaign     VARCHAR(255),
            country_code    VARCHAR(2),
            device_type     VARCHAR(16),
            products        JSONB,
            imported_at     TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
            PRIMARY KEY (site_id, source, order_key)
        );
        CREATE INDEX IF NOT EXISTS idx_aio_site_day ON analytics_imported_orders (site_id, day);
        CREATE INDEX IF NOT EXISTS idx_aio_txn ON analytics_imported_orders (site_id, transaction_id);
    `);
}

const NOT_SET = new Set(["", "(not set)", "(none)", "(direct)", "(organic)", "(referral)", "(other)"]);
const clean = (v, max = 255) => (NOT_SET.has(String(v ?? "").trim()) ? null : String(v).trim().slice(0, max));
const num = (v) => Number(v) || 0;

async function allRows(conn, body, fetchImpl) {
    const rows = [];
    for (let offset = 0; offset < PAGE * 5; offset += PAGE) {
        const json = await runReport(conn, { ...body, limit: PAGE, offset }, fetchImpl);
        rows.push(...(json.rows || []));
        if (!json.rowCount || rows.length >= json.rowCount) break;
    }
    return rows;
}

/**
 * Line items GA4 counted once per repeated purchase event add up to a whole
 * multiple of the order (2×, 3×, …): divide the quantities back down.
 */
export function dedupeItems(list, valueCents) {
    if (!list?.length || !(valueCents > 0)) return list || null;
    const total = list.reduce((s, p) => s + (p.price || 0) * (p.qty || 0), 0) * 100;
    const ratio = total / valueCents;
    const n = Math.round(ratio);
    if (n < 2 || Math.abs(ratio - n) > 0.25) return list;
    return list.map((p) => ({ ...p, qty: Math.max(1, Math.round((p.qty || 0) / n)) }));
}

/**
 * GA4 transaction rows (date, transactionId, source, medium, campaign,
 * countryId, deviceCategory → purchaseRevenue, ecommercePurchases) and item
 * rows (transactionId, itemId, itemName, itemCategory, itemVariant →
 * itemsPurchased, itemRevenue) → rows for analytics_imported_orders.
 */
export function shapeOrders(txRows, itemRows, currency) {
    const items = new Map();
    for (const r of itemRows) {
        const d = r.dimensionValues.map((x) => x.value);
        const txn = clean(d[0], 100);
        if (!txn) continue;
        const qty = Math.round(num(r.metricValues[0]?.value));
        const revenue = num(r.metricValues[1]?.value);
        if (!qty && !revenue) continue;
        const p = { id: clean(d[1], 64), name: clean(d[2], 100), cat: clean(d[3], 64), var: clean(d[4], 64), qty: qty || 1 };
        p.price = Math.round((revenue / (qty || 1)) * 100) / 100;
        for (const k of Object.keys(p)) if (p[k] == null) delete p[k];
        if (!items.has(txn)) items.set(txn, []);
        if (items.get(txn).length < 50) items.get(txn).push(p);
    }

    const byTxn = new Map(), anonymous = new Map();
    for (const r of txRows) {
        const d = r.dimensionValues.map((x) => x.value);
        const day = gaDate(d[0]);
        const revenue = num(r.metricValues[0]?.value);
        const purchases = Math.round(num(r.metricValues[1]?.value));
        if (!day || (!revenue && !purchases)) continue;
        // The portal fires its purchase event several times per booking and GA4
        // adds them up: one order is the revenue of one of those events
        const row = {
            day, valueCents: Math.round((revenue / Math.max(1, purchases)) * 100),
            gaSource: clean(d[2]), gaMedium: clean(d[3]), gaCampaign: clean(d[4]),
            country: /^[A-Z]{2}$/.test(d[5] || "") ? d[5] : null,
            device: clean(d[6], 16),
        };
        const txn = clean(d[1], 100);
        if (txn) {
            // A transaction seen in several rows (two sessions, a repeated
            // event) is one order: the earliest day, the largest amount
            const prev = byTxn.get(txn);
            if (!prev || row.valueCents > prev.valueCents) byTxn.set(txn, { ...row, day: prev && prev.day < row.day ? prev.day : row.day });
        } else {
            const key = [row.day, row.gaSource, row.gaMedium, row.gaCampaign, row.country, row.device].join("|");
            const a = anonymous.get(key) || { ...row, valueCents: 0, orders: 0 };
            a.valueCents += row.valueCents;
            a.orders += Math.max(1, purchases);
            anonymous.set(key, a);
        }
    }
    const out = [];
    for (const [txn, r] of byTxn) {
        out.push({ ...r, orderKey: `t:${txn}`, transactionId: txn, orders: 1, products: dedupeItems(items.get(txn), r.valueCents), currency });
    }
    for (const [key, r] of anonymous) {
        const hash = createHash("sha1").update(key).digest("hex").slice(0, 16);
        out.push({ ...r, orderKey: `d:${r.day}:${hash}`, transactionId: null, products: null, currency });
    }
    return out;
}

/** Fetch [from, to] from GA4 and replace those days in analytics_imported_orders. */
export async function importGa4Orders(db, site, conn, from, to, { fetchImpl = globalThis.fetch } = {}) {
    await ensureOrdersTable(db);
    const range = [{ startDate: from, endDate: to }];
    const curRows = await runReport(conn, { dateRanges: range, dimensions: [{ name: "currencyCode" }], metrics: [{ name: "purchaseRevenue" }], limit: 5 }, fetchImpl);
    // purchaseRevenue comes in the property's currency: the one most revenue is in
    const currency = (curRows.rows || []).map((r) => [r.dimensionValues[0].value, num(r.metricValues[0].value)])
        .filter(([c]) => /^[A-Z]{3}$/.test(c)).sort((a, b) => b[1] - a[1])[0]?.[0] || "EUR";
    const [txRows, itemRows] = await Promise.all([
        allRows(conn, {
            dateRanges: range,
            dimensions: ["date", "transactionId", "sessionSource", "sessionMedium", "sessionCampaignName", "countryId", "deviceCategory"].map((name) => ({ name })),
            metrics: [{ name: "purchaseRevenue" }, { name: "ecommercePurchases" }],
        }, fetchImpl),
        allRows(conn, {
            dateRanges: range,
            dimensions: ["transactionId", "itemId", "itemName", "itemCategory", "itemVariant"].map((name) => ({ name })),
            metrics: [{ name: "itemsPurchased" }, { name: "itemRevenue" }],
        }, fetchImpl),
    ]);
    const rows = shapeOrders(txRows, itemRows, currency);

    const client = await db.connect();
    try {
        await client.query("BEGIN");
        await client.query(`DELETE FROM analytics_imported_orders WHERE site_id = $1 AND source = $2 AND day BETWEEN $3 AND $4`,
            [site.id, ORDER_SOURCE, from, to]);
        for (let i = 0; i < rows.length; i += 500) {
            const chunk = rows.slice(i, i + 500);
            const params = [];
            const values = chunk.map((r) => {
                const base = params.length;
                params.push(site.id, site.organisationId, ORDER_SOURCE, r.orderKey, r.transactionId, r.day, r.orders, r.valueCents,
                    r.currency, r.gaSource, r.gaMedium, r.gaCampaign, r.country, r.device, r.products ? JSON.stringify(r.products) : null);
                return `(${Array.from({ length: 15 }, (_, k) => `$${base + k + 1}`).join(",")})`;
            });
            await client.query(
                `INSERT INTO analytics_imported_orders
                   (site_id, organisation_id, source, order_key, transaction_id, day, orders, value_cents,
                    currency, ga_source, ga_medium, ga_campaign, country_code, device_type, products)
                 VALUES ${values.join(",")}
                 ON CONFLICT (site_id, source, order_key) DO UPDATE SET
                   transaction_id = EXCLUDED.transaction_id, day = EXCLUDED.day, orders = EXCLUDED.orders,
                   value_cents = EXCLUDED.value_cents, currency = EXCLUDED.currency, ga_source = EXCLUDED.ga_source,
                   ga_medium = EXCLUDED.ga_medium, ga_campaign = EXCLUDED.ga_campaign, country_code = EXCLUDED.country_code,
                   device_type = EXCLUDED.device_type, products = EXCLUDED.products, imported_at = NOW()`,
                params,
            );
        }
        await client.query("COMMIT");
    } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
    } finally {
        client.release();
    }
    return {
        from, to, currency,
        orders: rows.reduce((s, r) => s + r.orders, 0),
        withId: rows.filter((r) => r.transactionId).length,
        withItems: rows.filter((r) => r.products?.length).length,
    };
}

/** { importedOrders, firstDay, lastDay, lastImportAt } for a site, or null before any import. */
export async function importStatus(db, siteId) {
    const { rows } = await db.query(
        `SELECT SUM(orders)::int AS orders, MIN(day)::text AS first_day, MAX(day)::text AS last_day, MAX(imported_at) AS at
           FROM analytics_imported_orders WHERE site_id = $1 AND source = $2`,
        [siteId, ORDER_SOURCE],
    ).catch(() => ({ rows: [] }));
    const r = rows[0];
    if (!r?.orders) return null;
    return { importedOrders: r.orders, firstDay: r.first_day, lastDay: r.last_day, lastImportAt: r.at };
}

export const backfillFrom = (today) => addDays(today, -BACKFILL_DAYS);
