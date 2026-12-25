import { getPool } from "./_db.js";
import { requireMember } from "./_member-auth.js";
import { actingFor } from "./_acting-for.js";
import { readJurisdictionForBanner, jurisdictionForBanner } from "./_jurisdiction.js";
import { ensureClientSettingsTable, agencyWorkspace, readClientSettings, refreshClientWorkspace, saveClientSetting, clientSettingsForDomain } from "./_client-settings.js";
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
 * GET ?organisation=ID&domain=DOMAIN: the same, with the settings of the agency client
 *   (workspace) that has DOMAIN where it has its own (see _client-settings.js).
 *
 * ?workspace=ID (GET and POST, Agency Pro): the settings of one of the agency's clients. GET
 *   answers with the agency's own when the client has none yet (workspace.own: false);
 *   POST { reset: true } goes back to the agency's. The answer carries workspace: { id, name, domains, own }.
 *
 * ?client=DOMAIN (GET and POST): the settings of the organisation that owns DOMAIN, so
 *   Intastellar Solutions (organisation 1) can set them up on a client's behalf. Only its
 *   members may use it, and the owner comes from organisation_domains through the PHP
 *   server's domain-owner endpoint, which checks the same login again, never from the
 *   browser. The answer then carries client: { domain, organisationId }.
 *
 * Headers: Authorization (Bearer), Organisation, X-User-Email
 */

export { ownerResult, clientAccessError } from "./_acting-for.js";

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
            // Read by legal-basis-sync.php right after a save, so a cached copy would write the old services.
            res.setHeader("Cache-Control", "no-store");
            // An agency's client with its own settings, else the organisation's
            const client = req.query.domain ? await clientSettingsForDomain(db, organisationId, req.query.domain) : null;
            const { services, matrix } = client?.legal_basis || await readLegalBasis(db, organisationId);
            // Jurisdiction Configuration travels with it, so the banner gets both in one request
            const jurisdiction = client?.jurisdiction ? jurisdictionForBanner(client.jurisdiction) : await readJurisdictionForBanner(db, organisationId);
            return res.json({ legalBasis: bannerLegalBasis(services || [], matrix || {}), jurisdiction });
        }

        const signedIn = await requireMember(req);
        if (signedIn.error) return res.status(signedIn.status).json({ error: signedIn.error });
        res.setHeader("Cache-Control", "private, no-store");

        // Acting for a client: same login, the client's organisation
        const acting = await actingFor(req, signedIn);
        if (acting.error) return res.status(acting.status).json({ error: acting.error });
        const { member, client } = acting;

        // One of an agency's clients (Agency Pro): its own settings, or the agency's until it has some
        if (req.query.workspace) {
            await ensureClientSettingsTable(db);
            const found = await agencyWorkspace(db, req, member, req.query.workspace);
            if (found.error) return res.status(found.status).json({ error: found.error, ...(found.code ? { code: found.code } : {}) });
            const { workspace } = found;
            if (req.method === "POST") {
                if (req.body?.reset === true) {
                    await saveClientSetting(db, member.organisationId, workspace, "legal_basis", null, member.email);
                } else {
                    const matrix = validateMatrix(req.body?.matrix);
                    if (matrix.error) return res.status(400).json({ error: matrix.error });
                    const services = validateServices(req.body?.services);
                    if (services.error) return res.status(400).json({ error: services.error });
                    await saveClientSetting(db, member.organisationId, workspace, "legal_basis", { matrix: matrix.matrix, services: services.services }, member.email);
                }
            } else {
                await refreshClientWorkspace(db, member.organisationId, workspace);
            }
            const own = (await readClientSettings(db, member.organisationId, workspace.id))?.legal_basis;
            const shown = own ? { ...own, updated_at: null, updated_by: null } : await readLegalBasis(db, member.organisationId);
            return res.json({
                ...view(shown),
                workspace: { ...workspace, own: Boolean(own) },
                ...(req.method === "POST" ? { sync: await syncBannerConfigs(req, member) } : {}),
            });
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
