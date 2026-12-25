import { DATA_REGIONS } from "./_vendor-regions.js";
import { vendorCompany, companyNames } from "./_vendor-companies.js";

/**
 * What the evidence catalog holds and what it is missing, for an auditor at a glance.
 *
 * Per vendor: a DPA, a transfer basis (SCCs or a DPF certificate) and a transfer impact
 * assessment. Each is "present", "missing" or "not_needed"; a present one whose review date is
 * within REVIEW_SOON_DAYS is "due", one past it "overdue". Per organisation: one row per
 * document type (privacy policy, cookie policy, DPIA, RoPA, TOMs).
 *
 * Rules:
 * - DPA: not needed only when the vendor record says so (dpa_status "not_required").
 * - Transfer basis: not needed for vendors keeping data in the EU, or under an adequacy decision.
 *   SCCs inside a DPA count (the DPA's "includes SCCs" box).
 * - TIA: needed when the transfer rests on SCCs (or binding corporate rules); not for the EU, an
 *   adequacy decision or the EU–US Data Privacy Framework, itself an adequacy decision.
 *   DPF proof can be the certificate file, or a link with the date it was checked (the vendor
 *   record's evidence link and confirmation date): the official list (dataprivacyframework.gov) has
 *   no stable link per entry for every vendor, so the vendor's own page about its certification
 *   counts too, where the record says DPF. The check is due again a year later.
 * A vendor we can't place is treated as outside the EU: better a question than a missed gap.
 */
export const REVIEW_SOON_DAYS = 30;
export const ORGANISATION_CHECKLIST = ["privacy_policy", "cookie_policy", "dpia", "ropa", "toms"];

const DAY = 86400000;
const today = (now) => new Date(new Date(now).toISOString().slice(0, 10) + "T00:00:00Z").getTime();

/** "eu", "non-eu" or "unknown"; a group is outside the EU when any of its products is. */
export function vendorRegion(name) {
    if (DATA_REGIONS[name]) return DATA_REGIONS[name];
    const regions = companyNames(name).map((n) => DATA_REGIONS[n]).filter(Boolean);
    if (!regions.length) return "unknown";
    return regions.includes("non-eu") ? "non-eu" : "eu";
}

/** "overdue", "due" or null for a document's review date. */
export function reviewState(doc, now = Date.now()) {
    if (!doc?.review_on) return null;
    const days = (Date.parse(`${doc.review_on}T00:00:00Z`) - today(now)) / DAY;
    if (days < 0) return "overdue";
    return days <= REVIEW_SOON_DAYS ? "due" : null;
}

/** Whether a link points at the official Data Privacy Framework list. */
export function isDpfListLink(url) {
    try {
        const { protocol, hostname } = new URL(String(url));
        return protocol === "https:" && (hostname === "dataprivacyframework.gov" || hostname.endsWith(".dataprivacyframework.gov"));
    } catch {
        return false;
    }
}

/** Whether a link can be opened as proof: https only. */
export function isProofLink(url) {
    try {
        return new URL(String(url)).protocol === "https:";
    } catch {
        return false;
    }
}

/**
 * DPF proof from the vendor record: its evidence link, checked on mechanism_confirmed_at, due a
 * year on. Any https link where the record says DPF; without a recorded mechanism only the official list.
 */
function dpfLink(record, now) {
    const url = record?.evidence_url;
    const official = isDpfListLink(url);
    if (!record?.mechanism_confirmed_at || !(official || (record.mechanism === "dpf" && isProofLink(url)))) return null;
    const next = new Date(`${record.mechanism_confirmed_at}T00:00:00Z`);
    next.setUTCFullYear(next.getUTCFullYear() + 1);
    const reviewOn = next.toISOString().slice(0, 10);
    return { status: reviewState({ review_on: reviewOn }, now) || "present", note: official ? "DPF list entry" : "Vendor's DPF statement", checked_on: record.mechanism_confirmed_at, review_on: reviewOn, url: record.evidence_url };
}

const present = (docs, now) => {
    const doc = docs[0];
    return { status: reviewState(doc, now) || "present", document_id: doc.id, review_on: doc.review_on || null };
};

/** Coverage of one vendor from its current documents (already of this vendor) and its record. */
export function vendorCoverage(vendor, docs, record = {}, now = Date.now()) {
    const region = vendorRegion(vendor);
    const of = (type) => docs.filter((d) => d.doc_type === type);
    const dpa = of("dpa");
    const mechanism = record?.mechanism || null;
    const inEu = region === "eu" || mechanism === "adequacy";

    const dpaCell = dpa.length ? present(dpa, now)
        : record?.dpa_status === "not_required" ? { status: "not_needed", note: "Recorded as not required" }
        : { status: "missing", note: record?.dpa_status === "requested" ? "Requested, not uploaded" : null };

    const sccs = [...of("sccs"), ...dpa.filter((d) => d.includes_sccs)];
    const dpf = of("dpf");
    const basisDocs = mechanism === "dpf" ? [...dpf, ...sccs] : [...sccs, ...dpf];
    // A DPF list link counts where the transfer rests on the DPF, or nothing else is recorded
    const link = mechanism === "dpf" || !mechanism ? dpfLink(record, now) : null;
    const transfer = inEu ? { status: "not_needed", note: region === "eu" ? "Data stays in the EU" : "Adequacy decision" }
        : mechanism === "dpf" && !dpf.length && link ? link
        : basisDocs.length ? { ...present(basisDocs, now), note: sccs.includes(basisDocs[0]) ? (basisDocs[0].doc_type === "dpa" ? "SCCs in the DPA" : "SCCs") : "DPF certificate" }
        : link ? link
        : { status: "missing", note: mechanism === "dpf" ? "DPF certificate or link" : mechanism === "sccs" ? "SCCs" : "SCCs or DPF certificate" };

    // DPF is an adequacy decision: no TIA. Otherwise SCCs (recorded, uploaded, or assumed) need one.
    const onDpf = mechanism === "dpf" || (!mechanism && (dpf.length > 0 || link) && sccs.length === 0);
    const tiaDocs = of("tia");
    const tia = inEu || onDpf ? { status: "not_needed", note: inEu ? null : "Data Privacy Framework" }
        : tiaDocs.length ? present(tiaDocs, now)
        : { status: "missing", note: "Needed for SCCs" };

    return { vendor, region, mechanism, dpa: dpaCell, transfer, tia };
}

/**
 * The whole view: { vendors: [...], organisation: [{ type, ...cell }], gaps }.
 * documents: the catalog (archived and replaced ones are skipped); records: { [vendor]: record }.
 */
export function evidenceCoverage(documents, records = {}, now = Date.now()) {
    const current = (documents || []).filter((d) => !d.superseded_at && !d.archived_at);
    const names = new Set([...Object.keys(records || {}), ...current.filter((d) => d.vendor).map((d) => d.vendor)].map(vendorCompany));
    const vendors = [...names].sort((a, b) => a.localeCompare(b)).map((vendor) =>
        vendorCoverage(vendor, current.filter((d) => d.vendor && vendorCompany(d.vendor) === vendor), records?.[vendor], now));

    const organisation = ORGANISATION_CHECKLIST.map((type) => {
        const docs = current.filter((d) => !d.vendor && d.doc_type === type);
        return { type, ...(docs.length ? present(docs, now) : { status: "missing" }) };
    });

    const cells = [...vendors.flatMap((v) => [v.dpa, v.transfer, v.tia]), ...organisation];
    const count = (status) => cells.filter((c) => c.status === status).length;
    return { vendors, organisation, gaps: { missing: count("missing"), overdue: count("overdue"), due: count("due") } };
}
