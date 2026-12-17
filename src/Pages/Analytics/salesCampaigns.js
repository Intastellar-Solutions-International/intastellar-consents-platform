// Campaign rows for the Sales page (Sales.js), kept free of React so tests can run it.

/** Same fallback ConversionCampaigns.js uses for campaigns without matched spend. */
export function inferPlatform(source) {
    const s = (source || "").trim().toLowerCase();
    if (/^(fb|facebook|ig|instagram|msg|messenger|an)$/.test(s)) return "meta_ads";
    if (/google|adwords/.test(s)) return "google_ads";
    if (/bing|microsoft/.test(s)) return "microsoft_ads";
    return null;
}
/** Campaign keys as typed in links ("Season+2026", "Season%202026") and as the platform names them. */
export const norm = (v) => {
    let s = String(v ?? "");
    try { s = decodeURIComponent(s.replace(/\+/g, " ")); } catch { s = s.replace(/\+/g, " "); }
    return s.trim().toLowerCase();
};

/**
 * Campaigns grouped by ad platform: clicks (from the platform), sessions
 * (first touch here), orders and revenue, spend, ROAS and cost per order.
 * Matched by the platform's campaign id first (a resolved gclid or a Meta id
 * in utm_campaign), then by name. "UTM missing": the platform counted clicks
 * but no visit arrived tagged with the campaign — a tagging problem, not a
 * campaign that doesn't sell.
 */
export function buildCampaignGroups(sales, sessions, ads) {
    const adRows = [];
    (ads?.platforms || []).forEach((p) => (p.campaigns || []).forEach((c) => adRows.push({
        id: c.id != null ? String(c.id) : null, name: c.name || String(c.id), platform: p.platform,
        clicks: Number(c.clicks) || 0, spend: Number(c.spend) || 0,
    })));
    const byId = new Map(), byName = new Map();
    adRows.forEach((a) => { if (a.id) byId.set(a.id, a); byName.set(norm(a.name), a); });
    const find = (key) => byId.get(String(key)) || byName.get(norm(key)) || null;

    const rows = new Map(); // ad campaign or tag → row
    const rowFor = (ad, key, extra) => {
        const id = ad ? `ad:${ad.platform}:${ad.id || ad.name}` : `tag:${norm(key)}`;
        if (!rows.has(id)) {
            rows.set(id, {
                id, name: ad ? ad.name : (extra?.name || key), platform: ad?.platform || inferPlatform(extra?.source) || "other",
                fromAds: !!ad, clicks: ad?.clicks ?? null, spend: ad?.spend ?? 0,
                sessions: 0, orders: 0, revenue: 0, resolvedViaClickId: false,
            });
        }
        return rows.get(id);
    };
    adRows.forEach((a) => rowFor(a, a.name));
    (sessions || []).forEach((s) => {
        const ad = find(s.key);
        const r = rowFor(ad, s.key, { name: s.name });
        r.sessions += s.sessions;
    });
    (sales || []).forEach((s) => {
        const ad = find(s.key);
        const r = rowFor(ad, s.key, { name: s.name, source: s.source });
        r.orders += s.orders;
        r.revenue += s.revenue;
        r.resolvedViaClickId = r.resolvedViaClickId || s.resolvedViaClickId;
    });
    const all = [...rows.values()].map((r) => ({ ...r, utmMissing: r.fromAds && r.clicks > 0 && r.sessions === 0 && r.orders === 0 }));
    const groups = new Map();
    all.forEach((r) => {
        if (!groups.has(r.platform)) groups.set(r.platform, { platform: r.platform, rows: [], clicks: 0, sessions: 0, orders: 0, revenue: 0, spend: 0, hasClicks: false });
        const g = groups.get(r.platform);
        g.rows.push(r);
        g.sessions += r.sessions; g.orders += r.orders; g.revenue += r.revenue; g.spend += r.spend;
        if (r.clicks != null) { g.clicks += r.clicks; g.hasClicks = true; }
    });
    const order = (p) => (p === "other" ? 1 : 0);
    return [...groups.values()]
        .map((g) => ({ ...g, rows: g.rows.sort((a, b) => b.revenue - a.revenue || b.spend - a.spend || b.sessions - a.sessions) }))
        .sort((a, b) => order(a.platform) - order(b.platform) || b.spend - a.spend || b.revenue - a.revenue);
}

