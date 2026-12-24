import { getPool } from "./_db.js";
import { requireMember, PLATFORM_ORGANISATION } from "./_member-auth.js";
import { normalizeBannerDomain } from "./_banner-domain.js";
import { readJurisdictionForBanner } from "./_jurisdiction.js";
import { bannerLegalBasis, ensureLegalBasisTables, readLegalBasis, saveLegalBasis, validateMatrix, validateServices } from "./_legal-basis.js";

/**
 * /api/legal-basis — the organisation's Legal Basis Tracking settings.
 *
 * GET                    → { matrix, services, banner, updated_at, updated_by }
 * POST { matrix, services } → the same, after saving
 * GET ?organisation=ID (no login) → { legalBasis: { services, purposes }, jurisdiction } — the block for that
 *   organisation's config.js, and what banner-legal-basis.php serves (jurisdiction: see _jurisdiction.js).
 *   It's public anyway once it's in config.js, and holds no customer data.
 *
 * ?client=DOMAIN (GET and POST): the settings of the organisation that owns DOMAIN, so
 *   Intastellar Solutions (organisation 1) can set them up on a client's behalf. Only its
 *   members may use it, and the owner comes from organisation_domains through the PHP
 *   server's domain-owner endpoint, which checks the same login again, never from the
 *   browser. The answer then carries client: { domain, organisationId }.
 *
 * Headers: Authorization (Bearer), Organisation, X-User-Email
 */
const OWNER_URL = "https://apis.intastellarsolutions.com/analytics/settings/domain-owner";

/**
 * What domain-owner.php answered, as { organisationId } or { status, error }.
 * Anything but a positive organisation id is an error, so a PHP warning page or a bare
 * "Err_Token_Not_Found" can never pick an organisation.
 */
export function ownerResult(status, text) {
    let body = null;
    try { body = JSON.parse(text); } catch { /* not JSON */ }
    const id = parseInt(body?.organisationId, 10);
    if (status === 200 && id > 0) return { organisationId: id };
    if (status === 404) return { status: 404, error: body?.error || "That domain isn't registered to any organisation" };
    if (status === 403) return { status: 403, error: body?.error || "Only Intastellar Solutions can change another organisation's settings" };
    const REASONS = { "no-db-config": "db-config.php is missing next to domain-owner.php", "db-connect": "the login in db-config.php was refused" };
    const detail = typeof body?.error === "string" ? body.error + (REASONS[body.reason] ? ` (${REASONS[body.reason]})` : "") : typeof body === "string" ? body : String(text || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
    return { status: 502, error: `The domain's organisation couldn't be looked up${detail ? `: ${detail}` : ` (the server answered ${status})`}` };
}

/** Why the signed-in member may not open a client's settings, or null when they may. */
export function clientAccessError(signedIn) {
    return signedIn.organisationId === PLATFORM_ORGANISATION ? null : { status: 403, error: "Only Intastellar Solutions can change another organisation's settings" };
}

/** The organisation that owns `domain`, asked as the signed-in admin. */
async function clientOrganisation(req, signedIn, domain, fetchImpl = fetch) {
    const wanted = normalizeBannerDomain(domain);
    if (!wanted) return { status: 400, error: "Choose a client domain" };
    try {
        const response = await fetchImpl(OWNER_URL, {
            method: "POST",
            headers: { Authorization: req.headers.authorization, "X-User-Email": signedIn.email, "Content-Type": "application/json" },
            body: JSON.stringify({ domain: wanted }),
            signal: AbortSignal.timeout(15000),
        });
        return ownerResult(response.status, await response.text());
    } catch (err) {
        return { status: 502, error: `The domain's organisation couldn't be looked up (${err.message})` };
    }
}
const ALLOWED_ORIGINS = [
    "https://www.intastellarconsents.com",
    "https://www.consentsmanagement.com",
    "https://consentsplatform.com",
    "http://localhost:8080",
    "http://localhost:3000",
];

const SYNC_URL = "https://apis.intastellarsolutions.com/analytics/settings/legal-basis-sync";

const view = (stored) => ({ ...stored, banner: bannerLegalBasis(stored.services, stored.matrix) });

/**
 * What legal-basis-sync.php answered, as { ok, updated, skipped } or { ok: false, error, status, detail }.
 * Only a JSON object with an updated list counts as done: PHP can answer 200 with a warning
 * page or a bare "Err_Token_Not_Found", and that must not read as a successful update.
 * detail is the start of what the server sent, markup stripped, so the cause is visible.
 */
export function syncResult(status, text) {
    let body = null;
    try { body = JSON.parse(text); } catch { /* not JSON */ }
    if (status >= 200 && status < 300 && body && typeof body === "object" && Array.isArray(body.updated)) {
        return { ok: true, updated: body.updated, skipped: Array.isArray(body.skipped) ? body.skipped : [] };
    }
    const detail = String(text || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").replace(/ :/g, ":").trim().slice(0, 500);
    const error = (body && typeof body === "object" && typeof body.error === "string" && body.error)
        || (typeof body === "string" && body)
        // A login code the old PHP auth prints ("Err_Token_Not_Found"), else the PHP error itself
        || detail.match(/"(Err_[A-Za-z_]+)"/)?.[1]
        || detail.match(/(?:Fatal error|Parse error): (?:Uncaught Error: )?(.+?)(?= in \/| \(include_path|$)/)?.[0]
        || detail.match(/Warning: (.+?)(?= in \/|$)/)?.[0]
        || `The banner server answered ${status} without saying what happened`;
    return { ok: false, status, error, ...(detail ? { detail } : {}) };
}

/** Has the PHP server rewrite the legal basis block in the organisation's config.js files, as the signed-in user. */
async function syncBannerConfigs(req, member) {
    try {
        const response = await fetch(SYNC_URL, {
            method: "POST",
            headers: { Authorization: req.headers.authorization, "X-User-Email": member.email, "Content-Type": "application/json" },
            body: JSON.stringify({ organisationId: member.organisationId }),
            signal: AbortSignal.timeout(20000),
        });
        const result = syncResult(response.status, await response.text());
        if (!result.ok) console.error("[legal-basis] sync", result.status, result.error, result.detail || "");
        return result;
    } catch (err) {
        console.error("[legal-basis] sync", err.message);
        return { ok: false, error: err.name === "TimeoutError" ? "The banner server didn't answer within 20 seconds" : `The banner server couldn't be reached (${err.message})` };
    }
}

export default async function handler(req, res) {
    const origin = req.headers.origin || "";
    if (ALLOWED_ORIGINS.includes(origin)) res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Organisation, Content-Type, X-User-Email");
    if (req.method === "OPTIONS") return res.status(204).end();
    if (req.method !== "GET" && req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

    const db = getPool();
    try {
        await ensureLegalBasisTables(db);

        if (req.method === "GET" && req.query.organisation) {
            const organisationId = parseInt(req.query.organisation, 10);
            if (!organisationId) return res.status(400).json({ error: "Invalid organisation" });
            const { services, matrix } = await readLegalBasis(db, organisationId);
            // Read by legal-basis-sync.php right after a save, so a cached copy would write the old services.
            res.setHeader("Cache-Control", "no-store");
            // Jurisdiction Configuration travels with it, so the banner gets both in one request
            const jurisdiction = await readJurisdictionForBanner(db, organisationId);
            return res.json({ legalBasis: bannerLegalBasis(services, matrix), jurisdiction });
        }

        const signedIn = await requireMember(req);
        if (signedIn.error) return res.status(signedIn.status).json({ error: signedIn.error });
        res.setHeader("Cache-Control", "private, no-store");

        // Acting for a client: same login, the client's organisation
        let member = signedIn;
        let client = null;
        if (req.query.client) {
            const denied = clientAccessError(signedIn);
            if (denied) return res.status(denied.status).json({ error: denied.error });
            const owner = await clientOrganisation(req, signedIn, req.query.client);
            if (owner.error) return res.status(owner.status).json({ error: owner.error });
            member = { ...signedIn, organisationId: owner.organisationId };
            client = { domain: normalizeBannerDomain(req.query.client), organisationId: owner.organisationId };
        }

        if (req.method === "POST") {
            const matrix = validateMatrix(req.body?.matrix);
            if (matrix.error) return res.status(400).json({ error: matrix.error });
            const services = validateServices(req.body?.services);
            if (services.error) return res.status(400).json({ error: services.error });
            await saveLegalBasis(db, member.organisationId, { matrix: matrix.matrix, services: services.services }, member.email);
            return res.json({ ...view(await readLegalBasis(db, member.organisationId)), client, sync: await syncBannerConfigs(req, member) });
        }
        return res.json({ ...view(await readLegalBasis(db, member.organisationId)), client });
    } catch (err) {
        console.error("[legal-basis]", err.message);
        return res.status(500).json({ error: "Could not load the legal basis settings" });
    }
}
