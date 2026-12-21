const { useState, useEffect, useMemo, useCallback } = React;
import { ScannerHost } from "../../API/host.js";
import StickyPageTitle from "../../Components/Header/Sticky/index.js";
import {
    useAnalyticsPageChrome, authHeaders, KpiCard, MiniBar, formatPercent, useCompareRange,
    usePrevRange, pctChange,
} from "./_shared.js";
import { IconFormFill, IconBarChart, IconTarget, IconScrollDepth, IconGlobe, IconFunnel } from "./Icons.js";
import TrendLineChart from "./TrendLineChart.js";
import "./Analytics.css";
import { appLocale } from "../../Functions/format.js";
import AnalyticsSiteGate from "./components/AnalyticsSiteGate.js";
import ErrorState from "./components/ErrorState.js";
import { TopFindings, periodLabel } from "./OverviewInsights.js";
import { t } from "../../i18n/index.js";
import { isSearchForm, isNotALeadByDefault, formLabel } from "./formKinds.js";

function useFormsReport(domain, fromIso, toIso) {
    const [data,    setData]    = useState(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState(null);
    const [retry, setRetry] = useState(0);

    useEffect(() => {
        if (!domain) { setData(null); return; }
        let ignore = false;
        setLoading(true);
        setError(null);
        const qs = new URLSearchParams({ domain, from: fromIso, to: toIso }).toString();
        fetch(`${ScannerHost}/api/analytics-forms?${qs}`, { headers: authHeaders() })
            // 404 = no Analytics site for this domain (AnalyticsSiteGate says so);
            // any other failure is a real error, not "no data".
            .then(r => (r.status === 404 ? null : r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
            .then(d => { if (!ignore) setData(d); })
            .catch(() => { if (!ignore) { setData(null); setError("Could not load forms."); } })
            .finally(() => { if (!ignore) setLoading(false); });
        return () => { ignore = true; };
    }, [domain, fromIso, toIso, retry]);

    return { data, loading, error, reload: () => setRetry((n) => n + 1) };
}

// Was a literal no-op — see docs/analytics-audit-plan.md item 7. Mirrors
// api/analytics-forms.js's humanizeFormLabel() for the tables on this page
// that don't carry a server-computed `label` (only the main per-form
// breakdown does, via `f.label` — see its render below, where that richer,
// provider-aware label is preferred over calling this directly).
export { isSearchForm };

const cleanFormId = (id) => formLabel(id);

// Reads extra_data.formClass and returns the first meaningful class token as
// ".className" if the formId itself looks like a bare fallback (path or "form").
function formClassBadge(formId, formClass) {
    if (!formClass) return null;
    const firstClass = formClass.trim().split(/\s+/)[0];
    if (!firstClass) return null;
    // Only show the class badge when the formId isn't already a clear HTML id/name
    const looksLikeFallback = !formId || formId === "form" || formId === "unknown" || formId.startsWith("/");
    if (!looksLikeFallback) return null;
    return "." + firstClass;
}

// Maps an "HTTP N" message string to a short human-readable description.
// Returns null when the message isn't an HTTP status pattern.
function httpCodeDesc(message) {
    if (!message) return null;
    const m = message.match(/^HTTP\s+(\d+)$/);
    if (!m) return null;
    const code = parseInt(m[1], 10);
    if (code === 0)   return "No response — network failure, CORS block, or offline";
    if (code === 400) return "Bad request";
    if (code === 401) return "Unauthorized";
    if (code === 403) return "Forbidden";
    if (code === 404) return "Not found";
    if (code === 405) return "Method not allowed";
    if (code === 408) return "Request timeout";
    if (code === 410) return "Gone — endpoint removed or redirect missing";
    if (code === 413) return "Payload too large";
    if (code === 422) return "Unprocessable entity";
    if (code === 429) return "Rate limit — too many requests";
    if (code === 500) return "Internal server error";
    if (code === 502) return "Bad gateway";
    if (code === 503) return "Service unavailable";
    if (code === 504) return "Gateway timeout";
    if (code >= 400 && code < 500) return "Client error";
    if (code >= 500) return "Server error";
    return null;
}

const FORM_GOALS_URL = `${ScannerHost}/api/analytics-form-goals`;

/** What each form's submits count as (api/analytics-form-goals.js). */
export function useFormGoals(domain) {
    const [state, setState] = useState({ goals: new Map(), leadTypes: [], forms: [] });
    const load = useCallback(() => {
        if (!domain) return;
        fetch(`${FORM_GOALS_URL}?${new URLSearchParams({ domain })}`, { headers: authHeaders() })
            .then((r) => (r.ok ? r.json() : { goals: [], leadTypes: [], forms: [] }))
            .then((d) => setState({ goals: new Map((d.goals || []).map((g) => [g.formId, g])), leadTypes: d.leadTypes || [], forms: d.forms || [] }))
            .catch(() => {});
    }, [domain]);
    useEffect(load, [load]);
    return { ...state, reload: load };
}

// Every form submit is a lead by default, except sign-in, password, upload and
// search forms (isNotALeadByDefault). Here a form gets a lead type ("Demo",
// "Trial") so reports tell them apart, or is marked "not a lead" (a newsletter)
// so it stops counting as a conversion anywhere.
export function FormGoalPicker({ domain, formId, formAction, goal, leadTypes, onSaved }) {
    const notByDefault = isNotALeadByDefault({ formId, formAction });
    const [adding, setAdding] = useState(false);
    const [draft, setDraft] = useState("");
    const [saving, setSaving] = useState(false);
    const value = !goal ? (notByDefault ? "none" : "lead") : !goal.counts ? "none" : goal.leadType ? `type:${goal.leadType}` : "lead";

    const save = (next) => {
        setSaving(true);
        const qs = new URLSearchParams({ domain });
        const req = next === null
            ? fetch(`${FORM_GOALS_URL}?${new URLSearchParams({ domain, formId })}`, { method: "DELETE", headers: authHeaders() })
            : fetch(`${FORM_GOALS_URL}?${qs}`, { method: "PUT", headers: authHeaders(), body: JSON.stringify({ formId, ...next }) });
        req.finally(() => { setSaving(false); setAdding(false); setDraft(""); onSaved(); });
    };
    const onChange = (v) => {
        if (v === "new") { setAdding(true); return; }
        // Back to the default when that's what was picked; otherwise store it
        if (v === "lead") save(notByDefault ? { counts: true } : null);
        else if (v === "none") save(notByDefault ? null : { counts: false });
        else save({ counts: true, leadType: v.slice(5) });
    };

    if (adding) {
        return (
            <form className="sa-form-goal" onSubmit={(e) => { e.preventDefault(); if (draft.trim()) save({ counts: true, leadType: draft.trim() }); }}>
                <input className="sa-form-goal__input" value={draft} maxLength={60} autoFocus placeholder={t("e.g. Demo")}
                    aria-label={t("Lead type name")} onChange={(e) => setDraft(e.target.value)} />
                <button type="submit" className="sa-btn sa-btn--sm" disabled={saving || !draft.trim()}>{t("Save")}</button>
                <button type="button" className="sa-btn sa-btn--sm sa-btn--ghost" onClick={() => setAdding(false)}>{t("Cancel")}</button>
            </form>
        );
    }
    const types = [...new Set([...leadTypes, ...(goal?.leadType ? [goal.leadType] : [])])].sort();
    return (
        <select className="sa-select sa-form-goal__select" value={value} disabled={saving}
            aria-label={t("What submissions of this form count as")} onChange={(e) => onChange(e.target.value)}>
            <option value="lead">{t("Lead")}</option>
            {types.map((lt) => <option key={lt} value={`type:${lt}`}>{t("Lead: {type}", { type: lt })}</option>)}
            <option value="new">{t("New lead type…")}</option>
            <option value="none">{t("Not a lead")}</option>
        </select>
    );
}

function FormsTable({ forms, abandonMap, domain, formGoals }) {
    const maxSubs = useMemo(() => Math.max(...(forms || []).map(f => f.submissions), 1), [forms]);

    if (!forms || !forms.length) {
        return <p className="sa-notice">No form submissions in this period.</p>;
    }
    return (
        <div className="sa-table-scroll">
        <table className="sa-table">
            <thead>
                <tr>
                    <th>Form</th>
                    <th className="sa-table__num">Submissions</th>
                    <th className="sa-table__num">Completion</th>
                    <th className="sa-table__num">Abandoned</th>
                    <th className="sa-table__num">Pages</th>
                    <th>Top page</th>
                    <th title={t("What a submission of this form counts as in conversions")}>{t("Counts as")}</th>
                </tr>
            </thead>
            <tbody>
                {forms.map(f => {
                    const rate = f.completionRate;
                    const rateColor = rate == null ? undefined
                        : rate < 30 ? "rgba(239,68,68,0.9)"
                        : rate < 60 ? "rgba(234,179,8,0.9)"
                        : "rgba(34,197,94,0.9)";
                    const ab = abandonMap?.[f.formId];
                    const abRate = ab?.abandonmentRate;
                    const abColor = abRate == null ? undefined
                        : abRate > 70 ? "rgba(239,68,68,0.9)"
                        : abRate > 40 ? "rgba(234,179,8,0.9)"
                        : "rgba(34,197,94,0.9)";
                    return (
                        <tr key={f.formId}>
                            <td>
                                <span className="sa-form-id" title={f.formId}>{f.label || cleanFormId(f.formId)}</span>
                                {f.formAction && f.formAction !== cleanFormId(f.formId) && (
                                    <span className="sa-form-action" title={f.formAction}>
                                        {f.formAction.length > 40 ? f.formAction.slice(0, 40) + "…" : f.formAction}
                                    </span>
                                )}
                                <MiniBar value={f.submissions} max={maxSubs} color="rgba(99,102,241,0.5)" />
                            </td>
                            <td className="sa-table__num">
                                {f.submissions.toLocaleString(appLocale())}
                                {f.anonymousSubmissions > 0 && (
                                    <span className="sa-form-action" title={t("Submissions from visitors without statistics consent can't be tied to a visit or a start. Many submissions here with few starts often means bots.")}>
                                        {t("{count} without consent", { count: f.anonymousSubmissions.toLocaleString(appLocale()) })}
                                    </span>
                                )}
                            </td>
                            <td className="sa-table__num" style={rateColor ? { color: rateColor, fontWeight: 600 } : {}}
                                title={rate != null ? t("{submitted} of {started} consented visits that started the form submitted it", { submitted: (f.sessionSubmissions ?? 0).toLocaleString(appLocale()), started: (f.sessionStarters ?? 0).toLocaleString(appLocale()) }) : undefined}>
                                {rate != null ? formatPercent(rate, 1) : "—"}
                            </td>
                            <td className="sa-table__num" style={abColor ? { color: abColor, fontWeight: 600 } : {}}>
                                {abRate != null ? formatPercent(abRate, 1) : "—"}
                            </td>
                            <td className="sa-table__num">{f.pageCount}</td>
                            <td className="sa-table__page" title={f.topPage || ""}>
                                {f.topPage
                                    ? (f.topPage.length > 50 ? "…" + f.topPage.slice(-47) : f.topPage)
                                    : "—"}
                            </td>
                            <td>
                                <FormGoalPicker domain={domain} formId={f.formId} formAction={f.formAction} goal={formGoals.goals.get(f.formId)}
                                    leadTypes={formGoals.leadTypes} onSaved={formGoals.reload} />
                            </td>
                        </tr>
                    );
                })}
            </tbody>
        </table>
        </div>
    );
}

function DeviceTable({ devices }) {
    if (!devices || !devices.length) return <p className="sa-notice">No device data available.</p>;
    const DEVICE_LABEL = { desktop: "Desktop", mobile: "Mobile", tablet: "Tablet", unknown: "Unknown" };
    return (
        <table className="sa-table">
            <thead>
                <tr>
                    <th>Device</th>
                    <th className="sa-table__num">Started</th>
                    <th className="sa-table__num">Submitted</th>
                    <th className="sa-table__num">Completion</th>
                    <th className="sa-table__num">Error rate</th>
                </tr>
            </thead>
            <tbody>
                {devices.map(d => {
                    const rate = d.completionRate;
                    const rateColor = rate == null ? undefined
                        : rate < 30 ? "rgba(239,68,68,0.9)"
                        : rate < 60 ? "rgba(234,179,8,0.9)"
                        : "rgba(34,197,94,0.9)";
                    const errRate = d.errorRate;
                    const errColor = errRate == null ? undefined
                        : errRate > 30 ? "rgba(239,68,68,0.9)"
                        : errRate > 10 ? "rgba(234,179,8,0.9)"
                        : "rgba(34,197,94,0.9)";
                    return (
                        <tr key={d.device}>
                            <td>{DEVICE_LABEL[d.device] || d.device}</td>
                            <td className="sa-table__num">{d.started > 0 ? d.started.toLocaleString(appLocale()) : "—"}</td>
                            <td className="sa-table__num">{d.submitted.toLocaleString(appLocale())}</td>
                            <td className="sa-table__num" style={rateColor ? { color: rateColor, fontWeight: 600 } : {}}>
                                {rate != null ? formatPercent(rate, 1) : "—"}
                            </td>
                            <td className="sa-table__num" style={errColor ? { color: errColor, fontWeight: 600 } : {}}>
                                {errRate != null ? formatPercent(errRate, 1) : "—"}
                            </td>
                        </tr>
                    );
                })}
            </tbody>
        </table>
    );
}

function fmtDuration(seconds) {
    if (seconds == null) return "—";
    const s = Math.round(seconds);
    if (s < 60) return `${s}s`;
    const m = Math.floor(s / 60), rem = s % 60;
    return rem > 0 ? `${m}m ${rem}s` : `${m}m`;
}

// Per-form visual funnel — docs/design-audit-plan.md Phase 5 item 2. Replaces
// the old plain Multi-step progress table (started → each data-analytics-step
// → submitted, reached/completed/drop-off columns) with the same bar-funnel
// visualization ConversionFunnel.js already established for the "where we
// lose them" panel on Overview — reusing its .sa-funnel-step* CSS verbatim.
// Unlike the old table, this covers every form with starter tracking, not
// just the ones with explicit step data: "Started" and "Submitted" come from
// the form's own totals, and any data-analytics-step rows (when present) are
// inserted between them as extra stages.
function buildFunnelStages(form, stepProgress) {
    const started = form.starters || 0;
    if (started <= 0) return null;
    const steps = (stepProgress || [])
        .filter(r => r.formId === form.formId)
        .map(r => ({ label: `Step ${r.step}`, sessions: r.reached }));
    return [
        { label: "Started", sessions: started },
        ...steps,
        { label: "Submitted", sessions: form.submissions || 0 },
    ];
}

// Field-error blocking-rate color — same thresholds FieldErrorTable used
// before it was folded in here.
function blockingColor(rate) {
    if (rate == null) return undefined;
    if (rate > 70) return "rgba(239,68,68,0.9)";
    if (rate > 40) return "rgba(234,179,8,0.9)";
    return "rgba(34,197,94,0.9)";
}

// One form's full story in one place — docs/design-audit-plan.md Phase 5
// item 3. Used to be four separate tables (session abandonment, field
// errors, error recovery, time to complete) you had to cross-reference by
// form name; now it's stats + field errors attached directly below that
// form's own funnel (item 2) instead of a second lookup.
function FormDeepDiveCard({ form, stages, abandonEntry, timeEntry, recoveryEntry, fieldErrorsForForm }) {
    const first = stages[0].sessions || 0;

    // The single biggest stage-to-stage loss gets visually called out —
    // "highlighted directly in the chart" rather than left for the reader to
    // spot by comparing bar widths themselves. Clamped at 0 — "started" and
    // "submitted" come from independently-counted events (form_started vs.
    // form_submit), so a form can genuinely show more submissions than
    // starters; treating that as "0% drop-off" rather than a negative one
    // is the honest reading, not a cover-up of the mismatch (the raw counts
    // next to each bar are never clamped, so it's still visible).
    const drops = stages.map((s, i) => {
        if (i === 0) return null;
        const prev = stages[i - 1];
        return prev.sessions > 0 ? Math.max(0, Math.round((1 - s.sessions / prev.sessions) * 1000) / 10) : null;
    });
    let worstIdx = -1, worstDrop = -1;
    drops.forEach((d, i) => { if (d != null && d > worstDrop) { worstDrop = d; worstIdx = i; } });

    const fieldInfo = abandonEntry?.totalFields != null
        ? `${abandonEntry.avgFieldsTouched != null ? abandonEntry.avgFieldsTouched : "?"} / ${abandonEntry.totalFields}`
        : abandonEntry?.avgFieldsTouched != null ? `${abandonEntry.avgFieldsTouched}` : null;

    const stats = [
        timeEntry?.medianSeconds != null && { label: "Median time", value: fmtDuration(timeEntry.medianSeconds) },
        recoveryEntry?.errorSessions > 0 && { label: "Error recovery", value: formatPercent(recoveryEntry.recoveryRate, 1) },
        fieldInfo && { label: "Avg fields touched", value: fieldInfo },
    ].filter(Boolean);

    return (
        <div className="sa-form-funnel">
            <h4 className="sa-form-funnel__title">
                <span className="sa-form-id" title={form.formId}>{form.label || cleanFormId(form.formId)}</span>
            </h4>
            {stages.map((stage, i) => {
                // Bar width/pct clamped to 100% for the same reason — can't
                // draw a bar wider than its track, and a form with more
                // submissions than tracked starters hasn't "grown" past full.
                const pct = first > 0 ? Math.min(100, Math.round((stage.sessions / first) * 100)) : 0;
                const dropOffPct = drops[i];
                return (
                    <div key={i} className="sa-funnel-step">
                        {i > 0 && dropOffPct != null && (
                            <div className={"sa-funnel-step__dropoff" + (i === worstIdx && worstDrop > 0 ? " sa-funnel-step__dropoff--worst" : "")}>
                                &darr; {dropOffPct}% drop-off{i === worstIdx && worstDrop > 0 ? " — biggest loss" : ""}
                            </div>
                        )}
                        <div className="sa-funnel-step__row">
                            <span className="sa-funnel-step__label">{stage.label}</span>
                            <div className="sa-funnel-step__track">
                                <div className="sa-funnel-step__fill" style={{ width: pct + "%" }} />
                            </div>
                            <span className="sa-funnel-step__value">
                                {stage.sessions.toLocaleString(appLocale())}
                                <span className="sa-funnel-step__pct">({pct}%)</span>
                            </span>
                        </div>
                    </div>
                );
            })}
            {abandonEntry?.topDropoutField && (
                <p className="sa-form-funnel__field-note">
                    Most drop-off happens at the <code className="sa-field-name">{abandonEntry.topDropoutField}</code> field.
                </p>
            )}

            {stats.length > 0 && (
                <div className="sa-form-funnel__stats">
                    {stats.map(s => (
                        <div key={s.label} className="sa-form-funnel__stat">
                            <span className="sa-form-funnel__stat-value">{s.value}</span>
                            <span className="sa-form-funnel__stat-label">{s.label}</span>
                        </div>
                    ))}
                </div>
            )}

            {fieldErrorsForForm.length > 0 && (
                <div className="sa-form-funnel__errors">
                    <p className="sa-form-funnel__errors-title">Fields causing errors</p>
                    {fieldErrorsForForm.map((r, i) => (
                        <div key={i} className="sa-form-funnel__error-row">
                            <code className="sa-field-name">{r.field}</code>
                            <span className="sa-muted">{r.errorSessions.toLocaleString(appLocale())} error sessions</span>
                            <span style={{ color: blockingColor(r.blockingRate), fontWeight: 600 }}>
                                {r.blockingRate != null ? `${formatPercent(r.blockingRate, 1)} blocking` : "—"}
                            </span>
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
}

function FormDeepDivePanel({ forms, abandonMap, stepProgress, timeToComplete, errorRecovery, fieldErrors }) {
    const timeByForm     = useMemo(() => new Map((timeToComplete || []).map(r => [r.formId, r])), [timeToComplete]);
    const recoveryByForm = useMemo(() => new Map((errorRecovery || []).map(r => [r.formId, r])), [errorRecovery]);
    const withFunnels = (forms || []).filter(f => (f.starters || 0) > 0);
    if (!withFunnels.length) {
        return (
            <p className="sa-notice">
                No "form started" tracking yet — funnels need <code className="sa-field-name">form_started</code> events
                to show a start → submit path.
            </p>
        );
    }
    return (
        <div className="sa-form-funnel-list">
            {withFunnels.map(f => {
                const stages = buildFunnelStages(f, stepProgress);
                if (!stages) return null;
                return (
                    <FormDeepDiveCard
                        key={f.formId}
                        form={f}
                        stages={stages}
                        abandonEntry={abandonMap?.[f.formId] || null}
                        timeEntry={timeByForm.get(f.formId) || null}
                        recoveryEntry={recoveryByForm.get(f.formId) || null}
                        fieldErrorsForForm={(fieldErrors || []).filter(r => r.formId === f.formId)}
                    />
                );
            })}
        </div>
    );
}

const COUNTRY_NAMES = new Intl.DisplayNames(["en"], { type: "region" });
function countryLabel(code) {
    if (!code || code === "??") return "Unknown";
    try { return COUNTRY_NAMES.of(code) || code; } catch { return code; }
}

function GeoBreakdownTable({ geoBreakdown }) {
    if (!geoBreakdown || !geoBreakdown.length) {
        return <p className="sa-notice">No geographic data available — requires country_code from geolocation.</p>;
    }
    const maxStarters = Math.max(...geoBreakdown.map(r => r.starters), 1);
    return (
        <div className="sa-table-scroll">
        <table className="sa-table">
            <thead>
                <tr>
                    <th>Country</th>
                    <th className="sa-table__num">Started</th>
                    <th className="sa-table__num">Submitted</th>
                    <th className="sa-table__num">Errors</th>
                    <th className="sa-table__num">Completion</th>
                </tr>
            </thead>
            <tbody>
                {geoBreakdown.map(r => {
                    const rate = r.completionRate;
                    const rateColor = rate == null ? undefined
                        : rate < 30 ? "rgba(239,68,68,0.9)"
                        : rate < 60 ? "rgba(234,179,8,0.9)"
                        : "rgba(34,197,94,0.9)";
                    return (
                        <tr key={r.country}>
                            <td>
                                <span style={{ fontWeight: 500 }}>{countryLabel(r.country)}</span>
                                <span className="sa-form-action">{r.country}</span>
                                <MiniBar value={r.starters} max={maxStarters} color="rgba(99,102,241,0.4)" />
                            </td>
                            <td className="sa-table__num">{r.starters > 0 ? r.starters.toLocaleString(appLocale()) : "—"}</td>
                            <td className="sa-table__num">{r.submissions.toLocaleString(appLocale())}</td>
                            <td className="sa-table__num sa-muted">{r.errors > 0 ? r.errors.toLocaleString(appLocale()) : "—"}</td>
                            <td className="sa-table__num" style={rateColor ? { color: rateColor, fontWeight: 600 } : {}}>
                                {rate != null ? formatPercent(rate, 1) : "—"}
                            </td>
                        </tr>
                    );
                })}
            </tbody>
        </table>
        </div>
    );
}

// What the browser refused, in Intastellar Analytics' words: its own message is
// in each visitor's language ("Vælg et punkt på listen", "Wähle ein Element…").
function validationReason(e) {
    const choice = e.fieldType === "select-one" || e.fieldType === "select-multiple" || e.fieldType === "radio";
    switch (e.reason) {
        case "valueMissing":
            if (choice) return t("Submitted without choosing an option");
            if (e.fieldType === "checkbox") return t("Submitted without ticking a required box");
            return t("Required field left empty");
        case "typeMismatch":    return e.fieldType === "email" ? t("Not a valid email address") : t("Not in the expected format");
        case "patternMismatch": return t("Not in the expected format");
        case "tooShort":        return t("Too short");
        case "tooLong":         return t("Too long");
        case "rangeUnderflow":  return t("Below the minimum allowed");
        case "rangeOverflow":   return t("Above the maximum allowed");
        case "stepMismatch":
        case "badInput":        return t("Not a value the field accepts");
        case "customError":     return t("Rejected by the site's own check");
        default:                return null;
    }
}

function FormErrorsTable({ errors }) {
    if (!errors || !errors.length) {
        return <p className="sa-notice">No form errors recorded yet. Deploy the updated embed script to start capturing validation, network, and server errors.</p>;
    }
    const maxOcc = Math.max(...errors.map(e => e.occurrences), 1);
    return (
        <div className="sa-table-scroll">
        <table className="sa-table">
            <thead>
                <tr>
                    <th>Form</th>
                    <th>Type</th>
                    <th>Field</th>
                    <th>Message</th>
                    <th className="sa-table__num">Count</th>
                </tr>
            </thead>
            <tbody>
                {errors.map((e, i) => {
                    const classBadge = formClassBadge(e.formId, e.formClass);
                    const codeDesc = httpCodeDesc(e.message);
                    return (
                        <tr key={i}>
                            <td>
                                <span className="sa-form-id" title={e.formId}>{cleanFormId(e.formId)}</span>
                                {classBadge && (
                                    <span className="sa-form-action" title={e.formClass}>{classBadge}</span>
                                )}
                            </td>
                            <td><span className={`sa-error-type sa-error-type--${e.errorType}`}>{e.errorType}</span></td>
                            <td>{e.field ? <code className="sa-field-name">{e.field}</code> : <span className="sa-muted">—</span>}</td>
                            <td>
                                {(() => {
                                    const reason = e.errorType === "validation" ? validationReason(e) : null;
                                    const browserSaid = e.message
                                        ? (e.messages > 1
                                            ? t("The browser's message, e.g. \"{message}\" ({count} languages)", { message: e.message, count: e.messages })
                                            : t("The browser's message: \"{message}\"", { message: e.message }))
                                        : "";
                                    const text = reason || e.message;
                                    return <span title={reason ? browserSaid : (e.message || "")}>{
                                        text ? (text.length > 60 ? text.slice(0, 59) + "…" : text) : "—"
                                    }</span>;
                                })()}
                                {codeDesc && (
                                    <span className="sa-http-desc">{codeDesc}</span>
                                )}
                                <MiniBar value={e.occurrences} max={maxOcc} color="rgba(239,68,68,0.35)" />
                            </td>
                            <td className="sa-table__num">{e.occurrences.toLocaleString(appLocale())}</td>
                        </tr>
                    );
                })}
            </tbody>
        </table>
        </div>
    );
}

function TopPagesTable({ pages }) {
    const maxSubs = useMemo(() => Math.max(...(pages || []).map(p => p.submissions), 1), [pages]);
    if (!pages || !pages.length) return null;
    return (
        <table className="sa-table">
            <thead>
                <tr>
                    <th>Page</th>
                    <th className="sa-table__num">Submissions</th>
                </tr>
            </thead>
            <tbody>
                {pages.map(p => (
                    <tr key={p.page}>
                        <td>
                            <span title={p.page}>{p.page.length > 60 ? "…" + p.page.slice(-57) : p.page}</span>
                            <MiniBar value={p.submissions} max={maxSubs} color="rgba(192,159,83,0.5)" />
                        </td>
                        <td className="sa-table__num">{p.submissions.toLocaleString(appLocale())}</td>
                    </tr>
                ))}
            </tbody>
        </table>
    );
}

function completionColor(rate) {
    if (rate == null) return undefined;
    if (rate >= 70) return "rgba(34,197,94,0.9)";
    if (rate >= 40) return "rgba(234,179,8,0.9)";
    return "rgba(239,68,68,0.9)";
}

function AcqChannelsTable({ channels }) {
    if (!channels || !channels.length) {
        return <p className="sa-notice">No acquisition data yet. Add <code>?utm_source=&utm_campaign=</code> to campaign links to see channel performance here.</p>;
    }
    const maxStarters = Math.max(...channels.map(r => r.starters), 1);
    return (
        <div className="sa-table-scroll">
        <table className="sa-table">
            <thead>
                <tr>
                    <th>Source</th>
                    <th>Medium</th>
                    <th>Campaign</th>
                    <th className="sa-table__num">Started</th>
                    <th className="sa-table__num">Submitted</th>
                    <th className="sa-table__num">Errors</th>
                    <th className="sa-table__num">Completion</th>
                </tr>
            </thead>
            <tbody>
                {channels.map((r, i) => {
                    const isDirect = r.source === "(direct)";
                    const rate = r.completionRate;
                    return (
                        <tr key={i}>
                            <td style={isDirect ? { color: "rgba(130,130,130,0.6)", fontStyle: "italic" } : {}}>
                                {r.source}
                                <MiniBar value={r.starters} max={maxStarters} color="rgba(99,179,237,0.45)" />
                            </td>
                            <td className="sa-muted">{r.medium}</td>
                            <td className="sa-muted" title={r.campaign}>{r.campaign === "(none)" ? <span className="sa-muted">—</span> : r.campaign.length > 40 ? r.campaign.slice(0, 39) + "…" : r.campaign}</td>
                            <td className="sa-table__num">{r.starters.toLocaleString(appLocale())}</td>
                            <td className="sa-table__num">{r.submissions.toLocaleString(appLocale())}</td>
                            <td className="sa-table__num">{r.errors > 0 ? <span style={{ color: "rgba(239,68,68,0.8)" }}>{r.errors.toLocaleString(appLocale())}</span> : <span className="sa-muted">—</span>}</td>
                            <td className="sa-table__num" style={completionColor(rate) ? { color: completionColor(rate), fontWeight: 600 } : {}}>
                                {rate != null ? formatPercent(rate, 1) : "—"}
                            </td>
                        </tr>
                    );
                })}
            </tbody>
        </table>
        </div>
    );
}

function AcqReferrersTable({ referrers }) {
    if (!referrers || !referrers.length) {
        return <p className="sa-notice">No referrer data yet — requires session-linked events (full consent).</p>;
    }
    const maxStarters = Math.max(...referrers.map(r => r.starters), 1);
    return (
        <div className="sa-table-scroll">
        <table className="sa-table">
            <thead>
                <tr>
                    <th>Referrer</th>
                    <th className="sa-table__num">Started</th>
                    <th className="sa-table__num">Submitted</th>
                    <th className="sa-table__num">Completion</th>
                </tr>
            </thead>
            <tbody>
                {referrers.map((r, i) => {
                    const isDirect = r.referrer === "(direct)";
                    const rate = r.completionRate;
                    return (
                        <tr key={i}>
                            <td
                                className="sa-table__path"
                                title={r.referrer}
                                style={isDirect ? { color: "rgba(130,130,130,0.6)", fontStyle: "italic" } : {}}
                            >
                                {r.referrer}
                                <MiniBar value={r.starters} max={maxStarters} color="rgba(192,159,83,0.45)" />
                            </td>
                            <td className="sa-table__num">{r.starters.toLocaleString(appLocale())}</td>
                            <td className="sa-table__num">{r.submissions.toLocaleString(appLocale())}</td>
                            <td className="sa-table__num" style={completionColor(rate) ? { color: completionColor(rate), fontWeight: 600 } : {}}>
                                {rate != null ? formatPercent(rate, 1) : "—"}
                            </td>
                        </tr>
                    );
                })}
            </tbody>
        </table>
        </div>
    );
}

function AcqPagesTable({ pages }) {
    if (!pages || !pages.length) return null;
    const maxStarters = Math.max(...pages.map(p => p.starters), 1);
    return (
        <div className="sa-table-scroll">
        <table className="sa-table">
            <thead>
                <tr>
                    <th>Page</th>
                    <th className="sa-table__num">Started</th>
                    <th className="sa-table__num">Submitted</th>
                    <th className="sa-table__num">Errors</th>
                    <th className="sa-table__num">Completion</th>
                </tr>
            </thead>
            <tbody>
                {pages.map((p, i) => {
                    const rate = p.completionRate;
                    return (
                        <tr key={i}>
                            <td className="sa-table__path" title={p.pathname}>
                                {p.pathname.length > 60 ? "…" + p.pathname.slice(-57) : p.pathname}
                                <MiniBar value={p.starters} max={maxStarters} color="rgba(192,159,83,0.45)" />
                            </td>
                            <td className="sa-table__num">{p.starters.toLocaleString(appLocale())}</td>
                            <td className="sa-table__num">{p.submissions.toLocaleString(appLocale())}</td>
                            <td className="sa-table__num">{p.errors > 0 ? <span style={{ color: "rgba(239,68,68,0.8)" }}>{p.errors.toLocaleString(appLocale())}</span> : <span className="sa-muted">—</span>}</td>
                            <td className="sa-table__num" style={completionColor(rate) ? { color: completionColor(rate), fontWeight: 600 } : {}}>
                                {rate != null ? formatPercent(rate, 1) : "—"}
                            </td>
                        </tr>
                    );
                })}
            </tbody>
        </table>
        </div>
    );
}

// Pure, testable — same TopFindings block as the Overview: the form most
// worth fixing right now leads, with where people drop off as evidence and
// the totals listed under it, rather than leaving the reader to
// cross-reference the tables below to find it.
function buildFormsHeadline({ data, trendSubmissions }) {
    const subs = data.totals.submissions ?? 0;
    const forms = data.forms || [];
    const numForms = forms.length;
    if (subs === 0 && numForms === 0) return null;

    const n = (v) => v.toLocaleString(appLocale());
    const totals = [];
    totals.push(numForms === 1
        ? t("{count} submissions on 1 form", { count: n(subs) })
        : t("{count} submissions across {forms} forms", { count: n(subs), forms: n(numForms) }));
    if (trendSubmissions != null && Number.isFinite(trendSubmissions)) {
        const change = formatPercent(Math.abs(trendSubmissions));
        totals.push(trendSubmissions >= 0
            ? t("Submissions up {change} on the previous period", { change })
            : t("Submissions down {change} on the previous period", { change }));
    }
    if (data.totals.completionRate != null) {
        totals.push(t("{rate} of people who start a form complete it", { rate: formatPercent(data.totals.completionRate, 1) }));
    }

    // Only call out a form by name once there's enough volume for the rate
    // to mean anything — a 1-starter form at 0% isn't a real finding — and
    // only below 60% completion, where the completion card stops being green.
    // A search box is a form people type into without "submitting" in the
    // conversion sense (many search as you type, never firing a submit), so its
    // low completion isn't a finding.
    const MIN_STARTERS = 5;
    const candidates = forms.filter(f => f.completionRate != null && f.starters >= MIN_STARTERS && !isSearchForm(f));
    const worst = candidates.length
        ? candidates.reduce((a, b) => (b.completionRate < a.completionRate ? b : a))
        : null;

    if (worst && worst.completionRate < 60) {
        const abandon = (data.abandonment || []).find(a => a.formId === worst.formId);
        const vars = { form: worst.label || cleanFormId(worst.formId), rate: formatPercent(worst.completionRate, 1) };
        return {
            lead: {
                text: candidates.length > 1
                    ? t("{form} loses the most people: only {rate} complete it", vars)
                    : t("{form}: only {rate} of people who start it complete it", vars),
                tone: worst.completionRate < 40 ? "bad" : "info",
            },
            sub: abandon?.topDropoutField
                ? t("Most people give up at the \"{field}\" field.", { field: abandon.topDropoutField })
                : null,
            bullets: totals.map(text => ({ text, tone: "info" })),
        };
    }

    const [first, ...rest] = totals;
    return {
        lead: { text: first },
        sub: candidates.length ? t("No form is showing a concerning completion rate right now.") : null,
        bullets: rest.map(text => ({ text, tone: "info" })),
    };
}

export default function AnalyticsForms() {
    // Without its own title the tab kept the CMP's "Intastellar Consents | CMP"
    document.title = `${t("Forms")} | Intastellar Analytics`;
    const {
        domain,
        getLastDays, setLastDays,
        fromDate, setFromDate,
        toDate, setToDate,
        fromIso, toIso,
    } = useAnalyticsPageChrome();

    const { data, loading, error: loadError, reload } = useFormsReport(domain, fromIso, toIso);
    const formGoals = useFormGoals(domain);

    const trendData = (data?.daily || []).map(d => ({
        label: d.day,
        num: d.submissions,
    }));

    const abandonMap = useMemo(() => {
        const m = {};
        for (const r of (data?.abandonment || [])) m[r.formId] = r;
        return m;
    }, [data?.abandonment]);

    const completionRateVariant = (() => {
        const r = data?.totals?.completionRate;
        if (r == null) return undefined;
        if (r < 30) return "warn";
        if (r >= 60) return "live";
        return undefined;
    })();

    // Compare-to-previous-period header wiring (Phase 3, docs/design-audit-plan.md).
    const compare = useCompareRange();

    // KPI trend chips + headline sentence — same usePrevRange()/pctChange()
    // pattern index.js already uses, just not previously wired up here.
    const prevRange = usePrevRange(fromDate, toDate, compare);
    const { data: prevData } = useFormsReport(domain, prevRange.fromIso, prevRange.toIso);
    const trendSubmissions = useMemo(() => pctChange(data?.totals?.submissions,    prevData?.totals?.submissions),    [data, prevData]);
    const trendStarters    = useMemo(() => pctChange(data?.totals?.starters,       prevData?.totals?.starters),       [data, prevData]);
    const trendCompletion  = useMemo(() => pctChange(data?.totals?.completionRate, prevData?.totals?.completionRate), [data, prevData]);

    return (
        <div style={{ flex: "1", minWidth: 0 }}>
            <StickyPageTitle
                className="sa-sticky-header"
                title="Forms"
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
                    {domain && <AnalyticsSiteGate domain={domain} />}
                    {loadError && <ErrorState message={loadError} onRetry={reload} />}
                    {!domain && (
                        <p className="sa-notice">Select a domain to view form analytics.</p>
                    )}
                    {domain && loading && <p className="sa-notice">Loading&hellip;</p>}

                    {domain && !loading && data && (
                        <>
                            {/* ── What stands out this period ─────────────────────── */}
                            {(() => {
                                const h = buildFormsHeadline({ data, trendSubmissions });
                                return h && <TopFindings period={periodLabel(fromIso, toIso)} {...h} />;
                            })()}

                            <div className="sa-kpi-strip sa-kpi-strip--4">
                                <KpiCard
                                    icon={<IconFormFill />}
                                    label="Form submissions"
                                    value={(data.totals.submissions ?? 0).toLocaleString(appLocale())}
                                    trend={trendSubmissions}
                                    sub={
                                        data.totals.sessionSubmissions < data.totals.submissions
                                            ? `${data.totals.sessionSubmissions.toLocaleString(appLocale())} session-linked`
                                            : "all events, any consent"
                                    }
                                />
                                <KpiCard
                                    icon={<IconTarget />}
                                    label="Forms started"
                                    value={data.totals.starters > 0
                                        ? data.totals.starters.toLocaleString(appLocale())
                                        : "—"}
                                    trend={data.totals.starters > 0 ? trendStarters : undefined}
                                    sub={
                                        data.totals.starters > 0
                                            ? (data.totals.sessionStarters < data.totals.starters
                                                ? `${data.totals.sessionStarters.toLocaleString(appLocale())} session-linked`
                                                : "all events, any consent")
                                            : undefined
                                    }
                                />
                                <KpiCard
                                    icon={<IconBarChart />}
                                    label="Completion rate"
                                    value={data.totals.completionRate != null
                                        ? formatPercent(data.totals.completionRate, 1)
                                        : "—"}
                                    trend={data.totals.completionRate != null ? trendCompletion : undefined}
                                    sub={data.totals.completionRate != null
                                        ? "all events, any consent level"
                                        : "No form_started events yet"}
                                    variant={completionRateVariant}
                                />
                                <KpiCard
                                    icon={<IconScrollDepth />}
                                    label="Unique forms"
                                    value={(data.forms?.length ?? 0).toLocaleString(appLocale())}
                                />
                            </div>

                            {trendData.length > 0 && (
                                <div className="sa-panel">
                                    <h3 className="sa-panel__title">
                                        <IconBarChart className="sa-icon" /> Submissions over time
                                    </h3>
                                    <TrendLineChart
                                        data={trendData}
                                        fromDate={fromDate}
                                        toDate={toDate}
                                        title="Form submissions"
                                    />
                                </div>
                            )}

                            <div className="sa-forms-grid sa-forms-grid--main">
                                <div className="sa-panel">
                                    <h3 className="sa-panel__title">
                                        <IconFormFill className="sa-icon" /> Forms
                                    </h3>
                                    <FormsTable forms={data.forms} abandonMap={abandonMap} domain={domain} formGoals={formGoals} />
                                </div>

                                <div className="sa-panel">
                                    <h3 className="sa-panel__title">
                                        <IconScrollDepth className="sa-icon" /> Top pages
                                    </h3>
                                    <TopPagesTable pages={data.topPages} />
                                </div>
                            </div>

                            <div className="sa-forms-grid sa-forms-grid--bottom">
                                <div className="sa-panel">
                                    <h3 className="sa-panel__title">
                                        <IconTarget className="sa-icon" /> Device breakdown
                                    </h3>
                                    <DeviceTable devices={data.deviceBreakdown} />
                                </div>

                                <div className="sa-panel">
                                    <h3 className="sa-panel__title">
                                        <IconScrollDepth className="sa-icon" /> Geographic breakdown
                                    </h3>
                                    <p className="sa-panel__desc">Completion rates and errors by country. Low completion in specific regions can signal localisation, payment, or connectivity issues.</p>
                                    <GeoBreakdownTable geoBreakdown={data.geoBreakdown} />
                                </div>
                            </div>

                            <div className="sa-panel">
                                <h3 className="sa-panel__title">
                                    <IconFormFill className="sa-icon" /> Form errors
                                </h3>
                                <p className="sa-panel__desc">Validation failures, network errors, and server errors captured during form submissions.</p>
                                <FormErrorsTable errors={data.formErrors} />
                            </div>

                            {data.forms?.length > 0 && (
                                <div className="sa-panel">
                                    <h3 className="sa-panel__title">
                                        <IconFunnel className="sa-icon" /> Per-form breakdown
                                    </h3>
                                    <p className="sa-panel__desc">
                                        Started &rarr; submitted for every form (with any <code className="sa-field-name">data-analytics-step</code> stages
                                        in between, and the biggest stage-to-stage loss called out directly), plus time to complete, error recovery, and
                                        which fields cause the most blocking errors — all in one place per form instead of four separate tables.
                                        Session-linked stats (dropout field, avg fields touched, recovery rate) require full consent and are a subset of
                                        the top-line starters count.
                                        {data.totals.sessionStarters < data.totals.starters && data.totals.starters > 0 && (
                                            <>{" "}{data.totals.sessionStarters.toLocaleString(appLocale())} of {data.totals.starters.toLocaleString(appLocale())} starters have session tracking.</>
                                        )}
                                    </p>
                                    <FormDeepDivePanel
                                        forms={data.forms}
                                        abandonMap={abandonMap}
                                        stepProgress={data.stepProgress}
                                        timeToComplete={data.timeToComplete}
                                        errorRecovery={data.errorRecovery}
                                        fieldErrors={data.fieldErrors}
                                    />
                                </div>
                            )}

                            {/* ── Acquisition ── */}
                            <div className="sa-section-divider">
                                <span>Acquisition</span>
                            </div>

                            <div className="sa-forms-grid sa-forms-grid--acq">
                                <div className="sa-panel">
                                    <h3 className="sa-panel__title">
                                        <IconBarChart className="sa-icon" /> Channels
                                    </h3>
                                    <p className="sa-panel__desc">UTM-tagged traffic broken down by source, medium and campaign. Direct visits have no UTM parameters. Completion rate = session-deduplicated submitted ÷ started.</p>
                                    <AcqChannelsTable channels={data.acqChannels} />
                                </div>

                                <div className="sa-panel">
                                    <h3 className="sa-panel__title">
                                        <IconGlobe className="sa-icon" /> Referrers
                                    </h3>
                                    <p className="sa-panel__desc">Where form users came from, matched via session to the first referrer of their visit. Session-linked only.</p>
                                    <AcqReferrersTable referrers={data.acqReferrers} />
                                </div>
                            </div>

                            {data.acqPages?.length > 0 && (
                                <div className="sa-panel">
                                    <h3 className="sa-panel__title">
                                        <IconScrollDepth className="sa-icon" /> Form engagement by page
                                    </h3>
                                    <p className="sa-panel__desc">Pages where form interactions occurred. Low completion on a high-traffic page is the highest-impact bottleneck to fix.</p>
                                    <AcqPagesTable pages={data.acqPages} />
                                </div>
                            )}
                        </>
                    )}
                </div>
            </div>
        </div>
    );
}
