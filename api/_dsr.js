/**
 * Data subject requests: deadlines, the allowed workflow steps, storage and
 * retention. Free of request handling so the rules can be tested directly.
 */
export const REQUEST_TYPES = [
    { id: "access", label: "Access" },
    { id: "rectification", label: "Rectification" },
    { id: "erasure", label: "Erasure" },
    { id: "portability", label: "Portability" },
    { id: "restriction", label: "Restriction of processing" },
    { id: "objection", label: "Objection to processing" },
    { id: "withdraw_consent", label: "Withdrawal of consent" },
    { id: "opt_out", label: "Opt-out of sale / share" },
];

// GDPR counts in calendar months (Art. 12(3)); the others in days. Extensions
// are listed only where the law provides a fixed one.
const US_STATE = { days: 45, extendDays: 45 };
export const DEADLINE_RULES = {
    GDPR: { months: 1, extendMonths: 2 },
    UK_GDPR: { months: 1, extendMonths: 2 },
    LGPD: { days: 15 },
    PDPA: { days: 30 },
    POPIA: { days: 30 },
    CCPA: US_STATE, CDPA: US_STATE, CPA: US_STATE, UCPA: US_STATE, CTDPA: US_STATE,
    APA: { days: 30 },
    PDPL: { days: 30 },
    PIPEDA: { days: 30, extendDays: 30 },
    LAW25: { days: 30 },
};

const CLOSED = new Set(["completed", "rejected"]);
// EDPB guidance allows a pause while identity is reasonably in doubt. California's
// rules say the time limit runs regardless of verification, so this isn't offered everywhere.
const PAUSABLE = new Set(["GDPR", "UK_GDPR"]);
export const canPauseClock = (request) => PAUSABLE.has(request.regulation) && !CLOSED.has(request.status) && !request.paused_at && !request.identity_verified_at;
export const IDENTITY_METHODS = [
    { id: "email", label: "Confirmed from their email address" },
    { id: "account", label: "Signed in to their account" },
    { id: "document", label: "Checked an identity document" },
    { id: "other", label: "Another way" },
];
const TYPE_IDS = new Set(REQUEST_TYPES.map((t) => t.id));
const MAX_NAME = 255;
const MAX_TEXT = 4000;
const RETENTION_YEARS = 3;

const endOfDayUtc = (d) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 23, 59, 59));

function addMonths(date, months) {
    const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1));
    const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
    target.setUTCDate(Math.min(date.getUTCDate(), lastDay));
    return target;
}

function addRule(date, months, days) {
    return endOfDayUtc(months ? addMonths(date, months) : new Date(date.getTime() + days * 86400000));
}

/** End of the day the response is due. */
export function dueDate(receivedAt, regulation) {
    const rule = DEADLINE_RULES[regulation] || { days: 30 };
    return addRule(new Date(receivedAt), rule.months, rule.days);
}

/** The latest date an extension may reach, or null when the law sets no fixed extension. */
export function latestExtension(dueAt, regulation) {
    const rule = DEADLINE_RULES[regulation];
    if (!rule?.extendMonths && !rule?.extendDays) return null;
    return addRule(new Date(dueAt), rule.extendMonths, rule.extendDays);
}

const clean = (value, max) => String(value ?? "").trim().slice(0, max);
const isEmail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v)) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));

function validateContact(body) {
    const requester_name = clean(body.requester_name, MAX_NAME) || null;
    const requester_email = clean(body.requester_email, MAX_NAME).toLowerCase() || null;
    const consent_id = clean(body.consent_id, MAX_NAME) || null;
    if (!requester_name && !requester_email && !consent_id) return { error: "Add the requester's name, email or consent ID" };
    if (requester_email && !isEmail(requester_email)) return { error: "That email address doesn't look right" };
    return { requester_name, requester_email, consent_id };
}

/** Cleaned new request, or { error }. The deadline runs from when it was received, which can predate logging it. */
export function validateNewRequest(body, now = Date.now()) {
    const contact = validateContact(body || {});
    if (contact.error) return contact;
    if (!TYPE_IDS.has(body.type)) return { error: "Unknown request type" };
    if (!DEADLINE_RULES[body.regulation]) return { error: "Unknown regulation" };
    if (!isDay(body.received_at)) return { error: "Add the date the request was received" };
    const received_at = new Date(`${body.received_at}T00:00:00Z`);
    if (received_at.getTime() > now + 86400000) return { error: "The received date can't be in the future" };
    return {
        ...contact,
        type: body.type,
        regulation: body.regulation,
        received_at,
        due_at: dueDate(received_at, body.regulation),
        domain: clean(body.domain, MAX_NAME) || null,
        assignee: clean(body.assignee, MAX_NAME) || null,
        notes: clean(body.notes, MAX_TEXT),
    };
}

/** Ends a pause: the days it lasted move the deadline back. */
function resumedClock(current, now) {
    if (!current.paused_at) return {};
    const days = Math.max(0, Math.floor((now.getTime() - new Date(current.paused_at).getTime()) / 86400000));
    const shift = (value) => new Date(new Date(value).getTime() + days * 86400000);
    return {
        due_at: shift(current.due_at),
        ...(current.extended_until ? { extended_until: shift(current.extended_until) } : {}),
        paused_at: null,
        paused_reason: null,
        paused_days: (current.paused_days || 0) + days,
    };
}

/**
 * One workflow step on a stored request. Returns { patch, action, detail } or
 * { error }. Personal values stay out of `detail`; it only names what changed.
 */
export function applyAction(current, body, now = new Date()) {
    if (current.anonymized_at) return { error: "This request has been anonymised and can't be changed" };
    const closed = CLOSED.has(current.status);
    const action = body?.action;
    const toldOn = (value) => isDay(value) && Date.parse(`${value}T00:00:00Z`) <= now.getTime() + 86400000;
    const needOpen = ["start", "verify_identity", "extend", "complete", "reject", "pause_clock", "resume_clock"];
    if (needOpen.includes(action) && closed) return { error: "This request is closed. Reopen it first." };

    if (action === "start") {
        if (current.status !== "pending") return { error: "This request has already been started" };
        if (!current.assignee) return { error: "Assign someone under Details before starting, so it's clear who owns it." };
        return { patch: { status: "in_progress" }, action, detail: { from: "pending", to: "in_progress" } };
    }
    if (action === "verify_identity") {
        if (current.identity_verified_at) return { error: "Identity is already verified" };
        if (!IDENTITY_METHODS.some((m) => m.id === body.method)) return { error: "Choose how identity was verified" };
        const note = clean(body.note, MAX_TEXT);
        if (!note) return { error: "Record what was checked" };
        return { patch: { identity_verified_at: now, identity_method: body.method, identity_note: note, identity_verified_by: clean(body.actor, MAX_NAME) || null, ...resumedClock(current, now) }, action, detail: { method: body.method } };
    }
    if (action === "pause_clock") {
        if (!canPauseClock(current)) return { error: "The deadline can't be paused for this request" };
        const reason = clean(body.reason, MAX_TEXT);
        if (!reason) return { error: "Record what you asked them for" };
        if (!toldOn(body.notified_on)) return { error: "Add the date you asked them" };
        return { patch: { paused_at: new Date(`${body.notified_on}T00:00:00Z`), paused_reason: reason }, action, detail: { asked_on: body.notified_on } };
    }
    if (action === "resume_clock") {
        if (!current.paused_at) return { error: "The deadline isn't paused" };
        const patch = resumedClock(current, now);
        return { patch, action, detail: { days_added: patch.paused_days - (current.paused_days || 0) } };
    }
    if (action === "extend") {
        if (current.extended_until) return { error: "This deadline has already been extended" };
        const limit = latestExtension(current.due_at, current.regulation);
        if (!limit) return { error: "This regulation has no fixed extension" };
        const reason = clean(body.reason, MAX_TEXT);
        if (!reason) return { error: "Add the reason for the extension" };
        if (!isDay(body.extended_until)) return { error: "Choose the new deadline" };
        const extended_until = endOfDayUtc(new Date(`${body.extended_until}T00:00:00Z`));
        if (extended_until <= new Date(current.due_at)) return { error: "The new deadline must be after the current one" };
        if (extended_until > limit) return { error: "That is later than the law allows" };
        if (!toldOn(body.notified_on)) return { error: "Add the date the requester was told about the extension" };
        return { patch: { extended_until, extension_reason: reason, extension_notified_on: body.notified_on }, action, detail: { extended_until: extended_until.toISOString() } };
    }
    if (action === "complete") {
        const outcome = clean(body.outcome, MAX_TEXT);
        if (!outcome) return { error: "Record what was done" };
        if (!toldOn(body.notified_on)) return { error: "Add the date the requester was told" };
        return { patch: { status: "completed", outcome, rejection_reason: null, requester_notified_on: body.notified_on, complaint_notice_given: false, closed_at: now, paused_at: null, paused_reason: null }, action, detail: { from: current.status, to: "completed" } };
    }
    if (action === "reject") {
        const reason = clean(body.reason, MAX_TEXT);
        if (!reason) return { error: "Record why the request was rejected" };
        if (!toldOn(body.notified_on)) return { error: "Add the date the requester was told" };
        if (body.complaint_notice !== true) return { error: "Confirm the requester was told they can complain to a supervisory authority" };
        return { patch: { status: "rejected", rejection_reason: reason, outcome: null, requester_notified_on: body.notified_on, complaint_notice_given: true, closed_at: now, paused_at: null, paused_reason: null }, action, detail: { from: current.status, to: "rejected" } };
    }
    if (action === "reopen") {
        if (!closed) return { error: "This request is already open" };
        return { patch: { status: "in_progress", closed_at: null }, action, detail: { from: current.status, to: "in_progress" } };
    }
    if (action === "mark_test") {
        return { patch: { is_test: body.is_test === true }, action, detail: { is_test: body.is_test === true } };
    }
    if (action === "update") {
        const contact = validateContact({ ...current, ...body });
        if (contact.error) return contact;
        const next = {
            ...contact,
            domain: "domain" in body ? clean(body.domain, MAX_NAME) || null : current.domain ?? null,
            assignee: "assignee" in body ? clean(body.assignee, MAX_NAME) || null : current.assignee ?? null,
            notes: "notes" in body ? clean(body.notes, MAX_TEXT) : current.notes ?? "",
        };
        const patch = Object.fromEntries(Object.entries(next).filter(([k, v]) => v !== (current[k] ?? (k === "notes" ? "" : null))));
        if (!Object.keys(patch).length) return { error: "Nothing changed" };
        return { patch, action, detail: { changed: Object.keys(patch) } };
    }
    return { error: "Unknown action" };
}

/** What the API returns for a row: the deadline in force and whether it has passed. */
export function requestView(row, now = Date.now()) {
    const effective_due_at = row.extended_until || row.due_at;
    return { ...row, effective_due_at, paused: Boolean(row.paused_at), can_pause: canPauseClock(row), overdue: !row.paused_at && !CLOSED.has(row.status) && new Date(effective_due_at).getTime() < now, is_new: !row.first_opened_at && !CLOSED.has(row.status) };
}

let ready = false;
export async function ensureDsrTables(db) {
    if (ready) return;
    await db.query(`
        CREATE TABLE IF NOT EXISTS dsr_requests (
            id                   BIGSERIAL PRIMARY KEY,
            organisation_id      INTEGER NOT NULL,
            domain               TEXT,
            requester_name       TEXT,
            requester_email      TEXT,
            consent_id           TEXT,
            type                 TEXT NOT NULL,
            regulation           TEXT NOT NULL,
            status               TEXT NOT NULL DEFAULT 'pending',
            received_at          TIMESTAMPTZ NOT NULL,
            due_at               TIMESTAMPTZ NOT NULL,
            extended_until       TIMESTAMPTZ,
            extension_reason     TEXT,
            assignee             TEXT,
            identity_verified_at TIMESTAMPTZ,
            outcome              TEXT,
            rejection_reason     TEXT,
            notes                TEXT NOT NULL DEFAULT '',
            closed_at            TIMESTAMPTZ,
            anonymized_at        TIMESTAMPTZ,
            created_by           TEXT,
            created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);
    await db.query(`CREATE INDEX IF NOT EXISTS idx_dsr_requests_org ON dsr_requests (organisation_id, received_at DESC)`);
    await db.query(`
        CREATE TABLE IF NOT EXISTS dsr_events (
            id              BIGSERIAL PRIMARY KEY,
            request_id      BIGINT NOT NULL REFERENCES dsr_requests (id) ON DELETE CASCADE,
            organisation_id INTEGER NOT NULL,
            actor           TEXT,
            action          TEXT NOT NULL,
            detail          JSONB NOT NULL DEFAULT '{}',
            created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);
    await db.query(`CREATE INDEX IF NOT EXISTS idx_dsr_events_request ON dsr_events (request_id, created_at)`);
    await db.query(`ALTER TABLE dsr_requests ADD COLUMN IF NOT EXISTS source TEXT`);
    // What the person sent through the public form (follow-up, contact, made for someone else, message)
    await db.query(`ALTER TABLE dsr_requests ADD COLUMN IF NOT EXISTS submission JSONB`);
    // The temporary default marks every existing request as already seen; new ones start empty.
    await db.query(`ALTER TABLE dsr_requests ADD COLUMN IF NOT EXISTS first_opened_at TIMESTAMPTZ DEFAULT NOW()`);
    await db.query(`ALTER TABLE dsr_requests ALTER COLUMN first_opened_at DROP DEFAULT`);
    await db.query(`
        ALTER TABLE dsr_requests
            ADD COLUMN IF NOT EXISTS is_test BOOLEAN NOT NULL DEFAULT FALSE,
            ADD COLUMN IF NOT EXISTS paused_at TIMESTAMPTZ,
            ADD COLUMN IF NOT EXISTS paused_reason TEXT,
            ADD COLUMN IF NOT EXISTS paused_days INTEGER NOT NULL DEFAULT 0,
            ADD COLUMN IF NOT EXISTS identity_method TEXT,
            ADD COLUMN IF NOT EXISTS identity_note TEXT,
            ADD COLUMN IF NOT EXISTS identity_verified_by TEXT,
            ADD COLUMN IF NOT EXISTS extension_notified_on DATE,
            ADD COLUMN IF NOT EXISTS requester_notified_on DATE,
            ADD COLUMN IF NOT EXISTS complaint_notice_given BOOLEAN NOT NULL DEFAULT FALSE
    `);
    await db.query(`
        CREATE TABLE IF NOT EXISTS dsr_vendor_notifications (
            id              BIGSERIAL PRIMARY KEY,
            request_id      BIGINT NOT NULL REFERENCES dsr_requests (id) ON DELETE CASCADE,
            organisation_id INTEGER NOT NULL,
            vendor          TEXT NOT NULL,
            status          TEXT NOT NULL DEFAULT 'to_notify',
            notified_at     TIMESTAMPTZ,
            method          TEXT,
            contact         TEXT,
            note            TEXT NOT NULL DEFAULT '',
            privacy_url     TEXT,
            deletion_ref    TEXT,
            updated_by      TEXT,
            updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            UNIQUE (request_id, vendor)
        )
    `);
    await db.query(`ALTER TABLE dsr_vendor_notifications ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'vendor'`);
    await db.query(`
        CREATE TABLE IF NOT EXISTS dsr_vendor_credentials (
            organisation_id INTEGER NOT NULL,
            adapter         TEXT NOT NULL,
            ciphertext      TEXT NOT NULL,
            config          JSONB NOT NULL DEFAULT '{}',
            updated_by      TEXT,
            updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY (organisation_id, adapter)
        )
    `);
    await db.query(`
        CREATE TABLE IF NOT EXISTS dsr_public_forms (
            token              TEXT PRIMARY KEY,
            organisation_id    INTEGER NOT NULL,
            company_name       TEXT NOT NULL,
            domain             TEXT,
            notify_email       TEXT,
            default_regulation TEXT NOT NULL DEFAULT 'GDPR',
            enabled            BOOLEAN NOT NULL DEFAULT TRUE,
            created_by         TEXT,
            created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);
    await db.query(`ALTER TABLE dsr_public_forms ADD COLUMN IF NOT EXISTS logo_data TEXT`);
    await db.query(`ALTER TABLE dsr_public_forms ADD COLUMN IF NOT EXISTS gtm_id TEXT`);
    // Brand colour, theme, corners and font of the public form (api/_dsr-form-design.js)
    await db.query(`ALTER TABLE dsr_public_forms ADD COLUMN IF NOT EXISTS design JSONB`);
    // The organisation's details shown on the form (controller, address, privacy notice…): validateFormDetails
    await db.query(`ALTER TABLE dsr_public_forms ADD COLUMN IF NOT EXISTS details JSONB`);
    await db.query(`
        ALTER TABLE dsr_public_forms
            ADD COLUMN IF NOT EXISTS custom_domain TEXT,
            ADD COLUMN IF NOT EXISTS custom_domain_status TEXT,
            ADD COLUMN IF NOT EXISTS custom_domain_dns JSONB,
            ADD COLUMN IF NOT EXISTS custom_domain_checked_at TIMESTAMPTZ,
            ADD COLUMN IF NOT EXISTS custom_domain_failed_since TIMESTAMPTZ
    `);
    await db.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_dsr_forms_custom_domain ON dsr_public_forms (custom_domain) WHERE custom_domain IS NOT NULL`);
    await db.query(`
        CREATE TABLE IF NOT EXISTS dsr_public_submissions (
            token_hash TEXT PRIMARY KEY,
            form_token TEXT NOT NULL REFERENCES dsr_public_forms (token) ON DELETE CASCADE,
            payload    JSONB NOT NULL,
            ip_hash    TEXT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            expires_at TIMESTAMPTZ NOT NULL
        )
    `);
    ready = true;
}

export async function listRequests(db, organisationId) {
    const { rows } = await db.query(`SELECT * FROM dsr_requests WHERE organisation_id = $1 ORDER BY received_at DESC, id DESC`, [organisationId]);
    return rows.map((r) => requestView(r));
}

export async function getRequest(db, organisationId, id) {
    const { rows } = await db.query(`SELECT * FROM dsr_requests WHERE id = $1 AND organisation_id = $2`, [id, organisationId]);
    if (!rows.length) return null;
    const { rows: events } = await db.query(
        `SELECT actor, action, detail, created_at FROM dsr_events WHERE request_id = $1 AND organisation_id = $2 ORDER BY created_at, id`,
        [id, organisationId]
    );
    return { request: requestView(rows[0]), events };
}

export async function markRequestOpened(db, organisationId, id) {
    await db.query(`UPDATE dsr_requests SET first_opened_at = NOW() WHERE id = $1 AND organisation_id = $2 AND first_opened_at IS NULL`, [id, organisationId]);
}

const NEW_COLUMNS = ["domain", "requester_name", "requester_email", "consent_id", "type", "regulation", "received_at", "due_at", "assignee", "notes", "source", "submission"];

export async function createRequest(db, organisationId, actor, values) {
    const params = [organisationId, actor, ...NEW_COLUMNS.map((c) => (c === "submission" ? (values.submission ? JSON.stringify(values.submission) : null) : values[c] ?? null))];
    const { rows } = await db.query(
        `WITH created AS (
            INSERT INTO dsr_requests (organisation_id, created_by, ${NEW_COLUMNS.join(", ")})
            VALUES ($1, $2, ${NEW_COLUMNS.map((_, i) => `$${i + 3}`).join(", ")})
            RETURNING *
         ), logged AS (
            INSERT INTO dsr_events (request_id, organisation_id, actor, action) SELECT id, organisation_id, $2, 'created' FROM created
         )
         SELECT * FROM created`,
        params
    );
    return requestView(rows[0]);
}

const PATCHABLE = new Set(["due_at", "paused_at", "paused_reason", "paused_days", "status", "is_test", "identity_method", "identity_note", "identity_verified_by", "extension_notified_on", "requester_notified_on", "complaint_notice_given", "identity_verified_at", "extended_until", "extension_reason", "outcome", "rejection_reason", "closed_at", "domain", "requester_name", "requester_email", "consent_id", "assignee", "notes"]);

/** Saves a step and its history entry together. Null when the request changed underneath it. */
export async function saveAction(db, organisationId, actor, current, { patch, action, detail }) {
    const columns = Object.keys(patch).filter((c) => PATCHABLE.has(c));
    const params = [current.id, organisationId, current.status, actor, action, JSON.stringify(detail), ...columns.map((c) => patch[c])];
    const { rows } = await db.query(
        `WITH updated AS (
            UPDATE dsr_requests SET ${columns.map((c, i) => `${c} = $${i + 7}`).join(", ")}, updated_at = NOW()
             WHERE id = $1 AND organisation_id = $2 AND status = $3
            RETURNING *
         ), logged AS (
            INSERT INTO dsr_events (request_id, organisation_id, actor, action, detail)
            SELECT id, organisation_id, $4, $5, $6::jsonb FROM updated
         )
         SELECT * FROM updated`,
        params
    );
    return rows[0] ? requestView(rows[0]) : null;
}

/** Closed requests lose their personal details after the retention period; the anonymous record stays. */
export async function anonymizeExpiredRequests(db) {
    await ensureDsrTables(db);
    const { rows } = await db.query(
        `UPDATE dsr_requests
            SET requester_name = NULL, requester_email = NULL, consent_id = NULL, assignee = NULL, created_by = NULL,
                notes = '', submission = NULL, outcome = NULL, rejection_reason = NULL, extension_reason = NULL, identity_note = NULL, identity_verified_by = NULL, paused_reason = NULL, anonymized_at = NOW()
          WHERE closed_at < NOW() - INTERVAL '${RETENTION_YEARS} years' AND anonymized_at IS NULL
          RETURNING id`
    );
    if (rows.length) {
        const ids = [rows.map((r) => r.id)];
        await db.query(`UPDATE dsr_events SET actor = NULL, detail = '{}' WHERE request_id = ANY($1)`, ids);
        await db.query(`UPDATE dsr_vendor_notifications SET note = '', contact = NULL, deletion_ref = NULL, updated_by = NULL WHERE request_id = ANY($1)`, ids);
    }
    await db.query(`DELETE FROM dsr_public_submissions WHERE expires_at < NOW()`);
    return rows.length;
}

// ── Telling recipients (GDPR Art. 19) ───────────────────────────────────────
export const VENDOR_STATUSES = [
    { id: "to_notify", label: "To notify" },
    { id: "notified", label: "Notified" },
    { id: "confirmed", label: "Confirmed" },
    { id: "cannot_identify", label: "Can't identify the person" },
    { id: "not_applicable", label: "Not applicable" },
];
const VENDOR_STATUS_IDS = new Set(VENDOR_STATUSES.map((s) => s.id));
const NOTIFIABLE_TYPES = new Set(["erasure", "rectification", "restriction"]);
// A CDN or font host holds no record of the person to correct or delete.
const NO_RECORD_CATEGORIES = new Set(["cdn", "cmp"]);

export const needsVendorNotice = (type) => NOTIFIABLE_TYPES.has(type);

/** The organisation's own places to act on first; they can add others. */
export const OWN_SYSTEMS = ["Consent log (Intastellar Consents)", "CRM or customer database", "Email and support inbox", "Backups"];

/**
 * One row per vendor from a scan: { vendor, privacy_url, no_record }.
 * no_record marks CDNs and CMPs, which rarely keep anything about one person.
 * They're listed as not applicable rather than left out, so the choice shows.
 */
export function vendorsFromTransfers(transfers) {
    const byVendor = new Map();
    for (const t of transfers || []) {
        const vendor = t.service || t.host;
        const noRecord = NO_RECORD_CATEGORIES.has(t.category);
        const beforeConsent = t.consentPhase !== "post";
        if (!byVendor.has(vendor)) byVendor.set(vendor, { vendor, privacy_url: t.privacyUrl || null, no_record: noRecord, category: t.category, before_consent: beforeConsent });
        else {
            const row = byVendor.get(vendor);
            row.privacy_url ||= t.privacyUrl || null;
            row.no_record &&= noRecord;
            row.before_consent ||= beforeConsent;
            if (CONSENT_CATEGORY[t.category] === "marketing") row.category = t.category;
        }
    }
    return [...byVendor.values()];
}
const CONSENT_CATEGORY = { advertising: "marketing", fingerprinting: "marketing", social: "marketing", analytics: "statistics", functional: "functional" };

/** Why a vendor can start as not applicable given this person's consent history, or null. */
export function consentExclusion(vendor, consent) {
    const category = CONSENT_CATEGORY[vendor.category];
    if (!consent?.found || !category || vendor.before_consent || !consent.declined.includes(category)) return null;
    return `Their consent records never accepted ${category}, and this vendor only loads after consent. Change this if it did receive their data.`;
}

const NO_RECORD_NOTE = "Content delivery or consent tool, which usually keeps no record of one person. Change this if it does.";

/**
 * Fills the checklist once, from the domain's latest scan or else the
 * organisation's vendor records. loadReclassify is passed in because this file
 * also reaches the browser bundle, and the scanner code must not.
 */
export async function seedVendorNotifications(db, organisationId, request, loadReclassify, consent = null) {
    if (request.anonymized_at) return;
    const { rows: existing } = await db.query(`SELECT DISTINCT kind FROM dsr_vendor_notifications WHERE request_id = $1`, [request.id]);
    const has = (kind) => existing.some((r) => r.kind === kind);
    if (!has("system")) {
        for (const vendor of OWN_SYSTEMS) await addVendorNotification(db, organisationId, request.id, { vendor, kind: "system" });
    }
    if (!needsVendorNotice(request.type) || has("vendor")) return;
    let vendors = await scanVendors(db, organisationId, request, loadReclassify);
    if (!vendors.length) {
        const { rows } = await db.query(`SELECT vendor FROM vendor_compliance WHERE organisation_id = $1`, [organisationId]).catch(() => ({ rows: [] }));
        vendors = rows.map((r) => ({ vendor: r.vendor, privacy_url: null }));
    }
    for (const v of vendors) {
        const excluded = v.no_record ? NO_RECORD_NOTE : consentExclusion(v, consent);
        await addVendorNotification(db, organisationId, request.id, { ...v, ...(excluded ? { status: "not_applicable", note: excluded } : {}) });
    }
}

async function scanVendors(db, organisationId, request, loadReclassify) {
    if (!request.domain) return [];
    const { rows } = await db.query(
        `SELECT transfers FROM pre_consent_scans
          WHERE (domain = $1 OR domain = 'www.' || $1) AND (organisation_id = $2 OR organisation_id IS NULL)
            AND status = 'completed' AND COALESCE(scan_type, 'accept_all') <> 'first_visit'
          ORDER BY scanned_at DESC LIMIT 1`,
        [request.domain.replace(/^www\./, ""), organisationId]
    );
    return rows[0] ? vendorsFromTransfers((rows[0].transfers || []).map(await loadReclassify())) : [];
}

/** For a consent ID added later: updates only vendors nobody has acted on yet. Returns how many changed. */
export async function applyConsentToVendors(db, organisationId, request, loadReclassify, consent) {
    let changed = 0;
    for (const v of await scanVendors(db, organisationId, request, loadReclassify)) {
        const note = consentExclusion(v, consent);
        if (!note) continue;
        const { rowCount } = await db.query(
            `UPDATE dsr_vendor_notifications SET status = 'not_applicable', note = $4, updated_at = NOW()
              WHERE request_id = $1 AND organisation_id = $2 AND vendor = $3 AND status = 'to_notify' AND kind = 'vendor'`,
            [request.id, organisationId, v.vendor, note]
        );
        changed += rowCount || 0;
    }
    return changed;
}

export async function addVendorNotification(db, organisationId, requestId, { vendor, privacy_url = null, kind = "vendor", status = "to_notify", note = "" }) {
    await db.query(
        `INSERT INTO dsr_vendor_notifications (request_id, organisation_id, vendor, privacy_url, kind, status, note) VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (request_id, vendor) DO NOTHING`,
        [requestId, organisationId, vendor, privacy_url, kind, status, note]
    );
}

export async function listVendorNotifications(db, organisationId, requestId) {
    const { rows } = await db.query(`SELECT * FROM dsr_vendor_notifications WHERE request_id = $1 AND organisation_id = $2 ORDER BY vendor`, [requestId, organisationId]);
    return rows;
}

/** Cleaned checklist edit, or { error }. Marking a vendor notified stamps the date. */
export function validateVendorUpdate(body, current, now = new Date()) {
    if (!VENDOR_STATUS_IDS.has(body.status)) return { error: "Unknown status" };
    const told = body.status === "notified" || body.status === "confirmed";
    return {
        status: body.status,
        notified_at: told ? current?.notified_at || now : null,
        method: clean(body.method, MAX_NAME) || null,
        contact: clean(body.contact, MAX_NAME) || null,
        note: clean(body.note, MAX_TEXT),
    };
}

export async function saveVendorNotification(db, organisationId, actor, requestId, vendor, values) {
    const { rows } = await db.query(
        `WITH updated AS (
            UPDATE dsr_vendor_notifications
               SET status = $4, notified_at = $5, method = $6, contact = $7, note = $8, deletion_ref = COALESCE($9, deletion_ref), updated_by = $10, updated_at = NOW()
             WHERE request_id = $1 AND organisation_id = $2 AND vendor = $3
            RETURNING *
         ), logged AS (
            INSERT INTO dsr_events (request_id, organisation_id, actor, action, detail)
            SELECT request_id, organisation_id, $10, 'vendor_update', jsonb_build_object('vendor', vendor, 'status', status) FROM updated
         )
         SELECT * FROM updated`,
        [requestId, organisationId, vendor, values.status, values.notified_at, values.method, values.contact, values.note, values.deletion_ref ?? null, actor]
    );
    return rows[0] || null;
}

const MESSAGE_ACTION = {
    erasure: { subject: "erasure", ask: "erase the personal data you hold about this person, and confirm when that is done (GDPR Art. 17 and 19)" },
    rectification: { subject: "rectification", ask: "correct the personal data you hold about this person. Please contact us for the corrected details (GDPR Art. 16 and 19)" },
    restriction: { subject: "restriction of processing", ask: "restrict processing of the personal data you hold about this person, and confirm when that is done (GDPR Art. 18 and 19)" },
};

/** Ready-to-send notice. Holds only what the vendor needs to find the person. */
export function vendorMessage(request, vendor, companyName) {
    const action = MESSAGE_ACTION[request.type] || MESSAGE_ACTION.erasure;
    const ids = [request.requester_email && `Email: ${request.requester_email}`, request.consent_id && `Consent ID: ${request.consent_id}`].filter(Boolean);
    return {
        subject: `Data subject request: ${action.subject}`,
        body: [
            `Hello ${vendor} privacy team,`,
            "",
            `${companyName || "We"} received a data subject request from a person whose data you may process on our behalf or receive from us. Please ${action.ask}.`,
            "",
            ...ids,
            "",
            "If you can't identify this person from these details, please let us know.",
            "",
            "Kind regards,",
            companyName || "",
        ].join("\n").trim(),
    };
}

// ── Public request form ─────────────────────────────────────────────────────
export const PUBLIC_REGIONS = [
    { id: "GDPR", label: "EU or EEA" },
    { id: "UK_GDPR", label: "United Kingdom" },
    { id: "CCPA", label: "California, USA" },
    { id: "LGPD", label: "Brazil" },
    { id: "PIPEDA", label: "Canada" },
    { id: "default", label: "Somewhere else" },
];
const MIN_FILL_MS = 3000;
const MAX_LOGO_CHARS = 280000; // about 200 KB once decoded

/** A Tag Manager container ID in its usual form, or { error }. */
export function validateGtmId(value) {
    const id = String(value ?? "").trim().toUpperCase();
    return /^GTM-[A-Z0-9]{4,12}$/.test(id) ? id : { error: "Enter a Tag Manager ID like GTM-ABC1234" };
}

/** A logo is kept as a data URI so the form loads nothing from third parties. Returns the URI, or { error }. */
export function validateLogo(value) {
    if (!/^data:image\/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/]+=*$/.test(String(value))) return { error: "Upload a PNG, JPEG, WebP or SVG logo" };
    if (String(value).length > MAX_LOGO_CHARS) return { error: "The logo must be under 200 KB" };
    return value;
}

// Request types whose form asks a follow-up question (wording: fu_<type> in _dsr-public-i18n.js)
export const FOLLOW_UP_TYPES = ["rectification", "restriction", "objection", "withdraw_consent"];
/** Opting out of sale or sharing is a Californian right; the form offers it only there. */
export const typeAllowedIn = (type, regulation) => type !== "opt_out" || regulation === "CCPA";
const MAX_SHORT = 200;
const MAX_CHANNELS = 10;

/** The regulation a region on the form stands for: "somewhere else" is the form's default. */
export const regionRegulation = (region, form) => (region === "default" ? form?.default_regulation || "GDPR" : region);

/**
 * The reply time the form promises for a region: one month under GDPR and UK GDPR, the
 * organisation's own number of days elsewhere, or the time limit set by law when it has none.
 */
export function replyTime(region, form) {
    const regulation = regionRegulation(region, form);
    if (DEADLINE_RULES[regulation]?.months === 1) return { key: "next_reply_month" };
    const days = Number(form?.details?.reply_days);
    return days ? { key: "next_reply_days", days } : { key: "next_reply_law" };
}

/** The details an organisation shows on its form. Each is optional; one left out isn't shown. */
export const FORM_DETAIL_FIELDS = [
    { id: "controller", label: "Data controller (legal name)" },
    { id: "address", label: "Postal address", multiline: true },
    { id: "registration", label: "Company registration number" },
    { id: "privacy_email", label: "Privacy contact email" },
    { id: "retention", label: "How long requests are kept" },
    { id: "authority_name", label: "Supervisory authority" },
    { id: "authority_url", label: "Supervisory authority website" },
    { id: "privacy_url", label: "Privacy notice link" },
    { id: "contact_channels", label: "Ways people contact you" },
    { id: "reply_days", label: "Reply time outside the EU, EEA and UK (days)" },
];
const httpsUrl = (v) => {
    try {
        const url = new URL(v);
        return url.protocol === "https:" || url.protocol === "http:" ? url.href : "";
    } catch {
        return "";
    }
};

/** Cleaned form details from DSR setup, or { error }. */
export function validateFormDetails(input) {
    const body = input && typeof input === "object" && !Array.isArray(input) ? input : {};
    const text = (key, max = MAX_SHORT) => clean(body[key], max) || null;
    const details = {
        controller: text("controller"),
        address: text("address", 500),
        registration: text("registration", 80),
        privacy_email: (text("privacy_email") || "").toLowerCase() || null,
        retention: text("retention"),
        authority_name: text("authority_name"),
        authority_url: null,
        privacy_url: null,
        contact_channels: [],
        reply_days: null,
    };
    if (details.privacy_email && !isEmail(details.privacy_email)) return { error: "The privacy contact email doesn't look right" };
    for (const key of ["authority_url", "privacy_url"]) {
        const raw = clean(body[key], 500);
        if (!raw) continue;
        details[key] = httpsUrl(/^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`);
        if (!details[key]) return { error: `${key === "privacy_url" ? "The privacy notice link" : "The supervisory authority website"} isn't a web address` };
    }
    const channels = (Array.isArray(body.contact_channels) ? body.contact_channels : String(body.contact_channels ?? "").split("\n"))
        .map((c) => clean(c, 80)).filter(Boolean);
    if (channels.length > MAX_CHANNELS) return { error: `Add at most ${MAX_CHANNELS} ways people contact you` };
    details.contact_channels = [...new Set(channels)];
    if (body.reply_days !== undefined && body.reply_days !== null && String(body.reply_days).trim() !== "") {
        const days = Number(body.reply_days);
        if (!Number.isInteger(days) || days < 1 || days > 90) return { error: "The reply time must be a whole number of days from 1 to 90" };
        details.reply_days = days;
    }
    return { details };
}

/** Labels of the details the form doesn't show yet, for DSR setup. */
export function missingFormDetails(stored) {
    const details = stored && typeof stored === "object" ? stored : {};
    return FORM_DETAIL_FIELDS.filter((f) => (Array.isArray(details[f.id]) ? !details[f.id].length : !details[f.id])).map((f) => f.label);
}

/**
 * Cleaned public submission, or { spam: true } to discard silently, or { error, errors } where
 * errors maps a field name to a wording key from _dsr-public-i18n.js (error is the first of them).
 * Answers to questions that don't apply (a follow-up for another type, "for someone else" not
 * ticked) are dropped, not stored.
 */
export function validatePublicSubmission(body, form, now = Date.now()) {
    if (clean(body?.website, 50)) return { spam: true };
    const started = Number(body?.started);
    if (!started || now - started < MIN_FILL_MS) return { spam: true };
    const errors = {};
    const requester_email = clean(body.email, MAX_NAME).toLowerCase();
    if (!isEmail(requester_email)) errors.email = "error_email";
    const region = PUBLIC_REGIONS.some((r) => r.id === body.region) ? body.region : null;
    if (!region) errors.region = "error_region";
    const regulation = region ? regionRegulation(region, form) : null;
    if (regulation && !DEADLINE_RULES[regulation]) errors.region = "error_region";
    const type = TYPE_IDS.has(body.type) ? body.type : null;
    if (!type) errors.type = "error_type";
    else if (regulation && !typeAllowedIn(type, regulation)) errors.type = "error_opt_out_region";

    const channels = Array.isArray(form?.details?.contact_channels) ? form.details.contact_channels : [];
    const contact = clean(body.contact, 80);
    if (contact && contact !== "other" && !channels.includes(contact)) errors.contact = "error_contact";

    const onBehalf = body.on_behalf === "1" || body.on_behalf === "on" || body.on_behalf === true;
    const behalfName = onBehalf ? clean(body.behalf_name, MAX_NAME) : "";
    const behalfRelationship = onBehalf ? clean(body.behalf_relationship, MAX_SHORT) : "";
    if (onBehalf && !behalfName) errors.behalf_name = "error_behalf_name";
    if (onBehalf && !behalfRelationship) errors.behalf_relationship = "error_behalf_relationship";

    const fields = Object.keys(errors);
    if (fields.length) return { error: errors[fields[0]], errors };

    const followUp = FOLLOW_UP_TYPES.includes(type) ? clean(body[`follow_up_${type}`], MAX_TEXT) : "";
    const consentId = clean(body.consent_id, 128);
    const submission = {
        ...(followUp ? { follow_up: followUp } : {}),
        ...(contact ? { contact } : {}),
        ...(onBehalf ? { on_behalf: { name: behalfName, relationship: behalfRelationship } } : {}),
        ...(clean(body.message, MAX_TEXT) ? { message: clean(body.message, MAX_TEXT) } : {}),
    };
    return {
        requester_email,
        requester_name: clean(body.name, MAX_NAME) || null,
        consent_id: /^[\w-]+$/.test(consentId) ? consentId : null,
        type,
        regulation,
        region,
        submission: Object.keys(submission).length ? submission : null,
        notes: "",
    };
}
