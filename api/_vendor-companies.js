/**
 * Vendors that share one agreement (DPA, transfer mechanism, DPA status). Product names come
 * from the scanner (api/_scan-core.js); a group's name is what records and documents are kept
 * under. Older ones saved under a product name still count for the group until it has its own.
 *
 * Grouped only where one agreement covers the products, not by company:
 * - Google: business.safety.google/adsservices (checked 2026-12-25). Analytics, Tag Manager and
 *   the Marketing Platform products are Processor Services under the Ads Data Processing Terms;
 *   Google Ads and Customer Reviews are Controller Services under the Controller-Controller
 *   terms. Fonts, YouTube, reCAPTCHA, Maps and Sign-In are on neither list, so they stay apart.
 * - Microsoft, Meta, Amazon, X, LinkedIn and Automattic stay per product: their products come
 *   under different terms, or we couldn't confirm that they don't.
 * Pure, shared with the dashboard.
 */
const COMPANY_PRODUCTS = {
    "Google Analytics & Tag Manager": ["Google Analytics", "Google Tag Manager", "Google Marketing Platform"],
    "Google Ads": ["Google Ads", "Google Inc.", "Google LLC", "Google Reviews"],
    "Salesforce": ["Salesforce", "Pardot", "Salesforce Pardot"],
    "HubSpot": ["HubSpot", "HubSpot Cookie Banner"],
    "Cloudflare": ["Cloudflare", "Cloudflare CDN", "Cloudflare Web Analytics"],
    "Adobe": ["Adobe Analytics", "Adobe Audience Manager", "Adobe Experience Platform", "Adobe Marketo", "Adobe Target"],
    "Freshworks": ["Freshworks", "Freshchat"],
    "Reddit Ads": ["Reddit Ads", "Reddit Pixel"],
    "Intastellar Solutions": ["Intastellar Accounts", "Intastellar Analytics", "Intastellar Consents", "Intastellar Shield"],
};

const COMPANY_OF = new Map();
for (const [company, products] of Object.entries(COMPANY_PRODUCTS)) {
    COMPANY_OF.set(company.toLowerCase(), company);
    for (const product of products) COMPANY_OF.set(product.toLowerCase(), company);
}

/** The group (shared agreement) a vendor or product name belongs to; a name we don't group is its own. */
export function vendorCompany(name) {
    const raw = String(name ?? "").trim();
    return COMPANY_OF.get(raw.toLowerCase()) || COMPANY_OF.get(hostVendor(raw)?.toLowerCase()) || hostVendor(raw) || raw;
}

/**
 * Hosts the scanner recognises now but listed by hostname before, so records saved then
 * (e.g. "apis.intastellaraccounts.com") count for the vendor. Keep in step with TRACKERS in
 * api/_scan-core.js for the vendors grouped above.
 */
const HOST_VENDORS = {
    "intastellaraccounts.com": "Intastellar Accounts",
    "intastellarsolutions.com": "Intastellar Consents",
    "intastellar.eu": "Intastellar Consents",
};
function hostVendor(name) {
    const host = name.toLowerCase();
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) return null;
    const match = Object.keys(HOST_VENDORS).find((d) => host === d || host.endsWith(`.${d}`));
    return match ? HOST_VENDORS[match] : null;
}

/** Every name that counts as the group: its name and its products. */
export function companyNames(company) {
    const name = vendorCompany(company);
    return [...new Set([name, ...(COMPANY_PRODUCTS[name] || [])])];
}

/** Whether two vendor names are the same company. */
export const sameCompany = (a, b) => vendorCompany(a) === vendorCompany(b);

// Which of several older product records stands for the company: the furthest along
const DPA_RANK = { signed: 3, not_required: 2, requested: 1, unknown: 0 };
const recordRank = (r) => [r.vendor === vendorCompany(r.vendor) ? 1 : 0, DPA_RANK[r.dpa_status] ?? 0, r.mechanism ? 1 : 0, new Date(r.updated_at || 0).getTime()];
function better(a, b) {
    const [x, y] = [recordRank(a), recordRank(b)];
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] > y[i] ? a : b;
    return a;
}

/**
 * Stored vendor_compliance rows ({ vendor, … }) as one record per company: the row saved under
 * the company's name, otherwise the most complete one saved under one of its products.
 */
export function recordsByCompany(rows) {
    const out = {};
    for (const row of rows || []) {
        const company = vendorCompany(row.vendor);
        out[company] = out[company] ? better(out[company], row) : row;
    }
    return Object.fromEntries(Object.entries(out).map(([company, row]) => [company, { ...row, vendor: company }]));
}

/** The record for a vendor or product, from records keyed by company (older answers: by product). */
export const recordFor = (records, vendor) => records?.[vendorCompany(vendor)] ?? records?.[vendor];
