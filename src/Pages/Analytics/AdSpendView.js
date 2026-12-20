const { useMemo } = React;
const Link = window.ReactRouterDOM.Link;
import { t } from "../../i18n/index.js";
import { formatCurrency } from "./_shared.js";
import { appLocale } from "../../Functions/format.js";
import { fmtInt, fmtShare } from "./GoogleCompare.js";
import "./AdPlatforms.css";

/*
 * Ad platforms → Spend, for one domain: what was spent and where it went.
 * Spend from the nightly ad_daily_data copy (api/ad-spend-report.js), the
 * conversions and verdicts per campaign from api/analytics-ad-compare.js, so
 * Spend and Campaigns never disagree. Platform colours as on the weekly
 * chart: Google indigo, Meta orange, Microsoft grey.
 */

const PLATFORM = { google_ads: "Google Ads", meta_ads: "Meta Ads", microsoft_ads: "Microsoft Ads", linkedin_ads: "LinkedIn Ads", openai_ads: "OpenAI Ads" };
const TONE = { google_ads: "--google", meta_ads: "--meta", microsoft_ads: "--ms" };
const platformName = (p) => PLATFORM[p] || p;
const EMPTY = { color: "var(--color-text-muted)", fontSize: "13px" };
const money = (v, cur) => (v == null || !Number.isFinite(v) ? "—" : formatCurrency(v, cur));
const pct = (cur, prev) => (prev > 0 && cur != null ? (cur - prev) / prev : null);
const fmtDay = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString(appLocale(), { day: "numeric", month: "short", timeZone: "UTC" });

function Swatch({ platform }) {
    return <span className={"ap-swatch " + (TONE[platform] || "--other")} aria-hidden="true" />;
}

/** ▲ / ▼ change; `costly` marks a rise as bad (spend, cost per click). */
function Change({ value, costly = false, label }) {
    if (value == null) return null;
    const up = value >= 0;
    const bad = costly ? up : !up;
    return <span className={bad ? "gc-low" : "ap-good"} title={label}>{up ? "▲" : "▼"} {fmtShare(Math.abs(value))}</span>;
}

function SpendChart({ daily, platforms, currency }) {
    const W = 1060, H = 262, L = 64, R = 10, T = 16, B = 32;
    const geo = useMemo(() => {
        const days = daily || [];
        const totals = days.map((d) => platforms.reduce((s, p) => s + (d.byPlatform?.[p]?.spend || 0), 0));
        const max = niceMax(Math.max(1, ...totals));
        const bw = (W - L - R) / Math.max(days.length, 1);
        const y = (v) => H - B - (v / max) * (H - T - B);
        const bars = days.flatMap((d, i) => {
            let base = 0;
            return platforms.map((p) => {
                const v = d.byPlatform?.[p]?.spend || 0;
                const rect = { key: d.date + p, p, x: L + i * bw + Math.min(2, bw * 0.15), w: Math.max(1, bw - Math.min(4, bw * 0.3)), y: y(base + v), h: y(base) - y(base + v) };
                base += v;
                return rect;
            });
        });
        const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => ({ v: max * f, y: y(max * f) }));
        const labels = days.length ? [0, Math.floor((days.length - 1) / 2), days.length - 1].map((i) => ({ x: L + i * bw + bw / 2, d: days[i].date })) : [];
        return { bars, ticks, labels };
    }, [daily, platforms]);
    if (!daily?.length) return <p className="gc-note">{t("No spend synced for this period yet.")}</p>;
    return (
        <figure className="ap-spend-chart">
            <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t("Spend per day, stacked by platform")}>
                {geo.ticks.map((tk) => (
                    <g key={tk.v}>
                        <line x1={L} x2={W - R} y1={tk.y} y2={tk.y} className="gc-chart__grid" />
                        <text x={L - 8} y={tk.y + 4} textAnchor="end" className="gc-chart__axis">{money(tk.v, currency)}</text>
                    </g>
                ))}
                {geo.bars.map((b) => b.h > 0 && <rect key={b.key} x={b.x} y={b.y} width={b.w} height={b.h} className={"ap-bar " + (TONE[b.p] || "--other")} />)}
                {geo.labels.map((l, i) => (
                    <text key={l.d} x={l.x} y={H - 8} textAnchor={i === 0 ? "start" : i === geo.labels.length - 1 ? "end" : "middle"} className="gc-chart__axis">{fmtDay(l.d)}</text>
                ))}
            </svg>
            <figcaption className="gc-note">{t("Spend per day, stacked by platform")}</figcaption>
        </figure>
    );
}

function niceMax(v) {
    const p = 10 ** Math.floor(Math.log10(v));
    for (const m of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p;
    return 10 * p;
}

function Hero({ data, prevTotal, total, currency, days }) {
    const rows = [...data.platforms].sort((a, b) => b.amount - a.amount);
    return (
        <section className="sa-panel" aria-labelledby="as-spent-h">
            <div className="ap-spend-hero">
                <div>
                    <h2 id="as-spent-h" className="gc-hero__kicker">{t("Spent")}</h2>
                    <div className="gc-hero__big">{money(total, currency)}</div>
                    <p className="gc-hero__text">
                        <Change value={pct(total, prevTotal)} costly label={t("vs previous period")} />
                        {prevTotal > 0 ? ` ${t("vs previous period ({amount})", { amount: money(prevTotal, currency) })} · ` : ""}
                        {t("{amount} a day", { amount: money(days > 0 ? total / days : null, currency) })}
                    </p>
                    <ul className="ap-legend">
                        {rows.map((p) => (
                            <li key={p.platform}><Swatch platform={p.platform} />{platformName(p.platform)}<span>{money(p.amount, currency)}</span></li>
                        ))}
                    </ul>
                </div>
                <SpendChart daily={data.daily} platforms={rows.map((p) => p.platform)} currency={currency} />
            </div>
        </section>
    );
}

function Tiles({ data, prevData, compare, total, currency }) {
    const sum = (rows, k) => (rows || []).reduce((s, p) => s + (p[k] || 0), 0);
    const clicks = sum(data.platforms, "clicks"), impressions = sum(data.platforms, "impressions");
    const prevClicks = sum(prevData?.platforms, "clicks"), prevSpend = sum(prevData?.platforms, "amount");
    const cpc = clicks > 0 ? total / clicks : null, prevCpc = prevClicks > 0 ? prevSpend / prevClicks : null;
    const land = Object.values(data.adLandings || {});
    const landings = land.reduce((s, l) => s + l.landings, 0);
    const landClicks = land.reduce((s, l) => s + l.clicks, 0);
    const since = land.map((l) => l.since).sort()[0];
    const partial = !!since && since > data.from;
    const ours = compare?.totals?.ours;
    return (
        <div className="gc-tiles">
            <div className="gc-tile">
                <div className="gc-tile__label">{t("Clicks → your visits")}</div>
                <div className="gc-tile__google"><span className="gc-tile__value">{fmtInt(clicks)}</span><span className="gc-tile__note">{t("clicks")}</span></div>
                <div className="gc-tile__ours">
                    {landClicks > 0
                        ? <>{t("≈ {n} visits", { n: fmtInt(landings) })} <span className="gc-tile__muted">· {partial
                            ? t("{pct} of {c} clicks since {date}", { pct: fmtShare(Math.min(1, landings / landClicks)), c: fmtInt(landClicks), date: fmtDay(since) })
                            : t("{pct} arrived", { pct: fmtShare(Math.min(1, landings / landClicks)) })}</span></>
                        : <span className="gc-tile__muted">{t("visits from ads are measured from now on")}</span>}
                </div>
            </div>
            <div className="gc-tile">
                <div className="gc-tile__label">{t("Cost per click → per visit")}</div>
                <div className="gc-tile__google"><span className="gc-tile__value">{money(cpc, currency)}</span><span className="gc-tile__note">{t("per click")}</span> <Change value={pct(cpc, prevCpc)} costly label={t("vs previous period")} /></div>
                <div className="gc-tile__ours">
                    {landings > 0 && landClicks > 0 ? t("{amount} per visit", { amount: money(cpc * (landClicks / Math.min(landings, landClicks)), currency) }) : <span className="gc-tile__muted">—</span>}
                </div>
            </div>
            <div className="gc-tile">
                <div className="gc-tile__label">{t("Your cost per conversion")}</div>
                <div className="gc-tile__google"><span className="gc-tile__value gc-ours-num">{money(ours > 0 ? total / ours : null, currency)}</span></div>
                <div className="gc-tile__note">{compare ? t("{n} conversions from ad clicks", { n: fmtInt(ours) }) : t("Loading…")}</div>
            </div>
            <div className="gc-tile">
                <div className="gc-tile__label">{t("Impressions")}</div>
                <div className="gc-tile__google"><span className="gc-tile__value">{fmtInt(impressions)}</span></div>
                <div className="gc-tile__note">
                    {t("CTR {ctr} · CPM {cpm}", {
                        ctr: impressions > 0 ? `${((clicks / impressions) * 100).toLocaleString(appLocale(), { maximumFractionDigits: 2 })}%` : "—",
                        cpm: money(impressions > 0 ? (total / impressions) * 1000 : null, currency),
                    })}
                </div>
            </div>
        </div>
    );
}

function ShareOfSpend({ data, compare, total }) {
    const ours = compare?.platforms ? Object.fromEntries(compare.platforms.map((p) => [p.platform, p.ours])) : null;
    const oursTotal = ours ? Object.values(ours).reduce((s, n) => s + n, 0) : 0;
    const rows = [...data.platforms].filter((p) => p.amount > 0).sort((a, b) => b.amount - a.amount);
    return (
        <section className="sa-panel" aria-labelledby="as-share-h">
            <h3 id="as-share-h" className="sa-panel__title">{t("Where the money goes, where conversions come from")}</h3>
            <p className="gc-note">{t("Share of spend (platform colour) next to share of your conversions (green)")}</p>
            <div className="ap-share">
                {rows.map((p) => {
                    const sp = total > 0 ? p.amount / total : 0;
                    const cv = oursTotal > 0 ? (ours[p.platform] || 0) / oursTotal : null;
                    const note = cv == null ? null : cv - sp > 0.03 ? t("brings more conversions than its share of spend")
                        : sp - cv > 0.03 ? t("gets more spend than its share of conversions") : t("about even");
                    return (
                        <div key={p.platform} className="ap-share__row">
                            <div className="ap-share__name"><Swatch platform={p.platform} />{platformName(p.platform)}</div>
                            <span className="ap-share__track"><span className={"ap-share__fill " + (TONE[p.platform] || "--other")} style={{ width: `${sp * 100}%` }} /></span>
                            <span className="ap-share__pct">{fmtShare(sp)}</span>
                            <span className="ap-share__track"><span className="ap-share__fill --ours" style={{ width: `${(cv || 0) * 100}%` }} /></span>
                            <span className="ap-share__pct gc-ours-num">{fmtShare(cv)}</span>
                            {note && <span className="ap-share__note">{note}</span>}
                        </div>
                    );
                })}
                {!rows.length && <p style={EMPTY}>{t("No spend in this period")}</p>}
                {rows.length > 0 && oursTotal === 0 && compare && <p className="gc-note">{t("No conversions from ad clicks in this period yet.")}</p>}
            </div>
        </section>
    );
}

function Arrived({ data, currency }) {
    const land = data.adLandings || {};
    const rows = [...data.platforms].filter((p) => p.clicks > 0).sort((a, b) => b.clicks - a.clicks);
    const since = Object.values(land).map((l) => l.since).sort()[0];
    return (
        <section className="sa-panel" aria-labelledby="as-arrive-h">
            <h3 id="as-arrive-h" className="sa-panel__title">{t("Paid clicks that arrived")}</h3>
            <table className="sa-table">
                <thead><tr>
                    <th scope="col">{t("Platform")}</th>
                    <th scope="col" className="sa-table__num">{t("Clicks")}</th>
                    <th scope="col" className="sa-table__num">{t("Visits")}</th>
                    <th scope="col">{t("Arrived")}</th>
                    <th scope="col" className="sa-table__num">{t("Per click → visit")}</th>
                </tr></thead>
                <tbody>
                    {rows.map((p) => {
                        const l = land[p.platform];
                        const cpc = p.clicks > 0 ? p.amount / p.clicks : null;
                        return (
                            <tr key={p.platform}>
                                <th scope="row" className="gc-rowhead">
                                    <span className="ap-rowname"><Swatch platform={p.platform} />{platformName(p.platform)}</span>
                                    {p.platform === "meta_ads" && l?.share != null && l.share < 0.8 && <span className="gc-flag">{t("In-app browser: many close before the page loads")}</span>}
                                </th>
                                <td className="sa-table__num">{fmtInt(l ? l.clicks : p.clicks)}</td>
                                <td className="sa-table__num gc-ours-num">{l ? fmtInt(l.landings) : "—"}</td>
                                <td>
                                    {l?.share != null
                                        ? <span className="gc-share"><span className="gc-share__track" aria-hidden="true"><span className="gc-share__fill --ours" style={{ width: `${l.share * 100}%` }} /></span><span className={"gc-share__pct" + (l.share < 0.8 ? " --low" : "")}>{fmtShare(l.share)}</span></span>
                                        : <span style={EMPTY}>{t("not measured yet")}</span>}
                                </td>
                                <td className="sa-table__num">{money(cpc, currency)} → {l?.share ? money(cpc / l.share, currency) : "—"}</td>
                            </tr>
                        );
                    })}
                    {!rows.length && <tr><td colSpan={5} style={EMPTY}>{t("No clicks in this period")}</td></tr>}
                </tbody>
            </table>
            <p className="gc-note" style={{ marginTop: "var(--space-3)" }}>
                {t("Visits count every landing from an ad, also of visitors who declined cookies: no one is tracked, only counted.")}
                {since && since > data.from ? ` ${t("Measured since {date}; clicks are compared from the same day.", { date: fmtDay(since) })}` : ""}
            </p>
        </section>
    );
}

const VERDICT = {
    holds: { cls: "--ok", label: () => t("Holds up") },
    over: { cls: "--over", label: (r) => t("Overstated {ratio}", { ratio: fmtRatio(r) }) },
    strong: { cls: "--bad", label: (r) => t("Overstated {ratio}", { ratio: fmtRatio(r) }) },
    few: { cls: "--few", label: () => t("Too few to tell") },
};
const fmtRatio = (r) => (r == null ? "—" : `${r.toLocaleString(appLocale(), { maximumFractionDigits: 1, minimumFractionDigits: 1 })}×`);

function Campaigns({ compare, prevCampaigns, currency, onVerdicts }) {
    const prev = useMemo(() => {
        const m = new Map();
        for (const p of prevCampaigns?.platforms || []) for (const c of p.campaigns || []) m.set(`${p.platform}|${c.id}`, c.spend);
        return m;
    }, [prevCampaigns]);
    const rows = (compare?.campaigns || []).filter((c) => c.spend > 0);
    const tot = rows.reduce((s, c) => ({ spend: s.spend + c.spend, clicks: s.clicks + c.clicks, ours: s.ours + c.ours }), { spend: 0, clicks: 0, ours: 0 });
    return (
        <section className="sa-panel" aria-labelledby="as-camp-h">
            <h3 id="as-camp-h" className="sa-panel__title">{t("Campaigns by spend")}
                {onVerdicts && <button type="button" className="gc-link" style={{ marginLeft: "auto" }} onClick={onVerdicts}>{t("Why the verdicts →")}</button>}
            </h3>
            {!compare ? <p style={EMPTY}>{t("Loading…")}</p> : (
                <div style={{ overflowX: "auto" }}>
                    <table className="sa-table" style={{ minWidth: 980 }}>
                        <thead><tr>
                            <th scope="col">{t("Campaign")}</th>
                            <th scope="col" className="sa-table__num">{t("Spend")}</th>
                            <th scope="col" className="sa-table__num">{t("Clicks")}</th>
                            <th scope="col" className="sa-table__num">{t("Per click")}</th>
                            <th scope="col" className="sa-table__num">{t("Your conv.")}</th>
                            <th scope="col" className="sa-table__num">{t("Per conversion")}</th>
                            <th scope="col">{t("Platform's claim")}</th>
                        </tr></thead>
                        <tbody>
                            {rows.map((c) => {
                                const before = prev.get(`${c.platform}|${c.id}`);
                                const v = VERDICT[c.verdict] || VERDICT.few;
                                return (
                                    <tr key={c.platform + c.id}>
                                        <th scope="row" className="gc-rowhead">
                                            <span className="ap-rowname"><Swatch platform={c.platform} />{c.name}</span>
                                            <span className="ap-sub">{platformName(c.platform)}</span>
                                        </th>
                                        <td className="sa-table__num">
                                            {money(c.spend, currency)}
                                            <span className="ap-sub">{prevCampaigns ? (before > 0 ? <Change value={pct(c.spend, before)} costly label={t("vs previous period")} /> : t("new")) : ""}</span>
                                        </td>
                                        <td className="sa-table__num">{fmtInt(c.clicks)}</td>
                                        <td className="sa-table__num">{money(c.clicks > 0 ? c.spend / c.clicks : null, currency)}</td>
                                        <td className="sa-table__num gc-ours-num">{fmtInt(c.ours)}</td>
                                        <td className={"sa-table__num" + (c.verdict === "few" ? " ap-muted" : " gc-ours-num")}>{money(c.cpaOurs, currency)}</td>
                                        <td><span className={"ap-chip " + v.cls}>{v.label(c.ratio)}</span></td>
                                    </tr>
                                );
                            })}
                            {!rows.length && <tr><td colSpan={7} style={EMPTY}>{t("No campaigns with spend in this period")}</td></tr>}
                        </tbody>
                        {rows.length > 1 && (
                            <tfoot><tr>
                                <th scope="row" className="gc-rowhead">{t("Total")}</th>
                                <td className="sa-table__num">{money(tot.spend, currency)}</td>
                                <td className="sa-table__num">{fmtInt(tot.clicks)}</td>
                                <td className="sa-table__num">{money(tot.clicks > 0 ? tot.spend / tot.clicks : null, currency)}</td>
                                <td className="sa-table__num gc-ours-num">{fmtInt(tot.ours)}</td>
                                <td className="sa-table__num gc-ours-num">{money(tot.ours > 0 ? tot.spend / tot.ours : null, currency)}</td>
                                <td />
                            </tr></tfoot>
                        )}
                    </table>
                </div>
            )}
            <p className="gc-note" style={{ marginTop: "var(--space-3)" }}>{t("Live from the ad accounts. Grey cost per conversion: fewer than 6 of your conversions, too few to compare.")}</p>
        </section>
    );
}

function SyncPanel({ sync, onSync, syncing, syncMsg, domain }) {
    const fmtTime = (iso) => new Date(iso).toLocaleString(appLocale(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
    return (
        <section className="sa-panel" aria-labelledby="as-sync-h">
            <h3 id="as-sync-h" className="sa-panel__title">{t("Data from the ad accounts")}
                <button type="button" className="ap-btn" style={{ marginLeft: "auto" }} onClick={onSync} disabled={syncing}>{syncing ? t("Syncing…") : t("Fetch missing days")}</button>
            </h3>
            <div className="ap-sent">
                {(sync || []).map((s) => {
                    const bad = s.status === "error";
                    return (
                        <div key={s.platform} className={"ap-sent__card" + (bad ? " --bad" : s.stale ? " --warn" : " --ok")}>
                            <div className="ap-sent__label ap-rowname"><Swatch platform={s.platform} />{platformName(s.platform)}</div>
                            <div className={"ap-sent__sub" + (bad ? " gc-low" : "")}>
                                {s.lastSyncAt ? t("Synced {time}", { time: fmtTime(s.lastSyncAt) }) : t("Never synced")}
                            </div>
                            {bad && s.authFailed && (
                                <div className="ap-sent__sub gc-low">
                                    {t("Sign-in has expired.")} <Link to={`/settings/ad-connections?site=${encodeURIComponent(domain)}`}>{t("Reconnect →")}</Link>
                                </div>
                            )}
                            {bad && !s.authFailed && s.error && <div className="ap-sent__sub gc-low" title={s.error}>{s.error.length > 90 ? `${s.error.slice(0, 90)}…` : s.error}</div>}
                            {s.lastDay && bad && <div className="ap-sent__sub">{t("Latest day with data: {date}", { date: fmtDay(s.lastDay) })}</div>}
                            {!bad && !s.lastDay && <div className="ap-sent__sub">{t("No spend synced yet")}</div>}
                            {!bad && s.stale && s.lastDay && (
                                <div className="ap-sent__sub ap-warn">
                                    {t("No data after {date}: campaigns paused, or days missing", { date: fmtDay(s.lastDay) })}
                                </div>
                            )}
                        </div>
                    );
                })}
            </div>
            {syncMsg && (
                <ul className="sa-as-sync-msg" aria-live="polite" style={{ marginTop: "var(--space-3)" }}>
                    {syncMsg.map((m, i) => <li key={i} className={m.isError ? "sa-as-sync-msg__item--error" : undefined}>{m.text}</li>)}
                </ul>
            )}
        </section>
    );
}

/** The Spend tab for one domain. */
export function SpendView({ data, prevData, compare, prevCampaigns, currency, onSync, syncing, syncMsg, openView, domain }) {
    const total = data.platforms.reduce((s, p) => s + p.amount, 0);
    const prevTotal = (prevData?.platforms || []).reduce((s, p) => s + p.amount, 0);
    const days = Math.round((Date.parse(data.to) - Date.parse(data.from)) / 86400000) + 1;
    return (
        <div className="ap-stack">
            <Hero data={data} total={total} prevTotal={prevTotal} currency={currency} days={days} />
            <Tiles data={data} prevData={prevData} compare={compare} total={total} currency={currency} />
            <div className="gc-grid-2">
                <ShareOfSpend data={data} compare={compare} total={total} />
                <Arrived data={data} currency={currency} />
            </div>
            <Campaigns compare={compare} prevCampaigns={prevCampaigns} currency={currency} onVerdicts={() => openView("campaigns")} />
            <SyncPanel sync={data.sync} onSync={onSync} syncing={syncing} syncMsg={syncMsg} domain={domain} />
        </div>
    );
}
