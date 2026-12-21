const { useState, useEffect, useMemo } = React;
const Link = window.ReactRouterDOM.Link;
import { t } from "../../i18n/index.js";
import { ScannerHost } from "../../API/host.js";
import { authHeaders, formatCurrency } from "./_shared.js";
import { appLocale } from "../../Functions/format.js";
import { StackBar, fmtInt, fmtShare } from "./GoogleCompare.js";
import "./AdPlatforms.css";
import { PlatformLabel, platformName, platformTone, Hint, HINTS } from "./AdPlatformMark.js";

/*
 * Ad platforms: what they claim vs. what you tracked
 * (api/analytics-ad-compare.js). The platforms' own conversions next to the
 * conversions your analytics tracked from their clicks, counted the same
 * way (by click date, within the chosen window), and where the difference
 * comes from: visitors who declined ad cookies and view-through.
 * Colour rule as on the Google pages: the platform's numbers indigo, yours green.
 */

export const AD_VIEWS = [
    { key: "overview",  label: t("Overview") },
    { key: "campaigns", label: t("Campaigns") },
    { key: "sent",      label: t("Conversions sent back") },
    { key: "spend",     label: t("Spend") },
];
const EMPTY = { color: "var(--color-text-muted)", fontSize: "13px" };

const fmtRatio = (r) => (r == null || !Number.isFinite(r) ? "—" : `${r.toLocaleString(appLocale(), { maximumFractionDigits: 1, minimumFractionDigits: 1 })}×`);
const fmtNum = (v) => (v == null ? "—" : Number(v).toLocaleString(appLocale(), { maximumFractionDigits: 1 }));
const money = (v, cur) => (v == null ? "—" : formatCurrency(v, cur));

export function useAdCompare(domain, fromIso, toIso, window, currency, tick = 0, platforms = "") {
    const [state, setState] = useState({ loading: false, data: null, error: null });
    useEffect(() => {
        if (!domain) { setState({ loading: false, data: null, error: null }); return undefined; }
        let cancelled = false;
        setState((s) => ({ ...s, loading: true, error: null }));
        const q = { domain, from: fromIso, to: toIso, window, displayCurrency: currency };
        if (platforms) q.platforms = platforms;
        const qs = new URLSearchParams(q).toString();
        fetch(`${ScannerHost}/api/analytics-ad-compare?${qs}`, { headers: authHeaders() })
            .then((r) => r.json().then((body) => ({ ok: r.ok, body })))
            .then(({ ok, body }) => {
                if (cancelled) return;
                if (!ok) setState({ loading: false, data: null, error: body?.error || t("Couldn't load the ad platform comparison.") });
                else setState({ loading: false, data: body, error: null });
            })
            .catch(() => { if (!cancelled) setState({ loading: false, data: null, error: t("Couldn't load the ad platform comparison.") }); });
        return () => { cancelled = true; };
    }, [domain, fromIso, toIso, window, currency, tick, platforms]);
    return state;
}

const VERDICT = {
    holds:  { cls: "--ok",   label: () => t("Holds up") },
    over:   { cls: "--over", label: (r) => t("Overstated {ratio}", { ratio: fmtRatio(r) }) },
    strong: { cls: "--bad",  label: (r) => t("Overstated {ratio}", { ratio: fmtRatio(r) }) },
    few:    { cls: "--few",  label: () => t("Too few to tell") },
};
function Verdict({ v, ratio }) {
    const def = VERDICT[v] || VERDICT.few;
    return <span className={"ap-chip " + def.cls}>{def.label(ratio)}</span>;
}

/* ── Overview ──────────────────────────────────────────────────────── */

function ClaimHero({ d }) {
    const { totals } = d;
    const visit = totals.byWindow?.visit ?? 0;
    const later = totals.ours - visit;
    const windowText = {
        visit: t("Counted within the same visit as the ad click."),
        "7d": later > 0
            ? t("Counted the platforms' way: within 7 days of an ad click. Same visit only, you'd see {visit}; the other {later} came back later.", { visit: fmtInt(visit), later: fmtInt(later) })
            : t("Counted the platforms' way: within 7 days of an ad click."),
        "28d": later > 0
            ? t("Counted within 28 days of an ad click. Same visit only, you'd see {visit}; the other {later} came back later.", { visit: fmtInt(visit), later: fmtInt(later) })
            : t("Counted within 28 days of an ad click."),
    }[d.window];
    const parts = [
        { key: "matched", tone: "ours", label: t("Matches your tracking"), value: totals.matched, sub: t("sent back by your analytics") },
        totals.splitKnown || totals.declinedMeasured > 0
            ? { key: "declined", tone: "declined", label: t("Declined ad cookies"), value: totals.declined, approx: totals.declined > totals.declinedMeasured,
                sub: totals.declinedMeasured > 0
                    ? (totals.declined > totals.declinedMeasured
                        ? t("{n} counted on the page they arrived on, the rest estimated", { n: fmtInt(totals.declinedMeasured) })
                        : t("counted on the page they arrived on, without identifying anyone"))
                    : t("modelled by the platform: your banner can shrink this") }
            : null,
        { key: "untracked", tone: "other", label: totals.splitKnown ? t("Not in your analytics") : t("Declined cookies, or not in your analytics"), value: totals.untracked, approx: true,
            sub: totals.splitKnown ? t("bought on another site, or a conversion action you don't track") : t("split once ad-cookie choices on ad visits are measured") },
        { key: "vt", tone: "google", label: t("View-through & other devices"), value: totals.viewThrough, approx: true, sub: t("saw an ad without clicking, or bought elsewhere") },
    ].filter(Boolean);
    return (
        <section className="sa-panel" aria-labelledby="ap-claim-h">
            <div className="gc-hero">
                <div>
                    <h2 id="ap-claim-h" className="gc-hero__kicker">{t("Platforms claim")}</h2>
                    <div className="ap-hero__line">
                        <span className="gc-hero__big">{fmtInt(totals.claimed)}</span>
                        <span className="ap-hero__ours">{t("conversions")} · <span className="gc-ours-num">{t("{n} yours", { n: fmtInt(totals.ours) })}</span><Hint text={HINTS.yours()} /></span>
                    </div>
                    <p className="gc-hero__text">{windowText}</p>
                </div>
                {totals.claimed > 0
                    ? <StackBar parts={parts} label={t("Of {claimed} claimed conversions: {matched} match your tracking, about {untracked} aren't in your analytics, about {vt} view-through", { claimed: fmtInt(totals.claimed), matched: fmtInt(totals.matched), untracked: fmtInt(totals.untracked + (totals.declined || 0)), vt: fmtInt(totals.viewThrough) })} />
                    : <p className="gc-note">{t("The platforms report no conversions for this period. Check that conversion tracking is set up in each ad account.")}</p>}
            </div>
            {d.openDays > 0 && (
                <p className="gc-note" style={{ marginTop: "var(--space-3)" }}>
                    {t("Clicks from the last {n} days can still convert inside the window: both numbers will grow.", { n: fmtInt(d.openDays) })}
                </p>
            )}
        </section>
    );
}

function Tiles({ d }) {
    const { totals, platforms, currency } = d;
    const ranked = platforms.filter((p) => p.supported && p.ratio != null).sort((a, b) => b.ratio - a.ratio);
    const consents = platforms.filter((p) => p.adConsent && p.adConsent.landings >= 20).sort((a, b) => a.adConsent.share - b.adConsent.share);
    return (
        <div className="gc-tiles">
            <div className="gc-tile">
                <div className="gc-tile__label">{t("Spend")}</div>
                <div className="gc-tile__google"><span className="gc-tile__value">{money(totals.spend, currency)}</span></div>
                <div className="gc-tile__note">{(() => { const n = platforms.filter((p) => p.supported).length; return n === 1 ? t("1 platform") : t("{n} platforms", { n: fmtInt(n) }); })()} · {d.campaigns.length === 1 ? t("1 campaign") : t("{n} campaigns", { n: fmtInt(d.campaigns.length) })}</div>
            </div>
            <div className="gc-tile">
                <div className="gc-tile__label">{t("Cost per conversion")}<Hint text={HINTS.cost()} /></div>
                <div className="gc-tile__google"><span className="gc-tile__value">{money(totals.cpaPlatform, currency)}</span><span className="gc-tile__note">{t("platforms")}</span></div>
                <div className="gc-tile__ours">{t("{amount} yours", { amount: money(totals.cpaOurs, currency) })} <span className="gc-tile__muted">{t("· what a tracked conversion cost")}</span></div>
            </div>
            <div className="gc-tile">
                <div className="gc-tile__label">{t("Platforms overstate by")}</div>
                <div className="gc-tile__google"><span className="gc-tile__value">{fmtRatio(totals.ratio)}</span></div>
                <div className="gc-tile__note">
                    {totals.ratio == null && totals.claimed > 0
                        ? t("too few of your conversions to say")
                        : ranked.map((p) => `${platformName(p.platform).replace(/ Ads$/, "")} ${fmtRatio(p.ratio)}`).join(" · ") || "—"}
                </div>
            </div>
            <div className="gc-tile">
                <div className="gc-tile__label">{t("Ad cookies accepted on ad visits")}</div>
                <div className="gc-tile__google"><span className="gc-tile__value">{fmtShare(totals.adConsent?.share)}</span></div>
                <div className="gc-tile__note">
                    {consents.length > 1
                        ? t("lowest: {platform}, {pct}", { platform: platformName(consents[0].platform), pct: fmtShare(consents[0].adConsent.share) })
                        : totals.adConsent ? t("of {n} ad landings", { n: fmtInt(totals.adConsent.landings) }) : t("not enough ad visits measured yet")}
                </div>
            </div>
        </div>
    );
}

/** Platform CPA across, yours up; circle size = spend; diagonal = both agree. */
export function CostScatter({ campaigns, currency }) {
    const W = 540, H = 400, L = 60, R = 20, T = 40, B = 40;
    const pts = campaigns.filter((c) => c.cpaPlatform != null && c.cpaOurs != null);
    const geo = useMemo(() => {
        const maxX = niceMax(Math.max(1, ...pts.map((c) => c.cpaPlatform)) * 1.05);
        const maxY = niceMax(Math.max(1, ...pts.map((c) => c.cpaOurs)) * 1.05);
        const x = (v) => L + (Math.min(v, maxX) / maxX) * (W - L - R);
        const y = (v) => H - B - (Math.min(v, maxY) / maxY) * (H - T - B);
        const maxSpend = Math.max(1, ...pts.map((c) => c.spend));
        const r = (s) => 6 + Math.sqrt(s / maxSpend) * 12;
        // y = k·x, clipped to the plot
        const line = (k) => {
            const xEnd = Math.min(maxX, maxY / k);
            return { x1: x(0), y1: y(0), x2: x(xEnd), y2: y(xEnd * k) };
        };
        return { maxX, maxY, x, y, r, agree: line(1), twice: line(2) };
    }, [pts]);
    if (!pts.length) return <p className="gc-note">{t("No campaign has conversions on both sides yet.")}</p>;
    const ticks = (max) => [0, 0.5, 1].map((f) => max * f);
    return (
        <figure className="ap-scatter">
            <svg viewBox={`0 0 ${W} ${H}`} role="img"
                aria-label={t("Cost per conversion by campaign: the platform's figure across, yours up. Campaigns on the line cost what the platform says.")}>
                {ticks(geo.maxY).map((v) => <g key={"y" + v}><line x1={L} x2={W - R} y1={geo.y(v)} y2={geo.y(v)} className="gc-chart__grid" /><text x={L - 8} y={geo.y(v) + 4} textAnchor="end" className="gc-chart__axis">{money(v, currency)}</text></g>)}
                {ticks(geo.maxX).map((v, i) => <text key={"x" + v} x={geo.x(v)} y={H - B + 18} textAnchor={i === 0 ? "start" : i === 2 ? "end" : "middle"} className="gc-chart__axis">{money(v, currency)}</text>)}
                <text x={(L + W - R) / 2} y={H - 4} textAnchor="middle" className="gc-chart__axis">{t("Cost per conversion, as the platform reports it")}</text>
                <text x={14} y={(T + H - B) / 2} textAnchor="middle" transform={`rotate(-90 14 ${(T + H - B) / 2})`} className="gc-chart__axis">{t("Your cost per conversion")}</text>
                <line {...geo.agree} className="ap-scatter__agree" />
                <text x={geo.agree.x2 - 4} y={geo.agree.y2 - 8} textAnchor="end" className="ap-scatter__agree-l">{t("both agree")}</text>
                <line {...geo.twice} className="ap-scatter__twice" />
                <text x={geo.twice.x2 - 4} y={geo.twice.y2 + 16} textAnchor="end" className="ap-scatter__twice-l">{t("twice the platform's cost")}</text>
                {pts.map((c) => {
                    const n = campaigns.indexOf(c) + 1;
                    return (
                        <g key={c.platform + c.id}>
                            <title>{`${n} · ${c.name}: ${money(c.cpaPlatform, currency)} → ${money(c.cpaOurs, currency)}`}</title>
                            <circle cx={geo.x(c.cpaPlatform)} cy={geo.y(c.cpaOurs)} r={geo.r(c.spend)} className={"ap-dot " + (VERDICT[c.verdict]?.cls || "--few")} />
                            <text x={geo.x(c.cpaPlatform)} y={geo.y(c.cpaOurs) + 4} textAnchor="middle" className="ap-dot__n">{n}</text>
                        </g>
                    );
                })}
            </svg>
            <figcaption className="gc-note">{t("Circle size = spend. Dashed circles: too few of your conversions to judge.")}</figcaption>
        </figure>
    );
}

function niceMax(v) {
    const p = 10 ** Math.floor(Math.log10(v));
    for (const m of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p;
    return 10 * p;
}

function CampaignRows({ campaigns, currency, limit }) {
    const rows = limit ? campaigns.slice(0, limit) : campaigns;
    return (
        <table className="sa-table">
            <thead><tr>
                <th scope="col">{t("Campaign")}</th>
                <th scope="col" className="sa-table__num">{t("Spend")}</th>
                <th scope="col" className="sa-table__num">{t("Cost per conv. platform → yours")}<Hint text={HINTS.cost()} /></th>
                <th scope="col">{t("Verdict")}</th>
            </tr></thead>
            <tbody>
                {rows.map((c, i) => (
                    <tr key={c.platform + c.id}>
                        <th scope="row" className="gc-rowhead">
                            {i + 1} · {c.name}
                            <span className="ap-sub">
                                <PlatformLabel platform={c.platform}>{t("{platform} · {claimed} claimed, {ours} yours", { platform: platformName(c.platform), claimed: fmtNum(c.claimed), ours: fmtInt(c.ours) })}{c.domain ? ` · ${c.domain}` : ""}</PlatformLabel>
                                {c.claimed > 0 && c.viewThrough / c.claimed > 0.4 ? ` · ${t("mostly view-through")}` : ""}
                            </span>
                        </th>
                        <td className="sa-table__num">{money(c.spend, currency)}</td>
                        <td className="sa-table__num">{money(c.cpaPlatform, currency)} → <span className="gc-ours-num">{money(c.cpaOurs, currency)}</span></td>
                        <td><Verdict v={c.verdict} ratio={c.ratio} /></td>
                    </tr>
                ))}
                {!rows.length && <tr><td colSpan={4} style={EMPTY}>{t("No campaigns with spend in this period")}</td></tr>}
            </tbody>
        </table>
    );
}

function CampaignsPanel({ d, onMore, limit }) {
    return (
        <section className="sa-panel" aria-labelledby="ap-camp-h">
            <h3 id="ap-camp-h" className="sa-panel__title">{t("Which campaigns hold up")}
                {onMore && d.campaigns.length > limit && <button type="button" className="gc-link" style={{ marginLeft: "auto" }} onClick={onMore}>{t("All campaigns →")}</button>}
            </h3>
            <div className="ap-camp">
                <CostScatter campaigns={limit ? d.campaigns.slice(0, limit) : d.campaigns} currency={d.currency} />
                <div style={{ overflowX: "auto" }}><CampaignRows campaigns={d.campaigns} currency={d.currency} limit={limit} /></div>
            </div>
            <p className="gc-note" style={{ marginTop: "var(--space-3)" }}>
                {t("Holds up: the platform claims at most 1.6× what you tracked. Under 6 of your conversions there's no verdict: a few sales either way would swing it.")}
            </p>
        </section>
    );
}

function PlatformTable({ d }) {
    const { platforms, currency } = d;
    return (
        <section className="sa-panel" aria-labelledby="ap-plat-h">
            <h3 id="ap-plat-h" className="sa-panel__title">{t("By platform: where each gap comes from")}</h3>
            <div style={{ overflowX: "auto" }}>
                <table className="sa-table" style={{ minWidth: 1040 }}>
                    <thead><tr>
                        <th scope="col">{t("Platform")}</th>
                        <th scope="col" className="sa-table__num">{t("Spend")}</th>
                        <th scope="col" className="sa-table__num">{t("Claimed")}<Hint text={HINTS.claimed()} /></th>
                        <th scope="col" className="sa-table__num">{t("Yours")}<Hint text={HINTS.yours()} /></th>
                        <th scope="col" className="sa-table__num">{t("Overstates by")}<Hint text={HINTS.ratio()} /></th>
                        <th scope="col">{t("Matched · declined · not tracked · view-through")}<Hint text={HINTS.split()} /></th>
                        <th scope="col" className="sa-table__num">{t("Ad cookies accepted")}</th>
                        <th scope="col" className="sa-table__num">{t("Cost per conv.")}</th>
                    </tr></thead>
                    <tbody>
                        {platforms.map((p) => {
                            if (!p.supported || p.error) {
                                return (
                                    <tr key={p.platform}>
                                        <th scope="row" className="gc-rowhead"><PlatformLabel platform={p.platform} /></th>
                                        <td colSpan={7} style={EMPTY}>{p.error || t("{platform} doesn't report conversions to us yet.", { platform: platformName(p.platform) })}</td>
                                    </tr>
                                );
                            }
                            const total = p.matched + (p.declined || 0) + p.untracked + p.viewThrough || 1;
                            return (
                                <tr key={p.platform}>
                                    <th scope="row" className="gc-rowhead">
                                        <PlatformLabel platform={p.platform} />
                                        {p.ratio != null && p.ratio < 1 && <span className="ap-sub">{t("reports fewer than you")}</span>}
                                        {p.sentButNone && <span className="gc-flag">{p.platform === "google_ads"
                                            ? t("Counts none of the {n} sent back: check the conversion action is counted in conversions", { n: fmtInt(p.sent) })
                                            : t("Counts none of the {n} sent back: check the platform counts the conversions you send", { n: fmtInt(p.sent) })}</span>}
                                        {p.unmatchedCampaign > 0 && <span className="gc-flag">{t("{n} of yours not tied to a campaign: add campaign tags to the ads", { n: fmtInt(p.unmatchedCampaign) })}</span>}
                                    </th>
                                    <td className="sa-table__num">{money(p.spend, currency)}</td>
                                    <td className="sa-table__num ap-platform-num">{fmtNum(p.claimed)}</td>
                                    <td className="sa-table__num gc-ours-num">{fmtInt(p.ours)}</td>
                                    <td className={"sa-table__num" + (p.verdict === "strong" ? " gc-low" : "")}>{fmtRatio(p.ratio)}</td>
                                    <td>
                                        <span className="ap-split" role="img" aria-label={t("{matched} matched, about {declined} declined ad cookies, about {untracked} not tracked, about {vt} view-through", { matched: fmtInt(p.matched), declined: p.declined == null ? "—" : fmtInt(p.declined), untracked: fmtInt(p.untracked), vt: fmtInt(p.viewThrough) })}>
                                            <span className="--ours" style={{ width: `${(p.matched / total) * 100}%` }} />
                                            <span className="--declined" style={{ width: `${((p.declined || 0) / total) * 100}%` }} />
                                            <span className="--other" style={{ width: `${(p.untracked / total) * 100}%` }} />
                                            <span className="--google" style={{ width: `${(p.viewThrough / total) * 100}%` }} />
                                        </span>
                                        <span className="ap-sub">{fmtInt(p.matched)} · {p.declined == null ? "?" : `${p.declined > p.declinedMeasured ? "≈ " : ""}${fmtInt(p.declined)}`}{p.declinedMeasured > 0 && p.declined > p.declinedMeasured ? ` (${t("{n} counted", { n: fmtInt(p.declinedMeasured) })})` : ""} · ≈ {fmtInt(p.untracked)} · ≈ {fmtInt(p.viewThrough)}</span>
                                    </td>
                                    <td className={"sa-table__num" + (p.adConsent && p.adConsent.share < 0.5 ? " gc-low" : "")}>{fmtShare(p.adConsent?.share)}</td>
                                    <td className="sa-table__num">{money(p.cpaPlatform, currency)} → <span className="gc-ours-num">{money(p.cpaOurs, currency)}</span></td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </div>
            <p className="gc-note" style={{ marginTop: "var(--space-3)" }}>
                {t("Google counts within each conversion action's own window (often 30 days), Meta within 7 days of a click plus 1 day after a view, Microsoft per its goals. Platforms date conversions by the click; so does this page.")}
            </p>
        </section>
    );
}


function WeeklyRatios({ weekly }) {
    const W = 800, H = 240, L = 40, R = 90, T = 20, B = 32;
    const platforms = [...new Set(weekly.flatMap((w) => Object.keys(w.platforms)))];
    const values = weekly.flatMap((w) => Object.values(w.platforms).map((p) => p.ratio)).filter((v) => v != null);
    const enough = platforms.some((p) => weekly.filter((w) => w.platforms[p]?.ratio != null).length >= 2);
    if (weekly.length < 2 || !enough) {
        return <p className="gc-note">{t("Needs two weeks with conversions on both sides.")}</p>;
    }
    const max = Math.max(2, Math.ceil(Math.max(...values)));
    const x = (i) => L + (i / (weekly.length - 1)) * (W - L - R);
    const y = (v) => T + (1 - Math.min(v, max) / max) * (H - T - B);
    const fmtWeek = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString(appLocale(), { day: "numeric", month: "short", timeZone: "UTC" });
    return (
        <svg viewBox={`0 0 ${W} ${H}`} className="ap-ratio" role="img"
            aria-label={platforms.map((p) => {
                const last = [...weekly].reverse().find((w) => w.platforms[p]?.ratio != null);
                return `${platformName(p)}: ${fmtRatio(last?.platforms[p].ratio)}`;
            }).join("; ")}>
            {Array.from({ length: max + 1 }, (_, v) => v).map((v) => (
                <g key={v}><line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className="gc-chart__grid" /><text x={L - 8} y={y(v) + 4} textAnchor="end" className="gc-chart__axis">{v}×</text></g>
            ))}
            <line x1={L} x2={W - R} y1={y(1)} y2={y(1)} className="ap-scatter__agree" />
            <text x={L + 4} y={y(1) + 16} className="ap-scatter__agree-l">{t("1× = both agree")}</text>
            {weekly.map((w, i) => (i === 0 || i === weekly.length - 1 || i === Math.floor((weekly.length - 1) / 2))
                && <text key={w.start} x={x(i)} y={H - 8} textAnchor={i === 0 ? "start" : i === weekly.length - 1 ? "end" : "middle"} className="gc-chart__axis">{fmtWeek(w.start)}</text>)}
            {platforms.map((p) => {
                const pts = weekly.map((w, i) => ({ i, v: w.platforms[p]?.ratio })).filter((q) => q.v != null);
                if (!pts.length) return null;
                const last = pts[pts.length - 1];
                return (
                    <g key={p} className={"ap-ratio__line " + platformTone(p)}>
                        <path d={pts.map((q, k) => `${k ? "L" : "M"}${x(q.i).toFixed(1)} ${y(q.v).toFixed(1)}`).join(" ")} />
                        {pts.map((q) => <circle key={q.i} cx={x(q.i)} cy={y(q.v)} r={3} />)}
                        <text x={x(last.i) + 8} y={y(last.v) + 4}>{`${platformName(p).replace(/ Ads$/, "")} ${fmtRatio(last.v)}`}</text>
                    </g>
                );
            })}
        </svg>
    );
}

function ConsentPanel({ d }) {
    const rows = d.platforms.filter((p) => p.supported && !p.error);
    const since = d.consentSince && d.consentSince.slice(0, 10) > d.from ? d.consentSince.slice(0, 10) : null;
    return (
        <section className="sa-panel ap-consent" aria-labelledby="ap-consent-h">
            <h3 id="ap-consent-h" className="sa-panel__title">{t("What your banner can close")}</h3>
            <p className="gc-note">
                {d.totals.splitKnown && d.totals.declined > 0
                    ? t("≈ {n} claimed conversions are visitors who declined ad cookies. You can't see them; the platforms only estimate them.", { n: fmtInt(d.totals.declined) })
                    : t("Visitors who decline ad cookies convert out of your sight; the platforms only estimate them. How many accept is measured on each ad visit from now on.")}
                {d.totals.declinedMeasured > 0 && " " + t("{n} of them converted on the page they arrived on, so Intastellar Analytics counted them without identifying anyone.", { n: fmtInt(d.totals.declinedMeasured) })}
            </p>
            <table className="sa-table">
                <thead><tr>
                    <th scope="col">{t("Ad visits from")}</th>
                    <th scope="col" className="sa-table__num">{t("Accepted")}</th>
                    <th scope="col" className="sa-table__num">{t("Declined conv.")}</th>
                </tr></thead>
                <tbody>
                    {rows.map((p) => (
                        <tr key={p.platform}>
                            <th scope="row" className="gc-rowhead"><PlatformLabel platform={p.platform} /></th>
                            <td className={"sa-table__num" + (p.adConsent && p.adConsent.share < 0.5 ? " gc-low" : "")}>{fmtShare(p.adConsent?.share)}</td>
                            <td className="sa-table__num">{p.declined == null ? "—" : `≈ ${fmtInt(p.declined)}`}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
            {since && <p className="gc-note">{t("Ad-cookie acceptance is measured since {date}.", { date: new Date(`${since}T00:00:00Z`).toLocaleDateString(appLocale(), { day: "numeric", month: "short", timeZone: "UTC" }) })}</p>}
            <p className="gc-note">{t("A clearer banner moves these into your own numbers, with consent.")}</p>
            <Link to="/experiments" className="gc-link">{t("Test a banner variant →")}</Link>
        </section>
    );
}

function SentBackStrip({ s, onMore }) {
    const delay = s.medianDelaySec;
    const delayText = delay == null ? null : delay < 90 ? t("sent within a minute of the conversion, typically")
        : delay < 5400 ? t("sent {n} min after the conversion, typically", { n: fmtInt(delay / 60) })
        : t("sent {n} h after the conversion, typically", { n: fmtInt(delay / 3600) });
    const failed = s.failedReasons[0];
    return (
        <section className="sa-panel" aria-labelledby="ap-sent-h">
            <h3 id="ap-sent-h" className="sa-panel__title">{t("Conversions sent back to the platforms")}
                {onMore && <button type="button" className="gc-link" style={{ marginLeft: "auto" }} onClick={onMore}>{t("Details →")}</button>}
            </h3>
            <p className="gc-note" style={{ marginBottom: "var(--space-3)" }}>{t("Only with ad consent; US opt-outs (Global Privacy Control) are never sent.")}</p>
            <div className="ap-sent">
                <div className="ap-sent__card --ok">
                    <div className="ap-sent__label">{t("Sent and accepted")}</div>
                    <div className="ap-sent__value">{fmtInt(s.sent)} <span className="ap-sent__of">{t("of {n}", { n: fmtInt(s.total) })}</span></div>
                    {delayText && <div className="ap-sent__sub">{delayText}</div>}
                </div>
                <div className="ap-sent__card">
                    <div className="ap-sent__label">{t("Not sent: no ad consent")}</div>
                    <div className="ap-sent__value">{fmtInt(s.noAdConsent)}</div>
                    <div className="ap-sent__sub">{t("accepted statistics, declined ads")}</div>
                </div>
                <div className="ap-sent__card">
                    <div className="ap-sent__label">{t("Not sent: other reasons")}</div>
                    <div className="ap-sent__value">{fmtInt(s.notSent + s.pending)}</div>
                    <div className="ap-sent__sub">{s.pending ? t("{n} still queued", { n: fmtInt(s.pending) }) : t("US opt-outs, or a type the platform doesn't take")}</div>
                </div>
                <div className={"ap-sent__card" + (s.failed ? " --bad" : "")}>
                    <div className="ap-sent__label">{t("Failed")}</div>
                    <div className="ap-sent__value">{fmtInt(s.failed)}</div>
                    {failed && <div className="ap-sent__sub gc-low">{platformName(failed.platform)}: {failed.error || t("no reason given")}</div>}
                </div>
            </div>
        </section>
    );
}

function SentBackDetails({ d, domain }) {
    const s = d.sentBack;
    return (
        <>
            <SentBackStrip s={s} />
            <section className="sa-panel" aria-labelledby="ap-fail-h">
                <h3 id="ap-fail-h" className="sa-panel__title">{t("Why sending failed")}</h3>
                <table className="sa-table">
                    <thead><tr>
                        <th scope="col">{t("Platform")}</th>
                        <th scope="col">{t("Reason")}</th>
                        <th scope="col" className="sa-table__num">{t("Conversions")}</th>
                    </tr></thead>
                    <tbody>
                        {s.failedReasons.map((r) => (
                            <tr key={r.platform + r.error}>
                                <th scope="row" className="gc-rowhead"><PlatformLabel platform={r.platform} /></th>
                                <td>{r.error || t("no reason given")}</td>
                                <td className="sa-table__num">{fmtInt(r.n)}</td>
                            </tr>
                        ))}
                        {!s.failedReasons.length && <tr><td colSpan={3} style={EMPTY}>{t("Nothing failed in this period")}</td></tr>}
                    </tbody>
                </table>
                {s.failedReasons.length > 0 && (
                    <p className="gc-note" style={{ marginTop: "var(--space-3)" }}>
                        {t("Most failures are settings: a missing conversion action or pixel.")}{" "}
                        <Link to={domain ? `/settings/ad-connections?site=${encodeURIComponent(domain)}` : "/settings/ad-connections"}>{t("Open ad connections →")}</Link>
                    </p>
                )}
            </section>
            <section className="sa-panel" aria-labelledby="ap-plat-sent-h">
                <h3 id="ap-plat-sent-h" className="sa-panel__title">{t("Sent back per platform")}</h3>
                <table className="sa-table">
                    <thead><tr>
                        <th scope="col">{t("Platform")}</th>
                        <th scope="col" className="sa-table__num">{t("Yours")}<Hint text={HINTS.yours()} /></th>
                        <th scope="col" className="sa-table__num">{t("Sent and accepted")}</th>
                        <th scope="col" className="sa-table__num">{t("Platform claims")}</th>
                    </tr></thead>
                    <tbody>
                        {d.platforms.filter((p) => p.supported && !p.error).map((p) => (
                            <tr key={p.platform}>
                                <th scope="row" className="gc-rowhead"><PlatformLabel platform={p.platform} /></th>
                                <td className="sa-table__num gc-ours-num">{fmtInt(p.ours)}</td>
                                <td className="sa-table__num">{fmtInt(p.matched)}</td>
                                <td className="sa-table__num ap-platform-num">{fmtNum(p.claimed)}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </section>
        </>
    );
}

/** The comparison views; the Spend view stays on the Ad spend page itself. */
// Where a Google conversion action's numbers come from (fetchGoogleAdsConversionsByAction)
const ACTION_SOURCES = {
    upload: () => t("Sent by Intastellar Analytics"),
    website_tag: () => t("Google tag on your site"),
    ga4: () => t("Imported from Google Analytics 4"),
    calls: () => t("Phone calls"),
    google: () => t("Measured by Google"),
    floodlight: () => t("Floodlight"),
    other: () => t("Other"),
};
const humanEnum = (v) => (v ? v.charAt(0) + v.slice(1).toLowerCase().replace(/_/g, " ") : "—");
// A "purchase" worth exactly 1 per conversion is a goal without a real value
const placeholderPurchase = (a) => a.category === "PURCHASE" && a.conversions >= 5 && Math.abs(a.value - a.conversions) <= 0.5;

/** What Google's claimed number is made of, one row per conversion action. */
export function ConversionActionsPanel({ actions }) {
    if (!actions?.length) return null;
    const total = actions.reduce((n, a) => n + a.conversions, 0);
    const imported = actions.filter((a) => !a.ours).reduce((n, a) => n + a.conversions, 0);
    const suspect = actions.find(placeholderPurchase);
    const manyDomains = new Set(actions.map((a) => a.domain).filter(Boolean)).size > 1;
    return (
        <section className="sa-panel" aria-labelledby="ap-actions-h">
            <h3 id="ap-actions-h" className="sa-panel__title">{t("What Google counts as a conversion")}</h3>
            <p className="gc-note">
                {imported > 0
                    ? t("{imported} of Google's {total} conversions come from actions Intastellar Analytics doesn't send. Those count whatever the action measures (a Google Analytics 4 key event, a tag on a page), so your tracking can't match them one for one.", { imported: fmtNum(imported), total: fmtNum(total) })
                    : t("All of Google's conversions come from the action Intastellar Analytics sends, so they can match your tracking.")}
            </p>
            <div className="sa-table-scroll">
                <table className="sa-table">
                    <thead>
                        <tr>
                            <th scope="col">{t("Conversion action")}</th>
                            <th scope="col">{t("Source")}</th>
                            <th scope="col">{t("Category")}</th>
                            <th scope="col">{t("In the Conversions column")}</th>
                            <th scope="col" className="sa-table__num">{t("Conversions")}</th>
                            <th scope="col" className="sa-table__num">{t("Value")}</th>
                        </tr>
                    </thead>
                    <tbody>
                        {actions.map((a) => (
                            <tr key={`${a.domain || ""}:${a.id}`}>
                                <td>
                                    {a.name}{a.ours && <span className="sa-muted"> · {t("yours")}</span>}
                                    {manyDomains && a.domain && <span className="sa-muted"> · {a.domain}</span>}
                                </td>
                                <td>{(ACTION_SOURCES[a.source] || ACTION_SOURCES.other)()}</td>
                                <td>{humanEnum(a.category)}</td>
                                <td>{a.primary == null ? "—" : a.primary ? t("Yes (primary)") : t("No (secondary)")}</td>
                                <td className="sa-table__num">{fmtNum(a.conversions)}</td>
                                <td className="sa-table__num">{fmtNum(a.value)}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
            {suspect && (
                <p className="gc-note">
                    {t("\"{name}\" counts as a purchase worth 1 each, so it's probably not a real sale. In Google Ads, check which event it imports, and make it secondary if it isn't a purchase.", { name: suspect.name })}
                </p>
            )}
        </section>
    );
}

export function AdCompareView({ d, view, openView, domain }) {
    if (view === "campaigns") return <CampaignsPanel d={d} />;
    if (view === "sent") return <SentBackDetails d={d} domain={domain} />;
    const weeklyShown = d.weekly?.some((w) => Object.keys(w.platforms).length);
    return (
        <>
            <ClaimHero d={d} />
            <Tiles d={d} />
            <CampaignsPanel d={d} limit={7} onMore={() => openView("campaigns")} />
            <PlatformTable d={d} />
            <ConversionActionsPanel actions={d.conversionActions?.google_ads} />
            <div className="gc-grid-3">
                <section className="sa-panel gc-span-2" aria-labelledby="ap-ratio-h">
                    <h3 id="ap-ratio-h" className="sa-panel__title">{t("How much each platform overstates, week by week")}</h3>
                    {weeklyShown ? <WeeklyRatios weekly={d.weekly} /> : <p className="gc-note">{t("The platforms didn't send a daily breakdown.")}</p>}
                    <div className="gc-chart__keys">
                        <span className="gc-note">{t("Claimed ÷ yours, by click week")}<Hint text={HINTS.ratio()} /></span>
                        {weeklyShown && [...new Set(d.weekly.flatMap((w) => Object.keys(w.platforms)))].map((p) => <PlatformLabel key={p} platform={p} swatch />)}
                    </div>
                </section>
                <ConsentPanel d={d} />
            </div>
            <SentBackStrip s={d.sentBack} onMore={() => openView("sent")} />
        </>
    );
}
