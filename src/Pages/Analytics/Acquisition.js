const { useMemo, useState, useEffect, useRef } = React;
const Link = window.ReactRouterDOM.Link;
import { ScannerHost } from "../../API/host.js";
import { analyticsSearchConsolePath } from "../../Functions/domainPathSegments.js";
import StickyPageTitle from "../../Components/Header/Sticky/index.js";
import { useAnalyticsPage, MiniBar, KpiCard, useAnalyticsReport, toIsoDate, pctChange, formatPercent, formatDuration, SegmentFilter, authHeaders, useCompareRange, usePrevRange } from "./_shared.js";
import { IconMegaphone, IconTrendingUp, IconGlobe } from "./Icons.js";
import { ModelledNote, OutboundClicksPanel } from "./ReportPanels.js";
import { HistoryNote, HistoryTables } from "./HistoryImport.js";
import { t } from "../../i18n/index.js";
import "./Analytics.css";
import { appLocale } from "../../Functions/format.js";

const AD_RESOLVE_URL = `${ScannerHost}/api/ad-id-resolve`;
const _acqResolveCache = new Map();

// Same five buckets as CHANNEL_SQL in api/analytics-report.js and the
// Segment filter's "Channel" option — kept as display labels only, the
// bucketing itself happens server-side.
const CHANNEL_LABELS = {
    organic:     "Organic Search",
    paid:        "Paid",
    paid_social: "Paid Social",
    referral:    "Referral",
    direct:      "Direct",
};

// Fixed per-channel colors (not index-based) so a given channel keeps the
// same color across reloads/domains even though data.channels arrives
// sorted by event volume, which changes row order.
const CHANNEL_COLORS = {
    organic:     "rgba(74,222,128,0.85)",
    paid:        "rgba(192,159,83,0.9)",
    paid_social: "rgba(167,139,250,0.85)",
    referral:    "rgba(99,179,237,0.85)",
    direct:      "rgba(251,146,60,0.85)",
};

function ChannelDonut({ channels }) {
    const rows  = (channels || []).filter(c => c.sessions > 0);
    const total = rows.reduce((sum, c) => sum + c.sessions, 0);
    if (!rows.length || total <= 0) return null;

    const C = 2 * Math.PI * 52;
    let offset = 0;
    return (
        <div className="sa-rb-donut-wrap">
            <svg width="160" height="160" viewBox="0 0 130 130" style={{ transform: "rotate(-90deg)", flexShrink: 0 }}
                role="img" aria-label="Sessions by channel">
                <circle cx="65" cy="65" r="52" fill="none" stroke="rgba(255,255,255,0.07)" strokeWidth="18" />
                {rows.map(c => {
                    const dash = C * (c.sessions / total);
                    const el = (
                        <circle key={c.channel} cx="65" cy="65" r="52" fill="none"
                            stroke={CHANNEL_COLORS[c.channel] || "rgba(160,160,160,0.6)"} strokeWidth="18"
                            strokeDasharray={`${dash} ${C - dash}`} strokeDashoffset={-offset} />
                    );
                    offset += dash;
                    return el;
                })}
            </svg>
            <div className="sa-rb-donut-legend">
                {rows.map(c => (
                    <div key={c.channel} className="sa-rb-donut-row">
                        <span className="sa-rb-donut-dot" style={{ background: CHANNEL_COLORS[c.channel] || "rgba(160,160,160,0.6)" }} />
                        <span className="sa-rb-donut-label">{CHANNEL_LABELS[c.channel] || c.channel}</span>
                        <span className="sa-rb-donut-count">{c.sessions.toLocaleString(appLocale())}</span>
                        <span className="sa-rb-donut-pct">{formatPercent((c.sessions / total) * 100, 0)}</span>
                    </div>
                ))}
            </div>
        </div>
    );
}

function isSameSite(host, domain) {
    const norm = h => (h || "").replace(/^www\./, "").toLowerCase();
    const h = norm(host), d = norm(domain);
    return h === d || h.endsWith("." + d);
}

function isNumericId(val) {
    return val && /^\d{5,}$/.test(String(val).trim());
}

function sourceToPlatform(source) {
    const s = (source || "").toLowerCase();
    if (s.includes("google")) return "google_ads";
    if (s === "fb" || s === "ig" || s.includes("facebook") || s.includes("instagram") || s === "meta") return "meta_ads";
    if (s.includes("bing") || s.includes("microsoft") || s === "msn") return "microsoft_ads";
    return null;
}

export default function AnalyticsAcquisition() {
    document.title = "Acquisition | Intastellar Analytics";

    const {
        domain, hasDomain, getLastDays, setLastDays, fromDate, setFromDate, toDate, setToDate,
        tick, data, loading, error, showData, segment, setSegment,
    } = useAnalyticsPage();

    // Previous period of the same length — same "vs previous period" pattern
    // the Overview page's KPI cards use (src/Pages/Analytics/index.js), now
    // including the same compare-to-previous-period header wiring (Phase 3)
    // via the shared useCompareRange()/usePrevRange() hooks (_shared.js).
    const compare = useCompareRange();
    const prevRange = usePrevRange(fromDate, toDate, compare);
    const { data: prevData } = useAnalyticsReport(domain, prevRange.fromIso, prevRange.toIso, tick);

    const trendSessions = useMemo(() => pctChange(data?.totals?.uniqueSessions, prevData?.totals?.uniqueSessions), [data, prevData]);
    const trendPageviews = useMemo(() => pctChange(data?.totals?.total,          prevData?.totals?.total),          [data, prevData]);

    const maxChannel   = useMemo(() => Math.max(...(data?.channels   || []).map(c => c.events), 1), [data]);
    const maxUtm       = useMemo(() => Math.max(...(data?.utmSources || []).map(u => u.events), 1), [data]);
    const maxPages     = useMemo(() => Math.max(...(data?.topPages   || []).map(p => p.views),  1), [data]);
    // Pages from several of the site's domains: name the host, "/" exists on each
    const multiHost    = useMemo(() => new Set((data?.topPages || []).map(p => p.host).filter(Boolean)).size > 1, [data]);
    const maxReferrer  = useMemo(() => Math.max(...(data?.referrers  || []).map(r => r.events), 1), [data]);
    const maxHost      = useMemo(() => Math.max(...(data?.hosts      || []).map(h => h.events), 1), [data]);

    const [resolvedCampaigns, setResolvedCampaigns] = useState({});
    const acqResolvingRef = useRef(new Set());

    useEffect(() => {
        if (!data?.utmSources?.length || !domain) return;
        const toFetch = [];
        for (const u of data.utmSources) {
            if (!isNumericId(u.campaignRaw)) continue;
            const platform = sourceToPlatform(u.source);
            if (!platform) continue;
            const key = `${platform}:${u.campaignRaw}`;
            if (!_acqResolveCache.has(key) && !acqResolvingRef.current.has(key)) toFetch.push({ key, platform, id: u.campaignRaw });
        }
        const unique = [...new Map(toFetch.map(x => [x.key, x])).values()];
        if (!unique.length) {
            const hit = {};
            for (const u of data.utmSources) {
                const p = sourceToPlatform(u.source);
                if (!p || !isNumericId(u.campaignRaw)) continue;
                const key = `${p}:${u.campaignRaw}`;
                if (_acqResolveCache.has(key)) hit[key] = _acqResolveCache.get(key);
            }
            if (Object.keys(hit).length) setResolvedCampaigns(prev => ({ ...prev, ...hit }));
            return;
        }
        for (const { key } of unique) acqResolvingRef.current.add(key);
        Promise.all(unique.map(async ({ key, platform, id }) => {
            try {
                const r = await fetch(
                    `${AD_RESOLVE_URL}?platform=${platform}&id=${encodeURIComponent(id)}&domain=${encodeURIComponent(domain)}`,
                    { headers: authHeaders() }
                );
                if (r.ok) {
                    const json = await r.json();
                    _acqResolveCache.set(key, json);
                    return [key, json];
                }
            } catch { /* ignore */ }
            return null;
        })).then(results => {
            const updates = {};
            for (const r of results) if (r) updates[r[0]] = r[1];
            if (Object.keys(updates).length) setResolvedCampaigns(prev => ({ ...prev, ...updates }));
            for (const { key } of unique) acqResolvingRef.current.delete(key);
        });
    }, [data, domain]);

    return (
        <div style={{ flex: "1", minWidth: 0 }}>
            <StickyPageTitle
                className="sa-sticky-header"
                title="Acquisition"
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
                toolbar={hasDomain && data && !data.noSiteKey ? (
                    <div className="sa-meta-row">
                        <SegmentFilter segment={segment} setSegment={setSegment} />
                    </div>
                ) : null}
            />
            <div className="dashboard-content">
                <div className="sa-page">
                    {!hasDomain && (
                        <p className="sa-notice">Select a domain in the header to view acquisition data.</p>
                    )}
                    {hasDomain && loading && <p className="sa-notice">Loading&hellip;</p>}
                    {hasDomain && error && <p className="sa-notice sa-notice--error">{error}</p>}
                    {hasDomain && !loading && data?.noSiteKey && (
                        <p className="sa-notice">No analytics set up for this domain yet.</p>
                    )}
                    {hasDomain && !loading && data?.noData && (
                        <p className="sa-notice">No data for the selected period.</p>
                    )}

                    {showData && (
                        <div className="sa-acq-grid">

                            {/* Top-line numbers */}
                            <div className="sa-acq-kpis">
                                <KpiCard
                                    icon={<IconGlobe />}
                                    label="Sessions"
                                    value={data.totals.uniqueSessions.toLocaleString(appLocale())}
                                    sub="consent-gated sessions only"
                                    trend={trendSessions}
                                />
                                <KpiCard
                                    icon={<IconTrendingUp />}
                                    label="Page views"
                                    value={data.totals.total.toLocaleString(appLocale())}
                                    trend={trendPageviews}
                                />
                            </div>

                            {/* Channels — all traffic (not just conversion-linked sessions,
                                contrast with Attribution's lastTouchByChannel) bucketed into
                                organic/paid/paid_social/referral/direct, the same taxonomy
                                the Segment filter's "Channel" option already uses. Answers
                                "which channel caused how much traffic" at a glance, above the
                                per-campaign/per-referrer detail tables below. */}
                            <div className="sa-panel sa-acq-channels">
                                <h3 className="sa-panel__title">
                                    <IconTrendingUp className="sa-icon" /> Channels
                                </h3>
                                <div style={{ display: "flex", gap: 20, flexWrap: "wrap", alignItems: "flex-start" }}>
                                    <ChannelDonut channels={data.channels} />
                                    <table className="sa-table" style={{ flex: "1 1 320px", minWidth: 0 }}>
                                        <thead>
                                            <tr>
                                                <th>Channel</th>
                                                <th className="sa-table__num">Events</th>
                                                <th className="sa-table__num">Sessions</th>
                                                {data.modelled ? <th className="sa-table__num" title={t("Including visitors who declined statistics cookies")}>{t("Modelled sessions")}</th> : null}
                                                <th className="sa-table__num">% of sessions</th>
                                                <th className="sa-table__bar" />
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {(data.channels || []).map(c => (
                                                <tr key={c.channel}>
                                                    <td>
                                                        {CHANNEL_LABELS[c.channel] || c.channel}
                                                        {c.channel === "organic" && domain ? (
                                                            <Link className="sa-muted" style={{ marginLeft: 8, fontSize: "0.75rem" }} to={analyticsSearchConsolePath(domain, "keywords")}>
                                                                {t("Keywords →")}
                                                            </Link>
                                                        ) : null}
                                                    </td>
                                                    <td className="sa-table__num">{c.events.toLocaleString(appLocale())}</td>
                                                    <td className="sa-table__num">{c.sessions.toLocaleString(appLocale())}</td>
                                                    {data.modelled ? <td className="sa-table__num sa-table__modelled">{c.modelledSessions != null ? `≈ ${c.modelledSessions.toLocaleString(appLocale())}` : "—"}</td> : null}
                                                    <td className="sa-table__num">
                                                        {data.totals.uniqueSessions > 0 ? formatPercent((c.sessions / data.totals.uniqueSessions) * 100) : "—"}
                                                    </td>
                                                    <td className="sa-table__bar">
                                                        <MiniBar value={c.events} max={maxChannel} color={CHANNEL_COLORS[c.channel] || "rgba(167,139,250,0.6)"} />
                                                    </td>
                                                </tr>
                                            ))}
                                            {!data.channels?.length && (
                                                <tr><td colSpan={data.modelled ? 6 : 5} style={{ color: "rgba(130,130,130,0.55)", fontSize: "0.8rem" }}>No data yet</td></tr>
                                            )}
                                        </tbody>
                                    </table>
                                </div>
                                <ModelledNote modelled={data.modelled} />
                            </div>

                            {/* Top pages */}
                            <div className="sa-panel sa-acq-pages">
                                <h3 className="sa-panel__title">
                                    <IconTrendingUp className="sa-icon" /> Top pages
                                    <span className="sa-panel__consent-note">bounce/exit/time: session-linked events</span>
                                </h3>
                                <table className="sa-table">
                                    <thead>
                                        <tr>
                                            <th>Page</th>
                                            <th className="sa-table__num">Views</th>
                                            <th className="sa-table__num">Sessions</th>
                                            {data.modelled ? <th className="sa-table__num" title={t("Including visitors who declined statistics cookies")}>{t("Modelled sessions")}</th> : null}
                                            <th className="sa-table__num">Bounce rate</th>
                                            <th className="sa-table__num">Exit rate</th>
                                            <th className="sa-table__num">Avg. time on page</th>
                                            <th className="sa-table__bar" />
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {data.topPages.map(p => (
                                            <tr key={`${p.host || ""}${p.pathname}`}>
                                                <td className="sa-table__path" title={(p.host || "") + p.pathname}>
                                                    {multiHost && p.host && <span className="sa-table__host">{p.host}</span>}
                                                    {p.pathname}
                                                </td>
                                                <td className="sa-table__num">{p.views.toLocaleString(appLocale())}</td>
                                                <td className="sa-table__num">{p.sessions.toLocaleString(appLocale())}</td>
                                                {data.modelled ? <td className="sa-table__num sa-table__modelled">{p.modelledSessions != null ? `≈ ${p.modelledSessions.toLocaleString(appLocale())}` : "—"}</td> : null}
                                                <td className="sa-table__num">{p.bounceRate != null ? formatPercent(p.bounceRate) : "—"}</td>
                                                <td className="sa-table__num">{p.exitRate != null ? formatPercent(p.exitRate) : "—"}</td>
                                                <td className="sa-table__num">{p.avgDurationSec != null ? formatDuration(p.avgDurationSec) : "—"}</td>
                                                <td className="sa-table__bar">
                                                    <MiniBar value={p.views} max={maxPages} color="rgba(192,159,83,0.6)" />
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>

                            {/* Campaigns (UTM source / medium / campaign) */}
                            {data.utmSources.length > 0 ? (
                                <div className="sa-panel sa-acq-utm">
                                    <h3 className="sa-panel__title">
                                        <IconMegaphone className="sa-icon" /> Campaigns
                                        <span className="sa-panel__consent-note">full events only</span>
                                    </h3>
                                    <table className="sa-table">
                                        <thead>
                                            <tr>
                                                <th>Campaign</th>
                                                <th>Source</th>
                                                <th>Medium</th>
                                                <th className="sa-table__num">Events</th>
                                                <th className="sa-table__bar" />
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {data.utmSources.map((u, i) => {
                                                const platform = sourceToPlatform(u.source);
                                                const resolved = platform && isNumericId(u.campaignRaw)
                                                    ? resolvedCampaigns[`${platform}:${u.campaignRaw}`]
                                                    : null;
                                                const displayName = resolved?.name || u.campaign;
                                                const isPlaceholder = !resolved && (!u.campaign || u.campaign.startsWith("Unresolved") || u.campaign.startsWith("Unnamed"));
                                                return (
                                                <tr key={i}>
                                                    <td
                                                        title={u.campaignRaw && u.campaignRaw !== displayName ? `ID: ${u.campaignRaw}` : undefined}
                                                        style={isPlaceholder ? { color: "rgba(130,130,130,0.7)", fontStyle: "italic" } : undefined}
                                                    >
                                                        {displayName || "—"}
                                                    </td>
                                                    <td>{u.source || "—"}</td>
                                                    <td>{u.medium || "—"}</td>
                                                    <td className="sa-table__num">{u.events.toLocaleString(appLocale())}</td>
                                                    <td className="sa-table__bar">
                                                        <MiniBar value={u.events} max={maxUtm} color="rgba(251,146,60,0.6)" />
                                                    </td>
                                                </tr>
                                                );
                                            })}
                                        </tbody>
                                    </table>
                                </div>
                            ) : (
                                <div className="sa-panel sa-acq-utm">
                                    <h3 className="sa-panel__title">
                                        <IconMegaphone className="sa-icon" /> Campaigns
                                        <span className="sa-panel__consent-note">full events only</span>
                                    </h3>
                                    <p style={{ color: "rgba(130,130,130,0.55)", fontSize: "0.82rem", margin: 0 }}>
                                        No UTM-tagged traffic in this period. Add <code>?utm_source=&amp;utm_campaign=</code> parameters to your campaign links to see data here.
                                    </p>
                                </div>
                            )}

                            {/* Referrers — where traffic came from, tagged or not (third-party
                                sites, social shares, search results without UTMs). Un-referred
                                traffic shows as "(direct)". */}
                            <div className="sa-panel sa-acq-referrers">
                                <h3 className="sa-panel__title">
                                    <IconGlobe className="sa-icon" /> Referrers
                                </h3>
                                <table className="sa-table">
                                    <thead>
                                        <tr>
                                            <th>Referrer</th>
                                            <th className="sa-table__num">Events</th>
                                            <th className="sa-table__num">Sessions</th>
                                            <th className="sa-table__bar" />
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {data.referrers.map((r, i) => (
                                            <tr key={i}>
                                                <td className="sa-table__path" title={r.referrer}>{r.referrer}</td>
                                                <td className="sa-table__num">{r.events.toLocaleString(appLocale())}</td>
                                                <td className="sa-table__num">{r.sessions.toLocaleString(appLocale())}</td>
                                                <td className="sa-table__bar">
                                                    <MiniBar value={r.events} max={maxReferrer} color="rgba(99,179,237,0.55)" />
                                                </td>
                                            </tr>
                                        ))}
                                        {!data.referrers.length && (
                                            <tr><td colSpan={4} style={{ color: "rgba(130,130,130,0.55)", fontSize: "0.8rem" }}>No data yet</td></tr>
                                        )}
                                    </tbody>
                                </table>
                            </div>

                            {/* Hosts — the hostname the embed actually ran on, as opposed to
                                the domain the site key was registered under. A booking widget
                                or white-label host embedded under the same site key (e.g. a
                                separate booking-system domain) shows up here as its own row,
                                which is what surfaces that kind of cross-site tracking. */}
                            <div className="sa-panel sa-acq-hosts">
                                <h3 className="sa-panel__title">
                                    <IconGlobe className="sa-icon" /> Hosts
                                    <span className="sa-panel__consent-note">
                                        {segment?.host
                                            ? <>{t("only {host}", { host: segment.host })} · <button type="button" className="sa-event-row__snippet-toggle" onClick={() => setSegment((sg) => ({ ...sg, host: "" }))}>{t("show all domains")}</button></>
                                            : t("every page counts all of these — click one to see only it")}
                                    </span>
                                </h3>
                                <table className="sa-table">
                                    <thead>
                                        <tr>
                                            <th>Host</th>
                                            <th className="sa-table__num">Events</th>
                                            <th className="sa-table__num">Sessions</th>
                                            <th className="sa-table__bar" />
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {data?.hosts?.map((h, i) => (
                                            <tr key={i}>
                                                <td
                                                    className={"sa-table__path" + (h.host !== "(unknown)" ? " sa-table__path--link" : "")}
                                                    onClick={h.host !== "(unknown)" ? () => setSegment((sg) => ({ ...sg, host: h.host })) : undefined}
                                                    title={h.host === "(unknown)"
                                                        ? "No hostname was reported with these events — usually pageviews sent before host tracking was added to this site's tracking snippet, or from a cached/self-hosted copy of the snippet that predates it. Re-copying the current snippet from Settings resolves this going forward."
                                                        : h.host}
                                                >
                                                    {h.host}
                                                    {!isSameSite(h.host, domain) && h.host !== "(unknown)" && (
                                                        <span className="sa-panel__consent-note"> · cross-site</span>
                                                    )}
                                                    {h.host === "(unknown)" && (
                                                        <span className="sa-panel__consent-note"> · no host reported</span>
                                                    )}
                                                </td>
                                                <td className="sa-table__num">{h.events.toLocaleString(appLocale())}</td>
                                                <td className="sa-table__num">{h.sessions.toLocaleString(appLocale())}</td>
                                                <td className="sa-table__bar">
                                                    <MiniBar value={h.events} max={maxHost} color="rgba(192,159,83,0.6)" />
                                                </td>
                                            </tr>
                                        ))}
                                        {!data?.hosts?.length && (
                                            <tr><td colSpan={4} style={{ color: "rgba(130,130,130,0.55)", fontSize: "0.8rem" }}>No data yet</td></tr>
                                        )}
                                    </tbody>
                                </table>
                            </div>

                        </div>
                    )}

                    {/* Moved here from Overview (Home now shows insights only) */}
                    {showData && <OutboundClicksPanel data={data} />}
                    {!loading && data?.history?.wholePeriod && (
                        <div className="sa-panel sa-history">
                            <h3 className="sa-panel__title">{t("Before Intastellar Analytics")}</h3>
                            <HistoryNote history={data.history} />
                            <HistoryTables history={data.history} />
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
