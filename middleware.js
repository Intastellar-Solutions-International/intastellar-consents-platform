import { customHostTarget, isShieldCdnHost, shieldCdnTarget } from "./api/_known-hosts.js";

// Runs before static files, so a customer's domain can't load the dashboard's index.html.
export const config = { matcher: ["/((?!api/|privacy-request/|.*\\.[a-zA-Z0-9]+$).*)"] };

const carryOn = () => new Response(null, { headers: { "x-middleware-next": "1" } });
const rewriteTo = (target, request) => new Response(null, { headers: { "x-middleware-rewrite": new URL(target, request.url).toString() } });

export default function middleware(request) {
    try {
        const url = new URL(request.url);
        const host = request.headers.get("host") || url.hostname;
        // Shield's CDN host serves the widget at /shield and nothing else here.
        if (isShieldCdnHost(host)) {
            const script = shieldCdnTarget(url.pathname, url.search);
            return script ? rewriteTo(script, request) : new Response("Not found", { status: 404, headers: { "Content-Type": "text/plain" } });
        }
        const target = customHostTarget(host, url.search);
        if (!target) return carryOn();
        return rewriteTo(target, request);
    } catch {
        return carryOn();
    }
}
