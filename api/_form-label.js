// Readable names for form ids. The tracker identifies a form by its id, name,
// first class or action, so the Forms page showed ".tt__bar",
// "omnisend-form-6530eac3c6d9c8e0e6cbcad8-step-0-submit-form" or a CSS-module
// hash ("._form_1ozv1_297"). Shared by the API and the dashboard
// (src/Pages/Analytics/formKinds.js re-exports it); no imports, so both can load it.

// Embedded widgets the tracker tags with a provider (api/a.js's postMessage listeners)
const PROVIDER_LABELS = { hubspot: "HubSpot", typeform: "Typeform", calendly: "Calendly", tally: "Tally" };

// Form builders recognisable from the id they generate
const ID_PROVIDERS = [
    [/^omnisend-form-/i, "Omnisend"],
    [/^(hsForm_|hs-form|hbspt)/i, "HubSpot"],
    [/^(mc-embedded-subscribe-form|mc4wp-form)/i, "Mailchimp"],
    [/^(klaviyo|kl-private)/i, "Klaviyo"],
    [/^wpforms-form-/i, "WPForms"],
    [/^gform_/i, "Gravity Forms"],
    [/^wpcf7-f\d+/i, "Contact Form 7"],
    [/^(elementor-form|elementor-)/i, "Elementor"],
    [/^(umbraco-forms|umbracoForm)/i, "Umbraco Forms"],
];

export function formLabel(formId, provider) {
    if (provider && PROVIDER_LABELS[provider]) return `${PROVIDER_LABELS[provider]} form`;
    let id = String(formId || "").trim();
    if (!id || id === "unknown" || id === "form") return "Unnamed form";
    // The form's action, used when it had no id: a path reads fine as it is
    if (id.startsWith("/")) return id;
    id = id.replace(/^[#.]+/, "");
    for (const [re, name] of ID_PROVIDERS) if (re.test(id)) return `${name} form`;
    const words = id
        .replace(/_[a-z0-9]{5}_\d+$/i, "")                      // CSS-module hash: _form_1ozv1_297
        .replace(/(^|[-_])[0-9a-f]{12,}(?=$|[-_])/gi, "$1")      // generated ids
        .replace(/[-_]+/g, " ")
        .split(" ")
        .filter(Boolean);
    if (!words.length || (words.length === 1 && /^form$/i.test(words[0]))) return "Unnamed form";
    return words.map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");
}
