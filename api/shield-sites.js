import { getPool } from "./_db.js";
import { requireMember, requireAccount } from "./_member-auth.js";
import { ensureShieldTables, newSiteKey, newSecretKey, sha256Hex, encryptSecret, decryptSecret, withShieldErrors } from "./_shield.js";

/**
 * /api/shield-sites — an organisation's Shield (spam protection) sites.
 *
 * GET  → { sites: [{ id, label, domains, siteKey, secretPrefix, createdAt, last30: { passed, blocked, reasons } }] }
 * GET ?view=overview&from=YYYY-MM-DD&to=YYYY-MM-DD[&site=<id>]
 *      → { totals, daily: [{ date, passed, blocked }], reasons: [{ reason, count }], sites: [...] }
 * GET ?view=activity[&site=<id>][&outcome=passed|blocked|not-spam][&from=&to=][&offset=]
 *      → { rows: [{ id, at, siteId, success, score, reasons, hostname, notSpamAt }], total, limit, offset }
 * POST { action: "not-spam", eventId, undo? }   → { id, notSpamAt }   (blocked submissions only)
 * POST { action: "create", label, domains }     → { site, secretKey }
 * POST { action: "update", id, label, domains } → { site }
 * POST { action: "rotate", id }                 → { site, secretKey }
 * POST { action: "reveal", id }                 → { site, secretKey }   (409 for sites created before secrets were kept)
 * POST { action: "revoke", id }                 → { ok }
 *
 * Domains needn't be CMP domains: Shield is its own product, and a key only
 * works on the hostnames it lists, so listing someone else's domain gains
 * nothing.
 *
 * Headers: Authorization (Bearer), X-User-Email, and Organisation for the
 * organisation's sites. Without Organisation the request covers the signed-in
 * person's own sites (no organisation), e.g. keys created on inta.dev.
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

/**
 * Which sites a request covers: an organisation's, or one person's own
 * (organisation_id NULL, owner_email). `cond(n, alias)` is the SQL for it
 * with the value at $n.
 */
function scopeFor(member) {
    if (member.organisationId) {
        return { organisationId: member.organisationId, value: member.organisationId,
            cond: (n, a = "s") => `${a ? a + "." : ""}organisation_id = $${n}` };
    }
    const email = member.email.toLowerCase();
    return { organisationId: null, value: email,
        cond: (n, a = "s") => `${a ? a + "." : ""}organisation_id IS NULL AND lower(${a ? a + "." : ""}owner_email) = $${n}` };
}

const cleanLabel = (label) => String(label || "").trim().slice(0, 80) || null;
const validId = (id) => /^\d{1,18}$/.test(String(id ?? ""));

const toSite = (r) => ({
    id: String(r.id),
    label: r.label,
    domains: r.domains,
    siteKey: r.site_key,
    secretPrefix: r.secret_prefix,
    secretViewable: Boolean(r.secret_enc),
    createdAt: r.created_at,
    last30: { passed: r.passed || 0, blocked: r.blocked || 0, reasons: r.reasons || {} },
});

async function listSites(db, scope) {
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
          WHERE ${scope.cond(1)} AND s.revoked_at IS NULL
          ORDER BY s.created_at DESC`,
        [scope.value]
    );
    return rows.map(toSite);
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const ACTIVITY_LIMIT = 50;

/** From/to as inclusive UTC days; defaults to the last 30. Null when malformed or over a year. */
export function dayRange(query, now = new Date()) {
    const to = ISO_DAY.test(query.to || "") ? query.to : now.toISOString().slice(0, 10);
    const from = ISO_DAY.test(query.from || "") ? query.from
        : new Date(Date.parse(to) - 29 * 86400000).toISOString().slice(0, 10);
    const days = (Date.parse(to) - Date.parse(from)) / 86400000;
    if (!Number.isFinite(days) || days < 0 || days > 366) return null;
    return { from, to };
}

// Only verify events count as submissions: "solve" is the widget getting a
// token, which may never reach the site's server (a person who gives up, or
// a site whose backend doesn't check yet — that's what `tokens` shows).
async function overview(db, scope, range, siteId) {
    const params = [scope.value, range.from, range.to];
    let siteFilter = "";
    if (siteId) { params.push(siteId); siteFilter = `AND s.id = $4`; }
    const from = `FROM shield_events e JOIN shield_sites s ON s.id = e.site_id`;
    const where = `WHERE ${scope.cond(1)} AND (e.created_at AT TIME ZONE 'UTC')::date BETWEEN $2::date AND $3::date ${siteFilter}`;

    const [daily, reasons, perSite] = await Promise.all([
        db.query(
            `SELECT to_char(e.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS date,
                    COUNT(*) FILTER (WHERE e.success)::int AS passed,
                    COUNT(*) FILTER (WHERE NOT e.success)::int AS blocked
               ${from} ${where} AND e.kind = 'verify' GROUP BY 1 ORDER BY 1`, params),
        db.query(
            `SELECT r AS reason, COUNT(*)::int AS count,
                    COUNT(*) FILTER (WHERE e.not_spam_at IS NOT NULL)::int AS not_spam
               ${from} CROSS JOIN LATERAL unnest(e.reasons) AS r
               ${where} AND e.kind = 'verify' AND NOT e.success
              GROUP BY 1 ORDER BY 2 DESC`, params),
        db.query(
            `SELECT s.id, s.label, s.domains,
                    COUNT(e.id) FILTER (WHERE e.kind = 'verify' AND e.success)::int AS passed,
                    COUNT(e.id) FILTER (WHERE e.kind = 'verify' AND NOT e.success)::int AS blocked,
                    COUNT(e.id) FILTER (WHERE e.kind = 'verify' AND e.not_spam_at IS NOT NULL)::int AS not_spam,
                    COUNT(e.id) FILTER (WHERE e.kind = 'solve')::int AS tokens,
                    (SELECT MAX(v.created_at) FROM shield_events v WHERE v.site_id = s.id AND v.kind = 'verify') AS last_verified_at
               FROM shield_sites s
               LEFT JOIN shield_events e ON e.site_id = s.id
                    AND (e.created_at AT TIME ZONE 'UTC')::date BETWEEN $2::date AND $3::date
              WHERE ${scope.cond(1)} AND s.revoked_at IS NULL ${siteFilter}
              GROUP BY s.id ORDER BY s.created_at DESC`, params),
    ]);

    const sites = perSite.rows.map((r) => ({
        id: String(r.id), label: r.label, domains: r.domains,
        passed: r.passed, blocked: r.blocked, notSpam: r.not_spam, tokens: r.tokens, lastVerifiedAt: r.last_verified_at,
    }));
    const passed = sites.reduce((n, s) => n + s.passed, 0);
    const blocked = sites.reduce((n, s) => n + s.blocked, 0);
    return {
        range,
        totals: {
            checked: passed + blocked, passed, blocked,
            notSpam: sites.reduce((n, s) => n + s.notSpam, 0),
            tokens: sites.reduce((n, s) => n + s.tokens, 0),
        },
        daily: daily.rows,
        reasons: reasons.rows.map((r) => ({ reason: r.reason, count: r.count, notSpam: r.not_spam })),
        sites,
    };
}

async function activity(db, scope, query) {
    const params = [scope.value];
    const where = [scope.cond(1), `e.kind = 'verify'`];
    if (validId(query.site)) { params.push(query.site); where.push(`s.id = $${params.length}`); }
    if (query.outcome === "passed") where.push(`e.success`);
    if (query.outcome === "blocked") where.push(`NOT e.success`);
    if (query.outcome === "not-spam") where.push(`e.not_spam_at IS NOT NULL`);
    const range = (query.from || query.to) ? dayRange(query) : null;
    if (range) {
        params.push(range.from, range.to);
        where.push(`(e.created_at AT TIME ZONE 'UTC')::date BETWEEN $${params.length - 1}::date AND $${params.length}::date`);
    }
    const offset = Math.max(0, Math.min(10_000, parseInt(query.offset, 10) || 0));
    const sql = `FROM shield_events e JOIN shield_sites s ON s.id = e.site_id WHERE ${where.join(" AND ")}`;
    const [rows, total] = await Promise.all([
        db.query(`SELECT e.id, e.created_at, e.site_id, e.success, e.score, e.reasons, e.hostname, e.not_spam_at ${sql}
                  ORDER BY e.created_at DESC LIMIT ${ACTIVITY_LIMIT} OFFSET ${offset}`, params),
        db.query(`SELECT COUNT(*)::int AS n ${sql}`, params),
    ]);
    return {
        rows: rows.rows.map((r) => ({
            id: String(r.id), at: r.created_at, siteId: String(r.site_id), success: r.success,
            score: r.score, reasons: r.reasons, hostname: r.hostname, notSpamAt: r.not_spam_at,
        })),
        total: total.rows[0].n,
        limit: ACTIVITY_LIMIT,
        offset,
    };
}

async function handler(req, res) {
    setCors(req, res);
    if (req.method === "OPTIONS") return res.status(204).end();

    // With an Organisation header: that organisation's sites (membership
    // checked). Without: the signed-in person's own sites.
    const member = req.headers.organisation ? await requireMember(req) : await requireAccount(req);
    if (member.error) return res.status(member.status).json({ error: member.error });
    const scope = scopeFor(member);
    const { email } = member;

    const db = getPool();
    await ensureShieldTables(db);

    if (req.method === "GET") {
        const q = req.query || {};
        if (q.view === "overview") {
            const range = dayRange(q);
            if (!range) return res.status(400).json({ error: "Invalid date range" });
            return res.status(200).json(await overview(db, scope, range, validId(q.site) ? q.site : null));
        }
        if (q.view === "activity") return res.status(200).json(await activity(db, scope, q));
        return res.status(200).json({ sites: await listSites(db, scope) });
    }
    if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

    const body = req.body && typeof req.body === "object" ? req.body : {};

    if (body.action === "create") {
        const parsed = parseDomains(body.domains);
        if (parsed.error) return res.status(400).json({ error: parsed.error });
        const secretKey = newSecretKey();
        const { rows } = await db.query(
            `INSERT INTO shield_sites (organisation_id, owner_email, label, domains, site_key, secret_hash, secret_prefix, secret_enc)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
            [scope.organisationId, email.toLowerCase(), cleanLabel(body.label), parsed.domains, newSiteKey(), sha256Hex(secretKey), secretKey.slice(0, 12), encryptSecret(secretKey)]
        );
        return res.status(200).json({ site: toSite(rows[0]), secretKey });
    }

    // A blocked submission someone says was real: feedback for tuning the checks.
    // It doesn't bring the message back — the site's server already dropped it.
    if (body.action === "not-spam") {
        if (!validId(body.eventId)) return res.status(400).json({ error: "Missing event id" });
        const { rows } = await db.query(
            `UPDATE shield_events e SET not_spam_at = ${body.undo ? "NULL" : "NOW()"}, not_spam_by = ${body.undo ? "NULL" : "$3"}
               FROM shield_sites s
              WHERE e.id = $1 AND e.site_id = s.id AND ${scope.cond(2)} AND e.kind = 'verify' AND NOT e.success
              RETURNING e.id, e.not_spam_at`,
            body.undo ? [body.eventId, scope.value] : [body.eventId, scope.value, email]
        );
        return rows[0]
            ? res.status(200).json({ id: String(rows[0].id), notSpamAt: rows[0].not_spam_at })
            : res.status(404).json({ error: "Blocked submission not found" });
    }

    if (!validId(body.id)) return res.status(400).json({ error: "Missing site id" });
    const own = `id = $1 AND ${scope.cond(2, "")} AND revoked_at IS NULL`;

    if (body.action === "update") {
        const parsed = parseDomains(body.domains);
        if (parsed.error) return res.status(400).json({ error: parsed.error });
        const { rows } = await db.query(
            `UPDATE shield_sites SET label = $3, domains = $4 WHERE ${own} RETURNING *`,
            [body.id, scope.value, cleanLabel(body.label), parsed.domains]
        );
        return rows[0] ? res.status(200).json({ site: toSite(rows[0]) }) : res.status(404).json({ error: "Site not found" });
    }

    if (body.action === "rotate") {
        const secretKey = newSecretKey();
        const { rows } = await db.query(
            `UPDATE shield_sites SET secret_hash = $3, secret_prefix = $4, secret_enc = $5 WHERE ${own} RETURNING *`,
            [body.id, scope.value, sha256Hex(secretKey), secretKey.slice(0, 12), encryptSecret(secretKey)]
        );
        return rows[0] ? res.status(200).json({ site: toSite(rows[0]), secretKey }) : res.status(404).json({ error: "Site not found" });
    }

    if (body.action === "reveal") {
        const { rows } = await db.query(`SELECT * FROM shield_sites WHERE ${own}`, [body.id, scope.value]);
        if (!rows[0]) return res.status(404).json({ error: "Site not found" });
        const secretKey = decryptSecret(rows[0].secret_enc);
        // Only a hash exists for sites created before secrets were kept: a new secret makes it viewable.
        if (!secretKey) return res.status(409).json({ error: "This site's secret key was created before keys could be shown again. Create a new secret to see it here." });
        return res.status(200).json({ site: toSite(rows[0]), secretKey });
    }

    if (body.action === "revoke") {
        const { rowCount } = await db.query(`UPDATE shield_sites SET revoked_at = NOW() WHERE ${own}`, [body.id, scope.value]);
        return rowCount ? res.status(200).json({ ok: true }) : res.status(404).json({ error: "Site not found" });
    }

    return res.status(400).json({ error: "Unknown action" });
}

export default withShieldErrors(handler);
