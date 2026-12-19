/**
 * Several Search Console properties on one site's connection: a site served on
 * more than one domain (cykelfaergen.info, fahrradfaehre.info, bicycleferry.com…)
 * has one property per domain. The connection keeps its main property in
 * account_id and the others in extra_account_ids; all of them are read with
 * the connection's one Google grant, so extras must be properties that grant
 * can see.
 *
 * Properties never overlap (checked on save): a URL-prefix property inside a
 * domain property would count the same clicks twice when totals are added up.
 */

let columnReady = false;
export async function ensureExtraPropertiesColumn(db) {
    if (columnReady) return;
    await db.query("ALTER TABLE ad_platform_connections ADD COLUMN IF NOT EXISTS extra_account_ids TEXT[]");
    columnReady = true;
}

/** The connection's properties, main one first. */
export function gscProperties(conn) {
    const out = [];
    for (const p of [conn?.account_id, ...(conn?.extra_account_ids || [])]) {
        if (p && !out.includes(p)) out.push(p);
    }
    return out;
}

/** "sc-domain:example.com" → { kind: "domain", host: "example.com" }; "https://www.example.com/shop/" → { kind: "prefix", host, path }. */
export function parseProperty(property) {
    const p = String(property || "");
    if (p.startsWith("sc-domain:")) return { kind: "domain", host: p.slice(10).toLowerCase().replace(/\.$/, ""), path: "/" };
    try {
        const u = new URL(p);
        return { kind: "prefix", host: u.hostname.toLowerCase(), path: u.pathname || "/" };
    } catch {
        return null;
    }
}

/** Does `property` cover this URL (or bare host)? */
export function propertyCoversUrl(property, url) {
    const prop = parseProperty(property);
    if (!prop) return false;
    let host, path = "/";
    try {
        const u = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`);
        host = u.hostname.toLowerCase(); path = u.pathname || "/";
    } catch { return false; }
    if (prop.kind === "domain") return host === prop.host || host.endsWith(`.${prop.host}`);
    return host === prop.host && path.startsWith(prop.path);
}

/** True when two properties can report the same page. */
export function propertiesOverlap(a, b) {
    const pa = parseProperty(a), pb = parseProperty(b);
    if (!pa || !pb) return false;
    if (a === b) return true;
    const sample = (p) => (p.kind === "domain" ? `https://${p.host}/` : `https://${p.host}${p.path}`);
    if (pa.kind === "domain" && pb.kind === "domain") {
        return pa.host === pb.host || pa.host.endsWith(`.${pb.host}`) || pb.host.endsWith(`.${pa.host}`);
    }
    return propertyCoversUrl(a, sample(pb)) || propertyCoversUrl(b, sample(pa));
}

/** The property (of `properties`) that covers a URL, or null. */
export function propertyForUrl(properties, url) {
    return (properties || []).find((p) => propertyCoversUrl(p, url)) || null;
}

/** Display name: "sc-domain:xn--cykelfrgen-i6a.dk" → "xn--cykelfrgen-i6a.dk" (callers decode punycode). */
export const propertyLabel = (p) => String(p || "").replace(/^sc-domain:/, "").replace(/^https?:\/\//, "").replace(/\/$/, "");

/**
 * Checks a requested set of extra properties against what the grant can see
 * (`available`: siteUrl strings) and against the main property and each other.
 * → { ok: string[] } or { error }
 */
export function validateExtras(main, requested, available) {
    const seen = new Set(available || []);
    const ok = [];
    for (const raw of requested || []) {
        const p = String(raw || "").trim();
        if (!p || p === main || ok.includes(p)) continue;
        if (!seen.has(p)) return { error: `${propertyLabel(p)} isn't a Search Console property this Google connection can read.` };
        const clash = [main, ...ok].find((q) => q && propertiesOverlap(p, q));
        if (clash) return { error: `${propertyLabel(p)} overlaps ${propertyLabel(clash)}: Google would count the same clicks twice.` };
        ok.push(p);
    }
    if (ok.length > 20) return { error: "At most 20 extra properties." };
    return { ok };
}

/** Properties the token can read: [{ siteUrl, permissionLevel }], unverified ones left out. */
export async function listGscSites(accessToken, fetchImpl = globalThis.fetch) {
    const resp = await fetchImpl("https://www.googleapis.com/webmasters/v3/sites", { headers: { Authorization: `Bearer ${accessToken}` } });
    if (!resp.ok) throw new Error(`Search Console API error (${resp.status})`);
    const data = await resp.json();
    return (data.siteEntry || []).filter((s) => s.permissionLevel && s.permissionLevel !== "siteUnverifiedUser");
}

/**
 * Rows of one dimension from several properties, summed per key:
 * clicks and impressions add up, position is weighted by impressions.
 * rows: [{ keys, clicks, impressions, position }]
 */
export function sumByKeys(rowSets) {
    const map = new Map();
    for (const rows of rowSets) {
        for (const r of rows || []) {
            const k = JSON.stringify(r.keys || [r.key]);
            const cur = map.get(k) || { ...r, clicks: 0, impressions: 0, posWeight: 0 };
            cur.clicks += Number(r.clicks || 0);
            cur.impressions += Number(r.impressions || 0);
            cur.posWeight += Number(r.position || 0) * Number(r.impressions || 0);
            map.set(k, cur);
        }
    }
    return [...map.values()].map(({ posWeight, ...r }) => ({
        ...r,
        ctr: r.impressions > 0 ? r.clicks / r.impressions : 0,
        position: r.impressions > 0 ? posWeight / r.impressions : 0,
    }));
}

/** fetchSearchConsoleDaily maps from several properties → one { date: { clicks, impressions, avgPosition, … } }. */
export function sumDaily(maps) {
    const out = {};
    for (const m of maps) {
        for (const [date, v] of Object.entries(m || {})) {
            const cur = out[date] || { clicks: 0, impressions: 0, spend: 0, currency: null, posWeight: 0, posImpr: 0 };
            cur.clicks += Number(v.clicks || 0);
            cur.impressions += Number(v.impressions || 0);
            if (v.avgPosition != null) { cur.posWeight += v.avgPosition * Number(v.impressions || 0); cur.posImpr += Number(v.impressions || 0); }
            out[date] = cur;
        }
    }
    for (const v of Object.values(out)) {
        v.avgPosition = v.posImpr > 0 ? v.posWeight / v.posImpr : null;
        delete v.posWeight; delete v.posImpr;
    }
    return out;
}
