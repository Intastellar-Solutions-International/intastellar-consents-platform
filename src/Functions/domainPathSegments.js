import { useEffect } from "react";
import { mainOf } from "./domainAliases.js";
import punycode from "punycode";

/** Domains that mean “all domains” / no specific host in the URL */
export function isCombinedOrClearDomain(domain) {
    if (domain == null || domain === "") return true;
    const s = String(domain).trim();
    return s === "combined view" || s === "Choose domain";
}

/**
 * Unicode domain label for consent/statistics APIs: URL :handle wins before context sync
 * (dashboard + reports).
 */
export function consentsDomainFromRoute(handle, contextDomain) {
    if (handle == null || handle === undefined) return contextDomain;
    const h = String(handle).trim();
    if (h === "") return contextDomain;
    if (h === "combined view") return "combined view";
    const decoded = decodeDomainPathSegment(handle);
    if (decoded == null || decoded === "combined view") return "combined view";
    return decoded;
}

/** HTTP `Domains` header value (ASCII punycode for real hosts). */
export function toDomainsApiHeader(domainLabel) {
    if (isCombinedOrClearDomain(domainLabel)) return "combined view";
    return punycode.toASCII(String(domainLabel).trim());
}

/**
 * Encode Unicode domain for a path segment (ASCII punycode + safe encoding).
 * Returns null when the selection should not appear in the URL.
 */
export function encodeDomainPathSegment(domain) {
    if (isCombinedOrClearDomain(domain)) return null;
    const ascii = punycode.toASCII(String(domain).trim());
    return encodeURIComponent(ascii).replace(/\./g, "%2E");
}

/** Decode :handle route param to Unicode domain label (or "combined view"). */
export function decodeDomainPathSegment(handleParam) {
    if (handleParam == null || handleParam === "") return null;
    const s = decodeURIComponent(String(handleParam).replace(/%2E/gi, "."));
    if (s === "combined view") return "combined view";
    return punycode.toUnicode(s);
}

/**
 * Extract raw :handle segment from pathname, or null.
 * Supports /:id/view/:handle, /:id/reports/view/:handle/..., and
 * /analytics/:handle(/marketing). Real domain segments always contain the
 * punycode-dot marker "%2E", so a bare reserved word like "marketing" in
 * the handle slot can never collide with an actual encoded domain.
 */
export function parseHandleFromPath(pathname) {
    const parts = String(pathname || "")
        .split("/")
        .filter(Boolean);
    if (parts.length >= 4 && parts[1] === "reports" && parts[2] === "view") {
        return parts[3];
    }
    if (parts.length >= 3 && parts[1] === "view") {
        return parts[2];
    }
    if (parts[0] === "analytics") {
        if (parts.length >= 3) return parts[1];
        if (parts.length === 2 && parts[1] !== "marketing") return parts[1];
        return null;
    }
    return null;
}

export function dashboardPath(platformId, domainUnicode) {
    const seg = encodeDomainPathSegment(domainUnicode);
    if (!seg) return `/${platformId}/dashboard`;
    return `/${platformId}/view/${seg}`;
}

/** Report pages that cover the whole organisation. They have no per-domain route, so the selected domain is left out. */
const ORGANISATION_WIDE_LEAVES = new Set(["/dsr"]);

/** @param {string} leaf — "/user-consents" | "/audit-report" | "/dsr" | "" */
export function reportsPath(platformId, domainUnicode, leaf) {
    const seg = encodeDomainPathSegment(domainUnicode);
    const suffix = leaf && leaf !== "/" ? (leaf.startsWith("/") ? leaf : `/${leaf}`) : "";
    if (!seg || ORGANISATION_WIDE_LEAVES.has(suffix)) {
        return `/${platformId}/reports${suffix}`;
    }
    return `/${platformId}/reports/view/${seg}${suffix}`;
}

export function getReportsUrlLeaf(pathname) {
    if (pathname.includes("/audit-report")) return "/audit-report";
    if (pathname.includes("/user-consents")) return "/user-consents";
    if (pathname.includes("/reconcile")) return "/reconcile";
    if (pathname.includes("/compliance")) return "/compliance";
    return "";
}

/** Site Analytics lives at its own top-level path, independent of platform id. */
export function analyticsPath(domainUnicode) {
    const seg = encodeDomainPathSegment(domainUnicode);
    if (!seg) return "/analytics";
    return `/analytics/${seg}`;
}

/** Channel Analytics (marketing/GA4) — part of the Analytics product, not the CMP. */
export function analyticsMarketingPath(domainUnicode) {
    const seg = encodeDomainPathSegment(domainUnicode);
    if (!seg) return "/analytics/marketing";
    return `/analytics/${seg}/marketing`;
}

export function analyticsAudiencePath(domainUnicode) {
    const seg = encodeDomainPathSegment(domainUnicode);
    if (!seg) return "/analytics/audience";
    return `/analytics/${seg}/audience`;
}

export function analyticsSegmentsPath(domainUnicode) {
    const seg = encodeDomainPathSegment(domainUnicode);
    if (!seg) return "/analytics/segments";
    return `/analytics/${seg}/segments`;
}

export function analyticsAcquisitionPath(domainUnicode) {
    const seg = encodeDomainPathSegment(domainUnicode);
    if (!seg) return "/analytics/acquisition";
    return `/analytics/${seg}/acquisition`;
}

export function analyticsConsentPath(domainUnicode) {
    const seg = encodeDomainPathSegment(domainUnicode);
    if (!seg) return "/analytics/consent";
    return `/analytics/${seg}/consent`;
}

export function analyticsHeatmapPath(domainUnicode) {
    const seg = encodeDomainPathSegment(domainUnicode);
    if (!seg) return "/analytics/heatmap";
    return `/analytics/${seg}/heatmap`;
}

export function analyticsLivePath(domainUnicode) {
    const seg = encodeDomainPathSegment(domainUnicode);
    if (!seg) return "/analytics/live";
    return `/analytics/${seg}/live`;
}

export function analyticsRecordingsPath(domainUnicode) {
    const seg = encodeDomainPathSegment(domainUnicode);
    if (!seg) return "/analytics/recordings";
    return `/analytics/${seg}/recordings`;
}

export function analyticsBotsPath(domainUnicode) {
    const seg = encodeDomainPathSegment(domainUnicode);
    if (!seg) return "/analytics/bots";
    return `/analytics/${seg}/bots`;
}

export function analyticsUserFlowPath(domainUnicode) {
    const seg = encodeDomainPathSegment(domainUnicode);
    if (!seg) return "/analytics/user-flow";
    return `/analytics/${seg}/user-flow`;
}

/** section: omit for the Conversions page; the old "setup" section now redirects to Analytics settings → Goals. */
export function analyticsConversionsPath(domainUnicode, section) {
    const seg = encodeDomainPathSegment(domainUnicode);
    const suffix = section && section !== "overview" ? `/${section}` : "";
    if (!seg) return `/analytics/conversions${suffix}`;
    return `/analytics/${seg}/conversions${suffix}`;
}

export function analyticsSalesPath(domainUnicode) {
    const seg = encodeDomainPathSegment(domainUnicode);
    if (!seg) return "/analytics/sales";
    return `/analytics/${seg}/sales`;
}

export function analyticsProductsPath(domainUnicode) {
    const seg = encodeDomainPathSegment(domainUnicode);
    if (!seg) return "/analytics/products";
    return `/analytics/${seg}/products`;
}

export function analyticsAdSpendPath(domainUnicode) {
    const seg = encodeDomainPathSegment(domainUnicode);
    if (!seg) return "/analytics/ad-spend";
    return `/analytics/${seg}/ad-spend`;
}

export function analyticsAttributionPath(domainUnicode) {
    const seg = encodeDomainPathSegment(domainUnicode);
    if (!seg) return "/analytics/attribution";
    return `/analytics/${seg}/attribution`;
}

export function analyticsFormsPath(domainUnicode) {
    const seg = encodeDomainPathSegment(domainUnicode);
    if (!seg) return "/analytics/forms";
    return `/analytics/${seg}/forms`;
}

export function analyticsPerformancePath(domainUnicode) {
    const seg = encodeDomainPathSegment(domainUnicode);
    if (!seg) return "/analytics/performance";
    return `/analytics/${seg}/performance`;
}

export function analyticsPerformanceCountryPath(domainUnicode, countryCode) {
    const seg = encodeDomainPathSegment(domainUnicode);
    const cc  = encodeURIComponent((countryCode || "").toUpperCase());
    if (!seg) return `/analytics/performance/country/${cc}`;
    return `/analytics/${seg}/performance/country/${cc}`;
}

export function analyticsPageWeightPath(domainUnicode) {
    const seg = encodeDomainPathSegment(domainUnicode);
    if (!seg) return "/analytics/page-weight";
    return `/analytics/${seg}/page-weight`;
}

export function analyticsSettingsPath(domainUnicode) {
    const seg = encodeDomainPathSegment(domainUnicode);
    if (!seg) return "/analytics/settings";
    return `/analytics/${seg}/settings`;
}

export function analyticsGoogleAnalyticsPath(domainUnicode) {
    const seg = encodeDomainPathSegment(domainUnicode);
    if (!seg) return "/analytics/google-analytics";
    return `/analytics/${seg}/google-analytics`;
}

/** section: omit (or "overview") for the base tab, or "keywords" | "landing" | "performance" | "coverage" for a specific one — see SearchConsole.js's SECTIONS. */
export function analyticsSearchConsolePath(domainUnicode, section) {
    const seg = encodeDomainPathSegment(domainUnicode);
    const suffix = section && section !== "overview" ? `/${section}` : "";
    if (!seg) return `/analytics/search-console${suffix}`;
    return `/analytics/${seg}/search-console${suffix}`;
}

export function analyticsPageExperimentsPath(domainUnicode) {
    const seg = encodeDomainPathSegment(domainUnicode);
    if (!seg) return "/analytics/page-experiments";
    return `/analytics/${seg}/page-experiments`;
}

export function analyticsCohortPath(domainUnicode) {
    const seg = encodeDomainPathSegment(domainUnicode);
    if (!seg) return "/analytics/cohorts";
    return `/analytics/${seg}/cohorts`;
}

/** Drill-down from an events list (Conversions.js) — no sidebar entry. */
export function analyticsEventDetailPath(domainUnicode, eventName) {
    const seg = encodeDomainPathSegment(domainUnicode);
    const ev  = encodeURIComponent(eventName || "");
    if (!seg) return `/analytics/event/${ev}`;
    return `/analytics/${seg}/event/${ev}`;
}

/** Rule-based saved-segment builder — deliberately "audiences" (plural) to
 *  avoid colliding with the existing singular "/audience" demographics page
 *  (Audience.js) — a different feature. */
export function analyticsAudiencesPath(domainUnicode) {
    const seg = encodeDomainPathSegment(domainUnicode);
    if (!seg) return "/analytics/audiences";
    return `/analytics/${seg}/audiences`;
}

/** Portfolio-level channel digest — not domain-scoped, always returns the same path. */
export function analyticsEventDebuggerPath(domainUnicode) {
    const seg = encodeDomainPathSegment(domainUnicode);
    if (!seg) return "/analytics/event-debugger";
    return `/analytics/${seg}/event-debugger`;
}

export function analyticsDigestPath() {
    return "/analytics/digest";
}

/** Shared CMP + Analytics checklist — org-level, not domain-scoped. */
export function analyticsGettingStartedPath() {
    return "/analytics/getting-started";
}

export function analyticsAlertsPath(domainUnicode) {
    const seg = encodeDomainPathSegment(domainUnicode);
    if (!seg) return "/analytics/alerts";
    return `/analytics/${seg}/alerts`;
}

export function analyticsScheduledReportsPath(domainUnicode) {
    const seg = encodeDomainPathSegment(domainUnicode);
    if (!seg) return "/analytics/scheduled-reports";
    return `/analytics/${seg}/scheduled-reports`;
}

export function analyticsReportsPath(domainUnicode) {
    const seg = encodeDomainPathSegment(domainUnicode);
    if (!seg) return "/analytics/reports";
    return `/analytics/${seg}/reports`;
}

/** reportId omitted → "new" builder; provided → edit existing report. */
export function analyticsReportBuilderPath(domainUnicode, reportId) {
    const seg = encodeDomainPathSegment(domainUnicode);
    const suffix = reportId ? `/${reportId}` : "/new";
    if (!seg) return `/analytics/reports${suffix}`;
    return `/analytics/${seg}/reports${suffix}`;
}

/** Read-only view for a saved report. */
export function analyticsReportViewPath(domainUnicode, reportId) {
    const seg = encodeDomainPathSegment(domainUnicode);
    if (!seg) return `/analytics/reports/${reportId}/view`;
    return `/analytics/${seg}/reports/${reportId}/view`;
}

/** First arg is React Router v5 `useHistory()` (object with `.push(path)`). */
export function navigateWithDomain(history, platformId, domainUnicode, pathname) {
    if (String(pathname || "").indexOf("/analytics") === 0) {
        // Digest is a fixed portfolio-level page — stay there regardless of domain selection
        if (pathname === "/analytics/digest" || pathname === "/analytics/digest/") {
            history.push("/analytics/digest");
            return;
        }
        // Getting started covers every domain — changing the domain keeps you on it
        if (pathname === "/analytics/getting-started" || pathname === "/analytics/getting-started/") {
            return;
        }
        const leaf = ["/marketing", "/audience", "/segments", "/acquisition", "/consent", "/heatmap", "/recordings", "/bots", "/user-flow", "/conversions", "/sales", "/products", "/ad-spend", "/attribution", "/settings", "/google-analytics", "/search-console", "/page-experiments", "/cohorts", "/alerts", "/scheduled-reports", "/forms", "/performance", "/page-weight", "/event-debugger"].find(s => pathname.includes(s));
        if (leaf === "/marketing")        history.push(analyticsMarketingPath(domainUnicode));
        else if (leaf === "/audience")    history.push(analyticsAudiencePath(domainUnicode));
        else if (leaf === "/segments")    history.push(analyticsSegmentsPath(domainUnicode));
        else if (leaf === "/acquisition") history.push(analyticsAcquisitionPath(domainUnicode));
        else if (leaf === "/consent")     history.push(analyticsConsentPath(domainUnicode));
        else if (leaf === "/heatmap")     history.push(analyticsHeatmapPath(domainUnicode));
        else if (leaf === "/recordings")  history.push(analyticsRecordingsPath(domainUnicode));
        else if (leaf === "/bots")        history.push(analyticsBotsPath(domainUnicode));
        else if (leaf === "/user-flow")   history.push(analyticsUserFlowPath(domainUnicode));
        else if (leaf === "/conversions") history.push(analyticsConversionsPath(domainUnicode));
        else if (leaf === "/sales")       history.push(analyticsSalesPath(domainUnicode));
        else if (leaf === "/products")    history.push(analyticsProductsPath(domainUnicode));
        else if (leaf === "/ad-spend")    history.push(analyticsAdSpendPath(domainUnicode));
        else if (leaf === "/attribution") history.push(analyticsAttributionPath(domainUnicode));
        else if (leaf === "/settings")   history.push(analyticsSettingsPath(domainUnicode));
        else if (leaf === "/google-analytics") history.push(analyticsGoogleAnalyticsPath(domainUnicode));
        else if (leaf === "/search-console") history.push(analyticsSearchConsolePath(domainUnicode));
        else if (leaf === "/page-experiments") history.push(analyticsPageExperimentsPath(domainUnicode));
        else if (leaf === "/cohorts")     history.push(analyticsCohortPath(domainUnicode));
        else if (leaf === "/alerts")      history.push(analyticsAlertsPath(domainUnicode));
        else if (leaf === "/forms")       history.push(analyticsFormsPath(domainUnicode));
        else if (leaf === "/performance") history.push(analyticsPerformancePath(domainUnicode));
        else if (leaf === "/page-weight") history.push(analyticsPageWeightPath(domainUnicode));
        // Keep ?token=… so switching domains doesn't drop the live debug session.
        else if (leaf === "/event-debugger") history.push(analyticsEventDebuggerPath(domainUnicode) + window.location.search);
        else                              history.push(analyticsPath(domainUnicode));
        return;
    }
    const leaf = getReportsUrlLeaf(pathname);
    if (pathname.includes("/reports")) {
        history.push(reportsPath(platformId, domainUnicode, leaf));
        return;
    }
    history.push(dashboardPath(platformId, domainUnicode));
}

/** Which dashboard mode a pathname currently belongs to. */
export function detectDashboardMode(pathname) {
    const p = String(pathname || "");
    if (p.indexOf("/analytics") === 0) return "analytics";
    if (/^\/shield(\/|$)/.test(p)) return "shield";
    return "cmp";
}

// Shield (spam protection, working name) covers the organisation's own
// list of sites rather than CMP domains, so its paths carry no domain.
export const SHIELD_PATHS = {
    overview: "/shield",
    activity: "/shield/activity",
    scores: "/shield/scores",
    rules: "/shield/rules",
    alerts: "/shield/alerts",
    sites: "/shield/sites",
    privacy: "/shield/privacy",
    install: "/shield/install",
};

/** Path for a dashboard mode ("cmp" | "analytics" | "shield") at the given domain. */
export function modePath(mode, platformId, domainUnicode) {
    if (mode === "analytics") {
        return analyticsPath(domainUnicode);
    }
    if (mode === "shield") {
        return SHIELD_PATHS.overview;
    }
    return dashboardPath(platformId, domainUnicode);
}

// Query params that mean the same in both products (StickyPageTitle's date
// range) — carried across a CMP ⇄ Analytics switch. Page-specific ones
// (filters, ?site=) stay behind.
const SHARED_QUERY_KEYS = ["from", "to", "days"];

/**
 * Where a CMP ⇄ Analytics switch should land: the matching page when both
 * products have one (Getting started), otherwise the other product's Home —
 * with the domain (as before) and now the selected date range kept.
 */
export function switchModePath(mode, platformId, domainUnicode, location = window.location) {
    const pathname = String(location?.pathname || "");
    let target;
    if (/\/onboarding\/?$/.test(pathname) || /^\/analytics\/getting-started\/?$/.test(pathname)) {
        target = mode === "analytics" ? analyticsGettingStartedPath() : `/${platformId}/onboarding`;
    } else {
        target = modePath(mode, platformId, domainUnicode);
    }
    return withSharedQuery(target, location);
}

/** `path` plus the shared query (date range) of the current page — for links across products. */
export function withSharedQuery(path, location = window.location) {
    const current = new URLSearchParams(location?.search || "");
    const [base, existing = ""] = String(path).split("?");
    const carried = new URLSearchParams(existing);
    for (const key of SHARED_QUERY_KEYS) {
        if (current.has(key) && !carried.has(key)) carried.set(key, current.get(key));
    }
    const qs = carried.toString();
    return qs ? `${base}?${qs}` : base;
}

/** Keep DomainContext aligned with :handle on report + dashboard routes */
export function useSyncDomainFromRoute(handle, setCurrentDomain) {
    useEffect(() => {
        if (handle == null || handle === undefined) {
            setCurrentDomain("combined view");
            return;
        }
        if (String(handle) === "combined view") {
            setCurrentDomain("combined view");
            return;
        }
        const decoded = decodeDomainPathSegment(handle);
        if (decoded === "combined view" || decoded == null) {
            setCurrentDomain("combined view");
            return;
        }
        // An alias in a link opens its main domain (src/Functions/domainAliases.js)
        setCurrentDomain(mainOf(decoded));
    }, [handle, setCurrentDomain]);
}
