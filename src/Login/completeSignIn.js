// Finishing a sign-in, shared by the login page (Intastellar Accounts popup)
// and /auth-login (where Intastellar Accounts sends people back after
// creating an account, with ?token=).
import { IntastellarAPI } from "@intastellar/signin-sdk-react";
import { fetchUserOrganisations, storeUserOrganisations } from "../Functions/organisations.js";
import { consumeReturnTo } from "../Functions/session.js";

// This app's Intastellar Accounts client.
export const CLIENT_ID = "d2eefd7f1564fa4c9714000456183a6b0f51e8c9519e1089ec41ce905ffc0c453dfac91ae8645c41ebae9c59e7a6e5233b1339e41a15723a9ba6d934bbb3e92d";

// How long the organisation lookup after sign-in may take.
const SIGN_IN_TIMEOUT_MS = 30000;

// The products the login page can open; the last choice is remembered
// on this device. `service` is the name Intastellar Accounts shows (its
// service parameter); `slug` is the product's login path, /login/<slug>
// (and /auth-login/<slug> on the way back from creating an account).
export const PRODUCTS = [
    { id: "cmp", slug: "consents", icon: "shield-check", service: "Intastellar Consents" },
    { id: "analytics", slug: "analytics", icon: "bar-chart", service: "Intastellar Analytics" },
    { id: "shield", slug: "shield", icon: "shield-ban", service: "Intastellar Shield" },
];

const productInfo = (product) => PRODUCTS.find((p) => p.id === product) || PRODUCTS[0];
export const serviceName = (product) => productInfo(product).service;
export const productSlug = (product) => productInfo(product).slug;

// The product named by the path's second segment (/login/shield,
// /auth-login/analytics); null when there is none or it isn't one.
export function productFromPath(pathname = window.location.pathname) {
    const slug = String(pathname || "").split("/")[2];
    return PRODUCTS.find((p) => p.slug === slug)?.id || null;
}

export function rememberProduct(product) {
    try { localStorage.setItem(PRODUCT_KEY, product); } catch { /* private mode */ }
}

// Where a signed-in visitor of /login/<slug> belongs. `platform` is the
// stored CMP platform id (App's `id`), if there is one.
export function productHome(product, platform) {
    if (product === "analytics") return "/analytics";
    if (product === "shield") return "/shield";
    return platform ? `/${platform}/dashboard` : "/dashboard";
}
export const PRODUCT_KEY = "login_product";

export function readProduct() {
    try {
        const saved = localStorage.getItem(PRODUCT_KEY);
        return PRODUCTS.some((p) => p.id === saved) ? saved : "cmp";
    } catch { return "cmp"; }
}

// The account ({ user, token }) behind an Intastellar Accounts token, as the
// SDK's popup sign-in gives it. Rejects when Intastellar Accounts refuses
// the token.
export function accountFromToken(token) {
    return IntastellarAPI.verifyToken(token);
}

// Looks up the account's organisations, stores the session and opens the
// chosen product (CMP dashboard, Analytics or Shield). Rejects when the account can't be signed in — with
// err.name "AbortError" when it took longer than SIGN_IN_TIMEOUT_MS — so the
// page can say so instead of sitting on the loading state.
export function completeSignIn(account, product = "cmp") {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SIGN_IN_TIMEOUT_MS);
    return fetchUserOrganisations(account?.user?.email, controller.signal)
    .then((organisations) => {
        localStorage.setItem("platform", "consents");
        // No organisation yet is fine — App shows the first-run setup.
        storeUserOrganisations(account, organisations);

        // Back to the page the session expired on, if there is one.
        const returnTo = consumeReturnTo();
        if (returnTo) {
            window.location.href = returnTo;
            return;
        }
        window.location.href = productHome(product, localStorage.getItem("platform"));
    })
    .finally(() => clearTimeout(timer));
}
