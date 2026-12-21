/**
 * Canonical form of a domain for everything keyed on it by the cookie banner:
 * pre_consent_scans rows, cookie_overrides rows, and the public
 * /api/cookie-banner + /api/cookie-banner-scan lookups.
 *
 * These must all agree — an override saved as "www.example.com" was
 * previously never applied, because the banner endpoints strip "www." and
 * looked up "example.com". Accepts a bare domain or a URL.
 */
export function normalizeBannerDomain(raw) {
    return String(raw || "")
        .trim()
        .toLowerCase()
        .replace(/^https?:\/\//, "")
        .split(/[/?#]/)[0]
        .replace(/:\d+$/, "")      // port
        .replace(/\.+$/, "")       // trailing dot(s) — "example.com." is the same host
        .replace(/^www\./, "");
}

/**
 * Whether a request's Origin/Referer host may act for `domain`: the domain
 * itself, one of its subdomains, or a parent of it. Compares whole labels —
 * the previous "last two labels" check treated every *.co.uk site as the
 * same site.
 */
export function originMatchesDomain(originOrReferer, domain) {
    const host = normalizeBannerDomain(originOrReferer);
    if (!host || !domain) return false;
    return host === domain || host.endsWith("." + domain) || domain.endsWith("." + host);
}

// Hosts the banner runs on that are tools, not the customer's site: Google
// Tag Manager's preview, Google Translate and Google's cache proxies.
const NOT_A_SITE = [/^gtm-msr\.appspot\.com$/, /\.translate\.goog$/, /\.googleusercontent\.com$/];
const HOSTNAME = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;

/**
 * Whether a normalised domain is worth a Chromium scan: a syntactically
 * valid public hostname (punycode included) that isn't a tool's host.
 * Scans had been started for "$" and gtm-msr.appspot.com.
 */
export function isScannableHost(domain) {
    const d = String(domain || "");
    return HOSTNAME.test(d) && !NOT_A_SITE.some((re) => re.test(d));
}
