const { useState, useEffect, useContext, useMemo } = React;
const useParams = window.ReactRouterDOM.useParams;
const useHistory = window.ReactRouterDOM.useHistory;
const useLocation = window.ReactRouterDOM.useLocation;
const Link = window.ReactRouterDOM.Link;
import { DomainContext } from "../../App.js";
import { t } from "../../i18n/index.js";
import { useSyncDomainFromRoute, isCombinedOrClearDomain } from "../../Functions/domainPathSegments.js";
import StickyPageTitle from "../../Components/Header/Sticky/index.js";
import { ScannerHost } from "../../API/host.js";
import { toIsoDate, formatPercent, formatCurrency, useCompareRange, useShowsRevenue, authHeaders } from "./_shared.js";
import { PanelSkeleton } from "./components/Skeleton.js";
import { Ga4ImportPanel } from "./HistoryImport.js";
import { IconBarChart } from "./Icons.js";
import { useExcludeBots } from "../../Functions/botFilter.js";
import { appLocale } from "../../Functions/format.js";
import { PageTabs, StackBar, ShareBar, CompareChart, CompareTile, fmtInt, fmtShare } from "./GoogleCompare.js";
import googleAnalyticsLogo from "../../Components/Header/icons/google-analytics.svg";
import "./Analytics.css";

/*
 * Google Analytics 4, "Google vs. your data" (api/analytics-ga4-compare.js):
 * GA4's numbers next to the site's own analytics, and where the difference
 * goes: visitors who declined cookies, ad blockers, and the rest. "Yours"
 * means consenting sessions plus the modelled sessions of visitors who
 * declined, the same figure as the Analytics overview.
 */

const VIEWS = [
    { key: "overview", label: t("Overview") },
    { key: "channels", label: t("Channels") },
    { key: "pages",    label: t("Pages") },
    { key: "audience", label: t("Countries & devices") },
    { key: "import",   label: t("Import history") },
];
const CHANNEL_LABELS = {
    organic: "Organic Search", paid: "Paid & campaigns", paid_social: "Paid Social", referral: "Referral", direct: "Direct",
};
const DEVICE_LABELS = { desktop: "Desktop", mobile: "Mobile", tablet: "Tablet", smarttv: "Smart TV", other: "Other" };
const EMPTY = { color: "var(--color-text-muted)", fontSize: "13px" };

function countryName(code) {
    try { return new Intl.DisplayNames([appLocale()], { type: "region" }).of(code) || code; } catch { return code; }
}

function useGa4Compare(domain, fromDate, toDate) {
    const [excludeBots] = useExcludeBots();
    const [state, setState] = useState({ loading: false, data: null, error: null });
    useEffect(() => {
        if (!domain) return undefined;
        let cancelled = false;
        setState((s) => ({ ...s, loading: true, error: null }));
        const qs = new URLSearchParams({ domain, from: toIsoDate(fromDate), to: toIsoDate(toDate) }).toString();
        fetch(`${ScannerHost}/api/analytics-ga4-compare?${qs}`, { headers: { ...authHeaders(), ExcludeBots: excludeBots ? "1" : "0" } })
            .then((r) => r.json().then((body) => ({ ok: r.ok, body })))
            .then(({ ok, body }) => {
                if (cancelled) return;
                if (!ok) setState({ loading: false, data: null, error: body?.error || t("Couldn't load Google Analytics data.") });
                else setState({ loading: false, data: body, error: null });
            })
            .catch(() => { if (!cancelled) setState({ loading: false, data: null, error: t("Couldn't load Google Analytics data.") }); });
        return () => { cancelled = true; };
    }, [domain, fromDate, toDate, excludeBots]);
    return state;
}

/* ── Overview pieces ───────────────────────────────────────────────── */

function VisibilityHero({ v, adBlock }) {
    const seen = Math.min(v.ga, v.ours);
    const blockersKnown = v.blockers != null;
    const parts = [
        { key: "ga", tone: "google", label: t("Seen by GA4"), value: seen },
        { key: "declined", tone: "declined", label: t("Declined cookies"), value: v.declined, approx: true, sub: t("GA4 gets only a cookieless ping") },
        blockersKnown
            ? { key: "blocked", tone: "blocked", label: t("Ad blockers"), value: v.blockers, approx: true, sub: t("GA4 blocked on {pct} of checked visits", { pct: fmtShare(adBlock?.share) }) }
            : null,
        { key: "other", tone: "other", label: blockersKnown ? t("Other") : t("Ad blockers and other"), value: v.other, approx: true,
            sub: blockersKnown ? t("Bots, session rules") : t("Ad blocker check is collecting visits") },
    ].filter(Boolean);
    const share = v.visibleShare;
    return (
        <section className="sa-panel" aria-labelledby="ga-vis-h">
            <div className="gc-hero">
                <div>
                    <h2 id="ga-vis-h" className="gc-hero__kicker">{t("GA4 sees")}</h2>
                    <div className="gc-hero__big">{fmtShare(share)}</div>
                    <p className="gc-hero__text">
                        {t("of your visitors: {ga} GA4 sessions out of ≈ {ours} visits your analytics counted.", { ga: fmtInt(v.ga), ours: fmtInt(v.ours) })}
                    </p>
                </div>
                <StackBar
                    parts={parts}
                    label={t("Of {ours} visits: {ga} seen by GA4, {declined} declined cookies", { ours: fmtInt(v.ours), ga: fmtInt(seen), declined: fmtInt(v.declined) })}
                />
            </div>
            {v.gaAbove > 0 && (
                <p className="gc-note" style={{ marginTop: "var(--space-3)" }}>
                    {t("GA4 reports about {n} more sessions than declined cookies leave room for. GA4 starts a new session after 30 minutes idle and at midnight, and with Consent Mode it can model visits of people who declined.", { n: fmtInt(v.gaAbove) })}
                </p>
            )}
        </section>
    );
}

function CompareTiles({ d, showRevenue }) {
    const { ga, ours } = d;
    const missed = ours.conversions > 0 ? 1 - ga.keyEvents / ours.conversions : null;
    const oursRevenue = ours.revenueCents != null && ours.currency ? formatCurrency(ours.revenueCents, ours.currency, { cents: true }) : "—";
    return (
        <div className="gc-tiles">
            <CompareTile label={t("Sessions")} google={fmtInt(ga.sessions)} googleNote="GA4"
                ours={t("≈ {n} yours", { n: fmtInt(ours.sessions) })} oursNote={t("({n} consented)", { n: fmtInt(ours.observedSessions) })} />
            <CompareTile label={t("Conversions")} google={fmtInt(ga.keyEvents)} googleNote={t("GA4 key events")}
                ours={t("{n} yours", { n: fmtInt(ours.conversions) })}
                oursNote={missed != null && missed > 0.05
                    ? t("· GA4 misses {pct}", { pct: fmtShare(missed) })
                    : ga.keyEvents > ours.conversions * 1.2 ? t("· GA4 counts every key event, often several per visit") : null} />
            <CompareTile label={t("Engagement rate")} google={fmtShare(ga.engagementRate)} googleNote="GA4"
                ours={t("{pct} yours", { pct: fmtShare(ours.engagementRate) })} oursNote={t("· same definition")} />
            {showRevenue && (ga.revenue > 0 || ours.revenueCents > 0) && (
                <CompareTile label={t("Revenue")} google={ga.currency ? formatCurrency(ga.revenue, ga.currency) : fmtInt(ga.revenue)} googleNote="GA4"
                    ours={t("{amount} yours", { amount: oursRevenue })} oursNote={t("· from tracked sales")} />
            )}
        </div>
    );
}

function LeastSeenCountries({ rows }) {
    const least = rows.filter((r) => r.sessions >= 20 && r.gaShare != null).sort((a, b) => a.gaShare - b.gaShare).slice(0, 6);
    return (
        <section className="sa-panel" aria-labelledby="ga-least-h">
            <h3 id="ga-least-h" className="sa-panel__title">{t("Where GA4 sees least")}</h3>
            <p className="gc-note" style={{ marginBottom: "var(--space-2)" }}>{t("Low consent rates hide visitors from GA4.")}</p>
            <table className="sa-table">
                <thead><tr>
                    <th scope="col">{t("Country")}</th>
                    <th scope="col" className="sa-table__num">{t("Consent")}</th>
                    <th scope="col" className="sa-table__num">{t("GA4 sees")}</th>
                </tr></thead>
                <tbody>
                    {least.map((r) => (
                        <tr key={r.key}>
                            <th scope="row" className="gc-rowhead">{countryName(r.key)}</th>
                            <td className="sa-table__num">{fmtShare(r.consentRate)}</td>
                            <td className={"sa-table__num" + (r.gaShare < 0.5 ? " gc-low" : "")}>{fmtShare(r.gaShare)}</td>
                        </tr>
                    ))}
                    {!least.length && <tr><td colSpan={3} style={EMPTY}>{t("Not enough visits per country yet")}</td></tr>}
                </tbody>
            </table>
        </section>
    );
}

function ChannelsTable({ rows, onMore }) {
    const sum = (k) => rows.reduce((s, r) => s + (r[k] || 0), 0);
    const ga = sum("gaSessions"), ours = sum("sessions");
    return (
        <section className="sa-panel" aria-labelledby="ga-ch-h">
            <h3 id="ga-ch-h" className="sa-panel__title">{t("Channels: what GA4 reports, what really happened")}
                {onMore && <button type="button" className="gc-link" style={{ marginLeft: "auto" }} onClick={onMore}>{t("Channel details →")}</button>}
            </h3>
            <div style={{ overflowX: "auto" }}>
                <table className="sa-table" style={{ minWidth: 860 }}>
                    <thead><tr>
                        <th scope="col">{t("Channel")}</th>
                        <th scope="col" className="sa-table__num">{t("GA4 sessions")}</th>
                        <th scope="col" className="sa-table__num">{t("Your sessions")}</th>
                        <th scope="col">{t("GA4 sees")}</th>
                        <th scope="col" className="sa-table__num">{t("GA4 key events")}</th>
                        <th scope="col" className="sa-table__num">{t("Your conversions")}</th>
                        <th scope="col" className="sa-table__num">{t("Engagement (GA4)")}</th>
                    </tr></thead>
                    <tbody>
                        {rows.map((r) => (
                            <tr key={r.channel}>
                                <th scope="row" className="gc-rowhead">
                                    {t(CHANNEL_LABELS[r.channel] || r.channel)}
                                    {r.gaGroups.length > 1 && <span className="sa-muted" style={{ display: "block", fontSize: 13 }}>{t("GA4: {groups}", { groups: r.gaGroups.join(", ") })}</span>}
                                    {r.gaShare != null && r.gaShare < 0.5 && r.sessions >= 20 && <span className="gc-flag">{t("GA4 misses more than half of these visits")}</span>}
                                </th>
                                <td className="sa-table__num">{fmtInt(r.gaSessions)}</td>
                                <td className="sa-table__num gc-ours-num">{fmtInt(r.sessions)}</td>
                                <td><ShareBar value={r.gaShare} /></td>
                                <td className="sa-table__num">{fmtInt(r.gaKeyEvents)}</td>
                                <td className="sa-table__num gc-ours-num">{fmtInt(r.conversions)}</td>
                                <td className="sa-table__num">{fmtShare(r.gaEngagementRate)}</td>
                            </tr>
                        ))}
                        {!rows.length && <tr><td colSpan={7} style={EMPTY}>{t("No sessions in this period")}</td></tr>}
                    </tbody>
                    {rows.length > 1 && (
                        <tfoot><tr>
                            <th scope="row" className="gc-rowhead">{t("Total")}</th>
                            <td className="sa-table__num">{fmtInt(ga)}</td>
                            <td className="sa-table__num gc-ours-num">{fmtInt(ours)}</td>
                            <td>{ours > 0 ? fmtShare(ga / ours) : "—"}</td>
                            <td className="sa-table__num">{fmtInt(sum("gaKeyEvents"))}</td>
                            <td className="sa-table__num gc-ours-num">{fmtInt(sum("conversions"))}</td>
                            <td />
                        </tr></tfoot>
                    )}
                </table>
            </div>
        </section>
    );
}

function PagesTable({ rows, limit, onMore }) {
    const shown = rows.slice(0, limit);
    const gaMore = shown.some((r) => r.gaShare != null && r.gaShare > 1.2 && r.views >= 20);
    return (
        <section className="sa-panel" aria-labelledby="ga-pg-h">
            <h3 id="ga-pg-h" className="sa-panel__title">{t("Top pages")}
                {onMore && <button type="button" className="gc-link" style={{ marginLeft: "auto" }} onClick={onMore}>{t("All pages →")}</button>}
            </h3>
            <table className="sa-table">
                <thead><tr>
                    <th scope="col">{t("Page")}</th>
                    <th scope="col" className="sa-table__num">{t("GA4 views")}</th>
                    <th scope="col" className="sa-table__num">{t("Your views")}</th>
                    <th scope="col" className="sa-table__num">{t("GA4 sees")}</th>
                </tr></thead>
                <tbody>
                    {shown.map((r) => (
                        <tr key={r.path}>
                            <th scope="row" className="gc-rowhead" title={r.path}>{r.path}</th>
                            <td className="sa-table__num">{fmtInt(r.gaViews)}</td>
                            <td className="sa-table__num gc-ours-num">{fmtInt(r.views)}</td>
                            <td className={"sa-table__num" + (r.gaShare != null && r.gaShare < 0.5 && r.views >= 20 ? " gc-low" : "")}>{fmtShare(r.gaShare)}</td>
                        </tr>
                    ))}
                    {!shown.length && <tr><td colSpan={4} style={EMPTY}>{t("No page views in this period")}</td></tr>}
                </tbody>
            </table>
            {gaMore && <p className="gc-note" style={{ marginTop: "var(--space-3)" }}>{t("GA4 counts more views than you on some pages: with Consent Mode it also counts cookieless pings from visitors who declined, and a single-page app can send extra views.")}</p>}
        </section>
    );
}

function DimensionTable({ title, rows, label, nameOf }) {
    return (
        <section className="sa-panel">
            <h3 className="sa-panel__title">{title}</h3>
            <table className="sa-table">
                <thead><tr>
                    <th scope="col">{label}</th>
                    <th scope="col" className="sa-table__num">{t("GA4 sessions")}</th>
                    <th scope="col" className="sa-table__num">{t("Your sessions")}</th>
                    <th scope="col" className="sa-table__num">{t("Consent")}</th>
                    <th scope="col">{t("GA4 sees")}</th>
                </tr></thead>
                <tbody>
                    {rows.map((r) => (
                        <tr key={r.key}>
                            <th scope="row" className="gc-rowhead">{nameOf(r.key)}</th>
                            <td className="sa-table__num">{fmtInt(r.gaSessions)}</td>
                            <td className="sa-table__num gc-ours-num">{fmtInt(r.sessions)}</td>
                            <td className="sa-table__num">{fmtShare(r.consentRate)}</td>
                            <td><ShareBar value={r.gaShare} /></td>
                        </tr>
                    ))}
                    {!rows.length && <tr><td colSpan={5} style={EMPTY}>{t("No sessions in this period")}</td></tr>}
                </tbody>
            </table>
        </section>
    );
}

function GaChannelGroups({ rows, currency, showRevenue }) {
    return (
        <section className="sa-panel">
            <h3 className="sa-panel__title">{t("GA4's own channel groups")}</h3>
            <table className="sa-table">
                <thead><tr>
                    <th scope="col">{t("Channel group")}</th>
                    <th scope="col" className="sa-table__num">{t("Sessions")}</th>
                    <th scope="col" className="sa-table__num">{t("Key events")}</th>
                    <th scope="col" className="sa-table__num">{t("Engagement")}</th>
                    {showRevenue && <th scope="col" className="sa-table__num">{t("Revenue")}</th>}
                </tr></thead>
                <tbody>
                    {rows.slice().sort((a, b) => b.sessions - a.sessions).map((r) => (
                        <tr key={r.name}>
                            <th scope="row" className="gc-rowhead">{r.name}</th>
                            <td className="sa-table__num">{fmtInt(r.sessions)}</td>
                            <td className="sa-table__num">{fmtInt(r.keyEvents)}</td>
                            <td className="sa-table__num">{fmtShare(r.engagementRate)}</td>
                            {showRevenue && <td className="sa-table__num">{currency ? formatCurrency(r.revenue, currency) : fmtInt(r.revenue)}</td>}
                        </tr>
                    ))}
                    {!rows.length && <tr><td colSpan={showRevenue ? 5 : 4} style={EMPTY}>{t("No sessions in this period")}</td></tr>}
                </tbody>
            </table>
        </section>
    );
}

/** The page body for one view, from an /api/analytics-ga4-compare response. */
export function Ga4CompareView({ d, view, openView, showRevenue, domain }) {
    const chart = useMemo(() => (d?.daily || []).map((r) => ({ date: r.date, google: r.ga, ours: r.ours })), [d]);
    return (
        <>
            {d.noSite && view !== "import" && (
                <p className="sa-notice">{t("Add this domain to Analytics to compare GA4 with your own data.")}</p>
            )}

            {view === "overview" && (
                <>
                    {d.visibility && <VisibilityHero v={d.visibility} adBlock={d.adBlock} />}
                    {d.ours && <CompareTiles d={d} showRevenue={showRevenue} />}
                    <div className="gc-grid-3">
                        <section className="sa-panel gc-span-2" aria-labelledby="ga-trend-h">
                            <h3 id="ga-trend-h" className="sa-panel__title">{t("Sessions: GA4 vs. your analytics")}
                                <span className="sa-panel__consent-note">{t("shaded: visitors GA4 can't see")}</span>
                            </h3>
                            <CompareChart data={chart} googleLabel={t("GA4 sessions")} oursLabel={t("Your analytics (consented + modelled)")} />
                        </section>
                        <LeastSeenCountries rows={d.countries} />
                    </div>
                    <ChannelsTable rows={d.channels} onMore={() => openView("channels")} />
                    <div className="gc-grid-2">
                        <PagesTable rows={d.pages} limit={6} onMore={() => openView("pages")} />
                        <Ga4ImportPanel domain={domain} />
                    </div>
                </>
            )}

            {view === "channels" && (
                <>
                    <ChannelsTable rows={d.channels} />
                    <p className="gc-note">{t("GA4's channel groups are added up into your analytics' five channels. Email and other tagged campaign links count as Paid & campaigns.")}</p>
                    <GaChannelGroups rows={d.gaChannels} currency={d.ga.currency} showRevenue={showRevenue} />
                </>
            )}

            {view === "pages" && (
                <>
                    <p className="gc-note">{t("Page views on both sides: GA4's, and every view your analytics counted, with or without consent.")}</p>
                    <PagesTable rows={d.pages} limit={100} />
                </>
            )}

            {view === "audience" && (
                <div className="gc-grid-2">
                    <DimensionTable title={t("Countries")} label={t("Country")} rows={d.countries.slice(0, 30)} nameOf={countryName} />
                    <DimensionTable title={t("Devices")} label={t("Device")} rows={d.devices} nameOf={(k) => t(DEVICE_LABELS[k] || k)} />
                </div>
            )}

            {view === "import" && <Ga4ImportPanel domain={domain} />}
        </>
    );
}

/* ── Page ──────────────────────────────────────────────────────────── */

export default function GoogleAnalytics() {
    document.title = "Google Analytics 4 | Intastellar Analytics";

    const { handle } = useParams();
    const history = useHistory();
    const location = useLocation();
    const [globalDomain, setGlobalDomain] = useContext(DomainContext);
    useSyncDomainFromRoute(handle, setGlobalDomain);

    const domain = useMemo(() => {
        if (isCombinedOrClearDomain(globalDomain)) return null;
        return String(globalDomain || "").trim().toLowerCase();
    }, [globalDomain]);

    const viewParam = new URLSearchParams(location.search).get("view");
    const view = VIEWS.some((v) => v.key === viewParam) ? viewParam : "overview";
    const openView = (key) => {
        const qs = new URLSearchParams(location.search);
        if (key === "overview") qs.delete("view"); else qs.set("view", key);
        const s = qs.toString();
        history.push(`${location.pathname}${s ? `?${s}` : ""}`);
    };

    const [getLastDays, setLastDays] = useState(30);
    const [fromDate, setFromDate] = useState(() => {
        const d = new Date(); d.setDate(d.getDate() - 30); return d;
    });
    const [toDate, setToDate] = useState(() => new Date());
    const compare = useCompareRange();
    const showRevenue = useShowsRevenue(domain);

    const state = useGa4Compare(domain, fromDate, toDate);
    const d = state.data;
    const ready = d?.connected && d.ga;

    return (
        <div style={{ flex: "1", minWidth: 0 }}>
            <StickyPageTitle
                className="sa-sticky-header"
                title="Google Analytics 4"
                titleLogo={googleAnalyticsLogo}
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
                toolbar={ready ? <PageTabs tabs={VIEWS} active={view} onSelect={openView} label={t("Google Analytics view")} /> : null}
            />
            <div className="dashboard-content">
                <div className="sa-page">
                    {!domain && <p className="sa-notice">{t("Select a domain in the header to view Google Analytics data.")}</p>}

                    {domain && state.loading && !d && <PanelSkeleton rows={4} />}
                    {domain && state.error && <p className="sa-notice">{state.error}</p>}

                    {domain && d && !d.connected && d.reconnect && (
                        <div className="sa-setup">
                            <div className="sa-setup__icon"><IconBarChart /></div>
                            <h3 className="sa-setup__title">{t("Reconnect Google Analytics for {domain}", { domain })}</h3>
                            <p className="sa-setup__body">{t("A GA4 property is selected, but Google's access has ended. Connect again to see the comparison.")}</p>
                            <Link className="sa-setup__gen-btn" to={`/settings/ad-connections?site=${encodeURIComponent(domain)}`}>
                                {t("Connect Google Analytics")}
                            </Link>
                        </div>
                    )}

                    {domain && d && !d.connected && !d.reconnect && (
                        <div className="sa-setup">
                            <div className="sa-setup__icon"><IconBarChart /></div>
                            <h3 className="sa-setup__title">{t("No Google Analytics 4 property connected for {domain}", { domain })}</h3>
                            <p className="sa-setup__body">
                                {t("Connect a GA4 property to compare its numbers with your own analytics: how many visitors GA4 misses, by channel, country and page.")}
                            </p>
                            <Link className="sa-setup__gen-btn" to={`/settings/ad-connections?site=${encodeURIComponent(domain)}`}>
                                {t("Connect Google Analytics")}
                            </Link>
                        </div>
                    )}

                    {domain && ready && (
                        <div className="sa-ga4-stack">
                            <Ga4CompareView d={d} view={view} openView={openView} showRevenue={showRevenue} domain={domain} />
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
