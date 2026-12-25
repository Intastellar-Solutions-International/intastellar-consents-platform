/**
 * The company behind each product name the scanner gives a vendor (api/_scan-core.js).
 * A DPA, the transfer mechanism and the DPA status belong to the company, so Google
 * Analytics, Google Tag Manager and "Google Inc." share one record and one DPA.
 *
 * Products keep their own names in the scan (their hosts and categories differ); records
 * and documents are kept under the company name. Older ones saved under a product name
 * still count for the company until it has its own. Pure, shared with the dashboard.
 */
const COMPANY_PRODUCTS = {
    "Google": ["Google", "Google Ads", "Google Analytics", "Google CDN", "Google Fonts", "Google Inc.", "Google LLC", "Google Marketing Platform", "Google Reviews", "Google Sign-In", "Google Static Assets", "Google Tag Manager", "Google reCAPTCHA", "YouTube"],
    "Meta": ["Facebook / Meta Pixel", "Instagram (Meta)"],
    "Microsoft": ["Microsoft Advertising", "Microsoft Azure", "Microsoft Clarity"],
    "Adobe": ["Adobe Analytics", "Adobe Audience Manager", "Adobe Experience Platform", "Adobe Marketo", "Adobe Target"],
    "Amazon": ["Amazon Advertising", "AWS CloudFront"],
    "Salesforce": ["Salesforce", "Pardot", "Salesforce Pardot"],
    "X (Twitter)": ["Twitter / X", "Twitter / X CDN", "Twitter / X Pixel", "Twitter / X Widgets"],
    "LinkedIn": ["LinkedIn Insight Tag", "LinkedIn Widgets"],
    "Reddit": ["Reddit", "Reddit Ads", "Reddit Pixel"],
    "HubSpot": ["HubSpot", "HubSpot Cookie Banner"],
    "Cloudflare": ["Cloudflare", "Cloudflare CDN", "Cloudflare Web Analytics"],
    "Automattic": ["Gravatar (Automattic)", "Jetpack / WP.com Stats", "WordPress (Automattic)"],
    "Freshworks": ["Freshworks", "Freshchat"],
    "Intastellar Solutions": ["Intastellar Analytics", "Intastellar Consents", "Intastellar Shield"],
};

const COMPANY_OF = new Map();
for (const [company, products] of Object.entries(COMPANY_PRODUCTS)) {
    COMPANY_OF.set(company.toLowerCase(), company);
    for (const product of products) COMPANY_OF.set(product.toLowerCase(), company);
}

/** The company a vendor or product name belongs to; a name we don't group is its own company. */
export function vendorCompany(name) {
    const raw = String(name ?? "").trim();
    return COMPANY_OF.get(raw.toLowerCase()) || raw;
}

/** Every name that counts as `company`: the company and its products. */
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
