import API from "../../API/api";
import { Badge, Card } from "../../Components/ui";
import { legalBasisChecks } from "../../Functions/legalBasisChecks.js";

const { useState, useEffect, useMemo } = React;
const Link = window.ReactRouterDOM.Link;

const PLATFORM_ORGANISATION = 1;

/**
 * Where Legal Basis Tracking (Settings → Legal basis) disagrees with itself or with this
 * domain's latest scan. Uses the settings of the organisation that owns the domain: for
 * Intastellar Solutions looking at a client's domain, the client's.
 */
export default function LegalBasisChecks({ domain, transfers, phaseKnown }) {
    const [settings, setSettings] = useState(null);
    const [failed, setFailed] = useState(false);
    const isPlatformOrg = Number(API.legalBasis.headers.Organisation) === PLATFORM_ORGANISATION;
    const client = isPlatformOrg && domain ? String(domain).toLowerCase().replace(/^www\./, "") : "";

    useEffect(() => {
        const ac = new AbortController();
        const get = (url) => fetch(url, { headers: API.legalBasis.headers, signal: ac.signal });
        setSettings(null);
        setFailed(false);
        // A client domain not registered to any organisation (404) has the platform's own settings
        (client ? get(`${API.legalBasis.url}?client=${encodeURIComponent(client)}`).then((r) => (r.status === 404 ? get(API.legalBasis.url) : r)) : get(API.legalBasis.url))
            .then((r) => (r.ok ? r.json() : Promise.reject(new Error("request failed"))))
            .then(setSettings)
            .catch((e) => { if (e.name !== "AbortError") setFailed(true); });
        return () => ac.abort();
    }, [client]);

    const findings = useMemo(() => (settings ? legalBasisChecks(settings, transfers || null, { phaseKnown }) : []), [settings, transfers, phaseKnown]);
    const configured = settings && (Object.keys(settings.matrix || {}).length > 0 || (settings.services || []).length > 0);
    const settingsLink = settings?.client ? `/settings/legal-basis?client=${encodeURIComponent(settings.client.domain)}` : "/settings/legal-basis";
    const warnings = findings.filter((f) => f.severity === "warning").length;

    if (!failed && !settings) return null;

    return (
        <Card
            title="Legal basis checks"
            description="Settings → Legal basis compared with itself and with this site's latest scan. Intastellar Consents runs these checks; they're hints, not legal advice."
            id="legal-basis-checks"
        >
            {failed ? (
                <p className="tw-m-0 tw-text-sm tw-text-text-muted">The legal basis settings couldn't be loaded, so nothing was checked.</p>
            ) : !configured ? (
                <p className="tw-m-0 tw-text-sm tw-text-text-muted">No legal basis set up yet for {settings.client ? `the organisation that owns ${settings.client.domain}` : "your organisation"}, so there's nothing to check.</p>
            ) : !findings.length ? (
                <p className="tw-m-0 tw-text-sm tw-text-text-muted">
                    <Badge tone="success" icon="check">No contradictions</Badge>
                    <span className="tw-ml-2">The purpose table, Services without consent and the latest scan agree.</span>
                </p>
            ) : (
                <>
                    <p className="tw-m-0 tw-mb-3 tw-text-sm tw-text-text-muted">
                        {warnings ? `${warnings} contradiction${warnings === 1 ? "" : "s"}` : "No contradictions"}
                        {findings.length > warnings ? ` · ${findings.length - warnings} hostname${findings.length - warnings === 1 ? "" : "s"} to check` : ""}
                    </p>
                    <ul className="tw-m-0 tw-p-0 tw-list-none tw-flex tw-flex-col tw-gap-3">
                        {findings.map((f, i) => (
                            <li key={`${f.kind}-${i}`} className="tw-grid tw-grid-cols-[auto_1fr] tw-gap-x-3 tw-items-start">
                                <Badge tone={f.severity === "warning" ? "warning" : "neutral"} icon={f.severity === "warning" ? "alert-triangle" : "info"}>
                                    {f.severity === "warning" ? "Contradiction" : "Check"}
                                </Badge>
                                <div className="tw-min-w-0">
                                    <span className="tw-block tw-text-sm tw-font-semibold tw-text-text-primary tw-break-words">{f.title}</span>
                                    <span className="tw-block tw-text-sm tw-text-text-muted">{f.detail}</span>
                                </div>
                            </li>
                        ))}
                    </ul>
                </>
            )}
            {!failed && (
                <Link to={settingsLink} className="tw-inline-block tw-mt-3 tw-text-sm tw-font-semibold tw-text-accent-strong">
                    {findings.length ? "Fix in Settings → Legal basis" : "Open Settings → Legal basis"}
                </Link>
            )}
        </Card>
    );
}
