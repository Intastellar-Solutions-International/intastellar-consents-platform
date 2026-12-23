const { useState, useEffect } = window.React;
import API from "../../../API/api.js";
import SideNav from "../../../Components/Header/SideNav.js";
import { reportsLinks } from "../../../Components/Header/SideNavLinks/index.js";
import StickyPageTitle from "../../../Components/Header/Sticky/index.js";
import ErrorState from "../../../Components/ui/ErrorState.js";
import { errorMessage } from "../../../Functions/apiResult.js";
import "../Style.css";
import { LEGAL_BASES, PROCESSING_PURPOSES, DEFAULT_LEGAL_BASIS } from "../../../Functions/legalBasisDefinitions.js";
import { FRAMEWORK_IDS } from "../../../Components/AuditSnapshotCard/complianceRegions.js";
import ServicesEditor from "./ServicesEditor.js";

function buildDefault() {
    const out = {};
    for (const fw of FRAMEWORK_IDS) {
        out[fw] = {};
        for (const p of PROCESSING_PURPOSES) {
            out[fw][p.id] = DEFAULT_LEGAL_BASIS[fw]?.[p.id] || (LEGAL_BASES[fw]?.[0]?.id ?? "consent");
        }
    }
    return out;
}

export default function LegalBasis() {
    document.title = "Legal Basis Tracking | Settings | Intastellar Consents";

    const [config, setConfig] = useState(buildDefault);
    const [services, setServices] = useState([]);
    const [saving, setSaving] = useState(false);
    const [status, setStatus] = useState(null);
    const [error, setError] = useState(null);
    // While the saved settings haven't loaded, Save is blocked: saving the
    // defaults shown here would overwrite the real configuration.
    const [loadError, setLoadError] = useState(null);
    const [loaded, setLoaded] = useState(false);

    function apply(data) {
        if (data.matrix) setConfig((prev) => ({ ...prev, ...data.matrix }));
        if (Array.isArray(data.services)) setServices(data.services.map((s) => ({ ...s, hosts: (s.hosts || []).join(", ") })));
    }

    function load() {
        setLoadError(null);
        fetch(API.legalBasis.url, { headers: API.legalBasis.headers })
            .then(async (r) => {
                if (!r.ok) throw new Error(`Couldn't load your legal basis settings (${r.status}).`);
                const data = await r.json();
                // A body-level error means "nothing saved yet" (new org) —
                // the defaults are the right starting point then.
                if (data && typeof data === "object" && !data.error) apply(data);
                setLoaded(true);
            })
            .catch((err) => setLoadError(errorMessage(err)));
    }

    useEffect(() => { load(); }, []);

    function setBase(fw, purposeId, value) {
        setConfig((prev) => ({
            ...prev,
            [fw]: { ...prev[fw], [purposeId]: value },
        }));
    }

    function save() {
        setSaving(true);
        setStatus(null);
        setError(null);
        fetch(API.legalBasis.url, {
            method: "POST",
            headers: API.legalBasis.headers,
            body: JSON.stringify({ matrix: config, services }),
        })
            .then(async (r) => {
                const data = await r.json().catch(() => ({}));
                if (!r.ok) throw new Error(data.error || "Failed to save — please try again.");
                apply(data);
                if (data.sync && !data.sync.ok) {
                    setError(`Saved. The banner on your sites picks it up within 5 minutes, but the copy in each domain's config.js couldn't be updated (${data.sync.error}). Save again to retry.`);
                    setStatus("error");
                } else {
                    setStatus("saved");
                }
            })
            .catch((err) => {
                setError(err.message);
                setStatus("error");
            })
            .finally(() => setSaving(false));
    }

    const activeFrameworks = FRAMEWORK_IDS.filter((fw) => LEGAL_BASES[fw]);

    return (
        <>
            <SideNav links={reportsLinks} title="Settings" />
            <main className="dashboard-content settings-subpage settings-subpage--wide">
                <StickyPageTitle title="Legal Basis Tracking" />
                <p className="settings-subpage__intro">
                    Assign a legal basis to each processing purpose under each active regulation. These
                    assignments are shown alongside consent decisions in the audit log, making it easy to
                    demonstrate compliance during an inspection or DSR response. Services listed under
                    The cookie banner lets “Services without consent” run before consent, and picks up changes
                    within 5 minutes of saving.
                </p>

                {loadError && (
                    <ErrorState
                        title="Couldn't load your saved settings"
                        message={`${loadError} The values below are defaults — saving is disabled so they can't replace your real configuration.`}
                        onRetry={load}
                    />
                )}
                {status === "saved" && (
                    <p className="settings-subpage__status">Legal basis configuration saved.</p>
                )}
                {status === "error" && (
                    <p className="settings-subpage__status settings-subpage__status--error">
                        {error}
                    </p>
                )}

                <div style={{ overflowX: "auto", marginBottom: "24px" }}>
                    <table style={{ borderCollapse: "collapse", width: "100%", minWidth: `${220 + activeFrameworks.length * 180}px` }}>
                        <thead>
                            <tr>
                                <th style={{ textAlign: "left", padding: "12px 16px", fontSize: "var(--text-xs)", fontWeight: 700, letterSpacing: "0.1em", textTransform: "uppercase", color: "rgb(var(--c-accent) / 0.95)", borderBottom: "1px solid rgb(var(--c-white) / 0.1)", background: "rgb(var(--c-black) / 0.25)", width: "200px" }}>
                                    Processing purpose
                                </th>
                                {activeFrameworks.map((fw) => (
                                    <th key={fw} style={{ textAlign: "left", padding: "12px 16px", fontSize: "var(--text-xs)", fontWeight: 700, letterSpacing: "0.1em", textTransform: "uppercase", color: "rgb(var(--c-accent) / 0.95)", borderBottom: "1px solid rgb(var(--c-white) / 0.1)", background: "rgb(var(--c-black) / 0.25)" }}>
                                        {fw}
                                    </th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {PROCESSING_PURPOSES.map((p, i) => (
                                <tr key={p.id} style={{ background: i % 2 === 0 ? "transparent" : "rgba(255,255,255,0.015)" }}>
                                    <td style={{ padding: "12px 16px", fontSize: "var(--text-sm)", color: "var(--color-text-secondary)", borderBottom: "1px solid rgb(var(--c-white) / 0.06)", fontWeight: 500 }}>
                                        {p.label}
                                    </td>
                                    {activeFrameworks.map((fw) => {
                                        const bases = LEGAL_BASES[fw] || [];
                                        return (
                                            <td key={fw} style={{ padding: "8px 16px", borderBottom: "1px solid rgb(var(--c-white) / 0.06)" }}>
                                                <select
                                                    className="settings-subpage__select"
                                                    style={{ width: "100%", minWidth: "160px" }}
                                                    value={config[fw]?.[p.id] || ""}
                                                    onChange={(e) => setBase(fw, p.id, e.target.value)}
                                                >
                                                    {bases.map((b) => (
                                                        <option key={b.id} value={b.id}>{b.label}</option>
                                                    ))}
                                                </select>
                                            </td>
                                        );
                                    })}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>

                <ServicesEditor services={services} onChange={setServices} />

                <button
                    type="button"
                    className="settings-subpage__submit"
                    onClick={save}
                    disabled={saving || !loaded}
                    title={!loaded ? "Available once your saved settings have loaded" : undefined}
                >
                    {saving ? "Saving…" : "Save changes"}
                </button>
            </main>
        </>
    );
}
