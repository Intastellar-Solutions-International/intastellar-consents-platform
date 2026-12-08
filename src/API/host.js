const PrimaryHost = "https://apis.intastellarsolutions.com";
const LoginHost = "https://apis.intastellaraccounts.com";
const ScannerHost = "https://www.intastellarconsents.com";

// Shield (spam protection) in development: same-origin /api, which the dev
// server (webpack.config.js) forwards to `npm run dev:api` (scripts/dev-api.mjs,
// port 3000), so its pages run against the API in this checkout. Put
// SHIELD_API=remote in .env to use the live API instead. Production builds
// always use ScannerHost.
const ShieldHost = process.env.NODE_ENV === "development" && process.env.SHIELD_API !== "remote" ? "" : ScannerHost;

export { PrimaryHost, LoginHost, ScannerHost, ShieldHost }
