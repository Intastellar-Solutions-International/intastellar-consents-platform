import { getPool } from "./_db.js";
import { requireMember } from "./_member-auth.js";
import { actingFor } from "./_acting-for.js";
import { validateJurisdictionConfig } from "./_jurisdiction.js";
import { ensureClientSettingsTable, agencyWorkspace, readClientSettings, refreshClientWorkspace, saveClientSetting } from "./_client-settings.js";
/**
 * GET  /api/jurisdiction-config  — fetch org's saved jurisdiction config
 * POST /api/jurisdiction-config  — save org's jurisdiction config
 * ?client=DOMAIN (GET and POST): the settings of the organisation that owns DOMAIN, for
 *   Intastellar Solutions acting on a client's behalf (see _acting-for.js). The answer then
 *   carries client: { domain, organisationId }.
 * ?workspace=ID (GET and POST, Agency Pro): one of the agency's clients. GET answers with the
 *   agency's settings while the client has none (workspace.own: false); POST { reset: true }
 *   goes back to them. The answer carries workspace: { id, name, domains, own }.
 *
 * Headers:
 *   Authorization  Bearer <token>
 *   Organisation   <organisation_id>
 *   X-User-Email   the signed-in user
 *
 * Table DDL (auto-created on first request):
 *   CREATE TABLE IF NOT EXISTS jurisdiction_config (
 *     organisation_id INTEGER PRIMARY KEY,
 *     managed         BOOLEAN NOT NULL DEFAULT false,
 *     config          JSONB NOT NULL DEFAULT '{}',
 *     updated_at      TIMESTAMPTZ DEFAULT NOW()
 *   );
 */
let tableReady = false;
async function ensureTable(db) {
    if (tableReady) return;
    await db.query(`
        CREATE TABLE IF NOT EXISTS jurisdiction_config (
            organisation_id INTEGER PRIMARY KEY,
            managed         BOOLEAN NOT NULL DEFAULT false,
            config          JSONB NOT NULL DEFAULT '{}',
            updated_at      TIMESTAMPTZ DEFAULT NOW()
        );
    `);
    tableReady = true;
}

const ALLOWED_ORIGINS = [
    "https://www.intastellarconsents.com",
    "https://www.consentsmanagement.com",
    "https://consentsplatform.com",
    "http://localhost:8080",
    "http://localhost:3000",
];

function setCors(req, res) {
    const origin = req.headers.origin || "";
    if (ALLOWED_ORIGINS.includes(origin)) {
        res.setHeader("Access-Control-Allow-Origin", origin);
    }
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Organisation, Content-Type, X-User-Email");
    res.setHeader("Access-Control-Max-Age", "86400");
}

export default async function handler(req, res) {
    setCors(req, res);
    if (req.method === "OPTIONS") return res.status(204).end();
    if (req.method !== "GET" && req.method !== "POST") {
        res.setHeader("Allow", "GET, POST, OPTIONS");
        return res.status(405).json({ error: "Method not allowed" });
    }

    const signedIn = await requireMember(req);
    if (signedIn.error) return res.status(signedIn.status).json({ error: signedIn.error });
    res.setHeader("Cache-Control", "private, no-store");
    const acting = await actingFor(req, signedIn);
    if (acting.error) return res.status(acting.status).json({ error: acting.error });
    const { member, client } = acting;

    const db = getPool();
    try {
        await ensureTable(db);

        // One of an agency's clients (Agency Pro): its own settings, or the agency's until it has some
        if (req.query.workspace) {
            await ensureClientSettingsTable(db);
            const found = await agencyWorkspace(db, req, member, req.query.workspace);
            if (found.error) return res.status(found.status).json({ error: found.error, ...(found.code ? { code: found.code } : {}) });
            const { workspace } = found;
            if (req.method === "POST") {
                if (req.body?.reset === true) {
                    await saveClientSetting(db, member.organisationId, workspace, "jurisdiction", null, member.email);
                } else {
                    const saved = validateJurisdictionConfig(req.body);
                    if (saved.error) return res.status(400).json({ error: saved.error });
                    await saveClientSetting(db, member.organisationId, workspace, "jurisdiction", saved, member.email);
                }
            } else {
                await refreshClientWorkspace(db, member.organisationId, workspace);
            }
            const own = (await readClientSettings(db, member.organisationId, workspace.id))?.jurisdiction;
            const agency = own ? null : (await db.query(`SELECT managed, config FROM jurisdiction_config WHERE organisation_id = $1`, [member.organisationId])).rows[0];
            const shown = own || agency || {};
            return res.json({ managed: Boolean(shown.managed), config: shown.config || {}, client: null, workspace: { ...workspace, own: Boolean(own) }, ...(req.method === "POST" ? { ok: true } : {}) });
        }

        if (req.method === "POST") {
            const saved = validateJurisdictionConfig(req.body);
            if (saved.error) return res.status(400).json({ error: saved.error });
            await db.query(
                `INSERT INTO jurisdiction_config (organisation_id, managed, config, updated_at)
                 VALUES ($1, $2, $3, NOW())
                 ON CONFLICT (organisation_id) DO UPDATE
                   SET managed = EXCLUDED.managed,
                       config  = EXCLUDED.config,
                       updated_at = NOW()`,
                [member.organisationId, saved.managed, JSON.stringify(saved.config)]
            );
        }
        const { rows } = await db.query(`SELECT managed, config FROM jurisdiction_config WHERE organisation_id = $1`, [member.organisationId]);
        return res.json({ managed: Boolean(rows[0]?.managed), config: rows[0]?.config || {}, client, ...(req.method === "POST" ? { ok: true } : {}) });
    } catch (err) {
        console.error("[jurisdiction-config] Error:", err.message);
        return res.status(500).json({ error: "Internal server error" });
    }
}
