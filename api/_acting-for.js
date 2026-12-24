import { PLATFORM_ORGANISATION } from "./_member-auth.js";
import { normalizeBannerDomain } from "./_banner-domain.js";

/**
 * Intastellar Solutions (organisation 1) may open a client's settings on its behalf with
 * ?client=DOMAIN, on Legal Basis and Jurisdiction. Only its members may, and the owner comes
 * from organisation_domains through the PHP server's domain-owner endpoint, which checks the
 * same login again, never from the browser.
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

/**
 * The organisation a request works on: { member, client } where member is the signed-in
 * member, or the same login set to the client's organisation, and client is
 * { domain, organisationId } or null; or { status, error }.
 */
export async function actingFor(req, signedIn, fetchImpl = fetch) {
    if (!req.query?.client) return { member: signedIn, client: null };
    const denied = clientAccessError(signedIn);
    if (denied) return denied;
    const owner = await clientOrganisation(req, signedIn, req.query.client, fetchImpl);
    if (owner.error) return owner;
    return {
        member: { ...signedIn, organisationId: owner.organisationId },
        client: { domain: normalizeBannerDomain(req.query.client), organisationId: owner.organisationId },
    };
}
