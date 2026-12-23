/**
 * Legal basis checks: where Legal Basis Tracking (the purpose table and "Services without
 * consent") disagrees with itself or with what a scan of the site found. Shown on the
 * Compliance page next to the scan; pure, so the page and the reports can share it.
 *
 * Findings: { kind, severity: "warning" | "info", title, detail, purpose?, framework?, service?, hosts? }
 *   tracking_on_li   a purpose on legitimate interest (GDPR) while its tracking hosts load before consent
 *   ads_on_li        marketing or advertising on legitimate interest where consent is the norm
 *   service_vs_table a service runs without consent, but the table puts its purpose on consent
 *   host_not_seen    a service none of whose hostnames the scan saw on this site (often a typo)
 */
import { normalizeHost } from "./_legal-basis.js";
import { isLoaderHost, isTrackingCategory, NO_CONSENT_NEEDED_BEFORE } from "./_transfer-compliance.js";

const PURPOSE_LABELS = {
    analytics: "Analytics & Performance", marketing: "Marketing & Advertising", advertising: "Targeted Advertising",
    functional: "Functional / Preferences", personalisation: "Personalisation", security: "Security & Fraud Prevention",
    payment: "Payment Processing", research: "Research & Development",
};
/** Scan categories (pre_consent_transfers[].category) each tracking purpose covers. */
const PURPOSE_SCAN_CATEGORIES = {
    analytics: ["analytics"],
    marketing: ["advertising", "social"],
    advertising: ["advertising", "fingerprinting"],
    personalisation: ["fingerprinting"],
};
/** Regulations where tracking for marketing needs consent; US state laws work on opt-out instead. */
const CONSENT_REGIMES = ["GDPR", "LGPD", "POPIA", "PDPA", "PDPL", "APA", "LAW25", "PIPEDA"];
const CONSENT_BASES = ["consent", "express_consent"];

const purposeLabel = (id) => PURPOSE_LABELS[id] || id;
/** "GDPR, LGPD and 10 more": long regulation lists stay readable, GDPR first. */
const frameworkList = (items) => {
    const sorted = [...items].sort((a, b) => (b === "GDPR") - (a === "GDPR"));
    return sorted.length > 3 ? `${sorted.slice(0, 2).join(", ")} and ${sorted.length - 2} more` : list(sorted);
};
const list = (items) => (items.length < 3 ? items.join(" and ") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`);

/** Whether `host` is `pattern` or a subdomain of it (how the banner matches a service's hostnames). */
export function hostCovers(pattern, host) {
    const p = normalizeHost(pattern);
    const h = normalizeHost(host);
    return Boolean(p && h && (h === p || h.endsWith(`.${p}`)));
}

/** "js.hsforms.com" → "hsforms": the label before the public suffix, for "did you mean" hints. */
function siteLabel(host) {
    const labels = String(host).split(".");
    if (labels.length < 2) return labels[0] || "";
    const secondLevel = labels.length >= 3 && /^(co|com|org|net|ac|gov|edu)$/.test(labels[labels.length - 2]);
    return labels[labels.length - (secondLevel ? 3 : 2)] || "";
}

/** "hsforms" ~ "hsforms", "hubspotforms" ~ "hubspot": the same name, or one inside the other (4+ letters). */
function similarSite(a, b) {
    if (!a || !b || b.length < 3) return false;
    if (a === b) return true;
    return a.length >= 4 && b.length >= 4 && (a.includes(b) || b.includes(a));
}

/**
 * Findings for one site.
 *   legalBasis  { matrix, services } as GET /api/legal-basis returns it
 *   transfers   the scan's pre_consent_transfers ([{ host, service, category, consentPhase }]), or null without a scan
 *   phaseKnown  whether the scan tagged hosts as before / after consent
 */
export function legalBasisChecks(legalBasis, transfers, { phaseKnown = false } = {}) {
    const matrix = legalBasis?.matrix && typeof legalBasis.matrix === "object" ? legalBasis.matrix : {};
    const services = Array.isArray(legalBasis?.services) ? legalBasis.services : [];
    const scanned = Array.isArray(transfers);
    const hosts = scanned ? transfers.filter((t) => t && t.host) : [];
    const coveredByService = (host) => services.some((s) => (s.hosts || []).some((p) => hostCovers(p, host)));
    const findings = [];

    // 1. Legitimate interest for a tracking purpose while that tracking loads before consent.
    // The table can say legitimate interest, but cookies and device access still need consent (ePrivacy Art. 5(3)).
    if (scanned && phaseKnown) {
        for (const [purpose, categories] of Object.entries(PURPOSE_SCAN_CATEGORIES)) {
            if (matrix.GDPR?.[purpose] !== "legitimate_interest") continue;
            const early = hosts.filter((t) => t.consentPhase === "pre" && categories.includes(t.category)
                && isTrackingCategory(t.category) && !isLoaderHost(t.host) && !NO_CONSENT_NEEDED_BEFORE.has(t.service) && !coveredByService(t.host));
            if (!early.length) continue;
            const vendors = [...new Set(early.map((t) => t.service || t.host))];
            findings.push({
                kind: "tracking_on_li", severity: "warning", purpose, framework: "GDPR", hosts: early.map((t) => t.host),
                title: `${purposeLabel(purpose)} is on legitimate interest, and ${list(vendors.slice(0, 3))}${vendors.length > 3 ? ` and ${vendors.length - 3} more` : ""} load${vendors.length === 1 ? "s" : ""} before consent`,
                detail: "Legitimate interest covers the processing, not cookies or reading the device: those need consent under the ePrivacy Directive (Art. 5(3)) whatever the GDPR basis. Hold these back until consent, or list them under Services without consent if they don't touch the device.",
            });
        }
    }

    // 2. Marketing or targeted advertising on legitimate interest where consent is the norm.
    for (const purpose of ["marketing", "advertising"]) {
        const frameworks = CONSENT_REGIMES.filter((f) => matrix[f]?.[purpose] === "legitimate_interest");
        if (!frameworks.length) continue;
        findings.push({
            kind: "ads_on_li", severity: "warning", purpose, framework: frameworks.join(", "),
            title: `${purposeLabel(purpose)} is on legitimate interest under ${frameworkList(frameworks)}`,
            detail: "Data protection authorities rarely accept legitimate interest for tracking-based marketing or advertising (EDPB, Meta decision 2023). Consent is the safe basis.",
        });
    }

    // 3. A service that runs without consent, while the table says its purpose needs consent.
    for (const s of services) {
        const frameworks = Object.keys(matrix).filter((f) => CONSENT_BASES.includes(matrix[f]?.[s.purpose]));
        if (!frameworks.length) continue;
        findings.push({
            kind: "service_vs_table", severity: "warning", service: s.name, purpose: s.purpose, framework: frameworks.join(", "),
            title: `${s.name} runs without consent, but ${purposeLabel(s.purpose)} is on consent under ${frameworkList(frameworks)}`,
            detail: `Services without consent lists ${s.name} on ${String(s.basis || "").replace(/_/g, " ")}, while the table puts ${purposeLabel(s.purpose)} on consent. Change one of them so the banner and your records say the same.`,
        });
    }

    // 4. A service none of whose hostnames the scan saw: it then never matches, so it's held back
    // like any other script and an objection blocks nothing (js.hubspotforms.com for js.hsforms.net).
    // When one hostname matched, the others are left alone: a scan doesn't submit forms or open chats.
    if (scanned && hosts.length) {
        for (const s of services) {
            if ((s.hosts || []).some((p) => hosts.some((t) => hostCovers(p, t.host)))) continue;
            const patterns = s.hosts || [];
            if (!patterns.length) continue;
            const near = [...new Set(patterns.flatMap((p) => {
                const label = siteLabel(normalizeHost(p) || p);
                return hosts.map((t) => t.host).filter((h) => similarSite(siteLabel(h), label));
            }))].slice(0, 3);
            findings.push({
                kind: "host_not_seen", severity: "info", service: s.name, hosts: patterns, suggestions: near,
                title: `${s.name}: none of its hostnames (${list(patterns)}) was seen on this site in the latest scan`,
                detail: (near.length ? `The scan saw ${list(near)}. If one of those is the service, add that exact hostname in Settings → Legal basis; a whole domain like hubspot.com would also let the vendor's tracking through. ` : "Check the spelling. ")
                    + `Until a hostname matches, ${s.name} is held back like any other script, and objecting to it changes nothing. If this site doesn't use it, ignore this.`,
            });
        }
    }

    const rank = { warning: 0, info: 1 };
    return findings.sort((a, b) => rank[a.severity] - rank[b.severity]);
}
