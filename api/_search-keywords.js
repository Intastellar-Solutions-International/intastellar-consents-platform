/**
 * Search Console × first-party analytics.
 *
 * Search engines don't pass the search term to the site, so no visit carries
 * its keyword. What Search Console does give is clicks per query × page. Our
 * analytics knows, per landing page, how many organic visits arrived and how
 * many of those sessions converted. Joining the two on the landing page gives
 * an estimate per keyword: a page's organic conversions split by each query's
 * share of that page's Google clicks.
 *
 * Everything here is totals on both sides: no visitor is linked to a query.
 */

const num = (v) => Number(v) || 0;

/** "host|/path" for joining a Search Console URL with a tracked page view. */
export function pageKey(host, pathname) {
    const h = String(host || "").trim().toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
    let p = String(pathname || "/").split(/[?#]/)[0] || "/";
    try { p = decodeURI(p); } catch { /* keep as sent */ }
    if (!p.startsWith("/")) p = "/" + p;
    if (p.length > 1) p = p.replace(/\/+$/, "") || "/";
    return `${h}|${p}`;
}

/** Search Console page URL ("https://www.example.com/pricing/") → pageKey. */
export function gscPageKey(url) {
    try {
        const u = new URL(String(url));
        return pageKey(u.hostname, u.pathname);
    } catch {
        return null;
    }
}

/**
 * Does the Search Console property cover this host? "sc-domain:example.com"
 * covers the domain and every subdomain; a URL-prefix property its own host.
 * Hosts are compared without "www." (pageKey strips it).
 */
export function propertyCoversHost(property, host) {
    const p = String(property || "").trim().toLowerCase();
    const h = String(host || "").toLowerCase().replace(/^www\./, "");
    if (!p || !h) return true;
    if (p.startsWith("sc-domain:")) {
        const d = p.slice(10).replace(/^www\./, "");
        return h === d || h.endsWith("." + d);
    }
    try {
        return new URL(p).hostname.replace(/^www\./, "") === h;
    } catch {
        return true;
    }
}

/**
 * @param property      the Search Console property (connection account_id), or
 *                      all of the connection's properties as an array
 * @param gscPages      [{ page, clicks, impressions, position }]         Search Console, dimension page
 * @param gscQueryPages [{ query, page, clicks, impressions, position }]  Search Console, dimensions query+page
 * @param landing       [{ host, path, googleEntries, searchEntries, sessions, googleSessions,
 *                         convertedSessions, conversions, googleConversions, revenueCents, googleRevenueCents }]
 *                      our organic landings: entries = every organic page view (all consent
 *                      levels); sessions / conversions = consented sessions that started there.
 * @returns { totals, keywords, pages, opportunities }
 */
export function joinSearchKeywords({ gscPages = [], gscQueryPages = [], landing = [], property = null }) {
    const props = [].concat(property || []);
    const covers = (host) => props.some((p) => propertyCoversHost(p, host));
    // Search Console per page
    const pages = new Map();
    const pageOf = (key, url) => {
        if (!pages.has(key)) {
            pages.set(key, {
                key, url, host: key.split("|")[0], path: key.slice(key.indexOf("|") + 1),
                gsc: null, queries: [],
                googleEntries: 0, searchEntries: 0,
                sessions: 0, googleSessions: 0, convertedSessions: 0, conversions: 0, googleConversions: 0, revenueCents: 0, googleRevenueCents: 0,
            });
        }
        return pages.get(key);
    };
    for (const r of gscPages) {
        const key = gscPageKey(r.page);
        if (!key) continue;
        const p = pageOf(key, r.page);
        const g = p.gsc || { clicks: 0, impressions: 0, posWeight: 0 };
        g.clicks += num(r.clicks);
        g.impressions += num(r.impressions);
        g.posWeight += num(r.position) * num(r.impressions);
        p.gsc = g;
    }
    for (const r of gscQueryPages) {
        const key = gscPageKey(r.page);
        if (!key || !r.query) continue;
        pageOf(key, r.page).queries.push({
            query: String(r.query), clicks: num(r.clicks), impressions: num(r.impressions), position: num(r.position),
        });
    }
    for (const r of landing) {
        const p = pageOf(pageKey(r.host, r.path), null);
        p.googleEntries += num(r.googleEntries);
        p.searchEntries += num(r.searchEntries);
        p.sessions += num(r.sessions);
        p.googleSessions += num(r.googleSessions);
        p.convertedSessions += num(r.convertedSessions);
        p.conversions += num(r.conversions);
        p.googleConversions += num(r.googleConversions);
        p.revenueCents += num(r.revenueCents);
        p.googleRevenueCents += num(r.googleRevenueCents);
    }

    // Keywords: Search Console totals, plus the page's Google-organic sessions,
    // conversions and revenue split by the query's share of the page's clicks.
    // Google drops rare queries for privacy, so a page's query clicks add up to
    // less than its page clicks: that rest goes to "hidden".
    const keywords = new Map();
    const hidden = { sessions: 0, conversions: 0, revenueCents: 0 };
    const unmatched = { sessions: 0, conversions: 0, revenueCents: 0 };
    const otherDomains = { sessions: 0, conversions: 0, revenueCents: 0, entries: 0, hosts: new Set() };
    const kw = (q) => {
        if (!keywords.has(q)) {
            keywords.set(q, { query: q, clicks: 0, impressions: 0, posWeight: 0, sessions: 0, conversions: 0, revenueCents: 0, pages: [] });
        }
        return keywords.get(q);
    };
    for (const p of pages.values()) {
        const pageClicks = p.gsc?.clicks || 0;
        const queryClicks = p.queries.reduce((s, q) => s + q.clicks, 0);
        // The page total can trail the query rows (different sampling); never split more than 100%.
        const base = Math.max(pageClicks, queryClicks);
        const revenue = p.googleRevenueCents;
        for (const q of p.queries) {
            const k = kw(q.query);
            k.clicks += q.clicks;
            k.impressions += q.impressions;
            k.posWeight += q.position * q.impressions;
            const share = base > 0 ? q.clicks / base : 0;
            k.sessions += p.googleSessions * share;
            k.conversions += p.googleConversions * share;
            k.revenueCents += revenue * share;
            if (q.clicks > 0) k.pages.push({ path: p.path, host: p.host, clicks: q.clicks });
        }
        if (base > 0) {
            const rest = Math.max(0, base - queryClicks) / base;
            hidden.sessions += p.googleSessions * rest;
            hidden.conversions += p.googleConversions * rest;
            hidden.revenueCents += revenue * rest;
        } else if (!covers(p.host)) {
            // Another domain of the site (a language domain, a booking portal):
            // its keywords live in a different Search Console property.
            otherDomains.sessions += p.googleSessions;
            otherDomains.conversions += p.googleConversions;
            otherDomains.revenueCents += revenue;
            otherDomains.entries += p.googleEntries;
            if (p.googleEntries > 0 || p.googleSessions > 0) otherDomains.hosts.add(p.host);
        } else {
            // Google visits to a page Search Console reports no clicks for: Maps /
            // Business Profile and Discover visits, or a URL Google lists differently
            unmatched.sessions += p.googleSessions;
            unmatched.conversions += p.googleConversions;
            unmatched.revenueCents += revenue;
        }
    }

    const round1 = (v) => Math.round(v * 10) / 10;
    const keywordRows = [...keywords.values()].map((k) => ({
        query: k.query,
        clicks: k.clicks,
        impressions: k.impressions,
        ctr: k.impressions > 0 ? k.clicks / k.impressions : null,
        position: k.impressions > 0 ? k.posWeight / k.impressions : null,
        estSessions: round1(k.sessions),
        estConversions: round1(k.conversions),
        estRevenueCents: Math.round(k.revenueCents),
        estRate: k.sessions >= 1 ? (k.conversions / k.sessions) * 100 : null,
        pages: k.pages.sort((a, b) => b.clicks - a.clicks).slice(0, 5),
    })).sort((a, b) => b.estConversions - a.estConversions || b.clicks - a.clicks);

    const pageRows = [...pages.values()]
        .filter((p) => p.gsc || p.searchEntries > 0 || p.sessions > 0)
        .map((p) => ({
            host: p.host,
            path: p.path,
            url: p.url,
            inProperty: covers(p.host),
            clicks: p.gsc ? p.gsc.clicks : null,
            impressions: p.gsc ? p.gsc.impressions : null,
            ctr: p.gsc && p.gsc.impressions > 0 ? p.gsc.clicks / p.gsc.impressions : null,
            position: p.gsc && p.gsc.impressions > 0 ? p.gsc.posWeight / p.gsc.impressions : null,
            googleEntries: p.googleEntries,
            searchEntries: p.searchEntries,
            sessions: p.sessions,
            convertedSessions: p.convertedSessions,
            conversions: p.conversions,
            rate: p.sessions > 0 ? (p.convertedSessions / p.sessions) * 100 : null,
            revenueCents: p.revenueCents,
            topQueries: p.queries.slice().sort((a, b) => b.clicks - a.clicks).slice(0, 3).map((q) => q.query),
        }))
        .sort((a, b) => (b.clicks || 0) - (a.clicks || 0) || b.searchEntries - a.searchEntries);

    let gscClicks = 0, gscImpressions = 0, queryClicks = 0;
    for (const p of pages.values()) {
        gscClicks += p.gsc?.clicks || 0;
        gscImpressions += p.gsc?.impressions || 0;
        queryClicks += p.queries.reduce((s, q) => s + q.clicks, 0);
    }
    const sum = (f) => [...pages.values()].reduce((s, p) => s + f(p), 0);
    const sessions = sum((p) => p.sessions);
    const convertedSessions = sum((p) => p.convertedSessions);

    // Keywords that already convert but rank below the top 3: moving them up
    // is the cheapest growth Search Console + analytics together can point at.
    const opportunities = keywordRows
        .filter((k) => k.estConversions >= 0.5 && k.position != null && k.position >= 4 && k.position <= 20)
        .sort((a, b) => b.impressions - a.impressions)
        .slice(0, 8);

    return {
        totals: {
            gscClicks,
            gscImpressions,
            // Share of Google clicks Search Console reports a query for
            keywordCoverage: gscClicks > 0 ? Math.min(1, queryClicks / gscClicks) : null,
            googleEntries: sum((p) => p.googleEntries),
            otherSearchEntries: sum((p) => p.searchEntries - p.googleEntries),
            sessions,
            googleSessions: sum((p) => p.googleSessions),
            convertedSessions,
            conversions: sum((p) => p.conversions),
            googleConversions: sum((p) => p.googleConversions),
            revenueCents: sum((p) => p.revenueCents),
            rate: sessions > 0 ? (convertedSessions / sessions) * 100 : null,
            hidden: { sessions: round1(hidden.sessions), conversions: round1(hidden.conversions), revenueCents: Math.round(hidden.revenueCents) },
            unmatched: { sessions: round1(unmatched.sessions), conversions: round1(unmatched.conversions), revenueCents: Math.round(unmatched.revenueCents) },
            otherDomains: {
                hosts: [...otherDomains.hosts].sort(),
                googleEntries: otherDomains.entries,
                sessions: otherDomains.sessions,
                conversions: otherDomains.conversions,
                revenueCents: Math.round(otherDomains.revenueCents),
            },
        },
        keywords: keywordRows.slice(0, 500),
        pages: pageRows.slice(0, 300),
        opportunities,
    };
}

/** Search Console Search Analytics rows, paged up to `maxRows`. */
export async function fetchGscRows(accessToken, siteUrl, fromDate, toDate, dimensions, maxRows, fetchImpl = globalThis.fetch) {
    const out = [];
    const pageSize = Math.min(25000, maxRows);
    for (let startRow = 0; startRow < maxRows; startRow += pageSize) {
        const resp = await fetchImpl(
            `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`,
            {
                method: "POST",
                headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
                body: JSON.stringify({ startDate: fromDate, endDate: toDate, dimensions, rowLimit: pageSize, startRow, dataState: "all" }),
            }
        );
        if (!resp.ok) {
            if (startRow === 0) throw new Error(`Search Console ${resp.status}`);
            break;
        }
        const data = await resp.json().catch(() => null);
        const rows = data?.rows || [];
        for (const row of rows) {
            const keys = row.keys || [];
            const r = { clicks: num(row.clicks), impressions: num(row.impressions), position: num(row.position) };
            dimensions.forEach((d, i) => { r[d] = keys[i] || ""; });
            out.push(r);
        }
        if (rows.length < pageSize) break;
    }
    return out;
}
