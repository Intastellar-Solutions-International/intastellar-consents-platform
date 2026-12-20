const { useState, useCallback } = React;
import StickyPageTitle from "../../Components/Header/Sticky/index.js";
import LiveActivityMap from "./LiveActivityMap.js";
import LiveVisitorDrawer, { countryName } from "./LiveVisitorDrawer.js";
import { useAnalyticsPageChrome, useSiteConfig, useLiveData, formatCurrency, timeAgo, LiveActivityBars, LiveBotNote } from "./_shared.js";
import "./Analytics.css";
import { appLocale } from "../../Functions/format.js";
import { t } from "../../i18n/index.js";
import { analyticsPath } from "../../Functions/domainPathSegments.js";
import { PlatformLabel } from "./AdPlatformMark.js";
import "./AdPlatforms.css";
const Link = window.ReactRouterDOM.Link;

/** Ad visits arriving and the conversions from them, in the live window. */
export function LiveCampaigns({ ad, domain }) {
    const platforms = ad?.platforms || [];
    const campaigns = ad?.campaigns || [];
    const untagged = platforms.reduce((s, p) => s + p.untagged, 0);
    const n = (v) => v.toLocaleString(appLocale());
    return (
        <div className="sa-live sa-liveview__card">
            <div className="sa-live__body sa-liveview__card-body">
                <p className="sa-live__section-title">
                    {t("Ad campaigns right now")}
                    <Link className="sa-live__conv-total" to={`${analyticsPath(domain)}/ad-spend`}>{t("Ad platforms →")}</Link>
                </p>
                {platforms.length === 0 ? (
                    <p className="sa-live__conv-empty">{t("No visitors from ads in the last 30 minutes")}</p>
                ) : (
                    <>
                        <div className="sa-live__conv-list">
                            {platforms.map((p) => (
                                <div key={p.platform} className="sa-live__conv-row">
                                    <span className="sa-live__conv-label"><PlatformLabel platform={p.platform} /></span>
                                    <div className="sa-live__conv-right">
                                        <span className="sa-live__conv-value">{p.visits === 1 ? t("1 visit") : t("{n} visits", { n: n(p.visits) })}</span>
                                        <span className="sa-live__conv-count">{p.conversions === 1 ? t("1 conversion") : t("{n} conversions", { n: n(p.conversions) })}</span>
                                    </div>
                                </div>
                            ))}
                        </div>
                        {campaigns.length > 0 && (
                            <table className="sa-table" style={{ marginTop: "var(--space-3)" }}>
                                <thead><tr>
                                    <th scope="col">{t("Campaign")}</th>
                                    <th scope="col" className="sa-table__num">{t("Visits")}</th>
                                    <th scope="col" className="sa-table__num">{t("Conversions")}</th>
                                </tr></thead>
                                <tbody>
                                    {campaigns.map((c) => (
                                        <tr key={`${c.platform}|${c.campaign}`}>
                                            <td className="sa-table__path" title={c.campaign}><PlatformLabel platform={c.platform}>{c.campaign}</PlatformLabel></td>
                                            <td className="sa-table__num">{n(c.visits)}</td>
                                            <td className="sa-table__num">{n(c.conversions)}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        )}
                        {untagged > 0 && (
                            <p className="sa-live__conv-empty" style={{ marginTop: "var(--space-2)" }}>
                                {untagged === 1
                                    ? t("1 ad visit has no campaign name: the visitor didn't accept statistics cookies, or the ad has no campaign tag.")
                                    : t("{n} ad visits have no campaign name: the visitors didn't accept statistics cookies, or the ads have no campaign tag.", { n: n(untagged) })}
                            </p>
                        )}
                    </>
                )}
            </div>
        </div>
    );
}

/**
 * Dedicated Live View page — docs/design-audit-plan.md Phase 4. The
 * embedded Overview widget (LivePanel, index.js) is deliberately minimal
 * now (hero number, sparkline, top-5 countries); everything it used to
 * carry — the full sparkline + 2x2 KPI grid, the recent-events feed,
 * conversions, cross-site hosts — lives here instead, alongside a large
 * map hero. The map is LiveActivityMap (not AnalyticsWorldMap) — the user
 * asked for this page's map to match the Compliance section's full-bleed,
 * muted-slate-on-near-black style (ComplianceFlowMap.js) rather than the
 * gold-choropleth svgMap style Overview/Audience use. Polls the same
 * /api/analytics-live endpoint via the shared useLiveData() hook
 * (_shared.js) — no separate data source from the widget.
 */
export default function LiveView() {
    document.title = "Live View | Intastellar Analytics";

    const { domain } = useAnalyticsPageChrome();
    const siteConfig = useSiteConfig(domain);
    const { data, countdown } = useLiveData(domain, siteConfig?.id);
    const [openSession, setOpenSession] = useState(null);
    const closeVisitor = useCallback(() => setOpenSession(null), []);

    const mapCountries = data?.countries || [];
    const consentPct = data?.total > 0 ? Math.round((data.full / data.total) * 100) : 0;

    return (
        <div style={{ flex: "1", minWidth: 0 }}>
            <StickyPageTitle className="sa-sticky-header" title="Live View" />
            <div className="dashboard-content">
                <div className="sa-page">
                    {!domain && (
                        <p className="sa-notice">Select a domain in the header to view live activity.</p>
                    )}
                    {domain && !data && <p className="sa-notice">Loading&hellip;</p>}
                    {domain && data?.noSiteKey && (
                        <p className="sa-notice">No analytics set up for this domain yet.</p>
                    )}

                    {domain && data && !data.noSiteKey && (
                        <div className="sa-liveview">
                            <div className="sa-liveview__status">
                                <span className="sa-live__dot" />
                                <span className="sa-liveview__status-text">
                                    <strong>{data.sessions.toLocaleString(appLocale())}</strong> active user{data.sessions !== 1 ? "s" : ""} right now
                                </span>
                                <span className="sa-live__countdown">refreshing in {countdown}s</span>
                            </div>

                            <div className="sa-liveview__map-hero">
                                <LiveActivityMap countries={mapCountries} />
                                {mapCountries.length === 0 && (
                                    <p className="sa-liveview__map-empty">No active countries right now.</p>
                                )}
                            </div>

                            <div className="sa-liveview__grid">
                                <div className="sa-live sa-liveview__card">
                                    <div className="sa-live__body sa-liveview__card-body">
                                        <LiveActivityBars perMinute={data.perMinute} perMinuteUsers={data.perMinuteUsers} />
                                        <LiveBotNote data={data} />

                                        <div className="sa-live__kpis">
                                            <div className="sa-live__kpi">
                                                <span className="sa-live__kpi-label">Events</span>
                                                <span className="sa-live__kpi-value">{data.total.toLocaleString(appLocale())}</span>
                                                <span className="sa-live__kpi-sub">{data.minimal}m · {data.full}f</span>
                                            </div>
                                            <div className="sa-live__kpi">
                                                <span className="sa-live__kpi-label">Sessions</span>
                                                <span className="sa-live__kpi-value">{data.sessions.toLocaleString(appLocale())}</span>
                                                <span className="sa-live__kpi-sub">consent-gated</span>
                                            </div>
                                            <div className="sa-live__kpi sa-live__kpi--consent" style={{ '--cpct': consentPct + '%' }}>
                                                <span className="sa-live__kpi-label">Consent</span>
                                                <span className="sa-live__kpi-value">{consentPct}%</span>
                                                <span className="sa-live__kpi-sub">this window</span>
                                            </div>
                                            <div className="sa-live__kpi">
                                                <span className="sa-live__kpi-label">Top pages</span>
                                                <span className="sa-live__kpi-value">{data.topPages?.length || 0}</span>
                                                <span className="sa-live__kpi-sub">active now</span>
                                            </div>
                                        </div>
                                    </div>
                                </div>

                                <div className="sa-live sa-liveview__card">
                                    <div className="sa-live__body sa-liveview__card-body">
                                        <p className="sa-live__section-title">Recent events</p>
                                        <div className="sa-live__feed">
                                            {(data.recent || []).map((e, i) => (
                                                <div key={i} className={"sa-live__event" + (e.eventName ? " sa-live__event--custom" : "")}>
                                                    <span className="sa-live__event-path" title={e.host ? `${e.host}${e.path}` : e.path}>
                                                        {e.eventName
                                                            ? <span className="sa-live__event-name">{e.eventName.replace(/_/g, " ")}</span>
                                                            : <>{e.host && e.host !== domain ? `${e.host}` : ""}{e.path}</>
                                                        }
                                                    </span>
                                                    <div className="sa-live__event-meta">
                                                        {e.country && <span className="sa-live__event-flag">{e.country}</span>}
                                                        <span className={"sa-live__event-level sa-live__event-level--" + e.level}>
                                                            {e.level}
                                                        </span>
                                                        <span className="sa-live__event-time">{timeAgo(e.at)}</span>
                                                    </div>
                                                </div>
                                            ))}
                                            {!data.recent?.length && !data.trackerMismatch && (
                                                <p style={{ color: "rgba(130,130,130,0.55)", fontSize: "0.8rem", margin: 0 }}>No events yet</p>
                                            )}
                                            {data.trackerMismatch && (
                                                <p className="sa-live__mismatch">
                                                    Tracker is sending events under a different site key — the script tag on <strong>{domain}</strong> likely has a stale or wrong <code>data-site</code> value. Check Analytics Settings → Script.
                                                </p>
                                            )}
                                        </div>
                                    </div>
                                </div>

                                <div className="sa-live sa-liveview__card">
                                    <div className="sa-live__body sa-liveview__card-body">
                                        <p className="sa-live__section-title">Active visitors</p>
                                        <div className="sa-live__feed">
                                            {(data.activeVisitors || []).map(v => {
                                                const path = <span className="sa-live__event-path" title={v.host ? `${v.host}${v.path}` : v.path}>
                                                    {v.host && v.host !== domain ? `${v.host}` : ""}{v.path}
                                                </span>;
                                                const meta = <div className="sa-live__event-meta">
                                                    {v.country && <span className="sa-live__event-flag" title={[v.regionName, countryName(v.country)].filter(Boolean).join(", ")}>{v.regionName ? `${v.regionName}, ${v.country}` : v.country}</span>}
                                                    {v.device && <span className="sa-live__event-flag">{v.device}</span>}
                                                    <span className={"sa-live__event-level sa-live__event-level--" + (v.fullConsent ? "full" : "minimal")}>
                                                        {v.fullConsent ? "full" : "no consent"}
                                                    </span>
                                                    <span className="sa-live__event-time">{timeAgo(v.at)}</span>
                                                </div>;
                                                // Visitors without statistics consent stay an anonymous row —
                                                // no profile exists for them (see api/analytics-live.js).
                                                if (!v.fullConsent) {
                                                    return <div key={v.sessionId} className="sa-live__event sa-live__event--anonymous">{path}{meta}</div>;
                                                }
                                                const detail = [
                                                    v.isNew === false ? "Returning" : v.isNew ? "New visitor" : null,
                                                    v.source?.clickIds?.length
                                                        ? [v.source.clickIds[0], v.source.utmCampaign].filter(Boolean).join(" · ")
                                                        : v.source?.channel && (v.source.referrer && v.source.channel !== "Direct" ? `${v.source.channel} · ${v.source.referrer}` : v.source.channel),
                                                    !v.source?.clickIds?.length && v.source?.channel === "Paid" && v.source.utmCampaign,
                                                    v.browser,
                                                    `${v.pages} page${v.pages !== 1 ? "s" : ""}`,
                                                ].filter(Boolean).join(" · ");
                                                return (
                                                    <button key={v.sessionId} type="button" className="sa-live__event sa-live__visitor"
                                                        onClick={() => setOpenSession(v.sessionId)} aria-label={`Show details for visitor on ${v.path}`}>
                                                        {path}{meta}
                                                        <span className="sa-live__visitor-detail">{detail} — view details →</span>
                                                    </button>
                                                );
                                            })}
                                            {!data.activeVisitors?.length && (
                                                <p style={{ color: "rgba(130,130,130,0.55)", fontSize: "0.8rem", margin: 0 }}>No active visitors right now</p>
                                            )}
                                        </div>
                                    </div>
                                </div>

                                <div className="sa-live sa-liveview__card">
                                    <div className="sa-live__body sa-liveview__card-body">
                                        <p className="sa-live__section-title">
                                            Conversions
                                            {data.conversions?.length > 0 && (
                                                <span className="sa-live__conv-total">
                                                    {data.conversions.reduce((s, c) => s + c.count, 0)} total
                                                </span>
                                            )}
                                        </p>
                                        {data.conversions?.length > 0 ? (
                                            <div className="sa-live__conv-list">
                                                {data.conversions.map(c => (
                                                    <div key={c.name} className="sa-live__conv-row">
                                                        <span className="sa-live__conv-label" title={c.name}>{c.label}</span>
                                                        <div className="sa-live__conv-right">
                                                            {c.valueCents != null && (
                                                                <span className="sa-live__conv-value">
                                                                    {formatCurrency(c.valueCents, c.currency || "EUR", { cents: true })}
                                                                </span>
                                                            )}
                                                            <span className="sa-live__conv-count">{c.count}×</span>
                                                        </div>
                                                    </div>
                                                ))}
                                            </div>
                                        ) : (
                                            <p className="sa-live__conv-empty">No conversions in this window</p>
                                        )}
                                    </div>
                                </div>

                                <LiveCampaigns ad={data.adCampaigns} domain={domain} />

                                {data.topHosts && data.topHosts.length > 1 && (
                                    <div className="sa-live sa-liveview__card">
                                        <div className="sa-live__body sa-liveview__card-body">
                                            <p className="sa-live__section-title">Cross-site hosts</p>
                                            <table className="sa-table">
                                                <tbody>
                                                    {data.topHosts.map(h => (
                                                        <tr key={h.host}>
                                                            <td className="sa-table__path" title={h.host}>{h.host}</td>
                                                            <td className="sa-table__num">{h.views}</td>
                                                        </tr>
                                                    ))}
                                                </tbody>
                                            </table>
                                        </div>
                                    </div>
                                )}
                            </div>
                        </div>
                    )}
                </div>
            </div>
            {openSession && (
                <LiveVisitorDrawer
                    siteKey={siteConfig?.id}
                    domain={domain}
                    sessionId={openSession}
                    refreshKey={data?.asOf}
                    onClose={closeVisitor}
                />
            )}
        </div>
    );
}
