const { useState, useEffect, useRef } = window.React;
import API from "../../../API/api.js";
import SideNav from "../../../Components/Header/SideNav.js";
import { reportsLinks } from "../../../Components/Header/SideNavLinks/index.js";
import StickyPageTitle from "../../../Components/Header/Sticky/index.js";
import "../Style.css";
import SettingsForPicker, { SettingsForNote, initialTarget, targetQuery } from "../SettingsForPicker.js";
import {
    FRAMEWORK_IDS,
    FRAMEWORK_LABELS,
    FRAMEWORK_DESCRIPTIONS,
    FRAMEWORK_COUNTRY_COUNTS,
    BANNER_TYPE_BY_FRAMEWORK,
} from "../../../Functions/jurisdictionEngine.js";

const BANNER_TYPE_OPTIONS = [
    { value: "auto",        label: "Auto (recommended)" },
    { value: "opt-in",      label: "Opt-in banner" },
    { value: "opt-out",     label: "Opt-out banner" },
    { value: "notice-only", label: "Notice only" },
];

/** The answer's JSON, or an Error carrying the server's message. */
async function readJson(response) {
    const data = await response.json().catch(() => null);
    if (!response.ok || !data || data.error) throw new Error(data?.error || `The server answered ${response.status}`);
    return data;
}

const DEFAULT_FRAMEWORK_CONFIG = Object.fromEntries(
    FRAMEWORK_IDS.map((fw) => [fw, { enabled: fw === "GDPR", bannerType: "auto" }])
);

function Toggle({ on, onToggle, label }) {
    return (
        <button
            type="button"
            role="switch"
            aria-checked={on}
            onClick={onToggle}
            style={{
                display: "flex", alignItems: "center", gap: "10px",
                background: "none", border: "none", padding: 0, cursor: "pointer",
            }}
        >
            <span style={{
                flexShrink: 0,
                width: "40px", height: "22px",
                borderRadius: "var(--radius-lg)",
                background: on ? "rgba(192,159,83,0.75)" : "rgba(100,100,100,0.4)",
                position: "relative",
                transition: "background 0.2s",
            }}>
                <span style={{
                    position: "absolute",
                    top: "3px",
                    left: on ? "21px" : "3px",
                    width: "16px", height: "16px",
                    borderRadius: "50%",
                    background: "#fff",
                    transition: "left 0.2s",
                }} />
            </span>
            {label && <span style={{ fontSize: "var(--text-base)", fontWeight: 600, color: on ? "#f2f2f2" : "#888" }}>{label}</span>}
        </button>
    );
}

export default function JurisdictionConfig() {
    document.title = "Jurisdiction Configuration | Settings | Intastellar Consents";

    const [managed, setManaged] = useState(false);
    const [config, setConfig] = useState(DEFAULT_FRAMEWORK_CONFIG);
    const [saving, setSaving] = useState(false);
    const [status, setStatus] = useState(null);
    const [error, setError] = useState(null);
    // Save stays blocked until the saved settings are in: saving the defaults would overwrite them
    const [loaded, setLoaded] = useState(false);
    // Whose settings: the organisation's own, an agency client (workspace) or, for Intastellar
    // Solutions, another organisation (see SettingsForPicker)
    const [target, setTarget] = useState(initialTarget);
    const [clientInfo, setClientInfo] = useState(null);
    const [workspaceInfo, setWorkspaceInfo] = useState(null);
    const withTarget = (url) => `${url}${targetQuery(target)}`;
    // Only the latest load may fill the page (switching clients quickly)
    const latest = useRef(0);

    function apply(data) {
        setManaged(Boolean(data.managed));
        setConfig({ ...DEFAULT_FRAMEWORK_CONFIG, ...(data.config && typeof data.config === "object" ? data.config : {}) });
        setClientInfo(data.client || null);
        setWorkspaceInfo(data.workspace || null);
    }

    useEffect(() => {
        const load = ++latest.current;
        setLoaded(false);
        setError(null);
        setStatus(null);
        fetch(withTarget(API.jurisdictionConfig.get.url), { method: API.jurisdictionConfig.get.method, headers: API.jurisdictionConfig.get.headers })
            .then(readJson)
            .then((data) => {
                if (load !== latest.current) return;
                apply(data);
                setLoaded(true);
            })
            .catch((e) => load === latest.current && setError(`Couldn't load the saved settings: ${e.message}`));
    }, [target]);

    function toggleFramework(fw) {
        setConfig((prev) => ({
            ...prev,
            [fw]: { ...prev[fw], enabled: !prev[fw].enabled },
        }));
    }

    function setBannerType(fw, value) {
        setConfig((prev) => ({
            ...prev,
            [fw]: { ...prev[fw], bannerType: value },
        }));
    }

    /** Saves what's shown, or with reset the client goes back to the agency's own settings. */
    function save({ reset = false } = {}) {
        if (!loaded) return;
        setSaving(true);
        setStatus(null);
        setError(null);
        fetch(withTarget(API.jurisdictionConfig.save.url), {
            method: API.jurisdictionConfig.save.method,
            headers: API.jurisdictionConfig.save.headers,
            body: JSON.stringify(reset ? { reset: true } : { managed, config }),
        })
            .then(readJson)
            .then((data) => { apply(data); setStatus("saved"); })
            .catch((e) => setError(`Couldn't save: ${e.message}`))
            .finally(() => setSaving(false));
    }

    const resolvedBannerType = (fw) => {
        const override = config[fw]?.bannerType;
        return override && override !== "auto" ? override : BANNER_TYPE_BY_FRAMEWORK[fw] || "notice-only";
    };

    return (
        <>
            <SideNav links={reportsLinks} title="Settings" />
            <main className="dashboard-content settings-subpage settings-subpage--wide">
                <StickyPageTitle title="Jurisdiction Configuration" toolbar={<SettingsForPicker value={target} onChange={setTarget} disabled={saving} />} />

                <SettingsForNote client={clientInfo} workspace={workspaceInfo} busy={saving} onReset={() => save({ reset: true })} />
                {status === "saved" && (
                    <p className="settings-subpage__status" role="status">
                        Saved. The banner on {clientInfo || workspaceInfo ? "the client's sites" : "your sites"} picks it up within 5 minutes.
                    </p>
                )}
                {error && (
                    <p className="settings-subpage__status settings-subpage__status--error" role="alert">{error}</p>
                )}

                {/* Mode selector */}
                <div className="settings-subpage__panel" style={{ marginBottom: "20px" }}>
                    <div style={{ display: "flex", alignItems: "flex-start", gap: "16px", flexWrap: "wrap" }}>
                        <div style={{ flex: "1 1 280px" }}>
                            <Toggle on={managed} onToggle={() => setManaged((v) => !v)} label="Managed mode" />
                            <p style={{ margin: "8px 0 0", fontSize: "var(--text-xs)", color: "rgb(var(--c-text-muted) / 0.85)", lineHeight: 1.5 }}>
                                {managed
                                    ? "Only the regulations you enable below get a banner. Visitors anywhere else see no banner, and scripts run for them. Opt-in holds scripts until the visitor consents; opt-out and notice only run them until the visitor says no (a US opt-out, including Global Privacy Control, still keeps marketing off). Your Intastellar Consents banner picks up changes within 5 minutes, on every domain of the organisation."
                                    : "The banner automatically applies any matching regulation based on the visitor's location, and holds scripts until consent. Ideal for simple sites that just want a compliant banner without manual configuration."}
                            </p>
                        </div>
                        <div style={{ flex: "0 0 auto", alignSelf: "center" }}>
                            <span style={{
                                display: "inline-block",
                                padding: "4px 12px",
                                borderRadius: "var(--radius-md)",
                                fontSize: "var(--text-xs)", fontWeight: 700,
                                textTransform: "uppercase", letterSpacing: "0.07em",
                                background: managed ? "rgba(192,159,83,0.15)" : "rgba(80,130,210,0.15)",
                                border: `1px solid ${managed ? "rgba(192,159,83,0.35)" : "rgba(80,130,210,0.35)"}`,
                                color: managed ? "#d4b87a" : "#88b0e8",
                            }}>
                                {managed ? "Managed" : "Auto"}
                            </span>
                        </div>
                    </div>
                </div>

                {/* Framework toggles — only meaningful in managed mode */}
                <div style={{ display: "flex", flexDirection: "column", gap: "14px", marginBottom: "28px", opacity: managed ? 1 : 0.4, pointerEvents: managed ? "auto" : "none", transition: "opacity 0.2s" }}>
                    {FRAMEWORK_IDS.map((fw) => {
                        const enabled = config[fw]?.enabled ?? false;
                        return (
                            <div key={fw} className="settings-subpage__panel" style={{ display: "flex", flexWrap: "wrap", gap: "16px 24px", alignItems: "flex-start" }}>
                                <div style={{ flex: "1 1 280px" }}>
                                    <div style={{ marginBottom: "6px" }}>
                                        <Toggle on={enabled} onToggle={() => toggleFramework(fw)} label={FRAMEWORK_LABELS[fw]} />
                                    </div>
                                    <p style={{ margin: 0, fontSize: "var(--text-xs)", color: "rgb(var(--c-text-muted) / 0.85)", lineHeight: 1.5 }}>
                                        {FRAMEWORK_DESCRIPTIONS[fw]}
                                        <span style={{ marginLeft: "8px", fontSize: "var(--text-xs)", color: "rgb(var(--c-accent) / 0.75)" }}>
                                            {FRAMEWORK_COUNTRY_COUNTS[fw]} {FRAMEWORK_COUNTRY_COUNTS[fw] === 1 ? "country" : "countries"}
                                        </span>
                                    </p>
                                </div>

                                {enabled ? (
                                    <div style={{ flex: "0 0 220px" }}>
                                        <label style={{ display: "block", fontSize: "var(--text-xs)", fontWeight: 600, color: "var(--color-text-muted)", marginBottom: "6px", textTransform: "uppercase", letterSpacing: "0.07em" }}>
                                            Banner type
                                        </label>
                                        <select
                                            className="settings-subpage__select"
                                            value={config[fw]?.bannerType || "auto"}
                                            onChange={(e) => setBannerType(fw, e.target.value)}
                                            style={{ width: "100%" }}
                                        >
                                            {BANNER_TYPE_OPTIONS.map((o) => (
                                                <option key={o.value} value={o.value}>
                                                    {o.value === "auto" ? `${o.label} — ${resolvedBannerType(fw)}` : o.label}
                                                </option>
                                            ))}
                                        </select>
                                    </div>
                                ) : (
                                    <div style={{ flex: "0 0 220px", display: "flex", alignItems: "center" }}>
                                        <span style={{ fontSize: "var(--text-xs)", color: "rgba(140,140,140,0.7)", fontStyle: "italic" }}>Disabled — no banner shown</span>
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </div>

                <button
                    type="button"
                    className="settings-subpage__submit"
                    onClick={() => save()}
                    disabled={saving || !loaded}
                >
                    {saving ? "Saving…" : clientInfo ? `Save for ${clientInfo.domain}` : workspaceInfo ? `Save for ${workspaceInfo.name}` : "Save changes"}
                </button>
            </main>
        </>
    );
}
