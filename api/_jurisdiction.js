/**
 * Jurisdiction Configuration (Settings → Jurisdiction) as the banner reads it.
 *
 *   { mode: "auto" }  no saved config, or managed mode off: the banner decides from the
 *                     visitor's location as it always has.
 *   { mode: "managed", frameworks: { GDPR: { enabled, bannerType }, … } }
 *                     only enabled regulations get a banner; bannerType "auto" means the
 *                     regulation's usual type (BANNER_TYPE_BY_FRAMEWORK in jurisdictionEngine.js).
 *
 * Served to the banner with the legal basis (api/legal-basis.js ?organisation=, then
 * banner-legal-basis.php), and on its own by api/jurisdiction-config-public.js.
 */
export const JURISDICTION_FRAMEWORKS = ["GDPR", "LGPD", "CCPA", "CDPA", "CPA", "UCPA", "CTDPA", "POPIA", "PDPA", "APA", "PDPL", "PIPEDA", "LAW25"];
export const BANNER_TYPES = ["auto", "opt-in", "opt-out", "notice-only"];

/** A jurisdiction_config row ({ managed, config }) as the banner gets it. */
export function jurisdictionForBanner(row) {
    if (!row || row.managed !== true) return { mode: "auto" };
    const saved = row.config && typeof row.config === "object" ? row.config : {};
    return {
        mode: "managed",
        frameworks: Object.fromEntries(JURISDICTION_FRAMEWORKS.map((fw) => [fw, {
            enabled: saved[fw]?.enabled === true,
            bannerType: BANNER_TYPES.includes(saved[fw]?.bannerType) ? saved[fw].bannerType : "auto",
        }])),
    };
}

/** A save from Settings → Jurisdiction: { managed, config } with only known regulations and types, or { error }. */
export function validateJurisdictionConfig(body) {
    if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "The jurisdiction settings are missing" };
    const config = body.config && typeof body.config === "object" && !Array.isArray(body.config) ? body.config : {};
    const unknown = Object.keys(config).filter((fw) => !JURISDICTION_FRAMEWORKS.includes(fw));
    if (unknown.length) return { error: `Unknown regulation: ${unknown[0].slice(0, 20)}` };
    const badType = Object.values(config).find((f) => f?.bannerType !== undefined && !BANNER_TYPES.includes(f.bannerType));
    if (badType) return { error: "Unknown banner type" };
    return {
        managed: body.managed === true,
        config: Object.fromEntries(Object.entries(config).map(([fw, f]) => [fw, { enabled: f?.enabled === true, bannerType: f?.bannerType || "auto" }])),
    };
}

/** The organisation's setting for the banner; auto when none is saved or it can't be read. */
export async function readJurisdictionForBanner(db, organisationId) {
    try {
        const { rows } = await db.query(`SELECT managed, config FROM jurisdiction_config WHERE organisation_id = $1`, [organisationId]);
        return jurisdictionForBanner(rows[0]);
    } catch {
        // No table yet (nobody saved), or the database is down: the banner keeps deciding itself
        return { mode: "auto" };
    }
}
