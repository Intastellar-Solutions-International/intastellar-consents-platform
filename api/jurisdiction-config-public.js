import { getPool } from "./_db.js";
import { jurisdictionForBanner } from "./_jurisdiction.js";
/**
 * GET /api/jurisdiction-config-public?org=123
 *
 * Public, no-auth endpoint for the consent banner script.
 * Returns the jurisdiction mode and per-framework settings for an organisation.
 *
 * Response shape:
 *   {
 *     mode: "auto" | "managed",
 *     frameworks: {          (managed only; all 13 regulations, see _jurisdiction.js)
 *       GDPR:  { enabled: true,  bannerType: "opt-in" },
 *       CCPA:  { enabled: false, bannerType: "auto"   },
 *       …
 *     }
 *   }
 *
 * mode = "auto":
 *   No saved config for this org, or managed mode is off.
 *   The banner should auto-detect the visitor's country and apply all
 *   matching regulations. This is the default for sites without a CMP account.
 *
 * mode = "managed":
 *   The org has explicitly configured which regulations apply.
 *   The banner should only show for enabled frameworks and use the
 *   specified bannerType per framework.
 *
 * Response is cached for 5 minutes (CDN-friendly).
 */
const AUTO_RESPONSE = { mode: "auto" };

const ALLOWED_ORIGINS = ["*"]; // public endpoint — allow all origins

function setCors(res) {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    res.setHeader("Cache-Control", "public, s-maxage=300, stale-while-revalidate=60");
}

export default async function handler(req, res) {
    setCors(res);
    if (req.method === "OPTIONS") return res.status(204).end();

    if (req.method !== "GET") {
        res.setHeader("Allow", "GET, OPTIONS");
        return res.status(405).json({ error: "Method not allowed" });
    }

    const orgId = parseInt(req.query.org || "0", 10);

    // No org provided — small site without a CMP account, use auto mode
    if (!orgId) return res.json(AUTO_RESPONSE);

    try {
        const { rows } = await getPool().query(
            `SELECT managed, config FROM jurisdiction_config WHERE organisation_id = $1`,
            [orgId]
        );
        return res.json(jurisdictionForBanner(rows[0]));
    } catch (err) {
        console.error("[jurisdiction-config-public] Error:", err.message);
        // Fail open — return auto mode so the banner still works if DB is down
        return res.json(AUTO_RESPONSE);
    }
}
