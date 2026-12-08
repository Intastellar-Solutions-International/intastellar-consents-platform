const { useState, useEffect, useContext, useCallback, useMemo } = React;
import API from "../../API/api.js";
import Authentication from "../../Authentication/Auth";
import { DateRangeContext } from "../../App.js";
import { readJsonResult } from "../../Functions/apiResult.js";
import { toIsoDate } from "../Analytics/_shared.js";
import { t } from "../../i18n/index.js";
import "../Settings/Style.css";

/**
 * Shield (spam protection, working name): shared bits for its pages.
 * Everything goes through api/shield-sites.js.
 */

/** GET with query params, or POST a body. */
export async function callShield({ query, body } = {}) {
    const url = query ? `${API.shieldSites.url}?${new URLSearchParams(query)}` : API.shieldSites.url;
    const response = await fetch(url, body
        ? { method: "POST", headers: API.shieldSites.headers, body: JSON.stringify(body) }
        : { headers: API.shieldSites.headers });
    const data = await readJsonResult(response, t("The spam protection request failed."));
    if (!data || typeof data !== "object") throw new Error(t("The server sent a response that couldn't be read."));
    return data;
}

// Why a submission was blocked, as siteverify reports it (api/_shield.js,
// api/shield-siteverify.js). Translated where shown.
export const REASONS = {
    "missing-input-response": "Sent without a token (bypassed the form)",
    "invalid-input-response": "Forged or foreign token",
    "timeout-or-duplicate": "Token reused or expired",
    "honeypot": "Filled in the hidden trap field",
    "webdriver": "Automated browser",
    "too-fast": "Sent within 2 seconds",
    "bot-ua": "Bot or script user agent",
    "no-interaction": "No mouse, touch or keyboard use",
    "hosting-network": "From a data centre network",
    "rate-limited": "Too many submissions from one IP",
};

export const reasonLabel = (reason) => t(REASONS[reason] || reason);

export const siteName = (site) => (site ? site.label || site.domains?.[0] || t("Site") : "—");

export function isShieldAdmin() {
    return ["admin", "super-admin"].includes(Authentication.getCurrentOrganisationRole());
}

/** The organisation's Shield sites (with their 30-day counts). */
export function useShieldSites() {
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
    useEffect(() => { reload(); }, [reload]);
    return { sites, loading, error, reload };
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

export function SiteSelect({ sites, value, onChange }) {
    return (
        <select className="settings-subpage__select" aria-label={t("Site")} value={value} onChange={(e) => onChange(e.target.value)}>
            <option value="">{t("All sites")}</option>
            {sites.map((s) => <option key={s.id} value={s.id}>{siteName(s)}</option>)}
        </select>
    );
}
