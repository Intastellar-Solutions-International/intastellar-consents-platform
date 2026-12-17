// The organisation's domain aliases and merge suggestions, kept current
// across the page (src/Functions/domainAliases.js).
import { loadDomainAliases, ALIASES_EVENT } from "./domainAliases.js";

const { useState, useEffect } = React;

function cached() {
    try { const v = JSON.parse(localStorage.getItem("domain_aliases")); return Array.isArray(v) ? v : []; } catch { return []; }
}

export default function useDomainAliases() {
    const [aliases, setAliases] = useState(cached);
    const [suggestions, setSuggestions] = useState([]);
    const [loaded, setLoaded] = useState(false);
    const [tick, setTick] = useState(0);
    useEffect(() => {
        let gone = false;
        loadDomainAliases()
            .then((d) => { if (!gone) { setSuggestions(d.suggestions || []); setAliases(d.aliases || []); } })
            .catch(() => {})
            .finally(() => { if (!gone) setLoaded(true); });
        return () => { gone = true; };
    }, []);
    useEffect(() => {
        const onChange = () => { setAliases(cached()); setTick((n) => n + 1); };
        window.addEventListener(ALIASES_EVENT, onChange);
        return () => window.removeEventListener(ALIASES_EVENT, onChange);
    }, []);
    return { aliases, suggestions, loaded, tick };
}
