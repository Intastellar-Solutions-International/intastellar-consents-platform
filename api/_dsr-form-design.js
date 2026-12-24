/**
 * How an organisation's privacy request form looks: brand colour, theme, corners and font,
 * set in DSR setup (Design) and stored as dsr_public_forms.design.
 *
 * Pure, so the public form (api/dsr-public.js), its confirmation email and the live preview
 * in the dashboard draw from the same CSS. Fonts are system fonts only: the form's Content
 * Security Policy allows no font downloads, and a privacy form shouldn't call a font CDN.
 */

export const FORM_THEMES = [
    { id: "auto", label: "Match the visitor's device" },
    { id: "light", label: "Light" },
    { id: "dark", label: "Dark" },
];
export const FORM_CORNERS = [
    { id: "rounded", label: "Rounded", card: 12, field: 8, button: 8 },
    { id: "square", label: "Square", card: 2, field: 2, button: 2 },
    { id: "pill", label: "Soft", card: 20, field: 12, button: 999 },
];
export const FORM_FONTS = [
    { id: "system", label: "System", stack: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif' },
    { id: "humanist", label: "Humanist", stack: '"Segoe UI", Optima, Candara, "Gill Sans", "Trebuchet MS", sans-serif' },
    { id: "rounded", label: "Rounded", stack: 'ui-rounded, "SF Pro Rounded", Nunito, "Varela Round", system-ui, sans-serif' },
    { id: "serif", label: "Serif", stack: 'Georgia, Cambria, "Times New Roman", serif' },
];
/** Intastellar's gold, per theme, when the organisation sets no colour. */
const DEFAULT_ACCENT = { light: "#8a6a1f", dark: "#c9a653" };
export const FORM_DESIGN_DEFAULT = Object.freeze({ accent: "", theme: "auto", corners: "rounded", font: "system" });

import { formT } from "./_dsr-public-i18n.js";

const HEX = /^#[0-9a-f]{6}$/;

/** "#AbC" or "abcdef" → "#aabbcc"; "" when it isn't a colour. */
export function normalizeHex(value) {
    let v = String(value ?? "").trim().toLowerCase();
    if (!v) return "";
    if (!v.startsWith("#")) v = `#${v}`;
    if (/^#[0-9a-f]{3}$/.test(v)) v = `#${v[1]}${v[1]}${v[2]}${v[2]}${v[3]}${v[3]}`;
    return HEX.test(v) ? v : "";
}

/** The design as sent by the dashboard: { design } with defaults filled in, or { error }. */
export function validateFormDesign(input) {
    if (input == null) return { design: { ...FORM_DESIGN_DEFAULT } };
    if (typeof input !== "object" || Array.isArray(input)) return { error: "The design settings are missing" };
    const accent = input.accent ? normalizeHex(input.accent) : "";
    if (input.accent && !accent) return { error: `“${String(input.accent).slice(0, 20)}” isn't a colour (use e.g. #1a73e8)` };
    const pick = (list, value, fallback) => (list.some((o) => o.id === value) ? value : fallback);
    return {
        design: {
            accent,
            theme: pick(FORM_THEMES, input.theme, FORM_DESIGN_DEFAULT.theme),
            corners: pick(FORM_CORNERS, input.corners, FORM_DESIGN_DEFAULT.corners),
            font: pick(FORM_FONTS, input.font, FORM_DESIGN_DEFAULT.font),
        },
    };
}

/** A stored design (or none) as the form uses it; anything unreadable is the default. */
export const formDesign = (stored) => validateFormDesign(stored && typeof stored === "object" ? stored : null).design || { ...FORM_DESIGN_DEFAULT };

function luminance(hex) {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
        .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/** WCAG contrast ratio of two "#rrggbb" colours. */
export function contrast(a, b) {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
}
/** White or black text on a background, whichever reads better: one of them always reaches 4.5:1. */
export const textOn = (hex) => (contrast(hex, "#ffffff") >= contrast(hex, "#000000") ? "#ffffff" : "#000000");

/** The button colour and its text for a theme ("light" | "dark"). */
export function accentFor(design, theme) {
    const accent = design.accent || DEFAULT_ACCENT[theme];
    return { accent, onAccent: textOn(accent) };
}

/**
 * Hints for the dashboard: a brand colour that almost disappears against the form's
 * background is hard to find as a button, and focus outlines use it too.
 */
export function designWarnings(design) {
    if (!design.accent) return [];
    const themes = design.theme === "auto" ? [["light", "#ffffff"], ["dark", "#333333"]] : [[design.theme, design.theme === "dark" ? "#333333" : "#ffffff"]];
    return themes.filter(([, card]) => contrast(design.accent, card) < 3)
        .map(([theme]) => `This colour has little contrast with the ${theme} form background, so buttons and focus outlines are hard to see${design.theme === "auto" ? ` for visitors whose device is set to ${theme}` : ""}.`);
}

const vars = (theme, design) => {
    const { accent, onAccent } = accentFor(design, theme);
    return theme === "dark"
        ? `--bg:#222;--card:#333;--text:#f2f2f2;--muted:#b5b5b5;--line:#555;--field-line:#8f8f8f;--danger:#ff9e94;--accent:${accent};--on-accent:${onAccent}`
        : `--bg:#f5f5f4;--card:#fff;--text:#1c1c1c;--muted:#5f5f5f;--line:#d6d6d3;--field-line:#858581;--danger:#b3261e;--accent:${accent};--on-accent:${onAccent}`;
};

/**
 * The whole stylesheet of the public form pages for a design. `preview` ("light" | "dark")
 * shows one side of an automatic theme, for the dashboard's preview.
 */
export function formPageCss(stored, { preview } = {}) {
    const chosen = formDesign(stored);
    const design = preview && chosen.theme === "auto" ? { ...chosen, theme: preview } : chosen;
    const corners = FORM_CORNERS.find((c) => c.id === design.corners);
    const font = FORM_FONTS.find((f) => f.id === design.font);
    const shape = `--r-card:${corners.card}px;--r-field:${corners.field}px;--r-button:${corners.button}px;--font:${font.stack}`;
    const themes = design.theme === "auto"
        ? `:root{color-scheme:light dark;${vars("light", design)};${shape}}\n@media (prefers-color-scheme:dark){:root{${vars("dark", design)}}}`
        : `:root{color-scheme:${design.theme};${vars(design.theme, design)};${shape}}`;
    return `${themes}
*{box-sizing:border-box}body{margin:0;padding:32px 16px;background:var(--bg);color:var(--text);font:16px/1.5 var(--font)}
main{max-width:600px;margin:0 auto;padding:28px;background:var(--card);border:1px solid var(--line);border-radius:var(--r-card)}
h1{margin:0 0 8px;font-size:24px;line-height:1.25}p{margin:0 0 16px;color:var(--muted)}label{display:block;margin:0 0 16px;font-size:14px;font-weight:600}
input,select,textarea{display:block;width:100%;margin-top:4px;padding:10px;background:transparent;color:inherit;border:1px solid var(--field-line);border-radius:var(--r-field);font:inherit;font-size:16px;font-weight:400}
input:focus-visible,select:focus-visible,textarea:focus-visible,button:focus-visible,a:focus-visible,summary:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
select{appearance:none;-webkit-appearance:none;padding-right:36px;background:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='8' fill='none' stroke='%23888' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m1 1.5 5 5 5-5'/%3E%3C/svg%3E") no-repeat right 14px center}
select option{color:#1c1c1c}.opt{font-weight:400;color:var(--muted)}.hint{display:block;margin-top:4px;font-size:13px;font-weight:400;color:var(--muted)}
button{padding:12px 20px;background:var(--accent);color:var(--on-accent);border:0;border-radius:var(--r-button);font:inherit;font-weight:600;cursor:pointer}
.brand{display:flex;align-items:center;justify-content:space-between;gap:16px;margin:0 0 24px;padding:14px 16px;background:#fff;border-radius:var(--r-field)}.brand img{display:block;height:32px;width:auto;max-width:47%;object-fit:contain}.brand .ics{margin-left:auto}
.top{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}.lang{position:relative;flex-shrink:0;font-size:14px}.lang summary{display:flex;align-items:center;gap:6px;padding:6px 10px;border:1px solid var(--line);border-radius:var(--r-field);color:var(--muted);cursor:pointer;list-style:none}.lang summary::-webkit-details-marker{display:none}.lang ul{position:absolute;right:0;z-index:2;min-width:150px;margin:4px 0 0;padding:4px;list-style:none;background:var(--card);border:1px solid var(--line);border-radius:var(--r-field)}.lang a{display:block;padding:6px 10px;border-radius:6px;color:inherit;text-decoration:none}.lang a:hover,.lang a:focus-visible{background:var(--line)}.lang a[aria-current]{font-weight:600}
.err{margin:0 0 20px;padding:12px 14px;border:2px solid var(--danger);border-radius:var(--r-field);color:inherit}.err p{margin:0 0 4px;color:inherit}.err ul{margin:0;padding-left:20px}.err a{color:inherit}
.hp{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}small{display:block;margin-top:20px;color:var(--muted)}
a{color:inherit;text-decoration:underline;text-underline-offset:2px}h2{margin:0 0 8px;font-size:17px;line-height:1.3}
.langrow{display:flex;justify-content:flex-end;margin:-8px 0 12px}
.next{margin:0 0 24px;padding:14px 16px;border:1px solid var(--line);border-radius:var(--r-field)}.next ol{margin:0;padding-left:20px;color:var(--muted)}.next li+li{margin-top:4px}
.field{margin:0 0 18px}.field label{margin:0 0 4px}.field .hint{margin-top:6px}.field-err{display:block;margin-top:6px;font-size:14px;font-weight:600;color:var(--danger)}.hint.warn{color:var(--text)}
[aria-invalid="true"]{border-color:var(--danger);border-width:2px}
fieldset{margin:0 0 18px;padding:0;border:0;min-width:0}legend{margin:0 0 8px;padding:0;font-size:14px;font-weight:600}
.cards{display:grid;gap:8px}.card{display:flex;align-items:flex-start;gap:12px;margin:0;padding:12px 14px;border:1px solid var(--line);border-radius:var(--r-field);font-weight:400;cursor:pointer}
.card:has(input:checked){border-color:var(--accent);box-shadow:inset 0 0 0 1px var(--accent)}.card:has(input:focus-visible){outline:2px solid var(--accent);outline-offset:2px}.card input:focus-visible{outline:0}
.plain{display:block;font-weight:600}.term{display:block;font-size:13px;color:var(--muted)}
input[type=radio],input[type=checkbox]{display:inline-block;flex-shrink:0;width:18px;height:18px;margin:3px 0 0;padding:0;accent-color:var(--accent)}
.check{display:flex;align-items:flex-start;gap:10px;margin:0 0 18px}.check label{margin:0;font-weight:600}
.behalf{margin:0 0 0 28px}
.about{margin-top:28px;padding-top:20px;border-top:1px solid var(--line);font-size:14px}.about dl{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px 20px;margin:0 0 14px}.about dt{color:var(--muted)}.about dd{margin:0}.about p{margin:0 0 8px}
@media (max-width:480px){body{padding:0}main{border:0;border-radius:0;padding:20px 16px}.behalf{margin-left:0}}`;
}


const escHtml = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/**
 * A sample of the form for the dashboard's live preview (an iframe's srcdoc): the same
 * stylesheet and markup classes as api/dsr-public.js, with example fields and no form action.
 */
export function formPreviewHtml(stored, { company = "Your company", logo = "", preview } = {}) {
    const t = (key, vars) => escHtml(formT("en", key, { company, ...vars }));
    const brand = `<div class="brand">${logo ? `<img src="${escHtml(logo)}" alt="">` : `<strong style="color:#1c1c1c">${escHtml(company)}</strong>`}</div>`;
    const card = (id, checked) => {
        const [, plain, term] = /^(.*?)\s*\(([^()]+)\)$/.exec(formT("en", `type_${id}`)) || [];
        return `<label class="card"><input type="radio" name="type"${checked ? " checked" : ""}><span><span class="plain">${escHtml(plain)}</span><span class="term">${escHtml(term.charAt(0).toUpperCase() + term.slice(1))}</span></span></label>`;
    };
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${formPageCss(stored, { preview })}</style></head><body><main>${brand}
<div class="langrow"><details class="lang"><summary>English</summary></details></div>
<h1>${t("title")}</h1><p>${t("intro")} ${t("intro_free")}</p>
<section class="next"><h2>${t("next_title")}</h2><ol><li>${t("next_confirm")}</li><li>${t("next_handle")}</li><li>${t("next_reply_month")}</li></ol></section>
<form onsubmit="return false">
<fieldset><legend>${t("type_q")}</legend><div class="cards">${card("access", true)}${card("rectification")}${card("erasure")}</div></fieldset>
<div class="field"><label>${t("email")}</label><input type="email" placeholder="name@example.com"><span class="hint">${t("email_hint")}</span></div>
<div class="field"><label>${t("region_q")}</label><select><option>${t("region_GDPR")}</option></select></div>
<div class="check"><input type="checkbox" id="p-b"><label for="p-b">${t("behalf_check")}</label></div>
<button type="button">${t("send")}</button>
</form><small>${t("footer")}</small></main></body></html>`;
}
