/**
 * Portfolio benchmark: the consent figures of up to five domains side by side,
 * each measured against the portfolio as a whole. Shared by the Portfolio
 * benchmark page and its PDF (api/report-pdf.js), so both show the same numbers.
 *
 * Input per domain: the getInteractions response (Total, interactions_number,
 * device_type, bannerStyle). Rates are recomputed from the counts so the
 * domain rows and the portfolio row use exactly the same arithmetic.
 */

export const MAX_PORTFOLIO_DOMAINS = 5;
// Same floor as src/Functions/smallSample.js: below it a rate is noise.
export const MIN_BENCHMARK_RECORDS = 30;

// goodWhen: which direction counts as better for the site owner; null = neither.
export const BENCHMARK_METRICS = [
    { key: "accept", label: "Banner acceptance", goodWhen: "up" },
    { key: "essential", label: "Essential only", goodWhen: "down" },
    { key: "partial", label: "Custom choice", goodWhen: null },
    { key: "marketing", label: "Marketing", goodWhen: "up" },
    { key: "functional", label: "Functional", goodWhen: "up" },
    { key: "statics", label: "Analytics", goodWhen: "up" },
];

const count = (v) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : 0;
};
const share = (n, total) => (total > 0 ? (n / total) * 100 : null);

function countsOf(consent) {
    const n = consent?.interactions_number || {};
    const total = count(consent?.Total);
    const accept = count(n.accept);
    const essential = count(n.decline);
    return {
        total,
        accept,
        essential,
        partial: Math.max(0, total - accept - essential),
        marketing: count(n.marketing),
        functional: count(n.functional),
        statics: count(n.statics),
    };
}

function ratesOf(counts) {
    const out = {};
    for (const m of BENCHMARK_METRICS) out[m.key] = share(counts[m.key], counts.total);
    return out;
}

function devicesOf(consent) {
    const d = consent?.device_type || {};
    const mobile = count(d.mobile), desktop = count(d.desktop), tablet = count(d.tablet);
    const total = mobile + desktop + tablet;
    return { total, mobile: share(mobile, total), desktop: share(desktop, total), tablet: share(tablet, total) };
}

/** One domain's figures from its getInteractions response. */
export function domainFigures(name, consent) {
    const counts = countsOf(consent);
    return {
        name,
        counts,
        rates: ratesOf(counts),
        devices: devicesOf(consent),
        bannerStyle: consent?.bannerStyle || consent?.style || null,
        lowData: counts.total < MIN_BENCHMARK_RECORDS,
    };
}

/**
 * rows: [{ name, consent }]. Returns
 *   portfolio: pooled counts and rates (every record of every domain together)
 *   domains:   figures plus diff (percentage points vs the portfolio) per metric,
 *              and highest / lowest acceptance among domains with enough records
 *   comparable: how many domains have enough records to rank
 */
export function portfolioBenchmark(rows) {
    const domains = (rows || []).map((r) => domainFigures(r.name, r.consent));
    const pooled = { total: 0 };
    for (const m of BENCHMARK_METRICS) pooled[m.key] = 0;
    for (const d of domains) {
        pooled.total += d.counts.total;
        for (const m of BENCHMARK_METRICS) pooled[m.key] += d.counts[m.key];
    }
    const portfolio = { counts: pooled, rates: ratesOf(pooled), devices: poolDevices(domains) };

    for (const d of domains) {
        d.diff = {};
        for (const m of BENCHMARK_METRICS) {
            const a = d.rates[m.key], b = portfolio.rates[m.key];
            d.diff[m.key] = a == null || b == null ? null : a - b;
        }
        d.highest = false;
        d.lowest = false;
    }

    // Ranking needs two domains with enough records; otherwise "highest" says nothing.
    const ranked = domains.filter((d) => !d.lowData && d.rates.accept != null);
    if (ranked.length >= 2) {
        const sorted = [...ranked].sort((a, b) => b.rates.accept - a.rates.accept);
        const top = sorted[0], bottom = sorted[sorted.length - 1];
        if (top.rates.accept !== bottom.rates.accept) {
            top.highest = true;
            bottom.lowest = true;
        }
    }
    return { portfolio, domains, comparable: ranked.length };
}

function poolDevices(domains) {
    let mobile = 0, desktop = 0, tablet = 0;
    for (const d of domains) {
        const t = d.devices.total;
        mobile += ((d.devices.mobile || 0) / 100) * t;
        desktop += ((d.devices.desktop || 0) / 100) * t;
        tablet += ((d.devices.tablet || 0) / 100) * t;
    }
    const total = mobile + desktop + tablet;
    return { total, mobile: share(mobile, total), desktop: share(desktop, total), tablet: share(tablet, total) };
}

/** The request's domain list: trimmed, lower case, unique, at most five. */
export function normalizePortfolioDomains(list) {
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    for (const raw of list) {
        const d = String(raw || "").trim().toLowerCase();
        if (d && d !== "combined view") seen.add(d);
    }
    return [...seen].slice(0, MAX_PORTFOLIO_DOMAINS);
}
