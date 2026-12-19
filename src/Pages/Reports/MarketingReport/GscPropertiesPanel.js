const { useState, useEffect, useRef } = React;
import { ScannerHost } from "../../../API/host";
import { toUnicodeDomain } from "../../../Functions/cachedDomains.js";
import { appLocale } from "../../../Functions/format.js";
import { t } from "../../../i18n/index.js";

/*
 * Extra Search Console properties for a site served on several domains
 * (api/gsc-properties.js): every property the connected Google account can
 * read, the ones covering domains this site gets traffic on suggested first.
 */

const label = (p) => {
    const host = String(p || "").replace(/^sc-domain:/, "").replace(/^https?:\/\//, "").replace(/\/$/, "");
    try { return toUnicodeDomain(host); } catch { return host; }
};
const fmt = (n) => Number(n || 0).toLocaleString(appLocale());

// Same rule as the server (api/_gsc-properties.js): a URL-prefix property
// inside a domain property, or a subdomain property, would count clicks twice.
function hostOf(p) {
    if (p.startsWith("sc-domain:")) return { domain: true, host: p.slice(10).toLowerCase() };
    try { return { domain: false, host: new URL(p).hostname.toLowerCase() }; } catch { return null; }
}
function overlaps(a, b) {
    const x = hostOf(a), y = hostOf(b);
    if (!x || !y || a === b) return a === b;
    const under = (h, d) => h === d || h.endsWith(`.${d}`);
    if (x.domain && under(y.host, x.host)) return true;
    if (y.domain && under(x.host, y.host)) return true;
    return !x.domain && !y.domain && x.host === y.host;
}

export default function GscPropertiesPanel({ domain, orgId, authToken, onSaved, onClose }) {
    const [state, setState] = useState(null);
    const [selected, setSelected] = useState([]);
    const [error, setError] = useState(null);
    const [saving, setSaving] = useState(false);
    const ref = useRef(null);
    // Opened from a button in a long list: bring the panel into view
    useEffect(() => { ref.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" }); }, []);
    const headers = { Authorization: authToken, Organisation: String(orgId), "Content-Type": "application/json" };
    const url = `${ScannerHost}/api/gsc-properties?domain=${encodeURIComponent(domain)}`;

    useEffect(() => {
        let cancelled = false;
        setError(null);
        fetch(url, { headers })
            .then((r) => r.json().then((b) => ({ ok: r.ok, b })))
            .then(({ ok, b }) => {
                if (cancelled) return;
                if (!ok) { setError(b?.error || t("Couldn't load your Search Console properties.")); return; }
                setState(b);
                setSelected(b.extras || []);
            })
            .catch(() => { if (!cancelled) setError(t("Couldn't load your Search Console properties.")); });
        return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [domain, orgId, authToken]);

    async function save() {
        setSaving(true);
        setError(null);
        try {
            const r = await fetch(url, { method: "PUT", headers, body: JSON.stringify({ extras: selected }) });
            const b = await r.json();
            if (!r.ok) throw new Error(b?.error || t("Couldn't save the properties."));
            setState(b);
            setSelected(b.extras || []);
            onSaved?.(b);
        } catch (e) {
            setError(e.message);
        } finally {
            setSaving(false);
        }
    }

    const toggle = (p) => setSelected((cur) => (cur.includes(p) ? cur.filter((x) => x !== p) : [...cur, p]));
    const changed = state && JSON.stringify([...selected].sort()) !== JSON.stringify([...(state.extras || [])].sort());

    return (
        <section ref={ref} className="gsc-props" aria-labelledby="gsc-props-h">
            <div className="gsc-props__head">
                <h4 id="gsc-props-h" className="gsc-props__title">{t("Search Console properties for {domain}", { domain: label(domain) })}</h4>
                <button type="button" className="ad-connection-card__btn" onClick={onClose}>{t("Close")}</button>
            </div>
            <p className="gsc-props__hint">
                {t("Is this site also served on other domains? Add their properties: clicks, keywords and landing pages from all of them are added together on the Search Console pages.")}
            </p>

            {!state && !error && <p className="gsc-props__hint">{t("Loading properties…")}</p>}
            {error && <p className="gsc-props__error" role="alert">{error}</p>}

            {state?.connected && (
                <>
                    <ul className="gsc-props__list">
                        {state.available.map((p) => {
                            const isMain = p.main;
                            const checked = isMain || selected.includes(p.siteUrl);
                            const clash = !checked && [state.main, ...selected].find((q) => overlaps(p.siteUrl, q));
                            return (
                                <li key={p.siteUrl} className={"gsc-props__item" + (checked ? " --on" : "")}>
                                    <label className="gsc-props__label">
                                        <input type="checkbox" checked={checked} disabled={isMain || !!clash} onChange={() => toggle(p.siteUrl)} />
                                        <span className="gsc-props__name">{label(p.siteUrl)}</span>
                                    </label>
                                    <span className="gsc-props__meta">
                                        {isMain ? t("Main property")
                                            : clash ? t("Overlaps {property}", { property: label(clash) })
                                                : p.trackedViews > 0 ? t("{n} page views tracked here in 90 days", { n: fmt(p.trackedViews) })
                                                    : t("No traffic tracked on this domain")}
                                    </span>
                                    {!checked && !clash && p.trackedViews > 0 && <span className="gsc-props__badge">{t("Suggested")}</span>}
                                </li>
                            );
                        })}
                    </ul>
                    {state.uncovered?.length > 0 && (
                        <p className="gsc-props__hint">
                            {t("No Search Console property covers {hosts}. If these are your domains, add and verify a domain property for each in Search Console, then pick it here.", {
                                hosts: state.uncovered.map((h) => label(h.host)).join(", "),
                            })}
                        </p>
                    )}
                    <div className="gsc-props__actions">
                        <button type="button" className="ad-connection-card__btn ad-connection-card__btn--connect" onClick={save} disabled={saving || !changed}>
                            {saving ? t("Saving…") : t("Save properties")}
                        </button>
                    </div>
                </>
            )}
            {state && !state.connected && (
                <p className="gsc-props__hint">{state.reconnect ? t("Google's access has ended. Connect Search Console again first.") : t("Connect Search Console first.")}</p>
            )}
        </section>
    );
}
