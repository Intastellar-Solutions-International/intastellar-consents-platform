const { useState, useEffect, useCallback, useMemo } = React;
import { ScannerHost } from "../../API/host.js";
import StickyPageTitle from "../../Components/Header/Sticky/index.js";
import { authHeaders, useAnalyticsPageChrome, useCompareRange, useShowsRevenue, useAnalyticsReport } from "./_shared.js";
import ConversionsPanel from "./Conversions.js";
import { useFormGoals, FormGoalPicker } from "./Forms.js";
import { formLabel } from "./formKinds.js";
import { t } from "../../i18n/index.js";
import { SkeletonRows } from "./components/Skeleton.js";
import "./Analytics.css";
import RelatedPages from "../../Components/RelatedPages/index.js";
import { appLocale } from "../../Functions/format.js";

const AD_CONNECTIONS_URL      = `${ScannerHost}/api/ad-connections`;
const AD_CONV_ACTIONS_URL     = `${ScannerHost}/api/ad-conversion-actions`;
const SITE_URL                = `${ScannerHost}/api/analytics-site`;
const INTEREST_RULES_URL      = `${ScannerHost}/api/analytics-interest-rules`;
const DISPLAY_CURRENCIES  = ["EUR", "USD", "GBP", "DKK", "SEK", "NOK", "CHF"];
const CURRENCY_PREFS_KEY  = "ia_ad_display_currency";

const PLATFORM_LABELS = {
    google_ads:    "Google Ads",
    meta_ads:      "Meta Ads",
    microsoft_ads: "Microsoft Ads",
    linkedin_ads:  "LinkedIn Ads",
};

const PLATFORM_HINTS = {
    microsoft_ads: "Goal name from Microsoft Advertising → Tools → Conversion goals, e.g. Purchase",
    linkedin_ads:  "Conversion ID from LinkedIn Campaign Manager → Analyze → Conversion tracking.",
};

// Platforms with a live-fetchable list of conversion destinations (Google
// Ads conversion actions, Meta Pixels) use ConversionActionPicker below.
// Everything else (Microsoft Ads, LinkedIn) falls back to a plain text input.
const LIVE_PICKER_PLATFORMS = new Set(["google_ads", "meta_ads"]);
const PICKER_NOUN = { google_ads: "conversion action", meta_ads: "Pixel" };

// ── Reusable field wrapper ────────────────────────────────────────────────────

function Field({ label, hint, children }) {
    return (
        <div style={{ marginBottom: 18 }}>
            <label style={{ display: "block", fontSize: 12, fontWeight: 600, color: "rgba(180,180,180,0.7)", marginBottom: 5, textTransform: "uppercase", letterSpacing: "0.04em" }}>
                {label}
            </label>
            {children}
            {hint && <p style={{ fontSize: 11, color: "rgba(130,130,130,0.55)", marginTop: 5, lineHeight: 1.5 }}>{hint}</p>}
        </div>
    );
}

// ── Section wrapper ───────────────────────────────────────────────────────────

function Section({ title, children, id }) {
    return (
        <div className="sa-panel" id={id}>
            <h3 className="sa-panel__title">{title}</h3>
            <div style={{ marginTop: 14 }}>
                {children}
            </div>
        </div>
    );
}

// ── Goals: what counts as a conversion ──────────────────────────────────────
// Moved here from the Conversions page (which now only reports): forms get a
// lead type or "not a lead", and site events are registered with their kind.
function GoalsSection({ domain, fromIso, toIso }) {
    const formGoals = useFormGoals(domain);
    const { data } = useAnalyticsReport(domain, fromIso, toIso);
    // /conversions/setup and "Manage goals" links land on #goals
    useEffect(() => {
        if (window.location.hash === "#goals") document.getElementById("goals")?.scrollIntoView({ behavior: "smooth" });
    }, []);
    return (
        <>
            <p className="sa-panel__sub">
                {t("Every form submission counts as a lead. Give a form a lead type such as Demo or Trial to report it as its own goal on the Conversions page, or mark it as not a lead (a newsletter, for example) so it stops counting.")}
            </p>
            <h4 className="sa-goals-settings__title">{t("Forms")}</h4>
            {formGoals.forms.length === 0 ? (
                <p className="sa-history-note">{t("No form submissions in the last 90 days.")}</p>
            ) : (
                <table className="sa-table">
                    <thead>
                        <tr>
                            <th>{t("Form")}</th>
                            <th>{t("Usually on")}</th>
                            <th className="sa-table__num">{t("Submissions (90 days)")}</th>
                            <th>{t("Counts as")}</th>
                        </tr>
                    </thead>
                    <tbody>
                        {formGoals.forms.map((f) => (
                            <tr key={f.formId}>
                                <td className="sa-table__path" title={f.formId}>{formLabel(f.formId)}</td>
                                <td className="sa-table__path" title={f.page || ""}>{f.page || "—"}</td>
                                <td className="sa-table__num">{f.submits.toLocaleString(appLocale())}</td>
                                <td>
                                    <FormGoalPicker domain={domain} formId={f.formId} formAction={f.formAction} goal={formGoals.goals.get(f.formId)}
                                        leadTypes={formGoals.leadTypes} onSaved={formGoals.reload} />
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            )}
            <h4 className="sa-goals-settings__title">{t("Events")}</h4>
            <ConversionsPanel domain={domain} conversions={data?.conversions || []} onDefsChanged={() => {}} />
        </>
    );
}

// ── Conversion actions section ────────────────────────────────────────────────

function ConversionActionPicker({ domain, platform, draft, onChange }) {
    const [actions,  setActions]  = useState(null);  // null = not loaded yet
    const [loading,  setLoading]  = useState(false);
    const [error,    setError]    = useState(null);
    const [expanded, setExpanded] = useState(false);
    const noun = PICKER_NOUN[platform] || "conversion action";

    const load = useCallback(() => {
        if (!domain || actions !== null) return;
        setLoading(true);
        setError(null);
        fetch(
            `${AD_CONV_ACTIONS_URL}?domain=${encodeURIComponent(domain)}&platform=${encodeURIComponent(platform)}`,
            { headers: authHeaders() }
        )
            .then(r => r.json())
            .then(d => {
                if (d.error) throw new Error(d.error);
                setActions(d.actions || []);
                setExpanded(true);
            })
            .catch(e => { setError(e.message); setActions([]); })
            .finally(() => setLoading(false));
    }, [domain, platform, actions]);

    // Currently-saved value is a full resource name — extract the human name
    // by matching against the fetched list, or fall back to showing the raw
    // resource name string if the list hasn't loaded.
    const selectedName = useMemo(() => {
        if (!draft) return null;
        if (!actions) return draft; // show raw until list loads
        const match = actions.find(a => a.resourceName === draft);
        return match ? match.name : draft;
    }, [draft, actions]);

    return (
        <Field label={platform === "meta_ads" ? "Pixel" : "Conversion action"}>
            {/* Collapsed state — shows currently saved value + a button to pick */}
            {!expanded ? (
                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                    <div style={{
                        flex: 1, padding: "8px 10px", borderRadius: 6,
                        background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.08)",
                        fontSize: 13, color: draft ? "rgba(210,210,210,0.9)" : "rgba(130,130,130,0.4)",
                        minHeight: 36, display: "flex", alignItems: "center",
                    }}>
                        {selectedName || "Not set"}
                    </div>
                    <button
                        className="sa-btn"
                        onClick={load}
                        disabled={loading}
                        style={{ whiteSpace: "nowrap" }}
                    >
                        {loading ? "Loading…" : "Choose"}
                    </button>
                </div>
            ) : (
                /* Expanded picker — list of conversion destinations as radio-style rows */
                <div style={{ border: "1px solid rgba(255,255,255,0.1)", borderRadius: 8, overflow: "hidden" }}>
                    {(actions || []).length === 0 ? (
                        <div style={{ padding: "12px 14px", fontSize: 13, color: "rgba(130,130,130,0.5)", lineHeight: 1.5 }}>
                            {platform === "google_ads" ? (
                                <>
                                    No "Import clicks" conversion action found in this account. The usual
                                    tag-tracked website conversions aren't valid for this — create one in
                                    Google Ads: <strong>Tools &amp; Settings → Conversions → New conversion action → Import → Clicks</strong>.
                                </>
                            ) : (
                                `No ${noun}s found in this account.`
                            )}
                        </div>
                    ) : (actions || []).map(a => {
                        const isSelected = draft === a.resourceName;
                        return (
                            <button
                                key={a.resourceName}
                                onClick={() => { onChange(a.resourceName); setExpanded(false); }}
                                style={{
                                    display: "block", width: "100%", textAlign: "left",
                                    padding: "10px 14px", border: "none", borderBottom: "1px solid rgba(255,255,255,0.06)",
                                    background: isSelected ? "rgba(192,159,83,0.1)" : "rgba(255,255,255,0.02)",
                                    cursor: "pointer", transition: "background 0.15s",
                                }}
                            >
                                <div style={{ fontWeight: isSelected ? 600 : 400, fontSize: 13, color: isSelected ? "rgba(192,159,83,0.95)" : "rgba(210,210,210,0.85)" }}>
                                    {a.name}
                                </div>
                                <div style={{ fontSize: 11, color: "rgba(130,130,130,0.45)", marginTop: 2, fontFamily: "monospace" }}>
                                    {a.type ? a.type.replace(/_/g, " ").toLowerCase() : ""}
                                </div>
                            </button>
                        );
                    })}
                    <button
                        onClick={() => setExpanded(false)}
                        style={{
                            display: "block", width: "100%", textAlign: "center",
                            padding: "8px", border: "none",
                            background: "rgba(255,255,255,0.02)", cursor: "pointer",
                            fontSize: 12, color: "rgba(130,130,130,0.5)",
                        }}
                    >
                        Cancel
                    </button>
                </div>
            )}
            {error && (
                <p style={{ fontSize: 11, color: "rgba(239,68,68,0.75)", marginTop: 6 }}>
                    Could not load {noun}s: {error}
                </p>
            )}
            <p style={{ fontSize: 11, color: "rgba(130,130,130,0.45)", marginTop: 6, lineHeight: 1.5 }}>
                Pulled live from your {PLATFORM_LABELS[platform] || platform} account. The ID is stored and used when pushing conversions.
            </p>
        </Field>
    );
}

function ConversionActionsSection({ domain }) {
    // Purchase examples only on revenue dashboards (showsRevenue(), _shared.js)
    const revenueMode = useShowsRevenue(domain);
    const [connections, setConnections] = useState([]);
    const [loading,     setLoading]     = useState(true);
    const [drafts,      setDrafts]      = useState({});   // platform → value
    const [saving,      setSaving]      = useState({});   // platform → bool
    const [saved,       setSaved]       = useState({});   // platform → bool
    const [saveError,   setSaveError]   = useState({});   // platform → message|null

    const load = useCallback(() => {
        if (!domain) { setConnections([]); setLoading(false); return; }
        setLoading(true);
        fetch(`${AD_CONNECTIONS_URL}?domain=${encodeURIComponent(domain)}`, { headers: authHeaders() })
            .then(r => r.ok ? r.json() : { connections: [] })
            .then(d => {
                const conns = (d.connections || []).filter(c => c.has_token);
                setConnections(conns);
                const init = {};
                conns.forEach(c => { init[c.platform] = c.conversion_action || ""; });
                setDrafts(init);
            })
            .catch(() => setConnections([]))
            .finally(() => setLoading(false));
    }, [domain]);

    useEffect(() => { load(); }, [load]);

    async function save(platform) {
        setSaving(s => ({ ...s, [platform]: true }));
        setSaveError(s => ({ ...s, [platform]: null }));
        const r = await fetch(
            `${AD_CONNECTIONS_URL}?platform=${encodeURIComponent(platform)}&domain=${encodeURIComponent(domain)}`,
            {
                method: "PATCH",
                headers: authHeaders(),
                body: JSON.stringify({ conversionAction: drafts[platform] || null }),
            }
        ).catch(() => null);
        setSaving(s => ({ ...s, [platform]: false }));
        if (r?.ok) {
            setSaved(s => ({ ...s, [platform]: true }));
            setTimeout(() => setSaved(s => ({ ...s, [platform]: false })), 2000);
        } else {
            const msg = await r?.json().then(d => d.error).catch(() => null);
            setSaveError(s => ({ ...s, [platform]: msg || "Save failed — try again." }));
        }
    }

    if (!domain) return (
        <p style={{ color: "rgba(130,130,130,0.5)", fontSize: 13 }}>Select a domain in the header.</p>
    );

    if (loading) return <p style={{ color: "rgba(130,130,130,0.5)", fontSize: 13 }}>Loading connections…</p>;

    if (connections.length === 0) return (
        <div>
            <p style={{ color: "rgba(130,130,130,0.55)", fontSize: 13, marginBottom: 8 }}>
                No ad platforms connected for <strong style={{ color: "rgba(210,210,210,0.8)" }}>{domain}</strong> yet.
            </p>
            <p style={{ color: "rgba(130,130,130,0.5)", fontSize: 12, lineHeight: 1.5 }}>
                Go to <strong>Settings → Ad Connections</strong> to connect Google Ads, Meta, or Microsoft Ads via OAuth.
                Once connected, come back here to configure the conversion action for each platform.
            </p>
        </div>
    );

    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
            {connections.map(conn => {
                const platform = conn.platform;
                const hasLivePicker = LIVE_PICKER_PLATFORMS.has(platform);
                return (
                    <div key={platform} style={{
                        padding: "14px 16px", borderRadius: 8,
                        background: "rgba(255,255,255,0.03)",
                        border: "1px solid rgba(255,255,255,0.07)",
                    }}>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 12 }}>
                            <div>
                                <div style={{ fontWeight: 600, fontSize: 14 }}>{PLATFORM_LABELS[platform] || platform}</div>
                                <div style={{ fontSize: 12, color: "rgba(130,130,130,0.6)", marginTop: 2 }}>
                                    Account: {conn.account_label || conn.account_id || "—"}
                                </div>
                            </div>
                            <span style={{
                                fontSize: 11, padding: "2px 8px", borderRadius: 4,
                                background: "rgba(74,222,128,0.1)", color: "rgba(74,222,128,0.85)",
                            }}>Connected</span>
                        </div>

                        {hasLivePicker ? (
                            /* Google Ads + Meta: live picker fetched from the API */
                            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                                <ConversionActionPicker
                                    domain={domain}
                                    platform={platform}
                                    draft={drafts[platform] || ""}
                                    onChange={val => setDrafts(d => ({ ...d, [platform]: val }))}
                                />
                                <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                                    <button
                                        className="sa-btn"
                                        onClick={() => save(platform)}
                                        disabled={saving[platform]}
                                    >
                                        {saving[platform] ? "Saving…" : saved[platform] ? "Saved!" : "Save"}
                                    </button>
                                </div>
                                {saveError[platform] && (
                                    <p style={{ fontSize: 11, color: "rgba(239,68,68,0.75)", textAlign: "right", margin: 0 }}>
                                        {saveError[platform]}
                                    </p>
                                )}
                            </div>
                        ) : (
                            /* Microsoft Ads etc: plain text input */
                            <Field label="Conversion action" hint={platform === "microsoft_ads" && !revenueMode ? PLATFORM_HINTS[platform].replace("e.g. Purchase", "e.g. Lead") : PLATFORM_HINTS[platform]}>
                                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                                    <input
                                        type="text"
                                        className="as-input"
                                        style={{
                                            flex: 1, padding: "8px 10px", borderRadius: 6,
                                            background: "rgba(255,255,255,0.05)",
                                            border: "1px solid rgba(255,255,255,0.1)",
                                            color: "rgba(210,210,210,0.9)", fontSize: 13,
                                        }}
                                        placeholder={revenueMode ? t("Purchase") : t("Lead")}
                                        value={drafts[platform] || ""}
                                        onChange={e => setDrafts(d => ({ ...d, [platform]: e.target.value }))}
                                    />
                                    <button
                                        className="sa-btn"
                                        onClick={() => save(platform)}
                                        disabled={saving[platform]}
                                        style={{ whiteSpace: "nowrap" }}
                                    >
                                        {saving[platform] ? "Saving…" : saved[platform] ? "Saved!" : "Save"}
                                    </button>
                                </div>
                                {saveError[platform] && (
                                    <p style={{ fontSize: 11, color: "rgba(239,68,68,0.75)", margin: "6px 0 0" }}>
                                        {saveError[platform]}
                                    </p>
                                )}
                            </Field>
                        )}
                    </div>
                );
            })}
        </div>
    );
}

// ── Site configuration section ────────────────────────────────────────────────

const BUSINESS_TYPES = [
    {
        value: "ecommerce",
        label: "E-commerce",
        tagline: "Revenue, transactions & conversion funnel",
        highlights: ["Revenue", "Transactions", "Conversion rate"],
    },
    {
        value: "b2b",
        label: "B2B / SaaS",
        tagline: "Lead quality, form completions & pipeline",
        highlights: ["Quality leads", "Form fills", "Trial starts"],
    },
    {
        value: "media",
        label: "Media & Content",
        tagline: "Page views, scroll depth & return readers",
        highlights: ["Page views", "Scroll depth", "Return rate"],
    },
    {
        value: "local",
        label: "Local Business",
        tagline: "Local traffic, contact actions & mobile",
        highlights: ["Local visitors", "Contact clicks", "Mobile ratio"],
    },
    {
        value: "aviation",
        label: "Aviation",
        tagline: "Bookings, route reach & international traffic",
        highlights: ["Bookings", "Countries reached", "Statistics consent rate"],
    },
    {
        value: "tourism",
        label: "Tourism & Travel",
        tagline: "Bookings, international visitors & engagement",
        highlights: ["Bookings", "International visitors", "Engaged users"],
    },
    {
        value: "hospitality",
        label: "Hospitality",
        tagline: "Reservations, direct bookings & guest engagement",
        highlights: ["Reservations", "Direct bookings", "Engaged users"],
    },
    {
        value: "finance",
        label: "Finance & Insurance",
        tagline: "Qualified leads, form completions & consent compliance",
        highlights: ["Qualified leads", "Form fills", "Statistics consent rate"],
    },
    {
        value: "healthcare",
        label: "Healthcare",
        tagline: "Appointment requests & consent-compliant engagement",
        highlights: ["Appointment requests", "Statistics consent rate", "Engaged users"],
    },
    {
        value: "education",
        label: "Education",
        tagline: "Enrollment inquiries, content engagement & reach",
        highlights: ["Enrollment inquiries", "Content engagement", "Countries reached"],
    },
    {
        value: "real_estate",
        label: "Real Estate",
        tagline: "Viewing requests, listing views & local reach",
        highlights: ["Viewing requests", "Listing views", "Local visitors"],
    },
    {
        value: "automotive",
        label: "Automotive",
        tagline: "Quote & test-drive requests from local traffic",
        highlights: ["Quote requests", "Local visitors", "Engaged users"],
    },
];

const INDUSTRIES = [
    { value: "",            label: "Not set" },
    { value: "aviation",    label: "Aviation" },
    { value: "tourism",     label: "Tourism & Travel" },
    { value: "hospitality", label: "Hospitality" },
    { value: "ecommerce",   label: "E-commerce & Retail" },
    { value: "finance",     label: "Finance & Insurance" },
    { value: "healthcare",  label: "Healthcare" },
    { value: "saas",        label: "SaaS & Technology" },
    { value: "media",       label: "Media & Publishing" },
    { value: "education",   label: "Education" },
    { value: "real_estate", label: "Real Estate" },
    { value: "automotive",  label: "Automotive" },
    { value: "other",       label: "Other" },
];

function SiteConfigSection({ domain }) {
    const [site,         setSite]         = useState(null);
    const [loading,      setLoading]      = useState(true);
    const [industry,     setIndustry]     = useState("");
    const [businessType, setBusinessType] = useState("");
    const [savingInd,    setSavingInd]    = useState(false);
    const [savedInd,     setSavedInd]     = useState(false);
    const [savingBt,     setSavingBt]     = useState(false);
    const [savedBt,      setSavedBt]      = useState(false);
    const [error,        setError]        = useState(null);

    const load = useCallback(() => {
        if (!domain) { setSite(null); setLoading(false); return; }
        setLoading(true);
        fetch(`${SITE_URL}?domain=${encodeURIComponent(domain)}`, { headers: authHeaders() })
            .then(r => r.ok ? r.json() : null)
            .then(d => {
                if (d && !d.noSiteKey) {
                    setSite(d);
                    setIndustry(d.industry || "");
                    setBusinessType(d.businessType || d.business_type || "");
                }
            })
            .catch(() => {})
            .finally(() => setLoading(false));
    }, [domain]);

    useEffect(() => { load(); }, [load]);

    async function patch(body, setSaving, setSaved) {
        setSaving(true); setError(null);
        const r = await fetch(`${SITE_URL}?domain=${encodeURIComponent(domain)}`, {
            method: "PATCH",
            headers: authHeaders(),
            body: JSON.stringify(body),
        }).catch(() => null);
        setSaving(false);
        if (!r?.ok) { setError("Could not save."); return; }
        setSaved(true);
        setTimeout(() => setSaved(false), 2200);
    }

    if (!domain) return <p style={{ color: "rgba(130,130,130,0.5)", fontSize: 13 }}>Select a domain.</p>;
    if (loading) return <SkeletonRows rows={2} />;
    if (!site)   return <p style={{ color: "rgba(130,130,130,0.5)", fontSize: 13 }}>No site key found for {domain}. Generate one in Settings → Analytics Script.</p>;

    const snippet = `<script src="https://analytics.consentsmanagement.com/api/a" data-site="${site.id}" async defer></script>`;

    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>

            {/* Site key */}
            <Field label="Site key">
                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                    <code style={{
                        flex: 1, padding: "8px 10px", borderRadius: 6,
                        background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.08)",
                        fontSize: 13, color: "rgba(192,159,83,0.9)", fontFamily: "monospace",
                    }}>
                        {site.id}
                    </code>
                    <button className="sa-btn" onClick={() => navigator.clipboard?.writeText(site.id)}>Copy</button>
                </div>
            </Field>

            {/* Embed snippet */}
            <Field label="Embed snippet" hint='Paste into the <head> of every page on this domain.'>
                <div style={{ position: "relative" }}>
                    <code style={{
                        display: "block", padding: "10px 12px", borderRadius: 6,
                        background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.08)",
                        fontSize: 11, color: "rgba(210,210,210,0.75)", fontFamily: "monospace",
                        wordBreak: "break-all", lineHeight: 1.6,
                    }}>
                        {snippet}
                    </code>
                    <button className="sa-btn" style={{ position: "absolute", top: 8, right: 8 }}
                        onClick={() => navigator.clipboard?.writeText(snippet)}>
                        Copy
                    </button>
                </div>
            </Field>

            {/* Industry benchmark */}
            <Field label="Industry" hint="Used to show industry benchmarks next to your statistics consent rate.">
                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                    <select value={industry} onChange={e => setIndustry(e.target.value)} style={{
                        flex: 1, padding: "8px 10px", borderRadius: 6,
                        background: "rgba(255,255,255,0.05)", border: "1px solid rgba(255,255,255,0.1)",
                        color: "rgba(210,210,210,0.9)", fontSize: 13,
                    }}>
                        {INDUSTRIES.map(i => <option key={i.value} value={i.value}>{i.label}</option>)}
                    </select>
                    <button className="sa-btn"
                        onClick={() => patch({ industry: industry || null }, setSavingInd, setSavedInd)}
                        disabled={savingInd || industry === (site.industry || "")}>
                        {savingInd ? "Saving…" : savedInd ? "Saved!" : "Save"}
                    </button>
                </div>
            </Field>

            {/* Dashboard mode */}
            <Field label="Dashboard mode"
                hint="Reorders the overview to highlight what matters most for your business. Enables the revenue card when ecommerce events are tracked.">
                <div className="sa-biztype-grid">
                    {BUSINESS_TYPES.map(bt => (
                        <button key={bt.value} type="button"
                            className={"sa-biztype-card" + (businessType === bt.value ? " sa-biztype-card--active" : "")}
                            onClick={() => setBusinessType(businessType === bt.value ? "" : bt.value)}>
                            <div className="sa-biztype-card__name">{bt.label}</div>
                            <div className="sa-biztype-card__tagline">{bt.tagline}</div>
                            <div className="sa-biztype-card__pills">
                                {bt.highlights.map(h => (
                                    <span key={h} className="sa-biztype-card__pill">{h}</span>
                                ))}
                            </div>
                        </button>
                    ))}
                </div>
                <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 10 }}>
                    <button className="sa-btn"
                        onClick={() => patch({ businessType: businessType || null }, setSavingBt, setSavedBt)}
                        disabled={savingBt || businessType === (site.businessType || site.business_type || "")}>
                        {savingBt ? "Saving…" : savedBt ? "Saved!" : "Save mode"}
                    </button>
                    {businessType && (
                        <button className="sa-btn" style={{ opacity: 0.65 }}
                            onClick={() => setBusinessType("")}>
                            Clear
                        </button>
                    )}
                </div>
                {error && <p style={{ color: "rgba(239,68,68,0.8)", fontSize: 12, marginTop: 6 }}>{error}</p>}
            </Field>

        </div>
    );
}

// ── Cross-site tracking section ───────────────────────────────────────────────

const FOREIGN_DOMAINS_URL = `${ScannerHost}/api/analytics-foreign-domains`;

function CrossSiteSection({ domain }) {
    const [domains, setDomains] = useState([]);
    const [loading, setLoading] = useState(true);
    const [saving,  setSaving]  = useState(null);

    const load = useCallback(() => {
        if (!domain) { setDomains([]); setLoading(false); return; }
        setLoading(true);
        fetch(`${FOREIGN_DOMAINS_URL}?domain=${encodeURIComponent(domain)}`, { headers: authHeaders() })
            .then(r => r.ok ? r.json() : { domains: [] })
            .then(d => setDomains(d.domains || []))
            .catch(() => setDomains([]))
            .finally(() => setLoading(false));
    }, [domain]);

    useEffect(() => { load(); }, [load]);

    const approve = async (foreignDomain, approved) => {
        setSaving(foreignDomain);
        await fetch(FOREIGN_DOMAINS_URL + `?domain=${encodeURIComponent(domain)}`, {
            method: "PATCH",
            headers: authHeaders(),
            body: JSON.stringify({ foreignDomain, approved }),
        }).catch(() => null);
        setSaving(null);
        load();
    };

    const remove = async (foreignDomain) => {
        setSaving(foreignDomain);
        await fetch(FOREIGN_DOMAINS_URL + `?domain=${encodeURIComponent(domain)}&foreignDomain=${encodeURIComponent(foreignDomain)}`, {
            method: "DELETE",
            headers: authHeaders(),
        }).catch(() => null);
        setSaving(null);
        load();
    };

    // Two-step so a stray click can't clear the whole list
    const [confirmAll, setConfirmAll] = useState(false);
    const dismissAll = async () => {
        setSaving("*");
        await fetch(FOREIGN_DOMAINS_URL + `?domain=${encodeURIComponent(domain)}&pending=all`, {
            method: "DELETE",
            headers: authHeaders(),
        }).catch(() => null);
        setSaving(null);
        setConfirmAll(false);
        load();
    };

    const pending  = domains.filter(d => !d.approved);
    const approved = domains.filter(d =>  d.approved);

    if (loading) return <SkeletonRows rows={3} />;

    return (
        <div>
            <p style={{ fontSize: 13, color: "rgba(180,180,180,0.65)", marginBottom: 16, lineHeight: 1.5 }}>
                {t("When the analytics script runs on a domain other than the one this site key was registered for, signals are captured but tracking is paused. Approve a domain to track it alongside the primary domain.")}
            </p>

            {pending.length === 0 && approved.length === 0 && (
                <p style={{ fontSize: 13, color: "rgba(180,180,180,0.4)", fontStyle: "italic" }}>
                    {t("No signals from other domains yet.")}
                </p>
            )}

            {pending.length > 0 && (
                <div style={{ marginBottom: 20 }}>
                    <div className="sa-foreign-head">
                        <div style={{ fontSize: 11, fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.04em", color: "rgba(251,191,36,0.7)" }}>
                            {t("Pending approval")} · {pending.length.toLocaleString(appLocale())}
                        </div>
                        {pending.length > 1 && (confirmAll ? (
                            <div className="sa-foreign-row__actions">
                                <span className="sa-foreign-head__ask">{t("Dismiss all {count} pending domains?", { count: pending.length.toLocaleString(appLocale()) })}</span>
                                <button className="sa-btn sa-btn--sm" disabled={saving === "*"} onClick={dismissAll}>
                                    {saving === "*" ? "…" : t("Yes, dismiss all")}
                                </button>
                                <button className="sa-btn sa-btn--sm sa-btn--ghost" disabled={saving === "*"} onClick={() => setConfirmAll(false)}>
                                    {t("Cancel")}
                                </button>
                            </div>
                        ) : (
                            <button className="sa-btn sa-btn--sm sa-btn--ghost" onClick={() => setConfirmAll(true)}>
                                {t("Dismiss all")}
                            </button>
                        ))}
                    </div>
                    {pending.map(d => (
                        <div key={d.domain} className="sa-foreign-row sa-foreign-row--pending">
                            <div className="sa-foreign-row__domain">{d.domain}</div>
                            <div className="sa-foreign-row__meta">
                                {t("{count} signals · last seen {date}", { count: d.hit_count.toLocaleString(appLocale()), date: new Date(d.last_seen).toLocaleDateString(appLocale(), { day: "numeric", month: "short" }) })}
                            </div>
                            <div className="sa-foreign-row__actions">
                                <button className="sa-btn sa-btn--sm sa-btn--approve"
                                    disabled={saving === d.domain}
                                    onClick={() => approve(d.domain, true)}>
                                    {saving === d.domain ? "…" : t("Approve")}
                                </button>
                                <button className="sa-btn sa-btn--sm sa-btn--ghost"
                                    disabled={saving === d.domain}
                                    onClick={() => remove(d.domain)}>
                                    {t("Dismiss")}
                                </button>
                            </div>
                        </div>
                    ))}
                </div>
            )}

            {approved.length > 0 && (
                <div>
                    <div style={{ fontSize: 11, fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.04em", color: "rgba(52,211,153,0.7)", marginBottom: 8 }}>
                        {t("Cross-site tracking active")}
                    </div>
                    {approved.map(d => (
                        <div key={d.domain} className="sa-foreign-row sa-foreign-row--approved">
                            <div className="sa-foreign-row__dot" />
                            <div className="sa-foreign-row__domain">{d.domain}</div>
                            <div className="sa-foreign-row__meta">
                                {t("{count} events tracked", { count: d.hit_count.toLocaleString(appLocale()) })}
                            </div>
                            <div className="sa-foreign-row__actions">
                                <button className="sa-btn sa-btn--sm sa-btn--ghost"
                                    disabled={saving === d.domain}
                                    onClick={() => approve(d.domain, false)}>
                                    {t("Revoke")}
                                </button>
                                <button className="sa-btn sa-btn--sm sa-btn--ghost"
                                    disabled={saving === d.domain}
                                    onClick={() => remove(d.domain)}>
                                    {t("Remove")}
                                </button>
                            </div>
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
}

// ── Own link tags ─────────────────────────────────────────────────────────────

const TAG_FIELD_LABEL = { utm_source: "utm_source", utm_medium: "utm_medium", utm_campaign: "utm_campaign" };

/**
 * UTM values the site puts on its own links (a header banner, a link to the
 * booking portal). Visits carrying one count as direct, never as a campaign —
 * see internalTagClause in api/_self-referral.js. Suggestions come from tags
 * that mostly arrive from the site's own pages.
 */
function OwnTagsSection({ domain }) {
    const [tags, setTags] = useState(null);
    const [suggestions, setSuggestions] = useState([]);
    const [field, setField] = useState("utm_campaign");
    const [value, setValue] = useState("");
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState(null);

    const load = useCallback(() => {
        if (!domain) return;
        const q = encodeURIComponent(domain);
        fetch(`${SITE_URL}?domain=${q}`, { headers: authHeaders() })
            .then((r) => (r.ok ? r.json() : null))
            .then((d) => setTags(Array.isArray(d?.internal_utm_tags) ? d.internal_utm_tags : []))
            .catch(() => setTags([]));
        fetch(`${SITE_URL}?domain=${q}&suggest=internalTags`, { headers: authHeaders() })
            .then((r) => (r.ok ? r.json() : { suggestions: [] }))
            .then((d) => setSuggestions(d.suggestions || []))
            .catch(() => setSuggestions([]));
    }, [domain]);
    useEffect(() => { load(); }, [load]);

    const save = async (next) => {
        setSaving(true);
        setError(null);
        const r = await fetch(`${SITE_URL}?domain=${encodeURIComponent(domain)}`, {
            method: "PATCH", headers: authHeaders(), body: JSON.stringify({ internalTags: next }),
        }).catch(() => null);
        setSaving(false);
        if (!r?.ok) { setError(t("The tags could not be saved.")); return; }
        const d = await r.json().catch(() => null);
        setTags(Array.isArray(d?.internal_utm_tags) ? d.internal_utm_tags : next);
        const saved = new Set(next.map((x) => `${x.field}:${x.value.toLowerCase()}`));
        setSuggestions((s) => s.filter((x) => !saved.has(`${x.field}:${String(x.value).toLowerCase()}`)));
    };
    const add = (list) => save([...(tags || []), ...list.map(({ field: f, value: v }) => ({ field: f, value: v }))]);
    const remove = (i) => save((tags || []).filter((_, j) => j !== i));

    if (tags == null) return <SkeletonRows rows={2} />;
    return (
        <div>
            <p style={{ fontSize: 13, color: "rgba(180,180,180,0.65)", marginBottom: 12, lineHeight: 1.5 }}>
                {t("UTM tags on your own links — a header banner, a link from your site to its booking portal — say which link was clicked, not where the visitor came from. Visits with one of these count as direct and never as a campaign. Tags on links from your own pages are recognised automatically; list them here when your site sends no referrer.")}
            </p>

            {tags.length > 0 ? (
                <div className="sa-own-tags">
                    {tags.map((x, i) => (
                        <span key={`${x.field}:${x.value}`} className="sa-own-tag">
                            <code>{TAG_FIELD_LABEL[x.field]}={x.value}</code>
                            <button type="button" aria-label={t("Remove")} disabled={saving} onClick={() => remove(i)}>×</button>
                        </span>
                    ))}
                </div>
            ) : (
                <p style={{ fontSize: 13, color: "rgba(180,180,180,0.4)", fontStyle: "italic" }}>{t("No tags listed yet.")}</p>
            )}

            {suggestions.length > 0 && (
                <div className="sa-own-tags__suggest">
                    <div className="sa-foreign-head">
                        <div style={{ fontSize: 11, fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.04em", color: "rgba(251,191,36,0.7)" }}>
                            {t("Suggested — mostly reached from your own pages (last 90 days)")}
                        </div>
                        <button className="sa-btn sa-btn--sm sa-btn--ghost" disabled={saving} onClick={() => add(suggestions)}>{t("Add all")}</button>
                    </div>
                    {suggestions.map((x) => (
                        <div key={`${x.field}:${x.value}`} className="sa-foreign-row sa-foreign-row--pending">
                            <div className="sa-foreign-row__domain"><code>{TAG_FIELD_LABEL[x.field]}={x.value}</code></div>
                            <div className="sa-foreign-row__meta">
                                {t("{visits} visits · {own} from your pages · {none} without a referrer", {
                                    visits: x.visits.toLocaleString(appLocale()), own: x.fromOwnPages.toLocaleString(appLocale()), none: x.withoutReferrer.toLocaleString(appLocale()),
                                })}
                            </div>
                            <div className="sa-foreign-row__actions">
                                <button className="sa-btn sa-btn--sm sa-btn--approve" disabled={saving} onClick={() => add([x])}>{t("Add")}</button>
                            </div>
                        </div>
                    ))}
                </div>
            )}

            <form className="sa-own-tags__add" onSubmit={(e) => { e.preventDefault(); if (value.trim()) { add([{ field, value: value.trim() }]); setValue(""); } }}>
                <select className="sa-select" value={field} onChange={(e) => setField(e.target.value)}>
                    {Object.keys(TAG_FIELD_LABEL).map((f) => <option key={f} value={f}>{f}</option>)}
                </select>
                <input className="sa-loc__input" value={value} maxLength={255} placeholder={t("e.g. Booking2026")} onChange={(e) => setValue(e.target.value)} />
                <button type="submit" className="sa-btn sa-btn--sm" disabled={saving || !value.trim()}>{t("Add tag")}</button>
            </form>
            {error && <p className="sa-notice sa-notice--error">{error}</p>}
        </div>
    );
}

// ── Display currency section ──────────────────────────────────────────────────

function DisplayCurrencySection() {
    const [currency, setCurrency] = useState(() => {
        try { return localStorage.getItem(CURRENCY_PREFS_KEY) || "EUR"; } catch { return "EUR"; }
    });

    function pick(c) {
        setCurrency(c);
        try { localStorage.setItem(CURRENCY_PREFS_KEY, c); } catch {}
    }

    return (
        <div>
            <p style={{ fontSize: 13, color: "rgba(180,180,180,0.65)", marginBottom: 14, lineHeight: 1.5 }}>
                All ad spend figures across Google Ads, Meta, and Microsoft Ads will be converted
                to this currency using ECB rates fetched daily. The preference is stored per-browser.
            </p>
            <div className="sa-currency-picker">
                {DISPLAY_CURRENCIES.map(c => (
                    <button
                        key={c}
                        className={"sa-currency-btn" + (currency === c ? " sa-currency-btn--active" : "")}
                        onClick={() => pick(c)}
                    >
                        {c}
                    </button>
                ))}
            </div>
            <p style={{ fontSize: 11, color: "rgba(130,130,130,0.45)", marginTop: 10 }}>
                Rates sourced from the European Central Bank. EUR is the base (no conversion).
            </p>
        </div>
    );
}

// ── How attribution works ─────────────────────────────────────────────────────

function AttributionGuide({ revenueMode }) {
    const steps = [
        {
            label: "1. Visitor clicks an ad",
            body: "Ad platforms append a click ID to the landing URL: gclid (Google Ads), msclkid (Microsoft Ads), or fbclid (Meta). The embed script reads it and stores it in a 90-day cookie (_ia_cid).",
        },
        {
            label: "2. Visitor converts",
            body: `When your site calls ${revenueMode ? "window.intaAnalytics.track('purchase', { value: 49.99, currency: 'EUR' })" : "window.intaAnalytics.track('lead')"}, the embed includes the stored click ID in the event — if the visitor has accepted statisticCookies.`,
        },
        {
            label: "3. Push to ad platforms",
            body: "A push record is queued in the Attribution dashboard. Click 'Push pending' there (or POST /api/ad-conversion-push on a schedule) to send the conversion upstream so each platform can credit the campaign and optimise bidding.",
        },
    ];

    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {steps.map(s => (
                <div key={s.label} style={{
                    padding: "12px 14px", borderRadius: 6,
                    background: "rgba(255,255,255,0.02)", border: "1px solid rgba(255,255,255,0.06)",
                }}>
                    <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 4 }}>{s.label}</div>
                    <div style={{ fontSize: 12, color: "rgba(180,180,180,0.65)", lineHeight: 1.6 }}>{s.body}</div>
                </div>
            ))}
            <div style={{
                marginTop: 4, padding: "10px 14px", borderRadius: 6,
                background: "rgba(192,159,83,0.06)", border: "1px solid rgba(192,159,83,0.18)",
                fontSize: 12, color: "rgba(192,159,83,0.75)", lineHeight: 1.5,
            }}>
                <strong style={{ color: "rgba(192,159,83,0.9)" }}>Google Ads note:</strong> You must select a Conversion action above for pushes to work. Click <em>Choose</em> next to your Google Ads connection — it will pull the list live from your account so you can pick by name.
            </div>
        </div>
    );
}

// ── Interest Rules ────────────────────────────────────────────────────────────

const INTEREST_COLORS = [
    "#8b5cf6", "#3b82f6", "#10b981", "#f59e0b",
    "#ef4444", "#06b6d4", "#ec4899", "#84cc16",
];

function InterestRulesSection({ domain }) {
    const [rules,   setRules]   = useState(null);
    const [loading, setLoading] = useState(false);
    const [error,   setError]   = useState(null);
    const [label,   setLabel]   = useState("");
    const [pattern, setPattern] = useState("");
    const [color,   setColor]   = useState(INTEREST_COLORS[0]);
    const [saving,  setSaving]  = useState(false);
    const [saveErr, setSaveErr] = useState(null);

    const load = useCallback(() => {
        if (!domain) return;
        setLoading(true);
        fetch(`${INTEREST_RULES_URL}?domain=${encodeURIComponent(domain)}`, { headers: authHeaders() })
            .then(r => r.json())
            .then(d => { setRules(d.rules || []); setError(null); })
            .catch(() => setError("Failed to load interest rules."))
            .finally(() => setLoading(false));
    }, [domain]);

    useEffect(() => { load(); }, [load]);

    async function handleAdd(e) {
        e.preventDefault();
        if (!label.trim() || !pattern.trim()) return;
        setSaving(true);
        setSaveErr(null);
        try {
            const res = await fetch(`${INTEREST_RULES_URL}?domain=${encodeURIComponent(domain)}`, {
                method: "POST",
                headers: { ...authHeaders(), "Content-Type": "application/json" },
                body: JSON.stringify({ label: label.trim(), pattern: pattern.trim(), color }),
            });
            const data = await res.json();
            if (!res.ok) { setSaveErr(data.error || "Failed to save."); return; }
            setLabel(""); setPattern(""); setColor(INTEREST_COLORS[0]);
            load();
        } catch { setSaveErr("Network error — please try again."); }
        finally { setSaving(false); }
    }

    async function handleDelete(id) {
        await fetch(`${INTEREST_RULES_URL}?domain=${encodeURIComponent(domain)}&id=${id}`, {
            method: "DELETE",
            headers: authHeaders(),
        });
        load();
    }

    if (!domain) return <p style={{ fontSize: 13, color: "rgba(180,180,180,0.55)" }}>Select a domain above to manage interest rules.</p>;

    return (
        <div>
            <p style={{ fontSize: 13, color: "rgba(180,180,180,0.65)", marginBottom: 16, lineHeight: 1.6 }}>
                Map URL path patterns to interest labels. Visitors whose page paths match a pattern are counted
                under that interest in the Audience report. Use <code style={{ background: "rgba(255,255,255,0.06)", padding: "1px 5px", borderRadius: 3 }}>*</code> as a wildcard,
                e.g. <code style={{ background: "rgba(255,255,255,0.06)", padding: "1px 5px", borderRadius: 3 }}>/blog/marketing*</code>.
            </p>

            {loading && <p style={{ fontSize: 13, color: "rgba(180,180,180,0.5)" }}>Loading&hellip;</p>}
            {error   && <p style={{ fontSize: 13, color: "rgba(248,113,113,0.8)" }}>{error}</p>}

            {rules?.length > 0 && (
                <table className="sa-table" style={{ marginBottom: 20 }}>
                    <thead>
                        <tr>
                            <th>Label</th>
                            <th>Pattern</th>
                            <th style={{ width: 40 }} />
                        </tr>
                    </thead>
                    <tbody>
                        {rules.map(r => (
                            <tr key={r.id}>
                                <td>
                                    <span style={{
                                        display: "inline-block", width: 9, height: 9, borderRadius: "50%",
                                        background: r.color || "#8b5cf6", marginRight: 8, verticalAlign: "middle",
                                    }} />
                                    {r.label}
                                </td>
                                <td style={{ fontFamily: "monospace", fontSize: 12, color: "rgba(180,180,180,0.7)" }}>{r.pattern}</td>
                                <td>
                                    <button
                                        onClick={() => handleDelete(r.id)}
                                        style={{
                                            background: "none", border: "none", cursor: "pointer",
                                            color: "rgba(248,113,113,0.6)", fontSize: 16, padding: "0 4px",
                                        }}
                                        title="Delete rule"
                                    >×</button>
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            )}

            <form onSubmit={handleAdd} className="sa-interest-form">
                <Field label="Interest label">
                    <input
                        className="ia-input"
                        value={label}
                        onChange={e => setLabel(e.target.value)}
                        placeholder="e.g. Marketing"
                        maxLength={80}
                        required
                    />
                </Field>
                <Field label="URL pattern">
                    <input
                        className="ia-input"
                        value={pattern}
                        onChange={e => setPattern(e.target.value)}
                        placeholder="e.g. /blog/marketing*"
                        maxLength={255}
                        required
                    />
                </Field>
                <Field label="Color">
                    <div style={{ display: "flex", gap: 6, alignItems: "center", paddingTop: 3 }}>
                        {INTEREST_COLORS.map(c => (
                            <button
                                key={c} type="button"
                                onClick={() => setColor(c)}
                                style={{
                                    width: 22, height: 22, borderRadius: "50%", background: c, border: "none",
                                    cursor: "pointer", flexShrink: 0,
                                    outline: color === c ? "2px solid rgba(255,255,255,0.75)" : "2px solid transparent",
                                    outlineOffset: 2, transition: "outline-color 0.1s",
                                }}
                            />
                        ))}
                    </div>
                </Field>
                <div>
                    <button type="submit" className="ia-btn ia-btn--primary" disabled={saving || !label.trim() || !pattern.trim()}>
                        {saving ? "Adding…" : "Add rule"}
                    </button>
                </div>
            </form>
            {saveErr && <p style={{ fontSize: 12, color: "rgba(248,113,113,0.8)", marginTop: 6 }}>{saveErr}</p>}
        </div>
    );
}

// ── Page ──────────────────────────────────────────────────────────────────────

export default function AnalyticsSettings() {
    document.title = "Analytics Settings | Intastellar Analytics";

    const { domain, getLastDays, setLastDays, fromDate, setFromDate, toDate, setToDate, fromIso, toIso }
        = useAnalyticsPageChrome();

    // Compare-to-previous-period header wiring (Phase 3, docs/design-audit-plan.md).
    const compare = useCompareRange();
    const revenueMode = useShowsRevenue(domain);

    return (
        <div style={{ flex: "1", minWidth: 0 }}>
            <StickyPageTitle
                className="sa-sticky-header"
                title="Analytics Settings"
                numberofDays={setLastDays}
                getLastDays={getLastDays}
                fromDate={fromDate}
                toDate={toDate}
                setFromDate={setFromDate}
                setToDate={setToDate}
                previousPeriod={compare.previousPeriod}
                previousPeriod2={compare.previousPeriod2}
                compareRange={compare.compareRange}
                setCompareRange={compare.setCompareRange}
                setCompareWindowStart={compare.setCompareWindowStart}
                setCompareWindowEnd={compare.setCompareWindowEnd}
            />
            <div className="dashboard-content">
                <div className="sa-page">
                    <RelatedPages links={[
                        { product: "cmp", label: "Domains & banner", to: `/${localStorage.getItem("platform") || "consents"}/domains`, hint: "The cookie banner the tracker reads consent from" },
                        { product: "settings", label: "Install code", to: "/settings/analytics-script", hint: "Site key and tracker snippet" },
                    ]} />

                    <Section title="Site Configuration">
                        <SiteConfigSection domain={domain} />
                    </Section>

                    <Section title={t("Goals")} id="goals">
                        <GoalsSection domain={domain} fromIso={fromIso} toIso={toIso} />
                    </Section>

                    <Section title="Cross-site tracking">
                        <CrossSiteSection domain={domain} />
                    </Section>

                    <Section title={t("Your own link tags")} id="own-tags">
                        <OwnTagsSection domain={domain} />
                    </Section>

                    <Section title="Display Currency">
                        <DisplayCurrencySection />
                    </Section>

                    <Section title="Conversion Actions">
                        <p style={{ fontSize: 13, color: "rgba(180,180,180,0.65)", marginBottom: 16, lineHeight: 1.5 }}>
                            Set the conversion action identifier for each connected ad platform. This is used when
                            pushing conversions server-side so each platform can attribute and optimise against the
                            right goal.
                        </p>
                        <ConversionActionsSection domain={domain} />
                    </Section>

                    <Section title="Users by Interests">
                        <InterestRulesSection domain={domain} />
                    </Section>

                    <Section title="How Attribution Works">
                        <AttributionGuide revenueMode={revenueMode} />
                    </Section>

                </div>
            </div>
        </div>
    );
}
