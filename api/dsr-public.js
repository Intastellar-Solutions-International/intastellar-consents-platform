import { createHash, randomBytes } from "crypto";
import { getPool } from "./_db.js";
import { LOGO_DATA_URI } from "./_report-logo.js";
import { isPlatformHost, normalizeHost } from "./_known-hosts.js";
import { notifyNewRequest } from "./_dsr-notify.js";
import { emailLayout, emailEsc, emailP, emailFacts, INTASTELLAR_LOGO_ATTACHMENT, EMAIL_FONT } from "./_email-layout.js";
import { FORM_LANGUAGES, formT, pickFormLanguage } from "./_dsr-public-i18n.js";
import { formPageCss, formDesign, accentFor } from "./_dsr-form-design.js";
import { ensureDsrTables, createRequest, validateNewRequest, validatePublicSubmission, REQUEST_TYPES, PUBLIC_REGIONS } from "./_dsr.js";

/**
 * The public page where someone can send a data subject request. Reached at
 * /privacy-request/<form token>. Nothing reaches the organisation until the
 * person confirms their email from the link we send them, and the confirm
 * link needs a button press so mail scanners can't trigger it.
 */
const BASE = "https://www.intastellarconsents.com";
const SENDER = "privacy@intastellar.com"; // Not RESEND_FROM, which is the address for product alerts.
const CONFIRM_DAYS = 7;
const MAX_PER_IP_HOUR = 5;
const MAX_PER_FORM_DAY = 200;

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const sha = (v) => createHash("sha256").update(v).digest("hex");

/** Always on white, because either logo may be dark-on-transparent. */
function brandBar(form) {
    const company = form?.logo_data ? `<img class="co" src="${esc(form.logo_data)}" alt="${esc(form.company_name)}">` : "";
    return `<div class="brand">${company}<img class="ics" src="${LOGO_DATA_URI}" alt="Intastellar Consents"></div>`;
}

function page(title, body, form, lang = "en") {
    return `<!doctype html><html lang="${esc(lang)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title>
<style>
${formPageCss(form?.design)}
</style></head><body><main>${brandBar(form)}${body}</main></body></html>`;
}

const GLOBE = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/></svg>`;

/** Plain links, because this page runs no JavaScript. */
function languageMenu(form, lang, consentId) {
    const current = FORM_LANGUAGES.find((l) => l.id === lang);
    const items = FORM_LANGUAGES.map((l) => `<li><a href="/privacy-request/${esc(form.token)}?lang=${l.id}${consentId ? `&consent_id=${encodeURIComponent(consentId)}` : ""}" hreflang="${l.id}" lang="${l.id}"${l.id === lang ? ' aria-current="true"' : ""}>${esc(l.name)}</a></li>`).join("");
    return `<details class="lang"><summary aria-label="${esc(formT(lang, "language"))}: ${esc(current.name)}">${GLOBE}${esc(current.name)}</summary><ul>${items}</ul></details>`;
}

/**
 * The form's Tag Manager container, which brings the cookie banner with it, so
 * it has to load straight away and the banner decides what else may run. Only
 * ever given to a page on the form's own custom domain: a container runs its
 * owner's scripts, and on our domain those could reach a dashboard user's session.
 */
/** The same two scripts as the install snippet (src/Functions/installSnippet.js). */
const BANNER_CORE = "https://consents.cdn.intastellarsolutions.com/uc.js";
const HOST_RE = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const cleanHost = (value) => String(value || "").trim().toLowerCase().replace(/^[a-z]+:\/\//, "").split(/[/?#:]/)[0].replace(/^www\./, "");

/**
 * The site whose banner the form's page shows: the form's domain, or else the custom domain's
 * parent (privacy.example.com → example.com; root domains can't be custom domains). The banner
 * sets its consent cookie on the root domain, so a visitor's choice on the site counts here too.
 */
export function bannerDomain(form) {
    const own = cleanHost(form?.domain);
    if (HOST_RE.test(own)) return own;
    const custom = cleanHost(form?.custom_domain);
    const parent = custom.split(".").slice(1).join(".");
    return HOST_RE.test(parent) && parent.includes(".") ? parent : null;
}

/** The organisation's cookie banner, first in the page, so it decides before anything else runs. */
export function bannerScripts(form) {
    const domain = bannerDomain(form);
    return domain ? `<script src="https://downloads.intastellarsolutions.com/cookieconsents/${esc(domain)}/config.js"></script><script src="${BANNER_CORE}"></script>` : "";
}

function trackingScript(form) {
    const id = JSON.stringify(form.gtm_id).replace(/</g, "\\u003c");
    return `<script>(function(){if(location.search.indexOf("consent_id=")>-1){var u=new URL(location.href);u.searchParams.delete("consent_id");history.replaceState(null,"",u)}window.dataLayer=window.dataLayer||[];dataLayer.push({"gtm.start":Date.now(),event:"gtm.js"});var s=document.createElement("script");s.async=true;s.src="https://www.googletagmanager.com/gtm.js?id="+encodeURIComponent(${id});document.head.appendChild(s)})();</script>`;
}

export function formPage(form, error = "", values = {}, lang = "en", { tracking = false, banner = false } = {}) {
    const t = (key, vars) => esc(formT(lang, key, vars));
    const option = (id, label, current) => `<option value="${esc(id)}"${id === current ? " selected" : ""}>${label}</option>`;
    const optional = `<span class="opt">${t("optional")}</span>`;
    const company = form.company_name;
    return page(`${formT(lang, "title")}: ${company}`, `<div class="top"><h1>${t("title")}</h1>${languageMenu(form, lang, values.consent_id)}</div>
<p>${t("intro", { company })}</p>
${banner ? bannerScripts(form) : ""}
${tracking ? trackingScript(form) : ""}
${error ? `<p class="err" role="alert">${esc(error)}</p>` : ""}
<form method="post" action="/privacy-request/${esc(form.token)}">
<input type="hidden" name="lang" value="${esc(lang)}">
${values.consent_id ? `<input type="hidden" name="consent_id" value="${esc(values.consent_id)}">` : ""}
<label>${t("email")}<input type="email" name="email" required maxlength="255" autocomplete="email" placeholder="name@example.com" value="${esc(values.email)}"></label>
<label>${t("name")} ${optional}<input name="name" maxlength="255" autocomplete="name" value="${esc(values.name)}"></label>
<label>${t("type_q")}<select name="type">${REQUEST_TYPES.map((r) => option(r.id, t(`type_${r.id}`), values.type)).join("")}</select></label>
<label>${t("region_q")}<select name="region">${PUBLIC_REGIONS.map((r) => option(r.id, t(`region_${r.id}`), values.region)).join("")}</select><span class="hint">${t("region_hint")}</span></label>
<label>${t("message_q")} ${optional}<textarea name="message" rows="4" maxlength="4000">${esc(values.message)}</textarea></label>
<label class="hp" aria-hidden="true">Website<input name="website" tabindex="-1" autocomplete="off"></label>
<input type="hidden" name="started" value="${Date.now()}">
<button type="submit">${t("send")}</button>
</form>
<small>${t("footer")}</small>`, form, lang);
}

/** A page with just a heading and a sentence; `name` picks the wording. */
function notice(name, lang, form, vars) {
    const title = formT(lang, `${name}_title`, vars);
    return page(title, `<h1>${esc(title)}</h1><p>${esc(formT(lang, `${name}_text`, vars))}</p>`, form, lang);
}

/** The logo travels as an inline attachment; one mail clients can't show falls back to the company name. */
function emailButtonColours(form) {
    const { accent, onAccent } = accentFor(formDesign(form?.design), "light");
    return { color: accent, textColor: onAccent };
}

export function confirmationEmail(form, lang, link) {
    const company = form.company_name;
    const t = (key) => esc(formT(lang, key, { company }));
    const logo = /^data:image\/(png|jpeg);base64,(.+)$/.exec(form.logo_data || "");
    const brand = logo
        ? `<img src="cid:company-logo" alt="${esc(company)}" height="48" style="display:block;height:48px;width:auto;max-width:240px;border:0">`
        : `<span style="${EMAIL_FONT}font-size:20px;font-weight:700;color:#1c1c1c">${esc(company)}</span>`;
    return {
        subject: formT(lang, "mail_subject", { company }),
        html: emailLayout({
            lang, brand,
            heading: formT(lang, "confirm_title"),
            body: emailP(t("mail_intro")),
            // The form's brand colour on the button; emails are always light
            cta: { label: formT(lang, "mail_button"), href: link, ...emailButtonColours(form) },
            note: `${t("mail_expires")}<br>${t("mail_ignore")}<br><br><span style="font-size:13px;word-break:break-all">${t("mail_fallback")}<br><a href="${esc(link)}" style="color:#8a6a1f">${esc(link)}</a></span>`,
            footer: t("mail_footer"),
        }),
        attachments: logo ? [{ filename: `logo.${logo[1] === "jpeg" ? "jpg" : "png"}`, content: logo[2], content_id: "company-logo" }] : [],
    };
}

const longDate = (value) => new Date(value).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/** To the company's team. Holds no personal details, which stay behind the login. */
export function newRequestEmail(form, request) {
    const type = REQUEST_TYPES.find((t) => t.id === request.type)?.label || request.type;
    return {
        subject: `New data subject request for ${form.company_name}`,
        html: emailLayout({
            badge: { text: "Action needed", tone: "warning" },
            heading: "New data subject request",
            body: emailP(`Someone sent a request through the ${emailEsc(form.company_name)} privacy form and confirmed their email.`) + emailFacts([
                ["Request", emailEsc(type)],
                ["Regulation", emailEsc(String(request.regulation).replace("_", " "))],
                ["Received", emailEsc(longDate(request.received_at))],
                ["Response due", emailEsc(longDate(request.due_at))],
            ]),
            cta: { label: "Open the request", href: `${BASE}/consents/reports/dsr/${request.id}` },
            note: "The person's details are in the DSR portal.",
        }),
        attachments: [INTASTELLAR_LOGO_ATTACHMENT],
    };
}

async function sendEmail(to, subject, html, attachments) {
    const key = process.env.RESEND_API_KEY;
    if (!key) return false;
    const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from: SENDER, to: [to], subject, html, ...(attachments?.length ? { attachments } : {}) }),
    });
    if (!response.ok) console.error("[dsr-public] email failed:", response.status, (await response.text().catch(() => "")).slice(0, 300));
    return response.ok;
}

const BASE_POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'self'; base-uri 'none'";
// The cookie banner on a custom domain: its scripts and the requests it makes (config, legal basis,
// geo, locale files, analytics.js, which records consents). Inline scripts stay allowed because the banner adds its own.
const BANNER_POLICY = "default-src 'none'; script-src 'unsafe-inline' https://downloads.intastellarsolutions.com https://consents.cdn.intastellarsolutions.com https://cdn.intastellar.eu https://www.intastellarsolutions.com https://www.intastellarconsents.com; style-src 'unsafe-inline' https:; img-src data: https:; font-src data: https:; connect-src https:; frame-src https:; form-action 'self'; base-uri 'none'";
// Tag Manager injects inline tags and loads from many hosts, so this can't be narrower.
const TRACKING_POLICY = "default-src 'none'; script-src 'unsafe-inline' https:; style-src 'unsafe-inline' https:; img-src data: https:; font-src data: https:; connect-src https:; frame-src https:; form-action 'self'; base-uri 'none'";

function send(res, status, html, policy = BASE_POLICY) {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Security-Policy", policy);
    res.setHeader("X-Content-Type-Options", "nosniff");
    return res.status(status).send(html);
}

async function loadFormByDomain(db, host) {
    const { rows } = await db.query(`SELECT * FROM dsr_public_forms WHERE custom_domain = $1 AND enabled = TRUE`, [normalizeHost(host)]);
    return rows[0] || null;
}

const requestHost = (req) => req.headers["x-forwarded-host"] || req.headers.host;
const formOrigin = (form) => (form.custom_domain && form.custom_domain_status === "active" ? `https://${form.custom_domain}` : BASE);

async function loadForm(db, token) {
    const { rows } = await db.query(`SELECT * FROM dsr_public_forms WHERE token = $1 AND enabled = TRUE`, [String(token).slice(0, 64)]);
    return rows[0] || null;
}

async function submit(req, res, db, form, lang, { banner = false } = {}) {
    const body = req.body || {};
    const values = validatePublicSubmission(body, form);
    const again = (error) => formPage(form, error, body, lang, { banner });
    const policy = banner ? BANNER_POLICY : BASE_POLICY;
    if (values.spam) return send(res, 200, notice("check", lang, form));
    if (values.error) return send(res, 400, again(formT(lang, values.error)), policy);

    const ip = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
    const ipHash = sha(`${ip}|${process.env.CRON_SECRET || ""}`);
    const { rows: [{ by_ip, by_form }] } = await db.query(
        `SELECT COUNT(*) FILTER (WHERE ip_hash = $1 AND created_at > NOW() - INTERVAL '1 hour')::int AS by_ip,
                COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '1 day')::int AS by_form
           FROM dsr_public_submissions WHERE form_token = $2`,
        [ipHash, form.token]
    );
    if (by_ip >= MAX_PER_IP_HOUR || by_form >= MAX_PER_FORM_DAY) return send(res, 429, notice("busy", lang, form));

    const code = randomBytes(24).toString("base64url");
    await db.query(
        `INSERT INTO dsr_public_submissions (token_hash, form_token, payload, ip_hash, expires_at) VALUES ($1, $2, $3::jsonb, $4, NOW() + INTERVAL '${CONFIRM_DAYS} days')`,
        [sha(code), form.token, JSON.stringify({ ...values, lang }), ipHash]
    );
    const link = `${formOrigin(form)}/privacy-request/confirm/${code}?lang=${lang}`;
    const mail = confirmationEmail(form, lang, link);
    const sent = await sendEmail(values.requester_email, mail.subject, mail.html, mail.attachments);
    if (!sent) {
        await db.query(`DELETE FROM dsr_public_submissions WHERE token_hash = $1`, [sha(code)]);
        return send(res, 503, again(formT(lang, "error_send")), policy);
    }
    return send(res, 200, notice("check", lang, form));
}

function confirmPage(code, lang) {
    const title = formT(lang, "confirm_title");
    return page(title, `<h1>${esc(title)}</h1><p>${esc(formT(lang, "confirm_text"))}</p><form method="post" action="/privacy-request/confirm/${esc(code)}?lang=${lang}"><button type="submit">${esc(formT(lang, "confirm_button"))}</button></form>`, null, lang);
}

async function confirm(res, db, code, lang) {
    // Deleting first makes the link single-use, even if pressed twice.
    const { rows } = await db.query(
        `DELETE FROM dsr_public_submissions WHERE token_hash = $1 AND expires_at > NOW() RETURNING form_token, payload, created_at`,
        [sha(String(code))]
    );
    if (!rows[0]) return send(res, 410, notice("gone", lang));
    const form = await loadForm(db, rows[0].form_token);
    if (!form) return send(res, 410, notice("closed", lang));
    const received = new Date(rows[0].created_at).toISOString().slice(0, 10);
    const values = validateNewRequest({ ...rows[0].payload, received_at: received, domain: form.domain });
    if (values.error) return send(res, 400, notice("wrong", lang, form));
    const request = await createRequest(db, form.organisation_id, "Public request form", { ...values, source: "public_form" });
    await db.query(`INSERT INTO dsr_events (request_id, organisation_id, actor, action) VALUES ($1, $2, $3, 'email_confirmed')`, [request.id, form.organisation_id, values.requester_email]);
    await notifyNewRequest(db, form, request, REQUEST_TYPES.find((t) => t.id === request.type)?.label || request.type);
    if (form.notify_email) {
        const mail = newRequestEmail(form, request);
        await sendEmail(form.notify_email, mail.subject, mail.html, mail.attachments).catch(() => {});
    }
    return send(res, 200, notice("received", lang, form, { company: form.company_name }));
}

export default async function handler(req, res) {
    if (req.method !== "GET" && req.method !== "POST") {
        res.setHeader("Allow", "GET, POST");
        return res.status(405).end();
    }
    const lang = pickFormLanguage(req.query.lang || req.body?.lang, req.headers["accept-language"]);
    try {
        const db = getPool();
        await ensureDsrTables(db);
        if (req.query.confirm) return req.method === "POST" ? await confirm(res, db, req.query.confirm, lang) : send(res, 200, confirmPage(req.query.confirm, lang));
        const host = requestHost(req);
        const custom = !isPlatformHost(host);
        let form = req.query.token ? await loadForm(db, req.query.token) : null;
        if (custom) {
            const own = await loadFormByDomain(db, host);
            // A customer's domain only ever shows that customer's form.
            form = own && (!req.query.token || own.token === req.query.token) ? own : null;
            if (!own && req.query.host) {
                res.setHeader("Location", BASE);
                return res.status(302).end();
            }
        }
        if (!form) return send(res, 404, notice("missing", lang));
        // On the organisation's own subdomain the page is part of its site, so its banner shows
        const banner = custom && Boolean(bannerDomain(form));
        if (req.method === "POST") return await submit(req, res, db, form, lang, { banner });
        const tracking = custom && Boolean(form.gtm_id);
        const policy = tracking ? TRACKING_POLICY : banner ? BANNER_POLICY : BASE_POLICY;
        return send(res, 200, formPage(form, "", { consent_id: /^[\w-]{1,128}$/.test(String(req.query.consent_id || "")) ? req.query.consent_id : "" }, lang, { tracking, banner }), policy);
    } catch (err) {
        console.error("[dsr-public]", err.message);
        return send(res, 500, notice("wrong", lang));
    }
}
