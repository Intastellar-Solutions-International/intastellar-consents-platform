import API from "../../../API/api.js";
import SideNav from "../../../Components/Header/SideNav.js";
import { reportsLinks } from "../../../Components/Header/SideNavLinks/index.js";
import StickyPageTitle from "../../../Components/Header/Sticky/index.js";
import appStorage from "../../../Functions/storage.js";
import { Badge, Button, Card, Table, Tabs, TabPanel, FilterBar, FilterSelect, FilterSearch, FilterChip, FileDropzone, Modal } from "../../../Components/ui";
import DocumentPreview from "../../../Components/Evidence/DocumentPreview.js";
import {
    loadEvidence, uploadEvidence, updateEvidence, archiveEvidence, restoreEvidence, inviteControlPerson, resendInvite, revokeInvite, downloadEvidence,
    formatDay, formatBytes, EVIDENCE_ACCEPT, EVIDENCE_MAX_BYTES,
} from "../../../Functions/evidenceClient.js";
import { t } from "../../../i18n/index.js";
import { isProofLink } from "../../../../api/_evidence-coverage.js";
import { vendorCompany } from "../../../Functions/vendorCompanies.js";
import "../Style.css";

const { useState, useEffect, useMemo } = React;

const FIELD = "tw-h-10 tw-w-full tw-px-2 tw-bg-bg-sunken tw-text-text-primary tw-border tw-border-solid tw-border-border-strong tw-rounded-md tw-font-sans tw-text-sm focus-visible:tw-outline-none focus-visible:tw-shadow-focus";
const LABEL = "tw-flex tw-flex-col tw-gap-1 tw-text-xs tw-text-text-muted tw-min-w-0";
const GRID = { gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))" };
const ORGANISATION = "__organisation";
const ACTIONS = { sign_in: "Signed in", view: "Opened", download: "Downloaded" };

const inDays = (days) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
const organisationName = () => { try { return JSON.parse(appStorage.getItem("organisation"))?.name || ""; } catch { return ""; } };

function inviteStatus(invite) {
    if (invite.revoked_at) return <Badge tone="neutral" icon="x-circle">Revoked</Badge>;
    if (new Date(invite.expires_at) < new Date()) return <Badge tone="neutral" icon="clock">Expired</Badge>;
    return <Badge tone="success" icon="check-circle">Active</Badge>;
}

const COVERAGE_BADGE = {
    present: { tone: "success", icon: "check-circle", label: () => t("Present") },
    due: { tone: "warning", icon: "clock", label: () => t("Review due") },
    overdue: { tone: "danger", icon: "alert-triangle", label: () => t("Review overdue") },
    missing: { tone: "danger", icon: "x-circle", label: () => t("Missing") },
    not_needed: { tone: "neutral", icon: "minus-circle", label: () => t("Not needed") },
};
const ORGANISATION_LABEL = { privacy_policy: "Privacy policy", cookie_policy: "Cookie policy", dpia: "DPIA", ropa: "RoPA export", toms: "TOMs" };
const today = () => new Date().toISOString().slice(0, 10);
// Why a coverage cell is what it is; the API writes these in English
const NOTES = {
    "Recorded as not required": () => t("Recorded as not required"),
    "Requested, not uploaded": () => t("Requested, not uploaded"),
    "Data stays in the EU": () => t("Data stays in the EU"),
    "Adequacy decision": () => t("Adequacy decision"),
    "SCCs in the DPA": () => t("SCCs in the DPA"),
    "SCCs": () => t("SCCs"),
    "DPF certificate": () => t("DPF certificate"),
    "SCCs or DPF certificate": () => t("SCCs or DPF certificate"),
    "DPF certificate or link": () => t("DPF certificate or link"),
    "Vendor's DPF statement": () => t("Vendor's DPF statement"),
    "DPF list entry": () => t("DPF list entry"),
    "Data Privacy Framework": () => t("Data Privacy Framework"),
    "Needed for SCCs": () => t("Needed for SCCs"),
};
const noteText = (note) => NOTES[note]?.() || note;

/** Types for a filter or select, "Other" last. */
const typeList = (types) => [...new Map(types.map((t) => [t.id, t])).values()].sort((a, b) => (a.id === "other") - (b.id === "other"));
const typeLabelOf = (types, vendor, type) => (vendor ? types.vendor : types.organisation).find((t) => t.id === type)?.label || type;
/** "Cloudflare DPA": what the server calls a document without a title. */
const defaultTitle = (types, vendor, type) => (vendor ? `${vendor} ${typeLabelOf(types, vendor, type)}` : typeLabelOf(types, vendor, type));

function reviewBadge(doc) {
    if (!doc.review_on || doc.archived_at || doc.superseded_at) return null;
    const days = Math.round((Date.parse(`${doc.review_on}T00:00:00Z`) - Date.parse(`${today()}T00:00:00Z`)) / 86400000);
    if (days < 0) return <Badge tone="danger" icon="alert-triangle">{t("Review overdue")}</Badge>;
    if (days <= 30) return <Badge tone="warning" icon="clock">{days === 1 ? t("Review in 1 day") : t("Review in {count} days", { count: days })}</Badge>;
    return null;
}

/**
 * Upload a document, or edit one (doc given): title, version, signed and review dates, and for a
 * DPA whether it includes the SCCs. Editing is also where a document is archived or restored.
 */
function DocumentForm({ types, vendors, doc, preset, onDone, onClose, records = {}, reload }) {
    const editing = Boolean(doc);
    // DPF proof can be the certificate file or a link to the vendor's entry on the official list
    const [proof, setProof] = useState("file");
    const [scope, setScope] = useState(doc ? (doc.vendor ? "vendor" : ORGANISATION) : preset?.vendor ? "vendor" : ORGANISATION);
    const [vendor, setVendor] = useState(doc?.vendor || preset?.vendor || "");
    const [docType, setDocType] = useState(doc?.doc_type || preset?.docType || (preset?.vendor ? "dpa" : "privacy_policy"));
    const [fields, setFields] = useState({
        title: doc?.title || "", version: doc?.version || "", signed_on: doc?.signed_on || "", review_on: doc?.review_on || "", includes_sccs: Boolean(doc?.includes_sccs),
    });
    const [state, setState] = useState(null); // null | "busy" | error text
    const forVendor = scope !== ORGANISATION;
    const typeOptions = typeList(forVendor ? types.vendor : types.organisation);
    const set = (key) => (e) => { const value = e.target.type === "checkbox" ? e.target.checked : e.target.value; setFields((f) => ({ ...f, [key]: value })); };
    const details = { version: fields.version, signed_on: fields.signed_on, review_on: fields.review_on, includes_sccs: docType === "dpa" && fields.includes_sccs };

    async function run(action) {
        setState("busy");
        try {
            onDone(await action());
            onClose();
        } catch (e) {
            setState(e.message);
        }
    }
    function upload(file) {
        const name = forVendor ? vendor.trim() : null;
        if (forVendor && !name) { setState("Enter the vendor this document belongs to."); return; }
        run(() => uploadEvidence({ vendor: name, docType, title: fields.title, file, details }));
    }
    const save = (e) => { e.preventDefault(); run(() => updateEvidence(doc.id, { title: fields.title, ...details })); };
    const archive = () => {
        if (doc.archived_at) return run(() => restoreEvidence(doc.id));
        if (window.confirm(`Archive “${doc.title}”? Control persons won't see it any more. It stays in the archive, with who archived it.`)) run(() => archiveEvidence(doc.id));
    };
    const error = state && state !== "busy" ? state : null;
    const dpfChoice = !editing && forVendor && docType === "dpf";
    const linkMode = dpfChoice && proof === "link";
    // Only editing submits; an upload starts from the file, and the link has its own form
    const Wrapper = editing ? "form" : "div";

    return (
        <Wrapper {...(editing ? { onSubmit: save } : {})} className="tw-flex tw-flex-col tw-gap-3">
            {!editing && (
                <div className="tw-grid tw-gap-3" style={GRID}>
                    <label className={LABEL}>
                        Applies to
                        <select className={FIELD} value={scope} onChange={(e) => { setScope(e.target.value); setDocType(e.target.value === ORGANISATION ? "privacy_policy" : "dpa"); }} style={{ colorScheme: "dark" }}>
                            <option value={ORGANISATION}>The organisation</option>
                            <option value="vendor">A vendor</option>
                        </select>
                    </label>
                    {forVendor && (
                        <label className={LABEL}>
                            Vendor
                            <input className={FIELD} list="evidence-vendors" value={vendor} maxLength={255} placeholder="HubSpot" onChange={(e) => setVendor(e.target.value)} />
                            <datalist id="evidence-vendors">{vendors.map((v) => <option key={v} value={v} />)}</datalist>
                        </label>
                    )}
                    <label className={LABEL}>
                        Type
                        <select className={FIELD} value={docType} onChange={(e) => setDocType(e.target.value)} style={{ colorScheme: "dark" }}>
                            {typeOptions.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
                        </select>
                    </label>
                </div>
            )}
            {dpfChoice && (
                <fieldset className="tw-m-0 tw-p-0 tw-border-0 tw-flex tw-flex-wrap tw-gap-4 tw-text-sm tw-text-text-secondary">
                    <legend className="tw-p-0 tw-mb-1 tw-text-xs tw-text-text-muted">{t("Proof of certification")}</legend>
                    <label className="tw-inline-flex tw-items-center tw-gap-2"><input type="radio" name="dpf-proof" checked={proof === "file"} onChange={() => setProof("file")} />{t("Certificate file")}</label>
                    <label className="tw-inline-flex tw-items-center tw-gap-2"><input type="radio" name="dpf-proof" checked={proof === "link"} onChange={() => setProof("link")} />{t("Link")}</label>
                </fieldset>
            )}
            {linkMode ? (
                <DpfLinkForm vendor={vendor.trim()} record={records[vendorCompany(vendor.trim())]} onSaved={reload} onClose={onClose} />
            ) : (<>
            <div className="tw-grid tw-gap-3" style={GRID}>
                <label className={LABEL}>
                    {t("Title")}
                    <input className={FIELD} value={fields.title} maxLength={160} placeholder={defaultTitle(types, forVendor ? vendor.trim() : null, docType)} onChange={set("title")} />
                </label>
                <label className={LABEL}>
                    {t("Version")}
                    <input className={FIELD} value={fields.version} maxLength={40} placeholder="2.1" onChange={set("version")} />
                </label>
                <label className={LABEL}>
                    {t("Signed")}
                    <input className={FIELD} type="date" value={fields.signed_on} onChange={set("signed_on")} style={{ colorScheme: "dark" }} />
                </label>
                <label className={LABEL}>
                    {t("Review by")}
                    <input className={FIELD} type="date" value={fields.review_on} min={fields.signed_on || undefined} onChange={set("review_on")} style={{ colorScheme: "dark" }} />
                </label>
            </div>
            <p className="tw-m-0 tw-text-xs tw-text-text-muted">
                {docType === "dpf"
                    ? t("Companies renew their Data Privacy Framework certification every year. Set the review date to the next recertification, and we email you 30 days before.")
                    : t("With a review date, we email you 30 days before it, so a renewal or policy update isn't missed.")}
            </p>
            {docType === "dpa" && (
                <label className="tw-flex tw-items-start tw-gap-2 tw-text-sm tw-text-text-secondary">
                    <input type="checkbox" checked={fields.includes_sccs} onChange={set("includes_sccs")} className="tw-mt-1" />
                    <span>{t("This DPA includes the standard contractual clauses")}<span className="tw-block tw-text-xs tw-text-text-muted">{t("Then it counts as the transfer basis too, without a separate SCCs upload.")}</span></span>
                </label>
            )}
            {editing ? (
                <div className="tw-flex tw-flex-wrap tw-items-center tw-justify-between tw-gap-3 tw-pt-2">
                    <Button type="button" size="sm" variant={doc.archived_at ? "ghost" : "danger"} disabled={state === "busy"} onClick={archive}>{doc.archived_at ? t("Restore") : t("Archive")}</Button>
                    <span className="tw-inline-flex tw-gap-2">
                        <Button type="button" size="sm" variant="ghost" onClick={onClose}>{t("Cancel")}</Button>
                        <Button type="submit" size="sm" variant="primary" loading={state === "busy"}>{t("Save")}</Button>
                    </span>
                </div>
            ) : (
                <FileDropzone
                    title="Drag and drop the document"
                    hint="PDF, PNG or JPEG, up to 3 MB"
                    accept={EVIDENCE_ACCEPT}
                    maxBytes={EVIDENCE_MAX_BYTES}
                    busy={state === "busy"}
                    error={error}
                    onFile={upload}
                />
            )}
            {editing && error && <p role="alert" className="tw-m-0 tw-text-sm tw-text-danger-text">{error}</p>}
            </>)}
        </Wrapper>
    );
}

const LINK_BUTTON = "tw-p-0 tw-bg-transparent tw-border-0 tw-text-xs tw-text-accent-strong tw-cursor-pointer tw-text-left";

/**
 * One coverage cell: its state, why, and the next step: open the document or DPF list entry,
 * upload the missing one, or (onDpfLink) record a DPF list link instead of a certificate.
 */
function CoverageCell({ cell, onOpen, onUpload, onDpfLink }) {
    const badge = COVERAGE_BADGE[cell.status] || COVERAGE_BADGE.missing;
    return (
        <span className="tw-flex tw-flex-col tw-items-start tw-gap-1">
            <Badge tone={badge.tone} icon={badge.icon}>{badge.label()}</Badge>
            {cell.note && <span className="tw-text-xs tw-text-text-muted">{noteText(cell.note)}{cell.checked_on ? `, ${t("checked {date}", { date: formatDay(cell.checked_on) })}` : ""}</span>}
            {cell.document_id && <button type="button" className={LINK_BUTTON} onClick={() => onOpen(cell.document_id)}>{t("Open")}</button>}
            {cell.url && <a href={cell.url} target="_blank" rel="noopener noreferrer" className="tw-text-xs tw-text-accent-strong">{t("Open the link")}</a>}
            {cell.url && onDpfLink && <button type="button" className={LINK_BUTTON} onClick={onDpfLink}>{t("Checked again")}</button>}
            {cell.status === "missing" && onUpload && <button type="button" className={LINK_BUTTON} onClick={onUpload}>{t("Upload")}</button>}
            {cell.status === "missing" && onDpfLink && <button type="button" className={LINK_BUTTON} onClick={onDpfLink}>{t("Add DPF link")}</button>}
        </span>
    );
}

/**
 * Proof of DPF certification without a certificate file: the vendor's entry on the official list
 * and the day it was checked. Saved on the vendor record (the same evidence link and confirmation
 * date the Compliance page shows), which also records the DPF as the transfer basis.
 */
function DpfLinkForm({ vendor, record, onSaved, onClose }) {
    const [url, setUrl] = useState(record?.mechanism === "dpf" && isProofLink(record?.evidence_url) ? record.evidence_url : "");
    const [checked, setChecked] = useState(today());
    const [state, setState] = useState(null);
    async function save(e) {
        e.preventDefault();
        if (!vendor) { setState(t("Enter the vendor first.")); return; }
        if (!isProofLink(url.trim())) { setState(t("Paste a link that starts with https://.")); return; }
        setState("busy");
        try {
            const api = API.gdpr.vendorCompliance;
            const response = await fetch(api.url, { method: "POST", headers: { ...api.headers }, body: JSON.stringify({
                vendor, mechanism: "dpf", mechanism_confirmed_at: checked, evidence_url: url.trim(),
                dpa_status: record?.dpa_status || null, owner: record?.owner || "", notes: record?.notes || "",
            }) });
            if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || t("That didn't work. Please try again."));
            await onSaved();
            onClose();
        } catch (err) {
            setState(err.message);
        }
    }
    return (
        <form onSubmit={save} className="tw-flex tw-flex-col tw-gap-3">
            <p className="tw-m-0 tw-text-sm tw-text-text-secondary">
                {t("Paste a link that shows {vendor} is certified under the Data Privacy Framework: the vendor's own page about it, or its entry on the official list. Check that the certification is active and add the date. This records the Data Privacy Framework as its transfer basis; we ask for a new check a year later.", { vendor: vendor || t("the vendor") })}
            </p>
            <div className="tw-grid tw-gap-3" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))" }}>
                <label className={LABEL}>
                    {t("Link to the certification")}
                    <input className={FIELD} type="url" required value={url} placeholder="https://" onChange={(e) => { setUrl(e.target.value); setState(null); }} />
                </label>
                <label className={LABEL}>
                    {t("Checked on")}
                    <input className={FIELD} type="date" required max={today()} value={checked} onChange={(e) => setChecked(e.target.value)} style={{ colorScheme: "dark" }} />
                </label>
            </div>
            <div className="tw-flex tw-flex-wrap tw-items-center tw-justify-between tw-gap-3">
                <a href="https://www.dataprivacyframework.gov/list" target="_blank" rel="noopener noreferrer" className="tw-text-xs tw-text-accent-strong">{t("Search the Data Privacy Framework list")}</a>
                <span className="tw-inline-flex tw-gap-2">
                    <Button type="button" size="sm" variant="ghost" onClick={onClose}>{t("Cancel")}</Button>
                    <Button type="submit" size="sm" variant="primary" loading={state === "busy"}>{t("Save")}</Button>
                </span>
            </div>
            {state && state !== "busy" && <p role="alert" className="tw-m-0 tw-text-sm tw-text-danger-text">{state}</p>}
        </form>
    );
}

function CoverageCards({ coverage, openDocument, startUpload, addDpfLink }) {
    const { vendors, organisation, gaps } = coverage;
    const summary = [gaps.missing && t("{count} missing", { count: gaps.missing }), gaps.overdue && t("{count} overdue", { count: gaps.overdue }), gaps.due && t("{count} due for review", { count: gaps.due })].filter(Boolean).join(" · ") || t("Nothing missing");
    const vendorColumns = [
        { key: "vendor", header: "Vendor", render: (v) => <span className="tw-text-text-primary tw-font-medium">{v.vendor}</span> },
        { key: "dpa", header: "DPA", render: (v) => <CoverageCell cell={v.dpa} onOpen={openDocument} onUpload={() => startUpload({ vendor: v.vendor, docType: "dpa" })} /> },
        { key: "transfer", header: "Transfer basis", render: (v) => <CoverageCell cell={v.transfer} onOpen={openDocument} onUpload={() => startUpload({ vendor: v.vendor, docType: v.mechanism === "dpf" ? "dpf" : "sccs" })}
            onDpfLink={v.mechanism === "dpf" || !v.mechanism ? () => addDpfLink(v.vendor) : undefined} /> },
        { key: "tia", header: "TIA", render: (v) => <CoverageCell cell={v.tia} onOpen={openDocument} onUpload={() => startUpload({ vendor: v.vendor, docType: "tia" })} /> },
    ];
    const organisationColumns = [
        { key: "type", header: "Document", render: (o) => <span className="tw-text-text-primary tw-font-medium">{ORGANISATION_LABEL[o.type] || o.type}</span> },
        { key: "status", header: "Status", render: (o) => <CoverageCell cell={o} onOpen={openDocument} onUpload={() => startUpload({ docType: o.type })} /> },
    ];
    return (
        <div className="tw-grid tw-gap-5 lg:tw-grid-cols-3">
            <Card className="lg:tw-col-span-2" title={t("Vendor coverage")} description={t("{summary}. A DPA, the transfer basis and a transfer impact assessment per vendor, where the law asks for them. Vendors come from the transfer records on the Compliance page and from uploads.", { summary })}>
                <Table caption="Vendor coverage" columns={vendorColumns} rows={vendors} getRowKey={(v) => v.vendor}
                    empty={{ title: "No vendors yet", message: "Record vendors on the Compliance page, or upload a vendor's DPA." }} />
            </Card>
            <Card title={t("Organisation documents")} description={t("What an auditor asks for first.")}>
                <Table caption="Organisation documents" columns={organisationColumns} rows={organisation} getRowKey={(o) => o.type} />
            </Card>
        </div>
    );
}

function DocumentsTab({ catalog, setCatalog, vendors, upload, setUpload, records, reload }) {
    const [dpfVendor, setDpfVendor] = useState(null);
    const [search, setSearch] = useState("");
    const [scope, setScope] = useState("all");
    const [type, setType] = useState("all");
    const [showReplaced, setShowReplaced] = useState(false);
    const [showArchived, setShowArchived] = useState(false);
    const [preview, setPreview] = useState(null);
    const [editing, setEditing] = useState(null);
    const [error, setError] = useState(null);
    const labelOf = (doc) => typeLabelOf(catalog.types, doc.vendor, doc.doc_type);
    const openDocument = (id) => setPreview(catalog.documents.find((d) => String(d.id) === String(id)) || null);

    const rows = useMemo(() => catalog.documents.filter((d) => {
        if (!showReplaced && d.superseded_at) return false;
        if (!showArchived && d.archived_at) return false;
        if (scope === ORGANISATION && d.vendor) return false;
        if (scope !== "all" && scope !== ORGANISATION && d.vendor !== scope) return false;
        if (type !== "all" && d.doc_type !== type) return false;
        const q = search.trim().toLowerCase();
        return !q || [d.title, d.filename, d.vendor, d.version].some((v) => String(v || "").toLowerCase().includes(q));
    }), [catalog.documents, search, scope, type, showReplaced, showArchived]);
    const docVendors = [...new Set(catalog.documents.map((d) => d.vendor).filter(Boolean))].sort();
    const active = [search, scope !== "all", type !== "all", showReplaced, showArchived].filter(Boolean).length;

    function status(d) {
        if (d.archived_at) return <span className="tw-flex tw-flex-col tw-items-start tw-gap-1"><Badge tone="neutral" icon="minus-circle">{t("Archived")}</Badge><span className="tw-text-xs tw-text-text-muted">{d.archived_by ? t("{date} by {person}", { date: formatDay(d.archived_at), person: d.archived_by }) : formatDay(d.archived_at)}</span></span>;
        if (d.superseded_at) return <Badge tone="neutral" icon="clock">Replaced {formatDay(d.superseded_at)}</Badge>;
        return reviewBadge(d) || <Badge tone="success" icon="check-circle">Current</Badge>;
    }

    const columns = [
        { key: "title", header: "Document", render: (d) => (
            <span className="tw-flex tw-flex-col">
                <span className="tw-text-text-primary tw-font-medium">{d.title}</span>
                <span className="tw-text-xs tw-text-text-muted">{d.filename} {formatBytes(d.size_bytes)}</span>
            </span>
        ) },
        { key: "vendor", header: "Applies to", render: (d) => d.vendor || <span className="tw-text-text-muted">Organisation</span> },
        { key: "type", header: "Type", render: (d) => (
            <span className="tw-flex tw-flex-col tw-items-start tw-gap-1">
                <Badge tone="neutral" icon="file-text">{labelOf(d)}</Badge>
                {d.includes_sccs && <span className="tw-text-xs tw-text-text-muted">{t("Includes SCCs")}</span>}
            </span>
        ) },
        { key: "dates", header: "Version and dates", hideOnMobile: true, render: (d) => (
            <span className="tw-flex tw-flex-col tw-text-xs">
                {d.version && <span>{t("Version {version}", { version: d.version })}</span>}
                {d.signed_on ? <span>{t("Signed {date}", { date: formatDay(d.signed_on) })}</span> : <span className="tw-text-text-muted">{t("Signed: not set")}</span>}
                {d.review_on ? <span>{t("Review by {date}", { date: formatDay(d.review_on) })}</span> : <span className="tw-text-text-muted">{t("Review: not set")}</span>}
                <span className="tw-text-text-muted">{t("Uploaded {date}", { date: formatDay(d.uploaded_at) })}</span>
            </span>
        ) },
        { key: "status", header: "Status", hideOnMobile: true, render: status },
        { key: "actions", header: <span className="tw-sr-only">Actions</span>, align: "right", render: (d) => (
            <span className="tw-inline-flex tw-gap-1" onClick={(e) => e.stopPropagation()}>
                <Button size="sm" variant="ghost" onClick={() => downloadEvidence(d).catch((e) => setError(e.message))}>Download</Button>
                <Button size="sm" variant="ghost" onClick={() => setEditing(d)}>{t("Edit")}</Button>
            </span>
        ) },
    ];

    return (
        <div className="tw-flex tw-flex-col tw-gap-5">
            {catalog.coverage && <CoverageCards coverage={catalog.coverage} openDocument={openDocument} startUpload={(preset) => setUpload(preset)} addDpfLink={setDpfVendor} />}
            <Card title="Catalog" description={t("Select a document to preview it. Archived documents stay here for the record, hidden from control persons.")}>
                <FilterBar activeCount={active} resultCount={rows.length} onClear={() => { setSearch(""); setScope("all"); setType("all"); setShowReplaced(false); setShowArchived(false); }}>
                    <FilterSearch label="Search" value={search} onChange={setSearch} placeholder={t("Title, file, vendor or version")} />
                    <FilterSelect label="Applies to" value={scope} onChange={setScope}
                        options={[{ value: "all", label: "Everything" }, { value: ORGANISATION, label: "Organisation" }, ...docVendors.map((v) => ({ value: v, label: v }))]} />
                    <FilterSelect label="Type" value={type} onChange={setType}
                        options={[{ value: "all", label: "All types" }, ...typeList([...catalog.types.vendor, ...catalog.types.organisation]).map((t) => ({ value: t.id, label: t.label }))]} />
                    <FilterChip label="Show replaced DPAs" pressed={showReplaced} onToggle={() => setShowReplaced((v) => !v)} />
                    <FilterChip label={t("Show archived")} pressed={showArchived} onToggle={() => setShowArchived((v) => !v)} />
                </FilterBar>
                {error && <p role="alert" className="tw-mt-3 tw-mb-0 tw-text-sm tw-text-danger-text">{error}</p>}
                <Table
                    className="tw-mt-3"
                    caption="Evidence documents"
                    columns={columns}
                    rows={rows}
                    getRowKey={(d) => d.id}
                    onRowClick={setPreview}
                    selectedKey={preview?.id}
                    empty={{ title: catalog.documents.length ? "No matching documents" : "No documents yet", message: catalog.documents.length ? "Nothing matches the current filters." : "Use Upload document at the top to start the catalog." }}
                />
            </Card>
            <DocumentPreview doc={preview} typeLabel={preview ? labelOf(preview) : ""} onClose={() => setPreview(null)} />
            <Modal open={Boolean(upload)} onClose={() => setUpload(null)} title="Upload a document" width={640}>
                {upload && <DocumentForm types={catalog.types} vendors={vendors} preset={upload} onDone={setCatalog} onClose={() => setUpload(null)} records={records} reload={reload} />}
            </Modal>
            <Modal open={Boolean(dpfVendor)} onClose={() => setDpfVendor(null)} title={dpfVendor ? t("DPF certification of {vendor}", { vendor: dpfVendor }) : ""} width={600}>
                {dpfVendor && <DpfLinkForm vendor={dpfVendor} record={records[dpfVendor]} onSaved={reload} onClose={() => setDpfVendor(null)} />}
            </Modal>
            <Modal open={Boolean(editing)} onClose={() => setEditing(null)} title={editing ? `Edit “${editing.title}”` : ""} width={640}>
                {editing && <DocumentForm types={catalog.types} vendors={vendors} doc={editing} onDone={setCatalog} onClose={() => setEditing(null)} />}
            </Modal>
        </div>
    );
}

function ControlPersonsTab({ catalog, setCatalog }) {
    const [form, setForm] = useState({ name: "", email: "", expires_on: inDays(30), note: "" });
    const [state, setState] = useState(null); // null | "busy" | { ok | error }
    const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));

    async function act(action, success) {
        setState("busy");
        try {
            const result = await action();
            setCatalog(result);
            setState(result.sent === false ? { error: "Saved, but the email couldn't be sent. Use Send again." } : { ok: success });
            return true;
        } catch (e) {
            setState({ error: e.message });
            return false;
        }
    }

    async function invite(e) {
        e.preventDefault();
        if (await act(() => inviteControlPerson({ ...form, organisation_name: organisationName() }), `Invitation sent to ${form.email}.`)) {
            setForm({ name: "", email: "", expires_on: inDays(30), note: "" });
        }
    }

    const inviteColumns = [
        { key: "person", header: "Control person", render: (i) => (
            <span className="tw-flex tw-flex-col"><span className="tw-text-text-primary">{i.name || i.email}</span>{i.name && <span className="tw-text-xs tw-text-text-muted">{i.email}</span>}</span>
        ) },
        { key: "status", header: "Status", render: inviteStatus },
        { key: "until", header: "Access until", render: (i) => formatDay(i.expires_at) },
        { key: "last", header: "Last opened", hideOnMobile: true, render: (i) => (i.last_access_at ? formatDay(i.last_access_at) : <span className="tw-text-text-muted">Never</span>) },
        { key: "actions", header: <span className="tw-sr-only">Actions</span>, align: "right", render: (i) => (!i.revoked_at && new Date(i.expires_at) > new Date() ? (
            <span className="tw-inline-flex tw-gap-1">
                <Button size="sm" variant="ghost" onClick={() => act(() => resendInvite(i.id), `A new link was sent to ${i.email}. The old one no longer works.`)}>Send again</Button>
                <Button size="sm" variant="danger" onClick={() => window.confirm(`End access for ${i.email}? They're signed out straight away.`) && act(() => revokeInvite(i.id), `Access for ${i.email} ended.`)}>Revoke</Button>
            </span>
        ) : null) },
    ];
    const logColumns = [
        { key: "at", header: "When", render: (l) => new Date(l.at).toLocaleString() },
        { key: "who", header: "Who", render: (l) => l.email || <span className="tw-text-text-muted">Removed invite</span> },
        { key: "what", header: "What", render: (l) => `${ACTIONS[l.action] || l.action}${l.document_id ? ` ${l.title ? `“${l.title}”` : "a removed document"}${l.vendor ? ` (${l.vendor})` : ""}` : ""}` },
    ];

    return (
        <div className="tw-flex tw-flex-col tw-gap-5">
            <Card title="Invite a control person" description="Auditors, an external DPO or a supervisory authority get read-only access to every document and the vendor overview. They need no account: each visit, we email a one-time sign-in link to the invited address.">
                <form onSubmit={invite} className="tw-flex tw-flex-col tw-gap-3">
                    <div className="tw-grid tw-gap-3" style={GRID}>
                        <label className={LABEL}>Name <input className={FIELD} value={form.name} maxLength={120} placeholder="Jane Doe, External DPO" onChange={set("name")} /></label>
                        <label className={LABEL}>Email <input className={FIELD} type="email" required value={form.email} maxLength={254} placeholder="auditor@firm.com" onChange={set("email")} /></label>
                        <label className={LABEL}>Access until <input className={FIELD} type="date" required min={inDays(1)} max={inDays(180)} value={form.expires_on} onChange={set("expires_on")} style={{ colorScheme: "dark" }} /></label>
                    </div>
                    <label className={LABEL}>
                        Message <span className="tw-text-text-muted">(optional, shown in the email)</span>
                        <textarea className={`${FIELD} tw-h-auto tw-py-2`} rows={2} maxLength={500} value={form.note} onChange={set("note")} style={{ colorScheme: "dark", resize: "vertical" }} />
                    </label>
                    <div className="tw-flex tw-flex-wrap tw-items-center tw-gap-3">
                        <Button type="submit" variant="primary" size="sm" icon="shield-check" loading={state === "busy"}>Send invitation</Button>
                        {state?.ok && <span role="status" className="tw-text-xs tw-text-success">{state.ok}</span>}
                        {state?.error && <span role="alert" className="tw-text-xs tw-text-danger-text">{state.error}</span>}
                    </div>
                </form>
            </Card>
            <Card title="Invited control persons">
                <Table caption="Invited control persons" columns={inviteColumns} rows={catalog.invites} getRowKey={(i) => i.id}
                    empty={{ title: "Nobody invited yet", message: "Invite an auditor or external DPO above." }} />
            </Card>
            <Card title="Access log" description="Every sign-in, opened document and download by a control person.">
                <Table caption="Access log" columns={logColumns} rows={catalog.log} getRowKey={(l) => l.id}
                    empty={{ title: "No access yet", message: "Activity shows here once a control person signs in." }} />
            </Card>
        </div>
    );
}

export default function Evidence() {
    document.title = "Evidence Catalog | Settings | Intastellar Consents";
    const [catalog, setCatalog] = useState(null);
    const [records, setRecords] = useState({});
    const vendorNames = useMemo(() => Object.keys(records), [records]);
    const [error, setError] = useState(null);
    const [tab, setTab] = useState("documents");
    // The upload dialog: null, or what to fill in ({ vendor?, docType? }) when a gap's Upload opened it
    const [upload, setUpload] = useState(null);

    // Vendor records (per vendor, as the Compliance page keeps them) and the catalog with its coverage
    const loadRecords = () => {
        const api = API.gdpr?.vendorCompliance;
        if (!api) return Promise.resolve();
        return fetch(api.url, { headers: api.headers })
            .then((r) => (r.ok ? r.json() : null))
            .then((data) => data?.records && setRecords(data.records))
            .catch(() => {});
    };
    const reload = () => Promise.all([loadEvidence().then(setCatalog), loadRecords()]);
    useEffect(() => {
        loadEvidence().then(setCatalog).catch((e) => setError(e.message));
        loadRecords();
    }, []);

    const vendors = useMemo(
        () => [...new Set([...vendorNames, ...(catalog?.documents || []).map((d) => d.vendor).filter(Boolean)])].sort((a, b) => a.localeCompare(b)),
        [vendorNames, catalog]
    );
    const activeInvites = (catalog?.invites || []).filter((i) => !i.revoked_at && new Date(i.expires_at) > new Date()).length;

    return (
        <>
            <SideNav links={reportsLinks} title="Settings" />
            <main className="dashboard-content settings-subpage settings-subpage--wide">
                <StickyPageTitle title="Evidence Catalog" toolbar={catalog && tab === "documents" ? (
                    <Button size="sm" variant="primary" icon="upload" onClick={() => setUpload({})}>{t("Upload document")}</Button>
                ) : null} />
                <p className="settings-subpage__intro">
                    DPAs, transfer documents and policies in one place, previewed right here. Invite auditors or an
                    external DPO to review them read-only, and see everything they opened.
                </p>
                {error && <p className="settings-subpage__status settings-subpage__status--error">{error}</p>}
                {!catalog && !error && <p className="tw-text-sm tw-text-text-muted" role="status">Loading the catalog…</p>}
                {catalog && (
                    <>
                        <Tabs label="Evidence catalog" idPrefix="evidence" value={tab} onChange={setTab} className="tw-mb-5"
                            tabs={[
                                { id: "documents", label: "Documents", count: catalog.documents.filter((d) => !d.superseded_at && !d.archived_at).length },
                                { id: "people", label: "Control persons", count: activeInvites },
                            ]} />
                        <TabPanel idPrefix="evidence" id="documents" active={tab === "documents"}>
                            <DocumentsTab catalog={catalog} setCatalog={setCatalog} vendors={vendors} upload={upload} setUpload={setUpload} records={records} reload={reload} />
                        </TabPanel>
                        <TabPanel idPrefix="evidence" id="people" active={tab === "people"}>
                            <ControlPersonsTab catalog={catalog} setCatalog={setCatalog} />
                        </TabPanel>
                    </>
                )}
            </main>
        </>
    );
}
