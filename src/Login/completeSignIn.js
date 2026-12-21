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
// service parameter).
export const PRODUCTS = [
    { id: "cmp", icon: "shield-check", service: "Intastellar Consents" },
    { id: "analytics", icon: "bar-chart", service: "Intastellar Analytics" },
    { id: "shield", icon: "shield-ban", service: "Intastellar Shield" },
];

export const serviceName = (product) => (PRODUCTS.find((p) => p.id === product) || PRODUCTS[0]).service;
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
        const platform = localStorage.getItem("platform");
        if (product === "analytics") {
            window.location.href = "/analytics";
        } else if (product === "shield") {
            window.location.href = "/shield";
        } else if (platform == null || platform === undefined) {
            window.location.href = "/dashboard";
        } else {
            window.location.href = `/${platform}/dashboard`;
        }
    })
    .finally(() => clearTimeout(timer));
}
