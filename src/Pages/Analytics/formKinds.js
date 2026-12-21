// Shared by the Forms page and the Overview insights, so both judge the same forms.
export { formLabel } from "../../../api/_form-label.js";
/** Site search, not a form to complete: by its id, class, label or action. */
export function isSearchForm(f) {
    return /(^|[^a-z])(search|s[oø]g(ning)?|suche|recherche|buscar|zoek|query)([^a-z]|$)/i
        .test([f.formId, f.label, f.formAction].filter(Boolean).join(" "));
}

// Never leads unless the site marks them so: sign-in, password, upload, search.
// Same pattern as NOT_A_LEAD_PATTERN in api/_conversions.js, which decides what
// counts as a conversion — keep the two identical.
export const NOT_A_LEAD_RE = /(^|[^a-z])(log-?in|log-?on|sign-?in|password|passwort|adgangskode|upload|search|s[oø]g(ning)?|suche|recherche|buscar|zoek)([^a-z]|$)/i;

/** A form whose submits don't count as leads until someone marks them so. */
export function isNotALeadByDefault(f) {
    return NOT_A_LEAD_RE.test([f.formId, f.formAction].filter(Boolean).join(" "));
}
