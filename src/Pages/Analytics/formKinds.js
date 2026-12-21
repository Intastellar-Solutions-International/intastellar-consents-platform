// Shared by the Forms page and the Overview insights, so both judge the same forms.
/** Site search, not a form to complete: by its id, class, label or action. */
export function isSearchForm(f) {
    return /(^|[^a-z])(search|s[oø]g(ning)?|suche|recherche|buscar|zoek|query)([^a-z]|$)/i
        .test([f.formId, f.label, f.formAction].filter(Boolean).join(" "));
}
