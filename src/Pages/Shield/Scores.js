const { useState, useEffect, useMemo } = React;
import StickyPageTitle from "../../Components/Header/Sticky/index.js";
import { Button, Card, EmptyState, ErrorState, KpiTile } from "../../Components/ui/index.js";
import { errorMessage } from "../../Functions/apiResult.js";
import { formatNumber } from "../../Functions/format.js";
import { SHIELD_NAME } from "../../Functions/productNames.js";
import { t } from "../../i18n/index.js";
import { callShield, canManageKeys, requireView, ScopeSelect, siteName, SitePicker, useShieldRange, useShieldScope, useShieldSites, SitesLoadError, useSitePick, SHIELD_SYMBOL } from "./_shared.js";

// Matches api/_shield.js (PASS_SCORE, MIN_/MAX_PASS_SCORE).
const DEFAULT_PASS = 0.5;
const MIN_PASS = 0.1;
const MAX_PASS = 0.9;
const BUCKETS = 20; // 0.05 wide
const fmt2 = (n) => formatNumber(n, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Scored submissions under `pass` (scores are stored in 0.01 steps, b = score × 100). */
function below(bins, pass) {
    const cut = Math.round(pass * 100);
    return bins.reduce((acc, x) => (x.b < cut ? { n: acc.n + x.n, notSpam: acc.notSpam + x.notSpam, spam: acc.spam + x.spam } : acc), { n: 0, notSpam: 0, spam: 0 });
}

/** Bars per 0.05, coloured by which side of the pass mark they fall on, with the mark drawn in. */
function Distribution({ bins, pass }) {
    const buckets = useMemo(() => {
        const out = Array.from({ length: BUCKETS }, (_, i) => ({ from: i / BUCKETS, n: 0 }));
        for (const x of bins) out[Math.min(BUCKETS - 1, Math.floor(x.b / (100 / BUCKETS)))].n += x.n;
        return out;
    }, [bins]);
    const max = Math.max(1, ...buckets.map((b) => b.n));
    const W = 600, H = 180, PAD = { top: 10, bottom: 24, left: 8, right: 8 };
    const plotW = W - PAD.left - PAD.right, plotH = H - PAD.top - PAD.bottom;
    const band = plotW / BUCKETS;
    const x = (v) => PAD.left + v * plotW;
    return (
        <figure className="tw-m-0">
            <div className="tw-flex tw-gap-4 tw-text-xs tw-text-text-secondary tw-mb-2" aria-hidden="true">
                <span className="tw-inline-flex tw-items-center tw-gap-1"><span className="shield-swatch" style={{ background: "rgb(var(--c-data-3))" }} />{t("Blocked at this mark")}</span>
                <span className="tw-inline-flex tw-items-center tw-gap-1"><span className="shield-swatch" style={{ background: "rgb(var(--c-data-2))" }} />{t("Passed at this mark")}</span>
            </div>
            <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={t("Score distribution with the pass mark at {mark}", { mark: fmt2(pass) })} style={{ display: "block", maxHeight: 240 }}>
                {buckets.map((b, i) => {
                    const h = (b.n / max) * plotH;
                    const blocked = b.from + 1 / BUCKETS <= pass + 1e-9;
                    return (
                        <g key={i}>
                            {b.n > 0 && <rect x={PAD.left + i * band + 2} y={PAD.top + plotH - h} width={band - 4} height={h} rx={3}
                                fill={blocked ? "rgb(var(--c-data-3))" : "rgb(var(--c-data-2))"}><title>{`${fmt2(b.from)}–${fmt2(b.from + 1 / BUCKETS)}: ${b.n}`}</title></rect>}
                        </g>
                    );
                })}
                <line x1={PAD.left} x2={W - PAD.right} y1={PAD.top + plotH} y2={PAD.top + plotH} stroke="rgb(var(--c-white) / 0.18)" />
                <line x1={x(pass)} x2={x(pass)} y1={PAD.top - 4} y2={PAD.top + plotH} stroke="var(--color-text-primary)" strokeWidth="2" strokeDasharray="4 3" />
                {[0, 0.25, 0.5, 0.75, 1].map((v) => (
                    <text key={v} x={x(v)} y={H - 6} fontSize="11" textAnchor={v === 0 ? "start" : v === 1 ? "end" : "middle"} fill="var(--color-text-muted)">{fmt2(v)}</text>
                ))}
            </svg>
            <table className="tw-sr-only">
                <caption>{t("Submissions per score range")}</caption>
                <thead><tr><th scope="col">{t("Score")}</th><th scope="col">{t("Submissions")}</th></tr></thead>
                <tbody>{buckets.map((b) => <tr key={b.from}><th scope="row">{`${fmt2(b.from)}–${fmt2(b.from + 1 / BUCKETS)}`}</th><td>{b.n}</td></tr>)}</tbody>
            </table>
        </figure>
    );
}

/**
 * How scores spread on one site, and its pass mark: for the whole site or
 * one form (data-action), with a preview of what a different mark would
 * have done to the same submissions.
 */
export default function ShieldScores() {
    document.title = `${t("Scores")} | ${SHIELD_NAME}`;
    const { fromIso, toIso, titleProps } = useShieldRange();
    const { sites, loading: sitesLoading, reload, error: sitesError } = useShieldSites();
    const [scope] = useShieldScope();
    const [siteId, setSiteId, site] = useSitePick(sites);
    const [action, setAction] = useState(""); // "" = the whole site
    const [data, setData] = useState(null);
    const [error, setError] = useState(null);
    const [attempt, setAttempt] = useState(0);
    const [draft, setDraft] = useState(null);
    const [saving, setSaving] = useState(false);
    const [saveState, setSaveState] = useState(null);
    const canEdit = canManageKeys(scope);

    useEffect(() => { setAction(""); }, [siteId]);
    useEffect(() => {
        if (!siteId) return undefined;
        let cancelled = false;
        setData(null);
        setError(null);
        callShield({ query: { view: "scores", site: siteId, from: fromIso, to: toIso, ...(action ? { action } : {}) } })
            .then((d) => requireView(d, "bins"))
            .then((d) => { if (!cancelled) setData(d); })
            .catch((err) => { if (!cancelled) setError(errorMessage(err)); });
        return () => { cancelled = true; };
    }, [siteId, action, fromIso, toIso, attempt, scope]);

    // What's saved for the current target: the form's own mark, else the site's.
    const sitePass = site?.passScore ?? DEFAULT_PASS;
    const ownForAction = action ? site?.actionScores?.[action] ?? null : null;
    const saved = action ? ownForAction ?? sitePass : sitePass;
    useEffect(() => { setDraft(null); setSaveState(null); }, [siteId, action, saved]);
    const pass = draft ?? saved;

    const bins = data?.bins || [];
    const scored = bins.reduce((n, x) => n + x.n, 0);
    const now = below(bins, saved);
    const next = below(bins, pass);
    const diff = next.n - now.n;

    async function save(value) {
        if (!site) return;
        setSaving(true);
        setSaveState(null);
        try {
            const body = action
                ? { action: "settings", id: site.id, passScore: site.passScore, actionScores: { ...site.actionScores, [action]: value } }
                : { action: "settings", id: site.id, passScore: value, actionScores: site.actionScores };
            await callShield({ body });
            await reload();
            setSaveState("saved");
        } catch (err) {
            setSaveState(errorMessage(err));
        } finally {
            setSaving(false);
        }
    }

    const actionOptions = [...new Set([...(data?.actions || []).map((a) => a.action), ...Object.keys(site?.actionScores || {})])].sort();
    const toolbar = (
        <span className="shield-toolbar">
            <ScopeSelect />
            <SitePicker sites={sites} value={siteId} onChange={setSiteId} />
            <select className="settings-subpage__select" aria-label={t("Form")} value={action} onChange={(e) => setAction(e.target.value)}>
                <option value="">{t("All forms")}</option>
                {actionOptions.map((a) => <option key={a} value={a}>{a}</option>)}
            </select>
        </span>
    );

    if (sitesError || (!sitesLoading && !sites.length)) {
        return (
            <div style={{ flex: 1, minWidth: 0 }}>
                <StickyPageTitle title={t("Scores")} titleLogo={SHIELD_SYMBOL} {...titleProps} toolbar={toolbar} />
                <div className="dashboard-content tw-pb-8">
                    {sitesError
                        ? <SitesLoadError error={sitesError} onRetry={reload} />
                        : <EmptyState icon="bar-chart" title={t("No sites yet")} message={t("Add one under Sites & keys.")} />}
                </div>
            </div>
        );
    }

    return (
        <div style={{ flex: 1, minWidth: 0 }}>
            <StickyPageTitle title={t("Scores")} titleLogo={SHIELD_SYMBOL} {...titleProps} toolbar={toolbar} />
            <div className="dashboard-content tw-pb-8">
                <p className="settings-subpage__intro">
                    {t("Every submission gets a score from 0 (certainly a bot) to 1. Below the pass mark it's blocked. Move the mark to see what it would have done to this period's submissions, then save it for the site or for one form.")}
                </p>
                {error ? <ErrorState title={t("Couldn't load the scores")} message={error} onRetry={() => setAttempt((n) => n + 1)} /> : <>
                    <div className="tw-grid tw-gap-3 tw-grid-cols-2 lg:tw-grid-cols-4 tw-mb-4">
                        <KpiTile loading={!data} label={t("Scored submissions")} value={formatNumber(scored)} hint={t("Decided by the score")} />
                        <KpiTile loading={!data} label={t("Always blocked")} value={formatNumber(data?.hard)} hint={t("Hard signals, whatever the mark")} />
                        <KpiTile loading={!data} label={t("Decided by your lists")} value={formatNumber(data?.ruled)} hint={t("Allow & block")} />
                        <KpiTile loading={!data} label={t("Token problems")} value={formatNumber(data?.failed)} hint={t("No, bad, expired or reused token")} />
                    </div>
                    <div className="tw-grid tw-gap-4 xl:tw-grid-cols-[2fr_1fr]">
                        <Card title={action ? t("Scores for {form}", { form: action }) : t("Scores for {site}", { site: siteName(site) })}>
                            {!data ? <div style={{ height: 200 }} />
                                : !scored ? <EmptyState compact icon="bar-chart" title={t("No scored submissions in this period")} message={t("The chart fills as your server checks submissions.")} />
                                : <Distribution bins={bins} pass={pass} />}
                        </Card>
                        <Card title={t("Pass mark")} description={action
                            ? (ownForAction != null ? t("This form has its own mark.") : t("This form uses the site's mark ({mark}).", { mark: fmt2(sitePass) }))
                            : t("For every form on this site without its own mark.")}>
                            <div className="tw-grid tw-gap-3">
                                <label className="tw-grid tw-gap-1 tw-text-sm">
                                    <span className="tw-flex tw-justify-between">
                                        <span>{t("Block below")}</span>
                                        <strong className="tw-text-text-primary tw-tabular-nums">{fmt2(pass)}</strong>
                                    </span>
                                    <input type="range" min={MIN_PASS} max={MAX_PASS} step={0.05} value={pass}
                                        onChange={(e) => setDraft(Number(e.target.value))} disabled={!canEdit} aria-valuetext={fmt2(pass)} />
                                </label>
                                <p className="tw-m-0 tw-text-sm" role="status" aria-live="polite">
                                    {draft == null || Math.abs(draft - saved) < 1e-9
                                        ? t("At {mark}, {n} of {total} scored submissions were blocked.", { mark: fmt2(saved), n: formatNumber(now.n), total: formatNumber(scored) })
                                        : diff >= 0
                                            ? t("At {mark}, {n} more would have been blocked ({total} in all).", { mark: fmt2(pass), n: formatNumber(diff), total: formatNumber(next.n) })
                                            : t("At {mark}, {n} fewer would have been blocked ({total} in all).", { mark: fmt2(pass), n: formatNumber(-diff), total: formatNumber(next.n) })}
                                </p>
                                {draft != null && next.notSpam > now.notSpam && (
                                    <p className="tw-m-0 tw-text-xs tw-text-warning">
                                        {t("{n} of them you marked as not spam.", { n: formatNumber(next.notSpam - now.notSpam) })}
                                    </p>
                                )}
                                {draft != null && next.spam < now.spam && (
                                    <p className="tw-m-0 tw-text-xs tw-text-warning">
                                        {t("{n} you marked as spam would get through.", { n: formatNumber(now.spam - next.spam) })}
                                    </p>
                                )}
                                {canEdit ? (
                                    <div className="tw-flex tw-flex-wrap tw-gap-2">
                                        <Button size="sm" variant="primary" loading={saving} disabled={draft == null || Math.abs(draft - saved) < 1e-9}
                                            onClick={() => save(pass)}>{action ? t("Save for this form") : t("Save for the site")}</Button>
                                        {action && ownForAction != null && (
                                            <Button size="sm" variant="ghost" disabled={saving} onClick={() => save(null)}>{t("Use the site's mark")}</Button>
                                        )}
                                        {!action && site?.passScore != null && (
                                            <Button size="sm" variant="ghost" disabled={saving} onClick={() => save(null)}>{t("Back to the default (0.50)")}</Button>
                                        )}
                                    </div>
                                ) : <p className="tw-m-0 tw-text-xs">{t("Organisation settings are changed by admins.")}</p>}
                                {saveState === "saved" && <p role="status" className="tw-m-0 tw-text-xs tw-text-success">{t("Saved. It applies to the next check.")}</p>}
                                {saveState && saveState !== "saved" && <p role="alert" className="tw-m-0 tw-text-xs tw-text-danger-text">{saveState}</p>}
                                <p className="tw-m-0 tw-text-xs tw-text-text-muted">
                                    {t("Submissions within 0.15 of the mark come back as \"review\", so a site set up for it can deliver them marked for checking.")}
                                </p>
                            </div>
                        </Card>
                    </div>
                    {Object.keys(site?.actionScores || {}).length > 0 && (
                        <Card title={t("Forms with their own mark")} className="tw-mt-4">
                            <ul className="tw-m-0 tw-p-0 tw-list-none tw-grid tw-gap-2 sm:tw-grid-cols-2 lg:tw-grid-cols-3">
                                {Object.entries(site.actionScores).map(([name, mark]) => (
                                    <li key={name}>
                                        <button type="button" className="shield-linklike" onClick={() => setAction(name)}>
                                            <code>{name}</code> · {fmt2(mark)}
                                        </button>
                                    </li>
                                ))}
                            </ul>
                        </Card>
                    )}
                </>}
            </div>
        </div>
    );
}
