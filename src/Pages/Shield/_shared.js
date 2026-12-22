const { useState, useEffect, useContext, useCallback, useMemo } = React;
import API from "../../API/api.js";
import Authentication from "../../Authentication/Auth";
import { DateRangeContext } from "../../App.js";
import { readJsonResult, errorMessage } from "../../Functions/apiResult.js";
import { Button, ErrorState } from "../../Components/ui/index.js";
import { getOrg } from "../../Functions/storage.js";
import shieldSymbol from "../../icons/shield-icon.svg";

/** The Shield symbol beside every Shield page title. */
export const SHIELD_SYMBOL = shieldSymbol;
import { toIsoDate } from "../Analytics/_shared.js";
import { t } from "../../i18n/index.js";
import "../Settings/Style.css";
import "./Shield.css";

/**
 * Shield (spam protection, working name): shared bits for its pages.
 * Everything goes through api/shield-sites.js.
 */

// Whose sites the Shield pages show: the selected organisation's, or the
// signed-in person's own ("Personal": made here without an organisation, or
// on inta.dev with the same email). A per-browser choice, so storage
// failures just fall back to the organisation.
const SCOPE_KEY = "inta_shield_scope";
const SCOPE_EVENT = "inta-shield:scope";

export function getShieldScope() {
    try { return localStorage.getItem(SCOPE_KEY) === "personal" ? "personal" : "organisation"; } catch { return "organisation"; }
}

export function useShieldScope() {
    const [scope, setScope] = useState(getShieldScope);
    useEffect(() => {
        const sync = () => setScope(getShieldScope());
        window.addEventListener(SCOPE_EVENT, sync);
        return () => window.removeEventListener(SCOPE_EVENT, sync);
    }, []);
    const change = useCallback((next) => {
        try { localStorage.setItem(SCOPE_KEY, next); } catch { /* ignore */ }
        window.dispatchEvent(new Event(SCOPE_EVENT));
    }, []);
    return [scope, change];
}

/** Organisation keys are for admins; everyone manages their own. */
export function canManageKeys(scope) {
    return scope === "personal" || isShieldAdmin();
}

export function ScopeSelect() {
    const [scope, setScope] = useShieldScope();
    const orgName = getOrg()?.name;
    return (
        <select className="settings-subpage__select" aria-label={t("Whose sites")} value={scope} onChange={(e) => setScope(e.target.value)}>
            <option value="organisation">{orgName || t("Organisation")}</option>
            <option value="personal">{t("Personal")}</option>
        </select>
    );
}

/** GET with query params, or POST a body. Personal requests leave out the Organisation header. */
export async function callShield({ query, body } = {}) {
    const url = query ? `${API.shieldSites.url}?${new URLSearchParams(query)}` : API.shieldSites.url;
    const headers = { ...API.shieldSites.headers };
    if (getShieldScope() === "personal") delete headers.Organisation;
    const response = await fetch(url, body
        ? { method: "POST", headers, body: JSON.stringify(body) }
        : { headers });
    const data = await readJsonResult(response, t("The spam protection request failed."));
    if (!data || typeof data !== "object") throw new Error(t("The server sent a response that couldn't be read."));
    return data;
}

/** Saves a GET view that answers with a file (the CSV export), with the same auth as callShield. */
export async function downloadShield(query, filename) {
    const headers = { ...API.shieldSites.headers };
    if (getShieldScope() === "personal") delete headers.Organisation;
    const response = await fetch(`${API.shieldSites.url}?${new URLSearchParams(query)}`, { headers });
    if (!response.ok) {
        let message = t("The download failed.");
        try { message = (await response.json()).error || message; } catch { /* not JSON */ }
        throw new Error(message);
    }
    const url = URL.createObjectURL(await response.blob());
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** The pass mark a site uses for a form action (api/_shield.js passScoreFor). */
export const passScoreFor = (site, action) => (action && site?.actionScores?.[action]) ?? site?.passScore ?? 0.5;

/**
 * A view's response, or an error when the API answered without it: an older
 * deployment ignores ?view= and returns the plain site list, which used to
 * crash the page (reading `range` of undefined).
 */
export function requireView(data, field) {
    if (data && data[field] != null) return data;
    throw new Error(t("The server's spam protection API is older than this page. Deploy the latest version and try again."));
}

// Why a submission was blocked, as siteverify reports it (api/_shield.js,
// api/shield-siteverify.js). Translated where shown.
export const REASONS = {
    "missing-input-response": "Sent without a token (bypassed the form)",
    "invalid-input-response": "Forged or foreign token",
    "timeout-or-duplicate": "Token reused or expired",
    "token-expired": "Token expired before the check",
    "token-reused": "Token already used",
    "test-key": "Test key (always fails)",
    // The owner's allow and block lists (Allow & block).
    "allow-ip": "On your allow list: IP",
    "allow-email-domain": "On your allow list: email domain",
    "block-ip": "On your block list: IP",
    "block-email-domain": "On your block list: email domain",
    "block-phrase": "On your block list: phrase",
    "block-network": "On your block list: network",
    "honeypot": "Filled in the hidden trap field",
    "webdriver": "Automated browser",
    "too-fast": "Sent within 2 seconds",
    "bot-ua": "Bot or script user agent",
    "no-interaction": "No mouse, touch or keyboard use",
    "hosting-network": "From a data centre network",
    "rate-limited": "Too many submissions from one IP",
    "headless": "Headless browser",
    "spam-content": "Spam text (sales pitch, listing offer, SEO)",
    "sales-pitch": "Sales-like wording",
    "promotes-own-site": "Advertises the sender's own website",
    "fake-phone": "Fake phone number",
    "many-links": "Many links or a link shortener",
    "known-spam": "Same text as spam you reported",
    "mass-sent": "Same text sent to many other sites",
    // Wording groups the content check matched: what feedback reweighs.
    "g:listing": "Wording: listing your business",
    "g:directory": "Wording: directory or catalogue offer",
    "g:no-commission": "Wording: free, no commission",
    "g:reply-yes": "Wording: reply \"yes\"",
    "g:seo": "Wording: SEO and backlinks",
    "g:growth": "Wording: more traffic or sales",
    "g:agency": "Wording: agency services",
    "g:money": "Wording: crypto, loans, casino",
    "g:mass-mail": "Wording: unsubscribe or opt-out",
    // Behaviour signals, recorded but not counted yet (observe only).
    "b:mouse-teleport": "Pointer jumped to the click",
    "b:straight-mouse": "Perfectly straight mouse paths",
    "b:centre-clicks": "Every click in the exact centre",
    "b:robotic-typing": "Typing at an even, machine-like pace",
    "b:no-typing": "Message appeared without typing or pasting",
    "b:hidden-tab": "Sent from a background tab",
    "b:headless-no-languages": "Headless browser: no languages",
    "b:headless-zero-window": "Headless browser: no window",
    "b:headless-no-chrome-object": "Headless browser: incomplete Chrome",
    "b:headless-software-gl": "Headless browser: software graphics",
};

export const reasonLabel = (reason) => t(REASONS[reason] || reason);

export const siteName = (site) => (site ? site.label || site.domains?.[0] || t("Site") : "—");

export function isShieldAdmin() {
    return ["admin", "super-admin"].includes(Authentication.getCurrentOrganisationRole());
}

/**
 * Shown instead of "No sites yet" when the site list couldn't be loaded: an
 * empty list after a failed request told customers with keys they had none.
 */
export function SitesLoadError({ error, onRetry }) {
    return <ErrorState title={t("Couldn't load your sites")} message={t(errorMessage(error, "The spam protection request failed."))} onRetry={onRetry} />;
}

/** The current scope's Shield sites (with their 30-day counts). */
export function useShieldSites() {
    const [scope] = useShieldScope();
    const [sites, setSites] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const reload = useCallback(() => {
        setLoading(true);
        setError(null);
        return callShield()
            .then((data) => setSites(Array.isArray(data?.sites) ? data.sites : []))
            .catch((err) => setError(err))
            .finally(() => setLoading(false));
    }, []);
    useEffect(() => { reload(); }, [reload, scope]);
    return { sites, loading, error, reload, scope };
}

/**
 * The date range shared with the rest of the platform (DateRangeContext),
 * in the shape StickyPageTitle's date controls take.
 */
export function useShieldRange() {
    const [dateRange, setDateRange] = useContext(DateRangeContext);
    const [fallback] = useState(() => {
        const from = new Date();
        from.setDate(from.getDate() - 30);
        return { from, to: new Date() };
    });
    const getLastDays = dateRange?.getLastDays ?? 30;
    const fromDate = dateRange?.fromDate ?? fallback.from;
    const toDate = dateRange?.toDate ?? fallback.to;
    const set = (key) => (value) => setDateRange((dr) => ({ ...(dr || {}), [key]: value }));
    const fromIso = useMemo(() => toIsoDate(fromDate), [fromDate]);
    const toIso = useMemo(() => toIsoDate(toDate), [toDate]);
    return {
        fromIso, toIso,
        titleProps: {
            numberofDays: set("getLastDays"), getLastDays, fromDate, toDate,
            setFromDate: set("fromDate"), setToDate: set("toDate"),
        },
    };
}

/** Every day from `from` to `to` (YYYY-MM-DD), with zeros where nothing happened. */
export function fillDays(rows, from, to) {
    const byDate = new Map((rows || []).map((r) => [r.date, r]));
    const out = [];
    for (let d = Date.parse(from); d <= Date.parse(to); d += 86400000) {
        const date = new Date(d).toISOString().slice(0, 10);
        const r = byDate.get(date);
        out.push({ date, passed: r?.passed || 0, blocked: r?.blocked || 0 });
    }
    return out;
}

/**
 * One site at a time, for per-site settings: the first site until one is
 * picked, and again after the scope changes.
 */
export function useSitePick(sites) {
    const [siteId, setSiteId] = useState("");
    useEffect(() => {
        if (!sites.length) { if (siteId) setSiteId(""); return; }
        if (!sites.some((s) => s.id === siteId)) setSiteId(sites[0].id);
    }, [sites, siteId]);
    return [siteId, setSiteId, sites.find((s) => s.id === siteId) || null];
}

/** Like SiteSelect, without "All sites". Hidden with a single site. */
export function SitePicker({ sites, value, onChange }) {
    if (sites.length < 2) return null;
    return (
        <select className="settings-subpage__select" aria-label={t("Site")} value={value} onChange={(e) => onChange(e.target.value)}>
            {sites.map((s) => <option key={s.id} value={s.id}>{siteName(s)}</option>)}
        </select>
    );
}

export function SiteSelect({ sites, value, onChange }) {
    return (
        <select className="settings-subpage__select" aria-label={t("Site")} value={value} onChange={(e) => onChange(e.target.value)}>
            <option value="">{t("All sites")}</option>
            {sites.map((s) => <option key={s.id} value={s.id}>{siteName(s)}</option>)}
        </select>
    );
}

/**
 * Copies `value` — a string, or a function returning a Promise of one (the
 * secret key, fetched on click) — in one click. Safari only lets a page write
 * to the clipboard during the click itself, so a pending value goes in as a
 * ClipboardItem promise; other browsers fall back to writeText after the fetch.
 */
export async function copyText(value) {
    if (typeof value !== "function") return navigator.clipboard.writeText(value);
    const pending = Promise.resolve().then(value);
    if (window.ClipboardItem && navigator.clipboard?.write) {
        try {
            await navigator.clipboard.write([new ClipboardItem({ "text/plain": pending.then((v) => new Blob([v], { type: "text/plain" })) })]);
            return;
        } catch (err) {
            // A failed fetch rejects here too — surface it rather than retrying.
            await pending;
        }
    }
    return navigator.clipboard.writeText(await pending);
}

export function CopyButton({ value, label = t("Copy"), onError, iconOnly = false }) {
    const [state, setState] = useState("idle"); // idle | busy | copied
    useEffect(() => {
        if (state !== "copied") return undefined;
        const timer = setTimeout(() => setState("idle"), 2000);
        return () => clearTimeout(timer);
    }, [state]);
    async function copy() {
        setState("busy");
        try {
            await copyText(value);
            setState("copied");
        } catch (err) {
            setState("idle");
            onError?.(errorMessage(err));
        }
    }
    return (
        <Button size="sm" variant={iconOnly ? "ghost" : "secondary"} iconOnly={iconOnly}
            icon={state === "copied" ? "check" : "copy"} loading={state === "busy"} onClick={copy}
            aria-label={state === "copied" ? t("Copied") : label} title={iconOnly ? label : undefined}
            aria-live="polite">{state === "copied" ? t("Copied") : label}</Button>
    );
}
