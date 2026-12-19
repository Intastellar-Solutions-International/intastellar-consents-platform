const { useState, useEffect, useContext, useMemo } = React;
const useParams = window.ReactRouterDOM.useParams;
const useHistory = window.ReactRouterDOM.useHistory;
const Link = window.ReactRouterDOM.Link;
import { DomainContext } from "../../App.js";
import {
    useSyncDomainFromRoute, isCombinedOrClearDomain, analyticsSearchConsolePath,
} from "../../Functions/domainPathSegments.js";
import StickyPageTitle from "../../Components/Header/Sticky/index.js";
import Authentication from "../../Authentication/Auth.js";
import { ScannerHost } from "../../API/host.js";
import { toIsoDate, KpiCard, formatPercent, useCompareRange, useShowsRevenue } from "./_shared.js";
import { IconTrendingUp, IconGlobe, IconTarget } from "./Icons.js";
import TrendLineChart from "./TrendLineChart.js";
import StatusBadge from "./components/StatusBadge.js";
import searchConsoleLogo from "../../Components/Header/icons/search-console.svg";
import "./Analytics.css";
import { appLocale } from "../../Functions/format.js";
import { t } from "../../i18n/index.js";
import { useSearchKeywords, KeywordsView, LandingPagesView } from "./SearchKeywords.js";

const VERDICT_STATUS = { PASS: "good", FAIL: "bad", PARTIAL: "warn", NEUTRAL: "neutral" };
const VERDICT_LABEL  = { PASS: "Indexed", FAIL: "Not indexed", PARTIAL: "Partial", NEUTRAL: "Neutral" };

const SECTIONS = [
    { key: "overview",    label: "Overview" },
    { key: "keywords",    label: t("Conversions by keyword") },
    { key: "landing",     label: t("Landing pages") },
    { key: "performance", label: "Queries & Pages" },
    { key: "coverage",    label: "Indexing Coverage" },
];

/*
 * Search Console connection + daily clicks/impressions/position fetch —
 * same two-step shape as GoogleAnalytics.js's useGa4Report (check
 * ad-connections for a live account, then pull the cached/live daily rows),
 * plus topQueries/topPages which ad-daily-data.js only populates for this
 * platform (fetched live there, see that file's fetchGSCDimension doc
 * comment for why those aren't cached the way the daily trend is).
 */
function useGscReport(domain, fromDate, toDate) {
    const [state, setState] = useState({
        checked: false, connected: false, rows: null,
        topQueries: null, topPages: null, topCountries: null, topDevices: null,
        topQueriesByPage: null, indexingStatus: null, loading: false,
    });

    useEffect(() => {
        if (!domain) { setState(s => ({ ...s, checked: false })); return; }
        const authToken = Authentication.getToken();
        const orgId = Authentication.getOrganisation();
        if (!authToken || !orgId) return;
        const fromYmd = toIsoDate(fromDate);
        const toYmd2 = toIsoDate(toDate);

        let cancelled = false;
        setState(s => ({ ...s, loading: true }));
        const headers = { Authorization: authToken, Organisation: String(orgId) };

        fetch(`${ScannerHost}/api/ad-connections?domain=${encodeURIComponent(domain)}`, { headers })
            .then(r => r.ok ? r.json() : null)
            .then(data => {
                if (cancelled) return null;
                const hasGsc = (data?.connections || []).some(c => c.platform === "google_search_console" && c.account_id);
                if (!hasGsc) {
                    setState({
                        checked: true, connected: false, rows: null,
                        topQueries: null, topPages: null, topCountries: null, topDevices: null,
                        topQueriesByPage: null, indexingStatus: null, loading: false,
                    });
                    return null;
                }
                const qs = `platform=google_search_console&domain=${encodeURIComponent(domain)}&fromDate=${fromYmd}&toDate=${toYmd2}`;
                return fetch(`${ScannerHost}/api/ad-daily-data?${qs}`, { headers }).then(r => r.ok ? r.json() : null);
            })
            .then(daily => {
                if (cancelled || !daily) return;
                setState({
                    checked: true,
                    connected: true,
                    rows: daily.rows || [],
                    topQueries: daily.topQueries || [],
                    topPages: daily.topPages || [],
                    topCountries: daily.countryBreakdown || [],
                    topDevices: daily.deviceBreakdown || [],
                    topQueriesByPage: daily.topQueriesByPage || [],
                    indexingStatus: daily.indexingStatus || [],
                    loading: false,
                });
            })
            .catch(() => { if (!cancelled) setState(s => ({ ...s, checked: true, loading: false })); });

        return () => { cancelled = true; };
    }, [domain, fromDate, toDate]); // eslint-disable-line react-hooks/exhaustive-deps

    return state;
}

function DimensionTable({ icon, title, rows, keyLabel }) {
    return (
        <div className="sa-panel">
            <h3 className="sa-panel__title">{icon} {title}</h3>
            <table className="sa-table">
                <thead>
                    <tr>
                        <th>{keyLabel}</th>
                        <th className="sa-table__num">Clicks</th>
                        <th className="sa-table__num">Impressions</th>
                        <th className="sa-table__num">CTR</th>
                        <th className="sa-table__num">Avg. position</th>
                    </tr>
                </thead>
                <tbody>
                    {(rows || []).map((r, i) => (
                        <tr key={i}>
                            <td className="sa-table__path" title={r.key}>{r.key}</td>
                            <td className="sa-table__num">{r.clicks.toLocaleString(appLocale())}</td>
                            <td className="sa-table__num">{r.impressions.toLocaleString(appLocale())}</td>
                            <td className="sa-table__num">{formatPercent(r.ctr * 100)}</td>
                            <td className="sa-table__num">{r.position.toLocaleString(appLocale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 })}</td>
                        </tr>
                    ))}
                    {!rows?.length && (
                        <tr><td colSpan={5} style={{ color: "rgba(130,130,130,0.55)", fontSize: "0.8rem" }}>No data for this period</td></tr>
                    )}
                </tbody>
            </table>
        </div>
    );
}

// Query+page combined — two keys per row (query, page) instead of
// DimensionTable's one, so you can see which specific query drove clicks to
// which specific page, rather than two disconnected top-10 lists.
function QueryPageTable({ icon, title, rows }) {
    return (
        <div className="sa-panel">
            <h3 className="sa-panel__title">{icon} {title}</h3>
            <table className="sa-table">
                <thead>
                    <tr>
                        <th>Query</th>
                        <th>Page</th>
                        <th className="sa-table__num">Clicks</th>
                        <th className="sa-table__num">Impressions</th>
                        <th className="sa-table__num">CTR</th>
                        <th className="sa-table__num">Avg. position</th>
                    </tr>
                </thead>
                <tbody>
                    {(rows || []).map((r, i) => (
                        <tr key={i}>
                            <td title={r.keys?.[0]}>{r.keys?.[0] || "—"}</td>
                            <td className="sa-table__path" title={r.keys?.[1]}>{r.keys?.[1] || "—"}</td>
                            <td className="sa-table__num">{r.clicks.toLocaleString(appLocale())}</td>
                            <td className="sa-table__num">{r.impressions.toLocaleString(appLocale())}</td>
                            <td className="sa-table__num">{formatPercent(r.ctr * 100)}</td>
                            <td className="sa-table__num">{r.position.toLocaleString(appLocale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 })}</td>
                        </tr>
                    ))}
                    {!rows?.length && (
                        <tr><td colSpan={6} style={{ color: "rgba(130,130,130,0.55)", fontSize: "0.8rem" }}>No data for this period</td></tr>
                    )}
                </tbody>
            </table>
        </div>
    );
}

// Indexing status — a different category from every other panel on this
// page: technical SEO health (is Google actually able to index this page,
// and why/why not) rather than search performance. Only covers the top
// pages by clicks (see fetchGSCIndexingStatus's doc comment in
// api/ad-daily-data.js for why this can't cover the whole site).
function IndexingStatusPanel({ icon, rows }) {
    return (
        <div className="sa-panel">
            <h3 className="sa-panel__title">{icon} Indexing status
                <span className="sa-panel__consent-note">top pages by clicks</span>
            </h3>
            <table className="sa-table">
                <thead>
                    <tr>
                        <th>Page</th>
                        <th>Status</th>
                        <th>Last crawled</th>
                    </tr>
                </thead>
                <tbody>
                    {(rows || []).map((r, i) => (
                        <tr key={i}>
                            <td className="sa-table__path" title={r.url}>{r.url}</td>
                            <td>
                                <StatusBadge
                                    status={VERDICT_STATUS[r.verdict] || "neutral"}
                                    label={VERDICT_LABEL[r.verdict] || r.coverageState || "Unknown"}
                                />
                            </td>
                            <td>{r.lastCrawlTime ? new Date(r.lastCrawlTime).toLocaleDateString(appLocale()) : "—"}</td>
                        </tr>
                    ))}
                    {!rows?.length && (
                        <tr><td colSpan={3} style={{ color: "rgba(130,130,130,0.55)", fontSize: "0.8rem" }}>No indexing data available</td></tr>
                    )}
                </tbody>
            </table>
        </div>
    );
}

// Full-site indexing coverage — unlike useGscReport above, this isn't
// scoped to the selected date range (coverage is a rolling, always-current
// snapshot maintained by api/cron-gsc-index-coverage.js, not a per-period
// metric), so it only re-fetches on domain/verdict-filter change.
function useGscCoverage(domain, verdict) {
    const [state, setState] = useState({ checked: false, connected: false, summary: null, rows: null, loading: false });

    useEffect(() => {
        if (!domain) { setState(s => ({ ...s, checked: false })); return; }
        const authToken = Authentication.getToken();
        const orgId = Authentication.getOrganisation();
        if (!authToken || !orgId) return;

        let cancelled = false;
        setState(s => ({ ...s, loading: true }));
        const headers = { Authorization: authToken, Organisation: String(orgId) };
        const qs = new URLSearchParams({ domain, ...(verdict ? { verdict } : {}) }).toString();

        fetch(`${ScannerHost}/api/gsc-index-coverage?${qs}`, { headers })
            .then(r => r.ok ? r.json() : null)
            .then(data => {
                if (cancelled || !data) return;
                setState({
                    checked: true,
                    connected: !!data.connected,
                    summary: data.summary || null,
                    rows: data.rows || [],
                    loading: false,
                });
            })
            .catch(() => { if (!cancelled) setState(s => ({ ...s, checked: true, loading: false })); });

        return () => { cancelled = true; };
    }, [domain, verdict]);

    return state;
}

function CoverageSummary({ summary }) {
    return (
        <div className="sa-kpi-row">
            <KpiCard icon={<IconGlobe />} label="Tracked URLs" value={summary.total.toLocaleString(appLocale())} />
            <KpiCard icon={<IconTarget />} label="Indexed" value={summary.indexed.toLocaleString(appLocale())} />
            <KpiCard icon={<IconTarget />} label="Not indexed" value={summary.notIndexed.toLocaleString(appLocale())} />
            <KpiCard icon={<IconTrendingUp />} label="Pending check" value={summary.pending.toLocaleString(appLocale())} />
        </div>
    );
}

function CoverageTable({ rows, verdict, setVerdict }) {
    return (
        <div className="sa-panel">
            <h3 className="sa-panel__title">
                <IconGlobe className="sa-icon" /> All tracked pages
                <select
                    className="sa-select"
                    style={{ marginLeft: "auto" }}
                    value={verdict}
                    onChange={e => setVerdict(e.target.value)}
                >
                    <option value="">All statuses</option>
                    <option value="PASS">Indexed</option>
                    <option value="FAIL">Not indexed</option>
                    <option value="PARTIAL">Partial</option>
                    <option value="NEUTRAL">Neutral</option>
                </select>
            </h3>
            <table className="sa-table">
                <thead>
                    <tr>
                        <th>Page</th>
                        <th>Status</th>
                        <th>Last crawled</th>
                        <th>Last checked</th>
                    </tr>
                </thead>
                <tbody>
                    {(rows || []).map((r, i) => (
                        <tr key={i}>
                            <td className="sa-table__path" title={r.url}>{r.url}</td>
                            <td>
                                {r.checkedAt ? (
                                    <StatusBadge
                                        status={VERDICT_STATUS[r.verdict] || "neutral"}
                                        label={VERDICT_LABEL[r.verdict] || r.coverageState || "Unknown"}
                                    />
                                ) : (
                                    <StatusBadge status="neutral" label="Pending check" />
                                )}
                            </td>
                            <td>{r.lastCrawlTime ? new Date(r.lastCrawlTime).toLocaleDateString(appLocale()) : "—"}</td>
                            <td>{r.checkedAt ? new Date(r.checkedAt).toLocaleDateString(appLocale()) : "—"}</td>
                        </tr>
                    ))}
                    {!rows?.length && (
                        <tr><td colSpan={4} style={{ color: "rgba(130,130,130,0.55)", fontSize: "0.8rem" }}>No pages match this filter</td></tr>
                    )}
                </tbody>
            </table>
        </div>
    );
}

export default function SearchConsole() {
    document.title = "Search Console | Intastellar Analytics";

    const { handle, section: sectionParam } = useParams();
    const history = useHistory();
    const [globalDomain, setGlobalDomain] = useContext(DomainContext);
    useSyncDomainFromRoute(handle, setGlobalDomain);

    const domain = useMemo(() => {
        if (isCombinedOrClearDomain(globalDomain)) return null;
        return String(globalDomain || "").trim().toLowerCase();
    }, [globalDomain]);

    const section = SECTIONS.some(s => s.key === sectionParam) ? sectionParam : "overview";

    const [getLastDays, setLastDays] = useState(30);
    const [fromDate, setFromDate] = useState(() => {
        const d = new Date(); d.setDate(d.getDate() - 30); return d;
    });
    const [toDate, setToDate] = useState(() => new Date());

    const gsc = useGscReport(domain, fromDate, toDate);

    // Search Console × analytics: only fetched on the two views that use it
    const linked = useSearchKeywords(domain, fromDate, toDate, section === "keywords" || section === "landing");
    const showRevenue = useShowsRevenue(domain);

    const [coverageVerdict, setCoverageVerdict] = useState("");
    const coverage = useGscCoverage(domain, coverageVerdict);

    // Avg position must be weighted by each day's impressions, not a flat
    // average across days — a day with 10 impressions at position 40 and a
    // day with 10,000 impressions at position 4 should read close to 4, not
    // 22. Matches the same weighting api/ad-daily-data.js / _ad-platform-
    // fetch.js's doc comments call for when aggregating this metric.
    const totals = useMemo(() => {
        const rows = gsc.rows || [];
        const clicks = rows.reduce((s, r) => s + (r.clicks || 0), 0);
        const impressions = rows.reduce((s, r) => s + (r.impressions || 0), 0);
        const positionWeightSum = rows.reduce((s, r) => s + ((r.avgPosition || 0) * (r.impressions || 0)), 0);
        return {
            clicks,
            impressions,
            ctr: impressions > 0 ? (clicks / impressions) * 100 : null,
            avgPosition: impressions > 0 ? positionWeightSum / impressions : null,
        };
    }, [gsc.rows]);

    const trendData = useMemo(() => (gsc.rows || []).map(r => ({ date: r.date, num: r.clicks })), [gsc.rows]);

    // Compare-to-previous-period header wiring (Phase 3, docs/design-audit-plan.md).
    const compare = useCompareRange();

    return (
        <div style={{ flex: "1", minWidth: 0 }}>
            <StickyPageTitle
                className="sa-sticky-header"
                title="Search Console"
                titleLogo={searchConsoleLogo}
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
                    {!domain && (
                        <p className="sa-notice">Select a domain in the header to view Search Console data.</p>
                    )}

                    {domain && (
                        <div className="sa-gsc-stack">
                            {gsc.checked && !gsc.connected && (
                                <div className="sa-setup">
                                    <div className="sa-setup__icon"><IconGlobe /></div>
                                    <h3 className="sa-setup__title">No Search Console property connected for <strong>{domain}</strong></h3>
                                    <p className="sa-setup__body">
                                        Connect a verified property to see organic search clicks, impressions, and ranking here.
                                    </p>
                                    <Link className="sa-setup__gen-btn" to={`/settings/ad-connections?site=${encodeURIComponent(domain)}`}>
                                        Connect Search Console
                                    </Link>
                                </div>
                            )}

                            {(gsc.connected || gsc.loading) && (
                                <div className="sa-conv-layout">
                                    <nav className="sa-conv-submenu" aria-label="Search Console view">
                                        <ul className="sa-conv-submenu__list">
                                            {SECTIONS.map(s => (
                                                <li key={s.key} className="sa-conv-submenu__item">
                                                    <button
                                                        type="button"
                                                        className={"sa-conv-submenu__link" + (section === s.key ? " --active" : "")}
                                                        onClick={() => history.push(analyticsSearchConsolePath(domain, s.key))}
                                                    >
                                                        {s.label}
                                                    </button>
                                                </li>
                                            ))}
                                        </ul>
                                    </nav>

                                    <div className="sa-conv-submenu-content">
                                        {section === "overview" && (
                                            <>
                                                <div className="sa-kpi-row">
                                                    <KpiCard icon={<IconTarget />} label="Clicks" value={totals.clicks.toLocaleString(appLocale())} />
                                                    <KpiCard icon={<IconTrendingUp />} label="Impressions" value={totals.impressions.toLocaleString(appLocale())} />
                                                    <KpiCard icon={<IconTarget />} label="Avg. CTR" value={totals.ctr != null ? formatPercent(totals.ctr) : "—"} />
                                                    <KpiCard icon={<IconTrendingUp />} label="Avg. position" value={totals.avgPosition != null ? totals.avgPosition.toLocaleString(appLocale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : "—"} />
                                                </div>

                                                <div className="sa-panel">
                                                    <h3 className="sa-panel__title"><IconTrendingUp className="sa-icon" /> Clicks over time</h3>
                                                    <TrendLineChart data={trendData} fromDate={fromDate} toDate={toDate} title="Clicks" height={220} />
                                                </div>

                                                <DimensionTable icon={<IconTarget className="sa-icon" />} title="Top queries" rows={gsc.topQueries} keyLabel="Query" />
                                                <DimensionTable icon={<IconGlobe className="sa-icon" />} title="Top pages" rows={gsc.topPages} keyLabel="Page" />
                                            </>
                                        )}

                                        {section === "keywords" && <KeywordsView state={linked} showRevenue={showRevenue} />}
                                        {section === "landing" && <LandingPagesView state={linked} showRevenue={showRevenue} />}

                                        {section === "performance" && (
                                            <>
                                                <DimensionTable icon={<IconGlobe className="sa-icon" />} title="Top countries" rows={gsc.topCountries} keyLabel="Country" />
                                                <DimensionTable icon={<IconTarget className="sa-icon" />} title="Top devices" rows={gsc.topDevices} keyLabel="Device" />
                                                <QueryPageTable icon={<IconTarget className="sa-icon" />} title="Queries by page" rows={gsc.topQueriesByPage} />
                                            </>
                                        )}

                                        {section === "coverage" && (
                                            <>
                                                {coverage.summary && coverage.summary.total > 0 ? (
                                                    <>
                                                        <CoverageSummary summary={coverage.summary} />
                                                        <CoverageTable rows={coverage.rows} verdict={coverageVerdict} setVerdict={setCoverageVerdict} />
                                                    </>
                                                ) : (
                                                    <>
                                                        <p className="sa-notice">
                                                            Full-site coverage is still being gathered — a daily background
                                                            crawl discovers your sitemap's URLs and inspects a batch of them
                                                            each day, so this fills in over the next several days. Meanwhile,
                                                            here's a live check of your current top pages by clicks:
                                                        </p>
                                                        <IndexingStatusPanel icon={<IconGlobe className="sa-icon" />} rows={gsc.indexingStatus} />
                                                    </>
                                                )}
                                            </>
                                        )}
                                    </div>
                                </div>
                            )}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
