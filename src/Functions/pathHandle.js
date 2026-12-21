// No imports, so tests can load it in Node (domainPathSegments.js pulls in the app).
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
        // /analytics/<domain>/… or an organisation-wide page (/analytics/getting-started,
        // /analytics/digest, …). Domains always contain a dot (%2E in the path), page
        // names never do — the header showed "getting-started" as if it were a domain.
        const isDomain = parts.length >= 2 && /\.|%2e/i.test(parts[1]);
        return isDomain ? parts[1] : null;
    }
    return null;
}
