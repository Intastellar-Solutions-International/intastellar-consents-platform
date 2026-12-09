/**
 * Shield: what was written in the form. siteverify runs this on the fields
 * the site's server sends along with the token (IntaShield.php sends $_POST),
 * in memory only: the content is never stored or logged. What's kept is the
 * reason codes below, which wording groups matched ("g:seo" …), and the
 * message's similarity fingerprint (api/_shield-learn.js), which can't be
 * turned back into text.
 *
 * Aimed at cold outreach sent through contact forms by people or tools that
 * pass the browser checks: directory listings, SEO / backlink offers, web
 * design and lead-gen pitches, "reply yes to …". A real enquiry rarely
 * matches more than one pattern group, so one group is only a soft signal.
 *
 * Reasons:
 *   spam-content       3+ pattern groups: hard, the submission fails
 *   sales-pitch        1–2 pattern groups: soft (one group costs 0.3, two 0.6)
 * Owners' feedback reweighs each group per site: a group a site's real
 * visitors keep using counts less there, so it takes more of them to fail.
 *   promotes-own-site  the sender's own (non-freemail) domain is advertised in the message
 *   fake-phone         1000000000, 1234567890, 5555555 …
 *   many-links         3+ links, or a link shortener
 */

export const CONTENT_PENALTY = 0.3;
const MAX_FIELDS = 50;
const MAX_FIELD_CHARS = 5000;
const MAX_TOTAL_CHARS = 20000;

// Never analysed, whatever the form sends.
const SKIP_FIELD = /pass(word)?|pwd|card|cc[-_]?num|cvc|cvv|iban|ssn|token|secret|csrf|nonce|inta[-_]shield/i;
const PHONE_FIELD = /phone|tel|mobil|telefon|handy/i;

// One entry per kind of pitch; a message counts each group once.
const PATTERN_GROUPS = [
    // Listing the business somewhere ("add your business", "Ihr Unternehmen eintragen", "tilføje jeres virksomhed")
    ["listing", /\b(add|list|feature|include|publish)\s+(your|ur)\s+(business|company|website|site|hotel|shop|listing|venue|property)\b/i],
    ["listing", /\b(Ihr(en)?|Ihre)\s+(Unternehmen|Betrieb|Firma|Hotel|Geschäft)\s+(kostenlos\s+)?(eintragen|aufnehmen|listen|hinzufügen)\b/i],
    ["listing", /\btilføje\s+(din|jeres)\s+(virksomhed|forretning|hotel|butik)\b/i],
    // Directories, catalogues, marketplaces pitched at the reader
    ["directory", /\b(directory|catalogue|catalog|business\s+listing|marketplace|travel\s+guide|Verzeichnis|Katalog|katalog)\b[^.?!]{0,60}\b(free|kostenlos|gratis|add\s+your|Ihr|jeres)\b|\b(free|kostenlos|gratis)\b[^.?!]{0,60}\b(directory|catalogue|catalog|listing|Verzeichnis|Eintrag|optagelse)\b/i],
    ["directory", /\bwe\s+(make|run|built|created|operate|launched|have\s+built)\s+[^.?!]{0,50}\b(directory|catalogue|catalog|marketplace|travel\s+guide|listing\s+site)\b/i],
    // "free, no commission"
    ["no-commission", /\b(no|zero|without)\s+(commission|fees?|cost)\b|\bkeine\s+(Provision|Gebühren|Kosten)\b|\bingen\s+(provision|gebyrer|omkostninger)\b/i],
    // "reply yes", "send 'yes' to …"
    ["reply-yes", /\b(reply|send|respond|answer|write)\b[^.?!]{0,20}["“„'‘]?\s*(yes|ok|interested)\s*["”“'’]?(?=[\s.,!]|$)|\bantworten\s+Sie\s+(mit\s+)?["„]?\s*ja\b|\bsvar\s+(blot\s+)?["„]?\s*ja\b/i],
    // SEO and backlinks
    ["seo", /\b(seo|backlinks?|guest\s+posts?|link\s+building|domain\s+authority|(rank(ing)?|position)\s+(on|in|higher\s+on)\s+google|first\s+page\s+of\s+google|Google[-\s]Ranking|Suchmaschinenoptimierung|søgemaskineoptimering)\b/i],
    // Growth / agency pitches
    ["growth", /\b(increase|boost|grow|double|skyrocket)\s+(your\s+)?(website\s+)?(traffic|sales|leads|revenue|ranking|conversions|bookings)\b/i],
    ["agency", /\b(web\s*(site)?\s+(re)?design|app\s+development|lead\s+generation|marketing\s+services|virtual\s+assistants?|outsourc\w+|white[-\s]label|appointment\s+setting|cold\s+email)\b/i],
    // Money / scams
    ["money", /\b(crypto(currency)?|bitcoin|forex|investment\s+opportunity|casino|payday\s+loans?|loan\s+offer|guaranteed\s+(returns|income))\b/i],
    // Mass-mail tells
    ["mass-mail", /\b(unsubscribe|opt[\s-]?out|reply\s+stop|not\s+interested\?\s+just)\b/i],
];

const FREEMAIL = new Set([
    "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com", "yahoo.com", "icloud.com",
    "me.com", "aol.com", "gmx.de", "gmx.net", "web.de", "t-online.de", "proton.me", "protonmail.com", "mail.dk",
    "jubii.dk", "hotmail.dk", "live.dk", "yahoo.dk", "outlook.dk",
]);

const EMAIL = /[a-z0-9._%+-]+@([a-z0-9-]+(?:\.[a-z0-9-]+)+)/gi;
const URL_LIKE = /\b(?:https?:\/\/|www\.)[^\s<>"']+|\b[a-z0-9-]+\.(?:com|net|org|io|co|info|biz|de|dk|eu|se|no|nl|fr|es|it|pl|uk|us|app|site|online|store|shop)\b(?:\/[^\s<>"']*)?/gi;
const SHORTENER = /\b(bit\.ly|tinyurl\.com|t\.co|goo\.gl|ow\.ly|is\.gd|buff\.ly|rebrand\.ly|cutt\.ly|shorturl\.at)\b/i;

/** Field values as strings, without anything sensitive, within the size limits. */
export function cleanFields(fields) {
    if (!fields || typeof fields !== "object" || Array.isArray(fields)) return [];
    const out = [];
    let total = 0;
    for (const [name, raw] of Object.entries(fields).slice(0, MAX_FIELDS)) {
        if (SKIP_FIELD.test(name)) continue;
        const values = Array.isArray(raw) ? raw : [raw];
        for (const v of values) {
            if (typeof v !== "string" && typeof v !== "number") continue;
            const value = String(v).slice(0, MAX_FIELD_CHARS);
            if (!value.trim() || total + value.length > MAX_TOTAL_CHARS) continue;
            total += value.length;
            out.push({ name: String(name), value });
        }
    }
    return out;
}

// A number nobody really has: a run of 6+ equal digits after the first,
// all one digit, or straight ascending/descending sequences.
export function isFakePhone(value) {
    const digits = String(value).replace(/\D/g, "");
    if (digits.length < 7 || digits.length > 15) return false;
    if (/^(\d)\1+$/.test(digits)) return true;
    if (/(\d)\1{5,}/.test(digits.slice(1))) return true;
    return "01234567890123456789".includes(digits) || "98765432109876543210".includes(digits);
}

const domainOf = (host) => host.toLowerCase().replace(/^www\./, "").replace(/[.,;:!?)]+$/, "");

// The written message, without names, emails and phone numbers: values of
// three words or more. What the fingerprint is made from.
export function messageText(items) {
    return items.filter((i) => i.value.trim().split(/\s+/).length >= 3).map((i) => i.value).join("\n");
}

/**
 * fields: { name: value } as the form posted it; weights: feature →
 * multiplier from feedback (api/_shield-learn.js), none means the defaults.
 * Returns { reasons, hard, penalty, features, message } — penalty is what
 * to take off the score, message the text to fingerprint (memory only).
 */
export function checkContent(fields, weights = null) {
    const items = cleanFields(fields);
    const reasons = [];
    if (!items.length) return { reasons, hard: false, penalty: 0, features: [], message: "" };

    const text = items.map((i) => i.value).join("\n");
    const weight = (feature) => weights?.get(feature) ?? 1;

    const features = [...new Set(PATTERN_GROUPS.filter(([, re]) => re.test(text)).map(([group]) => `g:${group}`))];
    // Three groups at their default weight fail it; one a site's visitors
    // often use (weight < 1) needs more company.
    const groupWeight = features.reduce((sum, f) => sum + weight(f), 0);
    let penalty = 0;
    let hard = false;
    if (groupWeight >= 3 - 1e-9) {
        reasons.push("spam-content");
        hard = true;
    } else if (features.length) {
        reasons.push("sales-pitch");
        penalty += CONTENT_PENALTY * groupWeight;
    }

    // The sender's company domain advertised in their own message.
    const senderDomains = new Set();
    for (const i of items) {
        for (const m of i.value.matchAll(EMAIL)) {
            const d = domainOf(m[1]);
            if (!FREEMAIL.has(d)) senderDomains.add(d);
        }
    }
    const withoutEmails = text.replace(EMAIL, " ");
    const links = [...withoutEmails.matchAll(URL_LIKE)].map((m) => m[0]);
    const linkDomains = links.map((l) => domainOf(l.replace(/^https?:\/\//i, "").split(/[/?#]/)[0]));
    if (linkDomains.some((d) => senderDomains.has(d))) {
        reasons.push("promotes-own-site");
        penalty += CONTENT_PENALTY * weight("promotes-own-site");
    }

    if (items.some((i) => PHONE_FIELD.test(i.name) && isFakePhone(i.value))) {
        reasons.push("fake-phone");
        penalty += CONTENT_PENALTY * weight("fake-phone");
    }

    if (links.length >= 3 || SHORTENER.test(text)) {
        reasons.push("many-links");
        penalty += CONTENT_PENALTY * weight("many-links");
    }

    return { reasons, hard, penalty: Math.round(penalty * 100) / 100, features, message: messageText(items) };
}
