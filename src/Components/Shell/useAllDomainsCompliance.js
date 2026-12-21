// Compliance for every domain at once — the Compliance page's all-domains view,
// the header status pill and Home's "needs attention" when "All domains" is
// selected. One check per domain (a few at a time), cached for a few minutes and
// shared, so the pill on every page doesn't re-run 13 checks.
import API from "../../API/api";
import { fetchJsonWithTimeout } from "../../Functions/fetchWithTimeout.js";
import { scanCompliance } from "../../Functions/transferCompliance.js";
import { preConsentCookieStat } from "../../Functions/cookieStats.js";
import { combineDomainCompliance, mapWithLimit } from "../../Functions/allDomainsCompliance.js";
import appStorage from "../../Functions/storage.js";
import { redirectToLogin } from "../../Functions/session.js";
import { readCachedDomains, toUnicodeDomain } from "../../Functions/cachedDomains.js";

const { useState, useEffect, useMemo } = React;

const PARALLEL_CHECKS = 6;
const FRESH_MS = 5 * 60 * 1000;
const cache = new Map(); // key → { at, promise, rows }

const onLoginExpired = () => {
    appStorage.removeItem("globals");
    redirectToLogin();
};

/** One scanCompliance() per domain, from the same request the header status uses. */
export async function checkDomain(api, domain, records, signal) {
    try {
        const scan = await fetchJsonWithTimeout(`${api.getPreConsentTransfers.url}?domain=${encodeURIComponent(domain)}`, { headers: { ...api.getPreConsentTransfers.headers } }, { signal, onLoginExpired });
        return { domain, status: scanCompliance(scan, records), scannedAt: scan?.scanned_at || null, preConsentCookies: preConsentCookieStat(scan).count };
    } catch (err) {
        if (err.kind === "aborted") throw err;
        return { domain, status: null };
    }
}

/** The domains "All domains" covers: the active workspace's, else every cached domain. Same list everywhere, so the cache is shared. */
export function allDomainsOf(workspace) {
    return workspace?.domains?.length ? workspace.domains.map((d) => toUnicodeDomain(d.domain)) : readCachedDomains();
}

function loadAll(api, domains, onProgress) {
    return (async () => {
        // Without the organisation's vendor records every vendor would look like a missing DPA.
        const data = await fetchJsonWithTimeout(api.vendorCompliance.url, { headers: { ...api.vendorCompliance.headers } }, { onLoginExpired });
        return mapWithLimit(domains, PARALLEL_CHECKS, async (domain) => {
            const row = await checkDomain(api, domain, data?.records || {});
            onProgress();
            return row;
        });
    })();
}

/**
 * { rows, summary, checked, error } for `domains` (null while loading).
 * reload() forgets the cached result and checks again.
 */
export default function useAllDomainsCompliance(platformId, domains, { enabled = true } = {}) {
    const key = `${platformId}|${(domains || []).join(",")}`;
    const [state, setState] = useState({ rows: null, checked: 0, error: null });
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
        const api = API[platformId];
        if (!enabled || !domains?.length || !api?.getPreConsentTransfers || !api?.vendorCompliance) return undefined;
        let active = true;
        let entry = cache.get(key);
        if (!entry || Date.now() - entry.at > FRESH_MS || entry.failed) {
            entry = { at: Date.now(), checked: 0, listeners: new Set() };
            entry.promise = loadAll(api, domains, () => { entry.checked += 1; entry.listeners.forEach((f) => f(entry.checked)); });
            entry.promise.then((rows) => { entry.rows = rows; }, () => { entry.failed = true; });
            cache.set(key, entry);
        }
        const onProgress = (n) => { if (active) setState((s) => ({ ...s, checked: n })); };
        entry.listeners.add(onProgress);
        setState({ rows: entry.rows || null, checked: entry.rows ? domains.length : entry.checked, error: null });
        entry.promise
            .then((rows) => { if (active) setState({ rows, checked: rows.length, error: null }); })
            .catch((err) => { if (active) setState({ rows: null, checked: 0, error: err.message || "Couldn't check the domains." }); });
        return () => { active = false; entry.listeners.delete(onProgress); };
    }, [key, enabled, attempt]);
    const summary = useMemo(() => (state.rows ? combineDomainCompliance(state.rows) : null), [state.rows]);
    return { ...state, summary, reload: () => { cache.delete(key); setAttempt((n) => n + 1); } };
}
