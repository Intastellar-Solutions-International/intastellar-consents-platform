const { useState, useEffect } = window.React;
import API from "../../API/api.js";
import { hasFeature } from "../../Functions/tier.js";
import { Button } from "../../Components/ui";

/**
 * "Settings for": whose Legal Basis or Jurisdiction settings a page shows.
 *
 *   ""          the signed-in organisation's own
 *   "ws:<id>"   one of an agency's clients (a workspace), on Agency Pro
 *   "client:<domain>"  another organisation, for Intastellar Solutions only
 *
 * A link can open one with ?workspace=<id> or ?client=<domain>.
 */
export const PLATFORM_ORGANISATION = 1;

const isPlatformOrganisation = () => Number(API.legalBasis.headers.Organisation) === PLATFORM_ORGANISATION;

/** Client domains for Intastellar Solutions: the header's domain list (every domain, for organisation 1). */
function clientDomains() {
    try {
        const list = JSON.parse(localStorage.getItem("domains")) || [];
        const names = list.map((d) => (typeof d === "string" ? d : d?.domain)).filter((d) => d && d !== "combined view");
        return [...new Set(names.map((d) => d.toLowerCase().replace(/^www\./, "")))].sort();
    } catch {
        return [];
    }
}

/** The target a link asks for, if this organisation may open it. */
export function initialTarget() {
    const params = new URLSearchParams(window.location.search);
    const workspace = parseInt(params.get("workspace"), 10);
    if (workspace > 0 && hasFeature("multi_client_management")) return `ws:${workspace}`;
    const client = (params.get("client") || "").toLowerCase().replace(/^www\./, "");
    return client && isPlatformOrganisation() ? `client:${client}` : "";
}

/** The query string the API needs for a target. */
export function targetQuery(target) {
    if (target.startsWith("ws:")) return `?workspace=${encodeURIComponent(target.slice(3))}`;
    if (target.startsWith("client:")) return `?client=${encodeURIComponent(target.slice(7))}`;
    return "";
}

/** The agency's clients (workspaces), on Agency Pro. */
function useWorkspaces() {
    const [workspaces, setWorkspaces] = useState([]);
    useEffect(() => {
        if (!hasFeature("multi_client_management")) return;
        fetch(API.workspaces.list.url, { method: "GET", headers: API.workspaces.list.headers })
            .then((r) => (r.ok ? r.json() : null))
            .then((data) => setWorkspaces(Array.isArray(data?.workspaces) ? data.workspaces : []))
            .catch(() => setWorkspaces([]));
    }, []);
    return workspaces;
}

export default function SettingsForPicker({ value, onChange, disabled, ownLabel = "Your organisation" }) {
    const workspaces = useWorkspaces();
    const platform = isPlatformOrganisation();
    const domains = platform ? [...new Set([...(value.startsWith("client:") ? [value.slice(7)] : []), ...clientDomains()])] : [];
    // Nothing to choose: no picker
    if (!workspaces.length && !domains.length && !value) return null;
    return (
        <label className="tw-flex tw-items-center tw-gap-2 tw-text-sm tw-text-text-muted">
            Settings for
            <select className="settings-subpage__select" style={{ maxWidth: 280 }} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
                <option value="">{platform ? "Intastellar Solutions" : ownLabel}</option>
                {workspaces.length > 0 && (
                    <optgroup label="Your clients">
                        {workspaces.map((w) => <option key={w.id} value={`ws:${w.id}`}>{w.name}</option>)}
                    </optgroup>
                )}
                {domains.length > 0 && (
                    <optgroup label="Another organisation's domain">
                        {domains.map((d) => <option key={d} value={`client:${d}`}>{d}</option>)}
                    </optgroup>
                )}
            </select>
        </label>
    );
}

/** What the page says about whose settings are open, and the way back to the agency's. */
export function SettingsForNote({ client, workspace, onReset, busy }) {
    if (client) {
        return (
            <p className="settings-subpage__status">
                You're editing the settings of the client organisation that owns {client.domain} (organisation {client.organisationId}),
                on its behalf. They apply to every domain it has.
            </p>
        );
    }
    if (!workspace) return null;
    const sites = workspace.domains.length ? workspace.domains.join(", ") : "no domains yet";
    return (
        <div className="settings-subpage__status tw-flex tw-flex-wrap tw-items-center tw-justify-between tw-gap-2">
            <span>
                {workspace.own
                    ? <>Settings for your client <strong>{workspace.name}</strong>, on {sites}.</>
                    : <>Your client <strong>{workspace.name}</strong> ({sites}) uses your own settings, shown below. Saving here gives it settings of its own.</>}
            </span>
            {workspace.own && onReset && (
                <Button size="sm" variant="secondary" loading={busy} onClick={onReset}>Use my own settings again</Button>
            )}
        </div>
    );
}
