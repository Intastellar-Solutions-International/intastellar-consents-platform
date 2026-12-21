// Session-expired → login → back to where you were.
//
// Before this, ~40 call sites did `window.location.href = "/login"` and login
// always landed on the default dashboard, so an expired session lost the
// page, domain, date range and filters (all of which now live in the URL).
// sessionStorage is per tab and survives the login round trip (including the
// external Intastellar Accounts sign-in, which returns to this origin).

const RETURN_KEY = "ia_return_to";
const LOGIN_PATHS = /^\/(login|auth-login|signup)([/?#]|$)/;

// Only same-site app paths: starts with one "/", no scheme or "//host",
// never a login page (that would loop).
export function isSafeReturnPath(path) {
    return typeof path === "string"
        && path.startsWith("/")
        && !path.startsWith("//")
        && !path.includes("\\")
        && !LOGIN_PATHS.test(path);
}

export function rememberReturnTo(path = window.location.pathname + window.location.search + window.location.hash) {
    if (!isSafeReturnPath(path) || path === "/") return;
    try { sessionStorage.setItem(RETURN_KEY, path); } catch { /* storage blocked: just no return */ }
}

// The login page for the product a path belongs to (/login/<service>,
// see src/Login/completeSignIn.js): Analytics and Shield by their prefix,
// Consents by its /consents (formerly /gdpr) pages. Shared pages such as
// /settings get the plain /login, which opens the last product chosen.
export function loginPathFor(pathname = window.location.pathname) {
    const p = String(pathname || "");
    if (/^\/analytics(\/|$)/.test(p)) return "/login/analytics";
    if (/^\/shield(\/|$)/.test(p)) return "/login/shield";
    if (/^\/(consents|gdpr)(\/|$)/.test(p)) return "/login/consents";
    return "/login";
}

export function redirectToLogin() {
    rememberReturnTo();
    window.location.href = loginPathFor();
}

// Read once after a successful login; null when there's nowhere to return to.
export function consumeReturnTo() {
    let path = null;
    try {
        path = sessionStorage.getItem(RETURN_KEY);
        sessionStorage.removeItem(RETURN_KEY);
    } catch { return null; }
    return isSafeReturnPath(path) ? path : null;
}
