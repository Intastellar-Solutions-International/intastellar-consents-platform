import { getPool } from "./_db.js";
import { requireMember } from "./_member-auth.js";
import { ensureShieldTables, newSiteKey, newSecretKey, sha256Hex } from "./_shield.js";

/**
 * /api/shield-sites — an organisation's Shield (spam protection) sites.
 *
 * GET  → { sites: [{ id, label, domains, siteKey, secretPrefix, createdAt, last30: { passed, blocked, reasons } }] }
 * POST { action: "create", label, domains }     → { site, secretKey }   (secret shown once)
 * POST { action: "update", id, label, domains } → { site }
 * POST { action: "rotate", id }                 → { site, secretKey }
 * POST { action: "revoke", id }                 → { ok }
 *
 * Domains needn't be CMP domains: Shield is its own product, and a key only
 * works on the hostnames it lists, so listing someone else's domain gains
 * nothing.
 *
 * Headers: Authorization (Bearer), Organisation, X-User-Email
 */
const ALLOWED_ORIGINS = [
    "https://www.intastellarconsents.com",
    "https://www.consentsmanagement.com",
    "https://consentsplatform.com",
    "http://localhost:8080",
    "http://localhost:3000",
];

function setCors(req, res) {
    const origin = req.headers.origin || "";
    if (ALLOWED_ORIGINS.includes(origin)) res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Organisation, Content-Type, X-User-Email");
    res.setHeader("Access-Control-Max-Age", "86400");
}

const MAX_DOMAINS = 10;
const HOSTNAME = /^(localhost|(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63})$/;

/** "https://www.Example.com/contact, example.dk" → ["www.example.com", "example.dk"], or { error }. */
export function parseDomains(input) {
    const list = (Array.isArray(input) ? input : String(input || "").split(/[\s,]+/))
        .map((d) => String(d).trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/[/:?#].*$/, "").replace(/\.$/, ""))
        .filter(Boolean);
    const unique = [...new Set(list)];
    if (!unique.length) return { error: "Add at least one domain." };
    if (unique.length > MAX_DOMAINS) return { error: `At most ${MAX_DOMAINS} domains per site.` };
    const bad = unique.find((d) => !HOSTNAME.test(d));
    if (bad) return { error: `"${bad}" isn't a valid domain.` };
    return { domains: unique };
}

const cleanLabel = (label) => String(label || "").trim().slice(0, 80) || null;
const validId = (id) => /^\d{1,18}$/.test(String(id ?? ""));

const toSite = (r) => ({
    id: String(r.id),
    label: r.label,
    domains: r.domains,
    siteKey: r.site_key,
    secretPrefix: r.secret_prefix,
    createdAt: r.created_at,
    last30: { passed: r.passed || 0, blocked: r.blocked || 0, reasons: r.reasons || {} },
});

async function listSites(db, organisationId) {
    const { rows } = await db.query(
        `SELECT s.*,
                (SELECT COUNT(*)::int FROM shield_events e WHERE e.site_id = s.id AND e.kind = 'verify' AND e.success
                    AND e.created_at > NOW() - INTERVAL '30 days') AS passed,
                (SELECT COUNT(*)::int FROM shield_events e WHERE e.site_id = s.id AND e.kind = 'verify' AND NOT e.success
                    AND e.created_at > NOW() - INTERVAL '30 days') AS blocked,
                (SELECT jsonb_object_agg(reason, n) FROM (
                    SELECT unnest(e.reasons) AS reason, COUNT(*)::int AS n FROM shield_events e
                     WHERE e.site_id = s.id AND e.kind = 'verify' AND NOT e.success
                       AND e.created_at > NOW() - INTERVAL '30 days'
                     GROUP BY 1) r) AS reasons
           FROM shield_sites s
          WHERE s.organisation_id = $1 AND s.revoked_at IS NULL
          ORDER BY s.created_at DESC`,
        [organisationId]
    );
    return rows.map(toSite);
}

export default async function handler(req, res) {
    setCors(req, res);
    if (req.method === "OPTIONS") return res.status(204).end();

    const member = await requireMember(req);
    if (member.error) return res.status(member.status).json({ error: member.error });
    const { organisationId } = member;

    const db = getPool();
    await ensureShieldTables(db);

    if (req.method === "GET") return res.status(200).json({ sites: await listSites(db, organisationId) });
    if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

    const body = req.body && typeof req.body === "object" ? req.body : {};

    if (body.action === "create") {
        const parsed = parseDomains(body.domains);
        if (parsed.error) return res.status(400).json({ error: parsed.error });
        const secretKey = newSecretKey();
        const { rows } = await db.query(
            `INSERT INTO shield_sites (organisation_id, label, domains, site_key, secret_hash, secret_prefix)
             VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
            [organisationId, cleanLabel(body.label), parsed.domains, newSiteKey(), sha256Hex(secretKey), secretKey.slice(0, 12)]
        );
        return res.status(200).json({ site: toSite(rows[0]), secretKey });
    }

    if (!validId(body.id)) return res.status(400).json({ error: "Missing site id" });
    const own = `id = $1 AND organisation_id = $2 AND revoked_at IS NULL`;

    if (body.action === "update") {
        const parsed = parseDomains(body.domains);
        if (parsed.error) return res.status(400).json({ error: parsed.error });
        const { rows } = await db.query(
            `UPDATE shield_sites SET label = $3, domains = $4 WHERE ${own} RETURNING *`,
            [body.id, organisationId, cleanLabel(body.label), parsed.domains]
        );
        return rows[0] ? res.status(200).json({ site: toSite(rows[0]) }) : res.status(404).json({ error: "Site not found" });
    }

    if (body.action === "rotate") {
        const secretKey = newSecretKey();
        const { rows } = await db.query(
            `UPDATE shield_sites SET secret_hash = $3, secret_prefix = $4 WHERE ${own} RETURNING *`,
            [body.id, organisationId, sha256Hex(secretKey), secretKey.slice(0, 12)]
        );
        return rows[0] ? res.status(200).json({ site: toSite(rows[0]), secretKey }) : res.status(404).json({ error: "Site not found" });
    }

    if (body.action === "revoke") {
        const { rowCount } = await db.query(`UPDATE shield_sites SET revoked_at = NOW() WHERE ${own}`, [body.id, organisationId]);
        return rowCount ? res.status(200).json({ ok: true }) : res.status(404).json({ error: "Site not found" });
    }

    return res.status(400).json({ error: "Unknown action" });
}
