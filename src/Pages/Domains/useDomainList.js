// The organisation's CMP domains (API getDomains), for the Domains and
// Verify domains pages: unicode + ASCII form, company, icon, install date and
// when the banner last loaded.
import punycode from "punycode";
import API from "../../API/api";
import { fetchJsonWithTimeout } from "../../Functions/fetchWithTimeout.js";
import appStorage from "../../Functions/storage.js";
import { redirectToLogin } from "../../Functions/session.js";
import { t } from "../../i18n/index.js";

const { useState, useEffect } = React;

const onLoginExpired = () => {
    appStorage.removeItem("globals");
    redirectToLogin();
};

/** A date the PHP API sends ("2026-07-29 20:34:46", "0000-00-00…", "Invalid Date") → Date or null. */
export function parseDomainDate(raw) {
    const v = String(raw ?? "").trim();
    if (!v || v === "Invalid Date" || v.startsWith("0000-00-00") || v === "null" || v === "undefined") return null;
    const d = new Date(v.includes("T") || v.endsWith("Z") ? v : v.replace(" ", "T"));
    return Number.isNaN(d.getTime()) ? null : d;
}

export default function useDomainList(platform) {
    const [list, setList] = useState(null);
    const [error, setError] = useState(null);
    const [reload, setReload] = useState(0);
    useEffect(() => {
        const api = API[platform];
        if (!api?.getDomains) return undefined;
        const ac = new AbortController();
        setList(null); setError(null);
        fetchJsonWithTimeout(api.getDomains.url, { method: api.getDomains.method, headers: { ...api.getDomains.headers } }, { signal: ac.signal, onLoginExpired })
            .then((data) => {
                if (ac.signal.aborted) return;
                setList((Array.isArray(data) ? data : []).map((d) => {
                    const ascii = String(d.domain || "").trim();
                    let unicode = ascii;
                    try { unicode = punycode.toUnicode(ascii); } catch { /* keep */ }
                    const company = d.companyName && d.companyName !== "undefined" && d.companyName !== ascii ? d.companyName : null;
                    return { domain: unicode, ascii, company, icon: d.icon || null, installed: parseDomainDate(d.installed), lastSeen: parseDomainDate(d.lastedVisited) };
                }).filter((d) => d.ascii));
            })
            .catch((err) => { if (err.kind !== "aborted" && !ac.signal.aborted) setError(err.message || t("The domains couldn't be loaded.")); });
        return () => ac.abort();
    }, [platform, reload]);
    return { list, error, reload: () => setReload((n) => n + 1) };
}
