// The CMP's address segment: /consents/dashboard, /consents/domains,
// /consents/reports/… It used to be /gdpr/…; "gdpr" stays the internal key
// in src/API/api.js (API.consents is an alias of API.gdpr), and old /gdpr/…
// links redirect (App.js). The value stored as localStorage "platform" is
// the address segment, so links built from it come out right.
export const CMP_SLUG = "consents";
const LEGACY = { gdpr: CMP_SLUG };

/** The address segment for a stored or legacy platform value. */
export function cmpSlug(value) {
    return LEGACY[value] || value || CMP_SLUG;
}

/** true for the CMP, under its new or its old name. */
export function isCmp(value) {
    return value === CMP_SLUG || value === "gdpr";
}

/** A browser that logged in before the rename still has "gdpr" stored. */
export function migrateStoredPlatform() {
    try {
        const v = localStorage.getItem("platform");
        if (v && LEGACY[v]) localStorage.setItem("platform", LEGACY[v]);
    } catch { /* storage blocked */ }
}

/** /gdpr/reports/x?y#z → /consents/reports/x?y#z */
export function legacyCmpPath(location) {
    const rest = String(location.pathname || "").replace(/^\/gdpr(?=\/|$)/, `/${CMP_SLUG}`);
    return `${rest}${location.search || ""}${location.hash || ""}`;
}
