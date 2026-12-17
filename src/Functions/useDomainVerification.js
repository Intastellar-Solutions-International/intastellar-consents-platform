// Domain verification for a list of domains, loaded from the server
// (src/Functions/domainVerification.js loadVerificationStatuses) — not just
// whatever this browser happened to cache, which made a domain verified under
// Workspaces read "Not verified" everywhere else. Re-reads when a check on
// another part of the page updates the cache.
import {
    loadVerificationStatuses, getVerificationStatus, getVerificationStatusLabel, getDaysUntilReverification,
    domainKey, VERIFICATION_EVENT,
} from "./domainVerification.js";

const { useState, useEffect, useMemo } = React;

/**
 * → { statuses: Map(domainKey → { type: verified|expired|unverified|none, record, daysLeft }) | null, loading, reload }
 */
export default function useDomainVerification(domains, organisationId) {
    const [loaded, setLoaded] = useState(false);
    const [tick, setTick] = useState(0);
    const [reloadKey, setReloadKey] = useState(0);
    const key = (domains || []).map(domainKey).sort().join(",");

    useEffect(() => {
        if (!key || !organisationId) { setLoaded(true); return undefined; }
        const ac = new AbortController();
        setLoaded(false);
        loadVerificationStatuses(key.split(","), organisationId, { signal: ac.signal })
            .finally(() => { if (!ac.signal.aborted) setLoaded(true); });
        return () => ac.abort();
    }, [key, organisationId, reloadKey]);

    useEffect(() => {
        const onChange = () => setTick((n) => n + 1);
        window.addEventListener(VERIFICATION_EVENT, onChange);
        return () => window.removeEventListener(VERIFICATION_EVENT, onChange);
    }, []);

    const statuses = useMemo(() => {
        if (!key) return new Map();
        const out = new Map();
        for (const d of key.split(",")) {
            const record = getVerificationStatus(d, organisationId);
            const label = getVerificationStatusLabel(d, organisationId);
            out.set(d, { type: label.type || "none", record, daysLeft: getDaysUntilReverification(d, organisationId) });
        }
        return out;
    }, [key, organisationId, tick, loaded]);

    return { statuses: loaded ? statuses : null, loading: !loaded, reload: () => setReloadKey((n) => n + 1) };
}
