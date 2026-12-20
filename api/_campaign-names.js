/**
 * Campaign names for campaign IDs. Ads often tag the campaign by ID
 * (Google {campaignid}, Meta {{campaign.id}}), so a visit says
 * "120252562368290338" instead of "Winter sale". Names are cached in
 * ad_campaign_names; an unknown ID makes one call to the ad platform for
 * its campaigns of the last 30 days, at most once an hour per platform and
 * domain, so a page that polls (Live View) stays fast.
 */
import {
    tryRefreshToken, fetchGoogleAdsCampaigns, fetchMetaAdsCampaigns, fetchMicrosoftAdsCampaigns,
} from "./_ad-platform-fetch.js";

const FETCHERS = { google_ads: fetchGoogleAdsCampaigns, meta_ads: fetchMetaAdsCampaigns, microsoft_ads: fetchMicrosoftAdsCampaigns };
const LOOKUP = "*"; // row that records when the platform was last asked
const LOOKUP_EVERY_MS = 60 * 60 * 1000;
const TIMEOUT_MS = 5000;

/** Looks like a platform campaign ID rather than a name. */
export const isCampaignId = (v) => /^\d{5,24}$/.test(String(v ?? "").trim());

let ready = null;
function ensureTable(db) {
    ready ||= db.query(`
        CREATE TABLE IF NOT EXISTS ad_campaign_names (
            organisation_id INTEGER      NOT NULL,
            domain          VARCHAR(255) NOT NULL,
            platform        VARCHAR(32)  NOT NULL,
            campaign_id     VARCHAR(64)  NOT NULL,
            name            TEXT,
            updated_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
            PRIMARY KEY (organisation_id, domain, platform, campaign_id)
        )`).catch((err) => { ready = null; throw err; });
    return ready;
}

/** Store the names of campaigns a platform returned ([{ id, name }]). */
export async function saveCampaignNames(db, orgId, domain, platform, campaigns, { lookedUp = false } = {}) {
    const rows = (campaigns || []).filter((c) => c?.id != null && c.name).map((c) => [String(c.id).slice(0, 64), String(c.name).slice(0, 500)]);
    if (lookedUp) rows.push([LOOKUP, null]);
    if (!rows.length) return;
    await ensureTable(db);
    const dom = String(domain).toLowerCase();
    await db.query(
        `INSERT INTO ad_campaign_names (organisation_id, domain, platform, campaign_id, name)
         SELECT $1, $2, $3, x.id, x.name FROM UNNEST($4::text[], $5::text[]) AS x(id, name)
         ON CONFLICT (organisation_id, domain, platform, campaign_id)
         DO UPDATE SET name = COALESCE(EXCLUDED.name, ad_campaign_names.name), updated_at = NOW()`,
        [orgId, dom, platform, rows.map((r) => r[0]), rows.map((r) => r[1])],
    );
}

const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error("timeout")), ms))]);

/**
 * Names for campaign IDs. items: [{ platform, campaign }] (campaign as
 * tagged). → Map "platform|id" → name, for the IDs it could name. Never
 * throws: without a name the ID stays as it is.
 */
export async function campaignNames(db, orgId, domain, items, { fetchers = FETCHERS, now = Date.now() } = {}) {
    const names = new Map();
    const wanted = new Map(); // platform → Set(ids)
    for (const it of items || []) {
        if (!it?.platform || !isCampaignId(it.campaign)) continue;
        if (!wanted.has(it.platform)) wanted.set(it.platform, new Set());
        wanted.get(it.platform).add(String(it.campaign).trim());
    }
    if (!wanted.size || !orgId || !domain) return names;
    const dom = String(domain).toLowerCase();
    try {
        await ensureTable(db);
        const plats = [...wanted.keys()];
        const { rows } = await db.query(
            `SELECT platform, campaign_id, name, updated_at FROM ad_campaign_names
              WHERE organisation_id = $1 AND domain = $2 AND platform = ANY($3)
                AND (campaign_id = ANY($4) OR campaign_id = $5)`,
            [orgId, dom, plats, plats.flatMap((p) => [...wanted.get(p)]), LOOKUP],
        );
        const askedAt = {};
        for (const r of rows) {
            if (r.campaign_id === LOOKUP) askedAt[r.platform] = new Date(r.updated_at).getTime();
            else if (r.name) names.set(`${r.platform}|${r.campaign_id}`, r.name);
        }
        // Ask the platform for the ones still unnamed, unless it was asked lately
        const ask = plats.filter((p) => fetchers[p]
            && [...wanted.get(p)].some((id) => !names.has(`${p}|${id}`))
            && !(askedAt[p] && now - askedAt[p] < LOOKUP_EVERY_MS));
        if (!ask.length) return names;
        const { rows: conns } = await db.query(
            `SELECT * FROM ad_platform_connections
              WHERE organisation_id = $1 AND LOWER(domain) = $2 AND platform = ANY($3)
                AND account_id IS NOT NULL AND access_token IS NOT NULL`,
            [orgId, dom, ask],
        );
        await Promise.all(conns.map(async (conn) => {
            try {
                const fresh = await tryRefreshToken(db, conn).catch(() => conn);
                const campaigns = await withTimeout(fetchers[conn.platform](fresh, daysAgo(30), daysAgo(0)), TIMEOUT_MS);
                for (const c of campaigns || []) if (c?.id != null && c.name) names.set(`${conn.platform}|${String(c.id)}`, c.name);
                await saveCampaignNames(db, orgId, dom, conn.platform, campaigns, { lookedUp: true });
            } catch (err) {
                console.error(`[campaign-names] ${conn.platform}:`, err.message);
                // Remember the attempt so a failing platform isn't asked on every poll
                await saveCampaignNames(db, orgId, dom, conn.platform, [], { lookedUp: true }).catch(() => {});
            }
        }));
    } catch (err) {
        console.error("[campaign-names]", err.message);
    }
    return names;
}
