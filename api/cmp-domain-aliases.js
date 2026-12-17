import punycode from "punycode";
import { getPool } from "./_db.js";
import { requireMember } from "./_member-auth.js";

/**
 * /api/cmp-domain-aliases — one website under several addresses
 * (cykelfaergen.info, cykelfærgen.dk, fahrradfaehre.info, bicycleferry.com):
 * the alternative addresses ("aliases") point to one main domain, where the
 * banner stores consent. The CMP shows the site once — the domain picker, the
 * Domains and Verify pages fold aliases into their main domain, and an alias
 * in a link opens the main domain. The PHP domain list is left as it is.
 *
 *   GET                       → { aliases: [{ alias, main }], suggestions: [{ main, aliases }] }
 *   PUT  { main, aliases[] }  → the main domain's aliases become exactly these
 *   DELETE ?alias=            → the address stands on its own again
 *
 * Domains are stored in ASCII (punycode), lower case, without "www.".
 * Suggestions come from Analytics: approved cross-site domains of a site are
 * usually the same website under another address. Signed in (requireMember).
 */
const ALLOWED_ORIGINS = [
    "https://www.intastellarconsents.com",
    "https://www.consentsmanagement.com",
    "https://consentsplatform.com",
    "http://localhost:8080",
    "http://localhost:3000",
];
const HOST_RE = /^(?=.{3,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

/** "www.Cykelfærgen.dk/" → "xn--cykelfrgen-i6a.dk", or null when it isn't a host name. */
export function normaliseDomain(raw) {
    let d = String(raw || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/[/?#].*$/, "").replace(/^www\./, "").replace(/\.$/, "");
    try { d = punycode.toASCII(d); } catch { return null; }
    return HOST_RE.test(d) ? d : null;
}

/**
 * Validates a PUT against the organisation's existing aliases: no address
 * is both a main domain and an alias (no chains), the main isn't its own
 * alias, and an alias of another main moves to this one.
 * → { error } | { main, aliases }
 */
export function planAliases(body, existing) {
    const main = normaliseDomain(body?.main);
    if (!main) return { error: "main must be a domain name" };
    const aliases = [...new Set((Array.isArray(body?.aliases) ? body.aliases : []).map(normaliseDomain))];
    if (aliases.some((a) => !a)) return { error: "every alias must be a domain name" };
    if (aliases.includes(main)) return { error: "a domain can't be an alias of itself" };
    if (aliases.length > 50) return { error: "at most 50 aliases per domain" };
    if (existing.some((r) => r.alias === main)) return { error: `${main} is itself an alias of ${existing.find((r) => r.alias === main).main}` };
    const mains = new Set(existing.map((r) => r.main).filter((m) => m !== main));
    const clash = aliases.find((a) => mains.has(a));
    if (clash) return { error: `${clash} is the main domain of other aliases — remove those first` };
    return { main, aliases };
}

async function ensureTable(db) {
    await db.query(`
        CREATE TABLE IF NOT EXISTS cmp_domain_aliases (
            organisation_id INTEGER      NOT NULL,
            alias           VARCHAR(253) NOT NULL,
            main_domain     VARCHAR(253) NOT NULL,
            created_by      VARCHAR(255),
            created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
            PRIMARY KEY (organisation_id, alias)
        );
        CREATE INDEX IF NOT EXISTS idx_cda_main ON cmp_domain_aliases (organisation_id, main_domain);
    `);
}

async function listAliases(db, orgId) {
    const { rows } = await db.query(
        `SELECT alias, main_domain AS main FROM cmp_domain_aliases WHERE organisation_id = $1 ORDER BY main_domain, alias`, [orgId],
    );
    return rows;
}

/** Analytics sites and their approved cross-site domains, as alias suggestions. */
async function suggestions(db, orgId, existing) {
    const { rows } = await db.query(
        `SELECT s.domain AS main, f.domain AS alias
           FROM analytics_sites s
           JOIN analytics_foreign_domains f ON f.site_id = s.id AND f.approved = true
          WHERE s.organisation_id = $1 AND s.active = true`, [orgId],
    ).catch(() => ({ rows: [] }));
    const known = new Set(existing.flatMap((r) => [r.alias, r.main]));
    const byMain = new Map();
    for (const r of rows) {
        const main = normaliseDomain(r.main), alias = normaliseDomain(r.alias);
        // An approved subdomain (booking.example.com) is part of the site, not another address of it
        if (!main || !alias || alias === main || alias.endsWith(`.${main}`) || known.has(alias)) continue;
        if (!byMain.has(main)) byMain.set(main, new Set());
        byMain.get(main).add(alias);
    }
    return [...byMain].map(([main, set]) => ({ main, aliases: [...set].sort() }));
}

export async function aliasesHandler(db, member, method, query, body) {
    await ensureTable(db);
    const orgId = member.organisationId;
    if (method === "GET") {
        const aliases = await listAliases(db, orgId);
        return { status: 200, body: { aliases, suggestions: await suggestions(db, orgId, aliases) } };
    }
    if (method === "PUT") {
        const existing = await listAliases(db, orgId);
        const plan = planAliases(body, existing);
        if (plan.error) return { status: 400, body: { error: plan.error } };
        const client = await db.connect();
        try {
            await client.query("BEGIN");
            await client.query(`DELETE FROM cmp_domain_aliases WHERE organisation_id = $1 AND (main_domain = $2 OR alias = ANY($3))`,
                [orgId, plan.main, plan.aliases]);
            for (const alias of plan.aliases) {
                await client.query(
                    `INSERT INTO cmp_domain_aliases (organisation_id, alias, main_domain, created_by) VALUES ($1, $2, $3, $4)`,
                    [orgId, alias, plan.main, member.email || null],
                );
            }
            await client.query("COMMIT");
        } catch (err) {
            await client.query("ROLLBACK").catch(() => {});
            throw err;
        } finally {
            client.release();
        }
        return { status: 200, body: { aliases: await listAliases(db, orgId) } };
    }
    if (method === "DELETE") {
        const alias = normaliseDomain(query.alias);
        if (!alias) return { status: 400, body: { error: "alias must be a domain name" } };
        await db.query(`DELETE FROM cmp_domain_aliases WHERE organisation_id = $1 AND alias = $2`, [orgId, alias]);
        return { status: 200, body: { aliases: await listAliases(db, orgId) } };
    }
    return { status: 405, body: { error: "Method not allowed" } };
}

export default async function handler(req, res) {
    const origin = req.headers.origin || "";
    if (ALLOWED_ORIGINS.includes(origin)) {
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Vary", "Origin");
    }
    res.setHeader("Access-Control-Allow-Methods", "GET, PUT, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Organisation, X-User-Email, Content-Type");
    res.setHeader("Cache-Control", "no-store");
    if (req.method === "OPTIONS") return res.status(204).end();
    const member = await requireMember(req);
    if (member.error) return res.status(member.status).json({ error: member.error });
    try {
        let body = req.body;
        if (typeof body === "string") { try { body = JSON.parse(body || "{}"); } catch { body = {}; } }
        const out = await aliasesHandler(getPool(), member, req.method, req.query || {}, body || {});
        return res.status(out.status).json(out.body);
    } catch (err) {
        console.error("[cmp-domain-aliases]", err.message);
        return res.status(500).json({ error: "Request failed" });
    }
}
