import { timingSafeEqual } from "crypto";
import { getPool } from "./_db.js";
import { requireMember, requireAccount } from "./_member-auth.js";
import {
    ensureShieldTables, newSiteKey, newSecretKey, sha256Hex, encryptSecret, decryptSecret, withShieldErrors, BASE_PENALTY, SOFT_PENALTY,
    HARD_REASONS, PASS_SCORE, cleanPassScore, cleanAction, cleanRuleValue, RULE_LISTS, RULE_TYPES, BLOCK_ONLY_TYPES, MAX_RULES_PER_SITE,
    cleanContact, sealContact, EXPOSED_DAYS, testHostSql,
} from "./_shield.js";
import { loadWeights, forgetWeights, isLearnable, networkWeight } from "./_shield-learn.js";

/**
 * /api/shield-sites — an organisation's Shield (spam protection) sites.
 *
 * GET  → { sites: [{ id, label, domains, siteKey, secretPrefix, createdAt, last30: { passed, blocked, reasons } }] }
 * GET ?view=overview&from=YYYY-MM-DD&to=YYYY-MM-DD[&site=<id>]
 *      → { totals, daily: [{ date, passed, blocked }], reasons: [{ reason, count }], sites: [...] }
 * GET ?view=activity[&site=<id>][&outcome=passed|blocked|review|not-spam|spam][&from=&to=][&offset=]
 *      → { rows: [{ id, at, siteId, success, verdict, score, reasons, hostname, notSpamAt, spamAt }], total, limit, offset }
 * GET ?view=learning[&site=<id>]
 *      → { site, marks: { spam, notSpam }, signals: [{ feature, base, penalty, spam, notSpam }],
 *          observed: [{ feature, total, blocked, spam, notSpam }] (last 30 days), checked }
 *      what feedback has changed: the site's weights, or the whole network's without a site
 * GET ?view=scores[&site=<id>][&action=<name>][&from=&to=]
 *      → { bins: [{ b (score × 100), n, spam, notSpam }], hard, ruled, failed, threshold, actions: [{ action, n }] }
 *      how scores spread, for the threshold preview (scored submissions only)
 * GET ?view=rules&site=<id>  → { rules: [{ id, list, type, value, note, createdAt }] }
 * GET ?view=health[&site=<id>][&from=&to=]
 *      → { verifyMs: { p50, p95 }, verifies, tokens, expired, reused, missing, invalid }
 * GET ?view=export (activity's filters) → text/csv, no personal data
 * GET ?view=contacts[&site=<id>][&from=&to=]
 *      → { totals: { shown, clicked, click, refused, lastAt }, daily: [{ date, shown, refused }],
 *          reasons: [{ reason, count, refused }], exposed: { addresses, pages },
 *          checks: { pages, lastAt }, testViews,
 *          sites: [{ id, label, domains, shown, refused, lastAt, exposedAddresses, exposedPages, pagesChecked, lastCheckedAt }] }
 *      protected contacts: page views that showed, asked a click for, or refused them
 * GET ?view=exposed[&site=<id>] → { pages: [{ siteId, hostname, path, lastSeenAt, items: [{ kind, sample, place }] }] }
 *      addresses the widget still saw shown in the open (masked), newest first
 * GET ?view=reveals&site=<id> → { shown, click, blocked, reasons: [{ reason, count }] } (last 30 days)
 *      how often protected contacts were shown, turned into a click, or refused
 * POST { action: "settings", id, passScore, actionScores: { name: score | null } } → { site }
 * POST { action: "alerts", id, emails, spike, stopped } → { site }
 * POST { action: "rule-add", id, list: allow|block, type: ip|email-domain|phrase|network, value, note? } → { rule }
 * POST { action: "rule-remove", id, ruleId } → { ok }
 * POST { action: "seal", id, value, type? } → { contact: { type, value, sealed } }   (protected contacts, any member)
 * POST { action: "feedback", eventId, label: "spam" | "not-spam" | null } → { id, spamAt, notSpamAt }
 * POST { action: "not-spam", eventId, undo? }   → { id, notSpamAt }   (blocked submissions only)
 * POST { action: "create", label, domains }     → { site, secretKey }
 * POST { action: "update", id, label, domains } → { site }
 * POST { action: "rotate", id }                 → { site, secretKey }
 * POST { action: "reveal", id }                 → { site, secretKey }   (409 for sites created before secrets were kept)
 * POST { action: "revoke", id }                 → { ok }
 * POST { action: "start", label?, domains? }    → personal workspaces only: opens the workspace
 *      on first use; with domains and no site yet it also creates the first one.
 *      → { workspace: { created }, sites } or, with a new site, also { site, secretKey }
 *
 * Domains needn't be CMP domains: Shield is its own product, and a key only
 * works on the hostnames it lists, so listing someone else's domain gains
 * nothing.
 *
 * Who a request acts for, by its headers:
 * - Authorization: Bearer <Intastellar Accounts token> + Organisation →
 *   that organisation's sites (membership checked).
 * - Same without Organisation → the signed-in person's own workspace
 *   ("account:<email>").
 * - Authorization: Bearer <SHIELD_PORTAL_KEY> + X-Shield-Owner: <id> → a
 *   workspace inta.dev's server vouches for ("portal:<id>"), e.g. a user who
 *   only signed in there with GitHub. The key can't reach organisation sites
 *   or account workspaces.
 * X-User-Email is the person's email where known.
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
export function scopeFor(member) {
    if (member.organisationId) {
        return { organisationId: member.organisationId, ownerKey: null, value: member.organisationId,
            cond: (n, a = "s") => `${a ? a + "." : ""}organisation_id = $${n}` };
    }
    if (member.ownerKey) {
        return { organisationId: null, ownerKey: member.ownerKey, value: member.ownerKey,
            cond: (n, a = "s") => `${a ? a + "." : ""}organisation_id IS NULL AND ${a ? a + "." : ""}owner_key = $${n}` };
    }
    // An Intastellar sign-in also sees the inta.dev workspaces that have ever
    // reported this (verified) email: the same person. One way only: inta.dev's
    // portal key never reaches "account:" sites.
    const email = member.email.toLowerCase();
    return { organisationId: null, ownerKey: `account:${email}`, value: email,
        cond: (n, a = "s") => {
            const c = a ? a + "." : "";
            return `${c}organisation_id IS NULL AND (${c}owner_key = 'account:' || $${n}
                OR ${c}owner_key IN (SELECT w.owner_key FROM shield_workspace_emails w WHERE w.email = $${n}))`;
        } };
}

// Once per instance per pair: every request carries the email.
const knownPortalEmails = new Set();
async function rememberPortalEmail(db, ownerKey, email) {
    const key = `${ownerKey}|${email}`;
    if (knownPortalEmails.has(key)) return;
    await db.query(
        `INSERT INTO shield_workspace_emails (owner_key, email) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
        [ownerKey, email]
    );
    knownPortalEmails.add(key);
}

// A personal workspace can hold this many sites; organisations aren't capped.
export const MAX_PERSONAL_SITES = 25;
const PORTAL_OWNER = /^[a-z][a-z0-9-]{1,19}:[A-Za-z0-9._@-]{1,100}$/;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;

/**
 * inta.dev's server, holding SHIELD_PORTAL_KEY, acting for one of its users.
 * null when the request isn't using the portal key (then it's an
 * Intastellar Accounts token), { status, error } when it is but is malformed.
 */
export function portalMember(req, key = process.env.SHIELD_PORTAL_KEY) {
    if (!key || key.length < 32) return null;
    const given = Buffer.from(String(req.headers.authorization || "").replace(/^Bearer\s+/i, ""));
    const expected = Buffer.from(key);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    if (req.headers.organisation) return { status: 400, error: "The portal key can't act for an organisation" };
    const owner = String(req.headers["x-shield-owner"] || "").trim();
    if (!PORTAL_OWNER.test(owner)) return { status: 400, error: "Missing or invalid X-Shield-Owner" };
    const email = String(req.headers["x-user-email"] || "").trim().toLowerCase();
    return { ownerKey: `portal:${owner}`, email: EMAIL.test(email) ? email : null };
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
    // Where the site was created: "platform" or "inta.dev".
    origin: String(r.owner_key || "").startsWith("portal:") ? "inta.dev" : "platform",
    createdAt: r.created_at,
    last30: { passed: r.passed || 0, blocked: r.blocked || 0, reasons: r.reasons || {} },
    passScore: r.pass_score ?? null,
    actionScores: r.action_scores || {},
    // Alerts go to the site's creator until someone sets the list.
    alertEmails: r.alert_emails ?? (r.owner_email ? [r.owner_email] : []),
    alertSpike: r.alert_spike !== false,
    alertStopped: r.alert_stopped !== false,
});

// What a plan's monthly checks are capped at; null while Shield has no
// pricing. The Overview shows usage against it when set.
export const SHIELD_MONTHLY_LIMIT = null;

const HARD_LIST = [...HARD_REASONS].filter((r) => !r.startsWith("block-"));
// Failures before scoring (no token, a bad or used one): no score to plot.
const TOKEN_FAILURES = ["missing-input-response", "invalid-input-response", "timeout-or-duplicate", "token-expired", "token-reused"];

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

/**
 * Protected contacts (Emails & phones page, and the Overview card).
 *   reveal events in the range: page views that asked to show protected
 *     addresses. shown (clicked: of those, after a click) · click: asked to
 *     click first · refused: never shown.
 *   checks / exposed, last EXPOSED_DAYS whatever the range (the pages' state
 *     now): pages the widget checked for open addresses, and what it found.
 * Local and test hostnames (localhost, IPs, *.test, *.local) are left out of
 * everything and counted in testViews.
 */
export async function contactsView(db, scope, range, siteId) {
    const params = [scope.value, range.from, range.to];
    let siteFilter = "";
    if (siteId) { params.push(siteId); siteFilter = `AND s.id = $4`; }
    const from = `FROM shield_events e JOIN shield_sites s ON s.id = e.site_id`;
    const inRange = `${scope.cond(1)} AND e.kind = 'reveal' AND (e.created_at AT TIME ZONE 'UTC')::date BETWEEN $2::date AND $3::date ${siteFilter}`;
    const where = `WHERE ${inRange} AND NOT ${testHostSql("e.hostname")}`;
    const recentParams = siteId ? [scope.value, EXPOSED_DAYS, siteId] : [scope.value, EXPOSED_DAYS];
    const recent = (alias, col) => `WHERE ${scope.cond(1)} AND s.revoked_at IS NULL AND ${alias}.${col} > NOW() - make_interval(days => $2)
        AND NOT ${testHostSql(`${alias}.hostname`)} ${siteId ? "AND s.id = $3" : ""}`;
    const [totals, tests, daily, reasons, perSite, exposed, checks] = await Promise.all([
        db.query(`SELECT COUNT(*) FILTER (WHERE e.verdict = 'pass')::int AS shown,
                         COUNT(*) FILTER (WHERE e.verdict = 'pass' AND 'reveal:click' = ANY(e.features))::int AS clicked,
                         COUNT(*) FILTER (WHERE e.verdict = 'review')::int AS click,
                         COUNT(*) FILTER (WHERE e.verdict = 'block')::int AS refused,
                         MAX(e.created_at) AS last_at
                    ${from} ${where}`, params),
        db.query(`SELECT COUNT(*)::int AS n ${from} WHERE ${inRange} AND ${testHostSql("e.hostname")}`, params),
        db.query(`SELECT to_char(e.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS date,
                         COUNT(*) FILTER (WHERE e.verdict = 'pass')::int AS shown,
                         COUNT(*) FILTER (WHERE e.verdict <> 'pass')::int AS refused
                    ${from} ${where} GROUP BY 1 ORDER BY 1`, params),
        db.query(`SELECT r AS reason, COUNT(*)::int AS count, COUNT(*) FILTER (WHERE e.verdict = 'block')::int AS refused
                    ${from} CROSS JOIN LATERAL unnest(e.reasons) AS r
                    ${where} AND e.verdict <> 'pass' GROUP BY 1 ORDER BY 2 DESC`, params),
        db.query(`SELECT s.id, s.label, s.domains,
                         COUNT(e.id) FILTER (WHERE e.verdict = 'pass')::int AS shown,
                         COUNT(e.id) FILTER (WHERE e.verdict <> 'pass')::int AS refused,
                         MAX(e.created_at) AS last_at
                    FROM shield_sites s
                    LEFT JOIN shield_events e ON e.site_id = s.id AND e.kind = 'reveal'
                         AND (e.created_at AT TIME ZONE 'UTC')::date BETWEEN $2::date AND $3::date
                         AND NOT ${testHostSql("e.hostname")}
                   WHERE ${scope.cond(1)} AND s.revoked_at IS NULL ${siteFilter}
                   GROUP BY s.id ORDER BY s.id`, params),
        db.query(`SELECT x.site_id, COUNT(*)::int AS addresses, COUNT(DISTINCT x.hostname || x.path)::int AS pages
                    FROM shield_exposed x JOIN shield_sites s ON s.id = x.site_id
                    ${recent("x", "last_seen_at")} GROUP BY 1`, recentParams),
        db.query(`SELECT c.site_id, COUNT(*)::int AS pages, MAX(c.last_checked_at) AS last_at
                    FROM shield_exposed_checks c JOIN shield_sites s ON s.id = c.site_id
                    ${recent("c", "last_checked_at")} GROUP BY 1`, recentParams),
    ]);
    const exposedBySite = new Map(exposed.rows.map((r) => [String(r.site_id), r]));
    const checksBySite = new Map(checks.rows.map((r) => [String(r.site_id), r]));
    const lastCheck = checks.rows.reduce((m, r) => (!m || r.last_at > m ? r.last_at : m), null);
    const t = totals.rows[0];
    return {
        range,
        totals: { shown: t.shown, clicked: t.clicked, click: t.click, refused: t.refused, lastAt: t.last_at },
        testViews: tests.rows[0].n,
        daily: daily.rows,
        reasons: reasons.rows,
        exposed: {
            addresses: exposed.rows.reduce((n, r) => n + r.addresses, 0),
            pages: exposed.rows.reduce((n, r) => n + r.pages, 0),
        },
        checks: { pages: checks.rows.reduce((n, r) => n + r.pages, 0), lastAt: lastCheck },
        sites: perSite.rows.map((r) => {
            const id = String(r.id);
            return {
                id, label: r.label, domains: r.domains, shown: r.shown, refused: r.refused, lastAt: r.last_at,
                exposedAddresses: exposedBySite.get(id)?.addresses || 0,
                exposedPages: exposedBySite.get(id)?.pages || 0,
                pagesChecked: checksBySite.get(id)?.pages || 0,
                lastCheckedAt: checksBySite.get(id)?.last_at || null,
            };
        }),
    };
}

// Only verify events count as submissions: "solve" is the widget getting a
// token, which may never reach the site's server (a person who gives up, or
// a site whose backend doesn't check yet — that's what `tokens` shows).
export async function overview(db, scope, range, siteId) {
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
            `SELECT s.id, s.label, s.domains, s.owner_key,
                    COUNT(e.id) FILTER (WHERE e.kind = 'verify' AND e.success)::int AS passed,
                    COUNT(e.id) FILTER (WHERE e.kind = 'verify' AND NOT e.success)::int AS blocked,
                    COUNT(e.id) FILTER (WHERE e.kind = 'verify' AND e.not_spam_at IS NOT NULL)::int AS not_spam,
                    COUNT(e.id) FILTER (WHERE e.kind = 'verify' AND e.spam_at IS NOT NULL)::int AS spam,
                    COUNT(e.id) FILTER (WHERE e.kind = 'solve')::int AS tokens,
                    (SELECT MAX(v.created_at) FROM shield_events v WHERE v.site_id = s.id AND v.kind = 'verify') AS last_verified_at,
                    -- A token handed to a likely person (passed or unsure), all time:
                    -- with no verify after it, the server isn't checking. Bot
                    -- solves don't count, a crawler alone shouldn't raise that.
                    (SELECT MAX(v.created_at) FROM shield_events v WHERE v.site_id = s.id AND v.kind = 'solve'
                        AND (v.success OR v.verdict = 'review')) AS last_solve_at,
                    s.widget_seen_at
               FROM shield_sites s
               LEFT JOIN shield_events e ON e.site_id = s.id
                    AND (e.created_at AT TIME ZONE 'UTC')::date BETWEEN $2::date AND $3::date
              WHERE ${scope.cond(1)} AND s.revoked_at IS NULL ${siteFilter}
              GROUP BY s.id ORDER BY s.created_at DESC`, params),
    ]);

    const sites = perSite.rows.map((r) => ({
        id: String(r.id), label: r.label, domains: r.domains,
        origin: String(r.owner_key || "").startsWith("portal:") ? "inta.dev" : "platform",
        passed: r.passed, blocked: r.blocked, notSpam: r.not_spam, spam: r.spam, tokens: r.tokens, lastVerifiedAt: r.last_verified_at,
        lastSolveAt: r.last_solve_at, widgetSeenAt: r.widget_seen_at,
    }));
    const passed = sites.reduce((n, s) => n + s.passed, 0);
    const blocked = sites.reduce((n, s) => n + s.blocked, 0);
    // Plan usage: every check this calendar month (UTC), across the scope.
    const { rows: [month] } = await db.query(
        `SELECT COUNT(*)::int AS n FROM shield_events e JOIN shield_sites s ON s.id = e.site_id
          WHERE ${scope.cond(1)} AND e.kind = 'verify' AND e.created_at >= date_trunc('month', NOW() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`,
        [scope.value]);
    return {
        range,
        usage: { month: new Date().toISOString().slice(0, 7), checks: month.n, limit: SHIELD_MONTHLY_LIMIT },
        totals: {
            checked: passed + blocked, passed, blocked,
            notSpam: sites.reduce((n, s) => n + s.notSpam, 0),
            spam: sites.reduce((n, s) => n + s.spam, 0),
            tokens: sites.reduce((n, s) => n + s.tokens, 0),
        },
        daily: daily.rows,
        reasons: reasons.rows.map((r) => ({ reason: r.reason, count: r.count, notSpam: r.not_spam })),
        sites,
    };
}

/** Activity's filters as SQL, shared by the table and the CSV export. */
function activityFilter(scope, query) {
    const params = [scope.value];
    const where = [scope.cond(1), `e.kind = 'verify'`];
    if (validId(query.site)) { params.push(query.site); where.push(`s.id = $${params.length}`); }
    if (query.action === "-") where.push(`e.action IS NULL`);
    else if (cleanAction(query.action)) { params.push(cleanAction(query.action)); where.push(`e.action = $${params.length}`); }
    if (query.outcome === "passed") where.push(`e.success`);
    if (query.outcome === "blocked") where.push(`NOT e.success`);
    if (query.outcome === "review") where.push(`e.verdict = 'review'`);
    if (query.outcome === "not-spam") where.push(`e.not_spam_at IS NOT NULL`);
    if (query.outcome === "spam") where.push(`e.spam_at IS NOT NULL`);
    const range = (query.from || query.to) ? dayRange(query) : null;
    if (range) {
        params.push(range.from, range.to);
        where.push(`(e.created_at AT TIME ZONE 'UTC')::date BETWEEN $${params.length - 1}::date AND $${params.length}::date`);
    }
    return { params, sql: `FROM shield_events e JOIN shield_sites s ON s.id = e.site_id WHERE ${where.join(" AND ")}` };
}

export async function activity(db, scope, query) {
    const { params, sql } = activityFilter(scope, query);
    const offset = Math.max(0, Math.min(10_000, parseInt(query.offset, 10) || 0));
    const [rows, total, actions] = await Promise.all([
        db.query(`SELECT e.id, e.created_at, e.site_id, e.success, e.verdict, e.score, e.reasons, e.hostname, e.not_spam_at, e.spam_at, e.action,
                         ARRAY(SELECT f FROM unnest(e.features) f WHERE f LIKE 'b:%') AS observed ${sql}
                  ORDER BY e.created_at DESC LIMIT ${ACTIVITY_LIMIT} OFFSET ${offset}`, params),
        db.query(`SELECT COUNT(*)::int AS n ${sql}`, params),
        // Every form action this scope has seen lately, for the filter.
        db.query(`SELECT DISTINCT e.action FROM shield_events e JOIN shield_sites s ON s.id = e.site_id
                   WHERE ${scope.cond(1)} AND e.kind = 'verify' AND e.action IS NOT NULL
                     AND e.created_at > NOW() - INTERVAL '90 days' ORDER BY 1`, [scope.value]),
    ]);
    return {
        actions: actions.rows.map((r) => r.action),
        rows: rows.rows.map((r) => ({
            id: String(r.id), at: r.created_at, siteId: String(r.site_id), success: r.success, verdict: r.verdict,
            score: r.score, reasons: r.reasons, hostname: r.hostname, notSpamAt: r.not_spam_at, spamAt: r.spam_at,
            observed: r.observed || [], action: r.action || null,
        })),
        total: total.rows[0].n,
        limit: ACTIVITY_LIMIT,
        offset,
    };
}

// Submissions from a developer's machine, by the page's hostname.
const DEV_HOST_SQL = `COALESCE(e.hostname, '') ~* '^(localhost|127\\.[0-9.]+|\\[::1\\]|0\\.0\\.0\\.0)$|\\.(local|test|localhost)$'`;

const EXPORT_LIMIT = 10_000;
const csvCell = (v) => {
    const s = v == null ? "" : String(v);
    // Quote, and defuse spreadsheet formulas (a value starting with = + - @).
    return `"${(/^[=+\-@]/.test(s) ? "'" + s : s).replace(/"/g, '""')}"`;
};

/**
 * Activity as CSV: what was decided and why, never anything about the
 * visitor (no IP hash, no message, no fingerprint).
 */
export async function exportCsv(db, scope, query) {
    const { params, sql } = activityFilter(scope, query);
    const { rows } = await db.query(
        `SELECT e.created_at, COALESCE(s.label, s.domains[1]) AS site, e.action, e.success, e.verdict, e.score, e.reasons,
                ARRAY(SELECT f FROM unnest(e.features) f WHERE f LIKE 'b:%') AS observed, e.hostname, e.spam_at, e.not_spam_at
           ${sql} ORDER BY e.created_at DESC LIMIT ${EXPORT_LIMIT}`, params);
    const head = ["time_utc", "site", "form_action", "result", "verdict", "score", "reasons", "being_tested", "page_host", "marked"];
    const lines = rows.map((r) => [
        new Date(r.created_at).toISOString(), r.site, r.action, r.success ? "passed" : "blocked", r.verdict, r.score,
        (r.reasons || []).join(" "), (r.observed || []).join(" "), r.hostname,
        r.spam_at ? "spam" : r.not_spam_at ? "not-spam" : "",
    ].map(csvCell).join(","));
    return [head.join(","), ...lines].join("\r\n") + "\r\n";
}

/**
 * How scores spread, per 0.01: only submissions the score decided (no
 * hard signal, no list rule, a valid token), which are the ones a
 * different pass mark would change.
 */
export async function scores(db, scope, range, siteId, action) {
    const params = [scope.value, range.from, range.to];
    let filter = "";
    if (siteId) { params.push(siteId); filter += ` AND s.id = $${params.length}`; }
    if (action === "-") filter += ` AND e.action IS NULL`;
    else if (action) { params.push(action); filter += ` AND e.action = $${params.length}`; }
    const from = `FROM shield_events e JOIN shield_sites s ON s.id = e.site_id`;
    const where = `WHERE ${scope.cond(1)} AND e.kind = 'verify' AND (e.created_at AT TIME ZONE 'UTC')::date BETWEEN $2::date AND $3::date ${filter}`;
    const p = params.length;
    const ruled = `EXISTS (SELECT 1 FROM unnest(e.reasons) r WHERE r LIKE 'allow-%' OR r LIKE 'block-%')`;
    const [bins, counts, actions, site] = await Promise.all([
        db.query(
            `SELECT ROUND(e.score * 100)::int AS b, COUNT(*)::int AS n,
                    COUNT(e.spam_at)::int AS spam, COUNT(e.not_spam_at)::int AS not_spam
               ${from} ${where} AND e.score IS NOT NULL
                AND NOT (e.reasons && $${p + 1}::text[]) AND NOT (e.reasons && $${p + 2}::text[]) AND NOT ${ruled}
              GROUP BY 1 ORDER BY 1`, [...params, HARD_LIST, TOKEN_FAILURES]),
        db.query(
            `SELECT COUNT(*) FILTER (WHERE e.reasons && $${p + 1}::text[] AND NOT ${ruled})::int AS hard,
                    COUNT(*) FILTER (WHERE ${ruled})::int AS ruled,
                    COUNT(*) FILTER (WHERE e.reasons && $${p + 2}::text[])::int AS failed
               ${from} ${where}`, [...params, HARD_LIST, TOKEN_FAILURES]),
        db.query(
            `SELECT e.action, COUNT(*)::int AS n ${from}
              WHERE ${scope.cond(1)} AND e.kind = 'verify' AND e.action IS NOT NULL
                AND (e.created_at AT TIME ZONE 'UTC')::date BETWEEN $2::date AND $3::date ${siteId ? `AND s.id = $4` : ""}
              GROUP BY 1 ORDER BY 2 DESC`, siteId ? params.slice(0, 4) : params.slice(0, 3)),
        siteId ? db.query(`SELECT pass_score, action_scores FROM shield_sites s WHERE s.id = $1`, [siteId]) : Promise.resolve({ rows: [] }),
    ]);
    const own = site.rows[0];
    return {
        bins: bins.rows.map((r) => ({ b: r.b, n: r.n, spam: r.spam, notSpam: r.not_spam })),
        hard: counts.rows[0].hard, ruled: counts.rows[0].ruled, failed: counts.rows[0].failed,
        threshold: own ? ((action && action !== "-" && own.action_scores?.[action]) ?? own.pass_score ?? PASS_SCORE) : PASS_SCORE,
        actions: actions.rows.map((r) => ({ action: r.action, n: r.n })),
    };
}

/** How the integration behaves: siteverify's speed, and tokens that expire, get reused or never arrive. */
export async function health(db, scope, range, siteId) {
    const params = [scope.value, range.from, range.to];
    if (siteId) params.push(siteId);
    const { rows: [r] } = await db.query(
        `SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY e.duration_ms) FILTER (WHERE e.kind = 'verify') AS p50,
                percentile_cont(0.95) WITHIN GROUP (ORDER BY e.duration_ms) FILTER (WHERE e.kind = 'verify') AS p95,
                COUNT(*) FILTER (WHERE e.kind = 'verify')::int AS verifies,
                COUNT(*) FILTER (WHERE e.kind = 'solve')::int AS tokens,
                COUNT(*) FILTER (WHERE e.kind = 'verify' AND ('token-expired' = ANY(e.reasons) OR 'timeout-or-duplicate' = ANY(e.reasons)))::int AS expired,
                COUNT(*) FILTER (WHERE e.kind = 'verify' AND 'token-reused' = ANY(e.reasons))::int AS reused,
                COUNT(*) FILTER (WHERE e.kind = 'verify' AND 'missing-input-response' = ANY(e.reasons))::int AS missing,
                COUNT(*) FILTER (WHERE e.kind = 'verify' AND 'invalid-input-response' = ANY(e.reasons))::int AS invalid
           FROM shield_events e JOIN shield_sites s ON s.id = e.site_id
          WHERE ${scope.cond(1)} AND (e.created_at AT TIME ZONE 'UTC')::date BETWEEN $2::date AND $3::date
                ${siteId ? "AND s.id = $4" : ""}`, params);
    const ms = (v) => (v == null ? null : Math.round(Number(v)));
    return {
        verifyMs: { p50: ms(r.p50), p95: ms(r.p95) },
        verifies: r.verifies, tokens: r.tokens, expired: r.expired, reused: r.reused, missing: r.missing, invalid: r.invalid,
    };
}

// Content signals cost SOFT_PENALTY each at weight 1, like the browser ones.
const basePenalty = (feature) => BASE_PENALTY[feature] ?? SOFT_PENALTY;
const round2 = (n) => Math.round(n * 100) / 100;

/**
 * What feedback has changed. For a site: its weights and its own marks. For
 * a whole scope: the network's weights (what every site starts from) and
 * the scope's marks.
 */
async function learning(db, scope, siteId) {
    const { rows: [marks] } = await db.query(
        `SELECT COUNT(e.spam_at)::int AS spam, COUNT(e.not_spam_at)::int AS not_spam
           FROM shield_events e JOIN shield_sites s ON s.id = e.site_id
          WHERE ${scope.cond(1)} AND e.kind = 'verify' ${siteId ? "AND s.id = $2" : ""}`,
        siteId ? [scope.value, siteId] : [scope.value]
    );
    const learned = await loadWeights(db);
    const weights = siteId ? learned.site(siteId) : new Map([...learned.network].map(([f, n]) => [f, networkWeight(n)]));
    const votes = siteId ? learned.siteVotes(siteId) : learned.network;
    const signals = [...weights]
        .filter(([feature]) => isLearnable(feature))
        .map(([feature, w]) => ({
            feature,
            base: basePenalty(feature),
            penalty: round2(basePenalty(feature) * w),
            spam: votes.get(feature)?.spam || 0,
            notSpam: votes.get(feature)?.notSpam || 0,
        }))
        .filter((x) => x.spam + x.notSpam > 0)
        .sort((a, b) => Math.abs(b.penalty - b.base) - Math.abs(a.penalty - a.base));
    // Behaviour signals still being tested ("b:…", observe only): how often
    // each showed up, and on what, so they can be judged before they count.
    const params = siteId ? [scope.value, siteId] : [scope.value];
    const from = `FROM shield_events e JOIN shield_sites s ON s.id = e.site_id`;
    const where = `WHERE ${scope.cond(1)} AND e.kind = 'verify' AND e.created_at > NOW() - INTERVAL '30 days' ${siteId ? "AND s.id = $2" : ""}`;
    // Local test sites (localhost, *.local, *.test) are left out: automated
    // test tooling there clicks dead centre and types evenly, which says
    // nothing about real visitors.
    const real = `AND NOT ${DEV_HOST_SQL}`;
    const [observed, checked, dev] = await Promise.all([
        db.query(
            `SELECT f AS feature, COUNT(*)::int AS total, COUNT(*) FILTER (WHERE NOT e.success)::int AS blocked,
                    COUNT(e.spam_at)::int AS spam, COUNT(e.not_spam_at)::int AS not_spam
               ${from} CROSS JOIN LATERAL unnest(e.features) AS f ${where} ${real} AND f LIKE 'b:%'
              GROUP BY 1 ORDER BY 2 DESC`, params),
        db.query(`SELECT COUNT(*)::int AS n ${from} ${where} ${real}`, params),
        db.query(`SELECT COUNT(*)::int AS n ${from} ${where} AND ${DEV_HOST_SQL}`, params),
    ]);
    return {
        site: siteId || null,
        marks: { spam: marks.spam, notSpam: marks.not_spam },
        signals,
        observed: observed.rows.map((r) => ({ feature: r.feature, total: r.total, blocked: r.blocked, spam: r.spam, notSpam: r.not_spam })),
        checked: checked.rows[0].n,
        devExcluded: dev.rows[0].n,
    };
}

async function handler(req, res) {
    setCors(req, res);
    if (req.method === "OPTIONS") return res.status(204).end();

    // With an Organisation header: that organisation's sites (membership
    // checked). Without: the signed-in person's own sites.
    const member = portalMember(req) || (req.headers.organisation ? await requireMember(req) : await requireAccount(req));
    if (member.error) return res.status(member.status).json({ error: member.error });
    const scope = scopeFor(member);
    const email = member.email || null;

    const db = getPool();
    await ensureShieldTables(db);
    if (scope.ownerKey?.startsWith("portal:") && email) await rememberPortalEmail(db, scope.ownerKey, email);

    if (req.method === "GET") {
        const q = req.query || {};
        if (q.view === "overview") {
            const range = dayRange(q);
            if (!range) return res.status(400).json({ error: "Invalid date range" });
            return res.status(200).json(await overview(db, scope, range, validId(q.site) ? q.site : null));
        }
        if (q.view === "activity") return res.status(200).json(await activity(db, scope, q));
        if (q.view === "export") {
            res.setHeader("Content-Type", "text/csv; charset=utf-8");
            res.setHeader("Content-Disposition", `attachment; filename="shield-activity-${new Date().toISOString().slice(0, 10)}.csv"`);
            return res.status(200).send(await exportCsv(db, scope, q));
        }
        if (q.view === "scores" || q.view === "health") {
            const range = dayRange(q);
            if (!range) return res.status(400).json({ error: "Invalid date range" });
            const siteId = validId(q.site) ? q.site : null;
            if (q.view === "health") return res.status(200).json(await health(db, scope, range, siteId));
            return res.status(200).json(await scores(db, scope, range, siteId, q.action === "-" ? "-" : cleanAction(q.action)));
        }
        if (q.view === "rules") {
            if (!validId(q.site)) return res.status(400).json({ error: "Missing site" });
            const { rows } = await db.query(
                `SELECT r.id, r.list, r.type, r.value, r.note, r.created_at FROM shield_rules r JOIN shield_sites s ON s.id = r.site_id
                  WHERE r.site_id = $1 AND ${scope.cond(2)} AND s.revoked_at IS NULL ORDER BY r.list, r.type, r.created_at DESC`,
                [q.site, scope.value]);
            return res.status(200).json({ rules: rows.map((r) => ({ id: String(r.id), list: r.list, type: r.type, value: r.value, note: r.note, createdAt: r.created_at })) });
        }
        if (q.view === "contacts") {
            const range = dayRange(q);
            if (!range) return res.status(400).json({ error: "Invalid date range" });
            return res.status(200).json(await contactsView(db, scope, range, validId(q.site) ? q.site : null));
        }
        if (q.view === "exposed") {
            if (q.site && !validId(q.site)) return res.status(400).json({ error: "Invalid site" });
            const { rows } = await db.query(
                `SELECT x.site_id, x.hostname, x.path, x.kind, x.sample, x.place, x.last_seen_at FROM shield_exposed x JOIN shield_sites s ON s.id = x.site_id
                  WHERE ${scope.cond(1)} AND s.revoked_at IS NULL AND x.last_seen_at > NOW() - make_interval(days => $2)
                    AND NOT ${testHostSql("x.hostname")} ${q.site ? "AND x.site_id = $3" : ""}
                  ORDER BY x.last_seen_at DESC LIMIT 500`,
                q.site ? [scope.value, EXPOSED_DAYS, q.site] : [scope.value, EXPOSED_DAYS]);
            const pages = new Map();
            for (const r of rows) {
                const key = `${r.hostname}${r.path}`;
                if (!pages.has(key)) pages.set(key, { siteId: String(r.site_id), hostname: r.hostname, path: r.path, lastSeenAt: r.last_seen_at, items: [] });
                pages.get(key).items.push({ kind: r.kind, sample: r.sample, place: r.place });
            }
            return res.status(200).json({ pages: [...pages.values()] });
        }
        if (q.view === "reveals") {
            if (!validId(q.site)) return res.status(400).json({ error: "Missing site" });
            const { rows } = await db.query(
                `SELECT e.verdict, e.reasons FROM shield_events e JOIN shield_sites s ON s.id = e.site_id
                  WHERE e.site_id = $1 AND ${scope.cond(2)} AND e.kind = 'reveal' AND e.created_at > NOW() - INTERVAL '30 days'`,
                [q.site, scope.value]);
            const out = { shown: 0, click: 0, blocked: 0 };
            const reasons = new Map();
            for (const r of rows) {
                out[r.verdict === "pass" ? "shown" : r.verdict === "review" ? "click" : "blocked"]++;
                if (r.verdict !== "pass") for (const reason of r.reasons) reasons.set(reason, (reasons.get(reason) || 0) + 1);
            }
            return res.status(200).json({ ...out, reasons: [...reasons].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count) });
        }
        if (q.view === "learning") {
            if (q.site && !validId(q.site)) return res.status(400).json({ error: "Invalid site" });
            if (q.site) {
                const { rows } = await db.query(`SELECT 1 FROM shield_sites s WHERE s.id = $1 AND ${scope.cond(2)}`, [q.site, scope.value]);
                if (!rows[0]) return res.status(404).json({ error: "Site not found" });
            }
            return res.status(200).json(await learning(db, scope, q.site || null));
        }
        return res.status(200).json({ sites: await listSites(db, scope) });
    }
    if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

    const body = req.body && typeof req.body === "object" ? req.body : {};

    async function createSite() {
        const parsed = parseDomains(body.domains);
        if (parsed.error) return { status: 400, error: parsed.error };
        if (scope.ownerKey) {
            const { rows: [{ n }] } = await db.query(
                `SELECT COUNT(*)::int AS n FROM shield_sites s WHERE ${scope.cond(1)} AND s.revoked_at IS NULL`, [scope.value]);
            if (n >= MAX_PERSONAL_SITES) return { status: 409, error: `A personal workspace holds up to ${MAX_PERSONAL_SITES} sites.` };
        }
        const secretKey = newSecretKey();
        const { rows } = await db.query(
            `INSERT INTO shield_sites (organisation_id, owner_key, owner_email, label, domains, site_key, secret_hash, secret_prefix, secret_enc)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
            [scope.organisationId, scope.ownerKey, email, cleanLabel(body.label), parsed.domains, newSiteKey(), sha256Hex(secretKey), secretKey.slice(0, 12), encryptSecret(secretKey)]
        );
        return { site: toSite(rows[0]), secretKey };
    }

    if (body.action === "create") {
        const out = await createSite();
        return out.error ? res.status(out.status).json({ error: out.error }) : res.status(200).json(out);
    }

    // First visit without an organisation: open the personal workspace and,
    // when the form already has domains, create the first site with it, so
    // sign in → name the site → keys is one round trip.
    if (body.action === "start") {
        if (!scope.ownerKey) return res.status(400).json({ error: "start is for personal workspaces; organisations use create" });
        const { rows: [ws] } = await db.query(
            `INSERT INTO shield_workspaces (owner_key, email) VALUES ($1, $2)
             ON CONFLICT (owner_key) DO UPDATE SET last_seen_at = NOW(), email = COALESCE(EXCLUDED.email, shield_workspaces.email)
             RETURNING (xmax = 0) AS created`,
            [scope.ownerKey, email]
        );
        const workspace = { created: ws.created };
        const sites = await listSites(db, scope);
        if (sites.length || body.domains == null || String(body.domains).trim() === "") {
            return res.status(200).json({ workspace, sites });
        }
        const out = await createSite();
        if (out.error) return res.status(out.status).json({ error: out.error, workspace });
        return res.status(200).json({ workspace, sites: [out.site], site: out.site, secretKey: out.secretKey });
    }

    // What a submission really was, as its site's owner sees it: Shield
    // learns from it (api/_shield-learn.js). Marking a blocked one "not spam"
    // doesn't bring the message back; the site's server already dropped it.
    if (body.action === "feedback") {
        if (!validId(body.eventId)) return res.status(400).json({ error: "Missing event id" });
        const label = body.label ?? null;
        if (![null, "spam", "not-spam"].includes(label)) return res.status(400).json({ error: "label is spam, not-spam or null" });
        const by = email || scope.ownerKey;
        const { rows } = await db.query(
            `UPDATE shield_events e
                SET spam_at = CASE WHEN $3::text = 'spam' THEN COALESCE(e.spam_at, NOW()) END,
                    spam_by = CASE WHEN $3::text = 'spam' THEN $4::text END,
                    not_spam_at = CASE WHEN $3::text = 'not-spam' THEN COALESCE(e.not_spam_at, NOW()) END,
                    not_spam_by = CASE WHEN $3::text = 'not-spam' THEN $4::text END
               FROM shield_sites s
              WHERE e.id = $1 AND e.site_id = s.id AND ${scope.cond(2)} AND e.kind = 'verify'
              RETURNING e.id, e.spam_at, e.not_spam_at`,
            [body.eventId, scope.value, label, label ? by : null]
        );
        if (!rows[0]) return res.status(404).json({ error: "Submission not found" });
        forgetWeights();
        return res.status(200).json({ id: String(rows[0].id), spamAt: rows[0].spam_at, notSpamAt: rows[0].not_spam_at });
    }

    // The older form of feedback, for blocked submissions only.
    if (body.action === "not-spam") {
        if (!validId(body.eventId)) return res.status(400).json({ error: "Missing event id" });
        const { rows } = await db.query(
            `UPDATE shield_events e SET not_spam_at = ${body.undo ? "NULL" : "NOW()"}, not_spam_by = ${body.undo ? "NULL" : "$3"}${body.undo ? "" : ", spam_at = NULL, spam_by = NULL"}
               FROM shield_sites s
              WHERE e.id = $1 AND e.site_id = s.id AND ${scope.cond(2)} AND e.kind = 'verify' AND NOT e.success
              RETURNING e.id, e.not_spam_at`,
            body.undo ? [body.eventId, scope.value] : [body.eventId, scope.value, email || scope.ownerKey]
        );
        forgetWeights();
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

    // The site's pass mark and its per-form ones (Scores page).
    if (body.action === "settings") {
        const passScore = cleanPassScore(body.passScore);
        if (passScore === undefined) return res.status(400).json({ error: "The pass mark is between 0.1 and 0.9." });
        const actionScores = {};
        for (const [name, value] of Object.entries(body.actionScores && typeof body.actionScores === "object" ? body.actionScores : {})) {
            const action = cleanAction(name);
            const v = cleanPassScore(value);
            if (!action || v === undefined) return res.status(400).json({ error: `Invalid pass mark for "${name}".` });
            if (v != null) actionScores[action] = v;
        }
        if (Object.keys(actionScores).length > 50) return res.status(400).json({ error: "At most 50 form actions per site." });
        const { rows } = await db.query(
            `UPDATE shield_sites SET pass_score = $3, action_scores = $4 WHERE ${own} RETURNING *`,
            [body.id, scope.value, passScore, JSON.stringify(actionScores)]);
        return rows[0] ? res.status(200).json({ site: toSite(rows[0]) }) : res.status(404).json({ error: "Site not found" });
    }

    if (body.action === "alerts") {
        const list = (Array.isArray(body.emails) ? body.emails : String(body.emails || "").split(/[\s,;]+/))
            .map((e) => String(e).trim().toLowerCase()).filter(Boolean);
        const emails = [...new Set(list)];
        if (emails.length > 10) return res.status(400).json({ error: "At most 10 email addresses." });
        const bad = emails.find((e) => !EMAIL.test(e));
        if (bad) return res.status(400).json({ error: `"${bad}" isn't an email address.` });
        const { rows } = await db.query(
            `UPDATE shield_sites SET alert_emails = $3, alert_spike = $4, alert_stopped = $5 WHERE ${own} RETURNING *`,
            [body.id, scope.value, emails, body.spike !== false, body.stopped !== false]);
        return rows[0] ? res.status(200).json({ site: toSite(rows[0]) }) : res.status(404).json({ error: "Site not found" });
    }

    if (body.action === "rule-add") {
        if (!RULE_LISTS.includes(body.list) || !RULE_TYPES.includes(body.type)) return res.status(400).json({ error: "Choose allow or block, and a type." });
        if (body.list === "allow" && BLOCK_ONLY_TYPES.has(body.type)) return res.status(400).json({ error: body.type === "network" ? "Networks can only be blocked." : "Phrases can only be blocked." });
        const parsed = cleanRuleValue(body.type, body.value);
        if (parsed.error) return res.status(400).json({ error: parsed.error });
        const { rows: [site] } = await db.query(
            `SELECT (SELECT COUNT(*)::int FROM shield_rules r WHERE r.site_id = shield_sites.id) AS n FROM shield_sites WHERE ${own}`,
            [body.id, scope.value]);
        if (!site) return res.status(404).json({ error: "Site not found" });
        if (site.n >= MAX_RULES_PER_SITE) return res.status(409).json({ error: `A site holds up to ${MAX_RULES_PER_SITE} rules.` });
        const { rows } = await db.query(
            `INSERT INTO shield_rules (site_id, list, type, value, note, created_by) VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (site_id, list, type, value) DO UPDATE SET note = EXCLUDED.note
             RETURNING id, list, type, value, note, created_at`,
            [body.id, body.list, body.type, parsed.value, String(body.note || "").trim().slice(0, 120) || null, email || scope.ownerKey]);
        const r = rows[0];
        return res.status(200).json({ rule: { id: String(r.id), list: r.list, type: r.type, value: r.value, note: r.note, createdAt: r.created_at } });
    }

    if (body.action === "rule-remove") {
        if (!validId(body.ruleId)) return res.status(400).json({ error: "Missing rule id" });
        const { rowCount } = await db.query(
            `DELETE FROM shield_rules r USING shield_sites s
              WHERE r.id = $3 AND r.site_id = s.id AND s.id = $1 AND ${scope.cond(2)}`,
            [body.id, scope.value, body.ruleId]);
        return rowCount ? res.status(200).json({ ok: true }) : res.status(404).json({ error: "Rule not found" });
    }

    // Protected contacts: the sealed form of an address for the site's pages.
    // Any member may: it only works on the site's own domains.
    if (body.action === "seal") {
        const contact = cleanContact(body.value, ["email", "phone"].includes(body.type) ? body.type : null);
        if (contact.error) return res.status(400).json({ error: contact.error });
        const { rows } = await db.query(`SELECT id FROM shield_sites WHERE ${own}`, [body.id, scope.value]);
        if (!rows[0]) return res.status(404).json({ error: "Site not found" });
        return res.status(200).json({ contact: { ...contact, sealed: sealContact(rows[0].id, contact) } });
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
