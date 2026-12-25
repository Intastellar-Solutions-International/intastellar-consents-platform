import { organisationHasPlan } from "./_stripe.js";
import { normalizeBannerDomain } from "./_banner-domain.js";

/**
 * Settings for an agency's clients. On Agency Pro, each client is a workspace inside the
 * agency's organisation (workspaces live on the PHP API), and Legal Basis and Jurisdiction can
 * be set per workspace. A workspace without its own setting uses the agency's.
 *
 * The banner asks by domain (legal-basis?organisation=&domain=), so each row keeps the
 * workspace's domains as they were when its settings were last opened or saved. Only rows of
 * the organisation that owns the domain are consulted, so a workspace can't claim someone
 * else's site.
 */
const WORKSPACES_URL = "https://apis.intastellarsolutions.com/analytics/settings/workspaces/v1/list-workspaces";
export const CLIENT_SETTING_KINDS = ["legal_basis", "jurisdiction"];

let ready = false;
export async function ensureClientSettingsTable(db) {
    if (ready) return;
    await db.query(`
        CREATE TABLE IF NOT EXISTS client_settings (
            organisation_id BIGINT      NOT NULL,
            workspace_id    BIGINT      NOT NULL,
            workspace_name  TEXT,
            domains         TEXT[]      NOT NULL DEFAULT '{}',
            legal_basis     JSONB,
            jurisdiction    JSONB,
            updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_by      TEXT,
            PRIMARY KEY (organisation_id, workspace_id)
        )
    `);
    await db.query(`CREATE INDEX IF NOT EXISTS idx_client_settings_domains ON client_settings USING GIN (domains)`);
    ready = true;
}

/** A workspace from list-workspaces as { id, name, domains }, or null when it isn't one. */
export function workspaceView(raw) {
    const id = parseInt(raw?.id, 10);
    if (!(id > 0)) return null;
    const domains = (Array.isArray(raw.domains) ? raw.domains : [])
        .map((d) => normalizeBannerDomain(typeof d === "string" ? d : d?.domain))
        .filter(Boolean);
    return { id, name: String(raw.name || `Workspace ${id}`).slice(0, 200), domains: [...new Set(domains)].sort() };
}

/**
 * The agency's workspace `workspaceId`, as { workspace } or { status, error }. Agency Pro only,
 * and the workspace must be in the signed-in member's organisation: the PHP API lists that
 * organisation's workspaces for the same login, so an ID from the browser alone proves nothing.
 */
export async function agencyWorkspace(db, req, member, workspaceId, { fetchImpl = fetch, hasPlan = organisationHasPlan } = {}) {
    const id = parseInt(workspaceId, 10);
    if (!(id > 0)) return { status: 400, error: "Choose a client" };
    if (!(await hasPlan(db, member.organisationId, "agency-pro").catch(() => false))) {
        return { status: 403, error: "Settings for clients are part of the Agency Pro plan", code: "plan_required" };
    }
    let list;
    try {
        const response = await fetchImpl(WORKSPACES_URL, {
            headers: { Authorization: req.headers.authorization, Organisation: String(member.organisationId) },
            signal: AbortSignal.timeout(15000),
        });
        list = await response.json().catch(() => null);
        if (!response.ok || !Array.isArray(list?.workspaces)) {
            return { status: 502, error: `Your clients couldn't be loaded${list?.error ? `: ${list.error}` : ` (the server answered ${response.status})`}` };
        }
    } catch (err) {
        return { status: 502, error: `Your clients couldn't be loaded (${err.message})` };
    }
    const workspace = workspaceView(list.workspaces.find((w) => parseInt(w?.id, 10) === id));
    return workspace ? { workspace } : { status: 404, error: "That client isn't one of your workspaces" };
}

export async function readClientSettings(db, organisationId, workspaceId) {
    const { rows } = await db.query(`SELECT * FROM client_settings WHERE organisation_id = $1 AND workspace_id = $2`, [organisationId, workspaceId]);
    return rows[0] || null;
}

/** Keeps the stored name and domains in step with the workspace, without touching its settings. */
export async function refreshClientWorkspace(db, organisationId, workspace) {
    await db.query(
        `UPDATE client_settings SET workspace_name = $3, domains = $4 WHERE organisation_id = $1 AND workspace_id = $2`,
        [organisationId, workspace.id, workspace.name, workspace.domains]
    );
}

/** Saves one kind of setting for a workspace; null goes back to the agency's own. */
export async function saveClientSetting(db, organisationId, workspace, kind, value, email) {
    if (!CLIENT_SETTING_KINDS.includes(kind)) throw new Error(`Unknown client setting ${kind}`);
    await db.query(
        `INSERT INTO client_settings (organisation_id, workspace_id, workspace_name, domains, ${kind}, updated_at, updated_by)
         VALUES ($1, $2, $3, $4, $5, NOW(), $6)
         ON CONFLICT (organisation_id, workspace_id) DO UPDATE
            SET workspace_name = EXCLUDED.workspace_name, domains = EXCLUDED.domains, ${kind} = EXCLUDED.${kind},
                updated_at = NOW(), updated_by = EXCLUDED.updated_by`,
        [organisationId, workspace.id, workspace.name, workspace.domains, value === null ? null : JSON.stringify(value), email]
    );
}

/** The settings of the organisation's client workspace that has `domain`, or null. */
export async function clientSettingsForDomain(db, organisationId, domain) {
    const wanted = normalizeBannerDomain(domain);
    if (!wanted) return null;
    try {
        const { rows } = await db.query(
            `SELECT workspace_id, legal_basis, jurisdiction FROM client_settings
              WHERE organisation_id = $1 AND domains @> ARRAY[$2]::text[]
              ORDER BY updated_at DESC LIMIT 1`,
            [organisationId, wanted]
        );
        return rows[0] || null;
    } catch {
        // No table yet: nobody has set anything for a client
        return null;
    }
}
