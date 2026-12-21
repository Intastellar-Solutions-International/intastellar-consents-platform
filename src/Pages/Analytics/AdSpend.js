const { useState, useEffect, useContext, useMemo, useCallback } = React;
const useParams = window.ReactRouterDOM.useParams;
const Link = window.ReactRouterDOM.Link;
const useHistory = window.ReactRouterDOM.useHistory;
const useLocation = window.ReactRouterDOM.useLocation;
import { DomainContext } from "../../App.js";
import {
    useSyncDomainFromRoute, isCombinedOrClearDomain, toDomainsApiHeader, consentsDomainFromRoute, reportsPath,
} from "../../Functions/domainPathSegments.js";
import { ScannerHost } from "../../API/host.js";
import StickyPageTitle from "../../Components/Header/Sticky/index.js";
import {
    authHeaders, toIsoDate, KpiCard, MiniBar, formatCurrency, formatCount, formatPercent,
    useCompareRange, usePrevRange, pctChange,
} from "./_shared.js";
import { IconCash, IconTarget, IconGlobe, IconTrendingUp } from "./Icons.js";
import DataSource from "../../Components/DataSource/index.js";
import "./Analytics.css";
import RelatedPages from "../../Components/RelatedPages/index.js";
import { appLocale } from "../../Functions/format.js";
import { t } from "../../i18n/index.js";
import { PageTabs } from "./GoogleCompare.js";
import { PanelSkeleton } from "./components/Skeleton.js";
import { AD_VIEWS, AdCompareView, useAdCompare } from "./AdPlatforms.js";
import { SpendView } from "./AdSpendView.js";
import { PlatformFilter, filterSpend } from "./AdPlatformMark.js";

const ORDER = ["google_ads", "meta_ads", "microsoft_ads", "linkedin_ads", "openai_ads"];
const PLATFORM_ORDER = (p) => (ORDER.indexOf(p) + 1) || 99;

// Duplicated per-file, same convention as AdConnectionManager.js/MarketingReconciliationPanel.js
// (no shared platform-constants module exists in this codebase).
const PLATFORM_LABELS = {
    google_ads:   "Google Ads",
    meta_ads:     "Meta (Facebook / Instagram)",
    linkedin_ads: "LinkedIn Ads",
    microsoft_ads: "Microsoft Ads",
};

const DISPLAY_CURRENCIES = ["EUR", "USD", "GBP", "DKK", "SEK", "NOK", "CHF"];
const CURRENCY_PREFS_KEY = "ia_ad_display_currency";

function readStoredCurrency() {
    try { return localStorage.getItem(CURRENCY_PREFS_KEY) || "EUR"; } catch { return "EUR"; }
}
function storeDisplayCurrency(c) {
    try { localStorage.setItem(CURRENCY_PREFS_KEY, c); } catch {}
}

function platformLabel(id) {
    return PLATFORM_LABELS[id] || id;
}

// One line per ad platform from cron-ad-sync's results — says what actually
// happened (days added / nothing new / the error) instead of a bare count,
// which used to read "Synced 2 platform(s)" while one had saved nothing.
function summarizeSync(results) {
    const rows = (results || []).filter(r => PLATFORM_LABELS[r.platform]);
    if (!rows.length) return [{ text: t("No ad platforms to sync."), isError: false }];
    return rows.map(r => {
        const label = platformLabel(r.platform);
        switch (r.status) {
            case "synced":     return { text: r.daysSaved === 1 ? t("{platform}: 1 day added", { platform: label }) : t("{platform}: {count} days added", { platform: label, count: formatCount(r.daysSaved) }), isError: false };
            case "no-data":    return { text: t("{platform}: no data returned for this period", { platform: label }), isError: false };
            case "up-to-date": return { text: t("{platform}: up to date", { platform: label }), isError: false };
            case "skipped":    return { text: t("{platform}: outside the platform's history window", { platform: label }), isError: false };
            case "error":      return { text: `${label}: ${r.error || t("sync failed")}`, isError: true };
            default:           return { text: `${label}: ${r.status}`, isError: false };
        }
    });
}

function useAdSpendReport(domainsHeaderValue, fromIso, toIso, displayCurrency, tick = 0) {
    const [data,    setData]    = useState(null);
    const [loading, setLoading] = useState(false);
    const [error,   setError]   = useState(null);

    useEffect(() => {
        let ignore = false;
        setLoading(true);
        setError(null);
        const qs = new URLSearchParams({ from: fromIso, to: toIso, ...(displayCurrency ? { displayCurrency } : {}) }).toString();
        fetch(`${ScannerHost}/api/ad-spend-report?${qs}`, {
            headers: { ...authHeaders(), Domains: domainsHeaderValue },
        })
            .then(async r => {
                if (!r.ok) throw new Error(r.status);
                const json = await r.json();
                if (!ignore) setData({ ...json, fetchedAt: Date.now() });
            })
            .catch(() => { if (!ignore) setError(t("Could not load ad spend data.")); })
            .finally(() => { if (!ignore) setLoading(false); });
        return () => { ignore = true; };
    }, [domainsHeaderValue, fromIso, toIso, displayCurrency, tick]); // eslint-disable-line react-hooks/exhaustive-deps

    return { data, loading, error };
}

// Live per-campaign numbers (api/ad-campaign-report.js) — not cached like
// ad_daily_data, so it's slower and only fetched for a single domain.
function useCampaignReport(domain, fromIso, toIso, displayCurrency, tick = 0) {
    const [data,    setData]    = useState(null);
    const [loading, setLoading] = useState(false);

    useEffect(() => {
        if (!domain) { setData(null); return; }
        let ignore = false;
        setLoading(true);
        const qs = new URLSearchParams({ domain, fromDate: fromIso, toDate: toIso, ...(displayCurrency ? { displayCurrency } : {}) }).toString();
        fetch(`${ScannerHost}/api/ad-campaign-report?${qs}`, { headers: authHeaders() })
            .then(async r => {
                if (!r.ok) throw new Error(r.status);
                if (!ignore) setData(await r.json());
            })
            .catch(() => { if (!ignore) setData({ error: true, platforms: [] }); })
            .finally(() => { if (!ignore) setLoading(false); });
        return () => { ignore = true; };
    }, [domain, fromIso, toIso, displayCurrency, tick]);

    return { data, loading };
}

// Cost-efficiency ratios from raw totals; null where the denominator is 0
// so the UI shows "—" instead of Infinity/NaN.
function efficiency({ spend = 0, clicks = 0, impressions = 0 }) {
    return {
        ctr: impressions > 0 ? (clicks / impressions) * 100 : null,
        cpc: clicks > 0 ? spend / clicks : null,
        cpm: impressions > 0 ? (spend / impressions) * 1000 : null,
    };
}

// Sums a report's platforms into one { spend, clicks, impressions } total.
// Only meaningful when every platform is in the same (display) currency.
function sumPlatforms(platforms) {
    return (platforms || []).reduce((t, p) => ({
        spend:       t.spend + Number(p.amount || 0),
        clicks:      t.clicks + Number(p.clicks || 0),
        impressions: t.impressions + Number(p.impressions || 0),
    }), { spend: 0, clicks: 0, impressions: 0 });
}

const CAMPAIGN_PAGE = 15;

function CampaignTable({ report, loading, isCombined }) {
    const [showAll, setShowAll] = useState(false);

    const rows = useMemo(() => {
        const all = [];
        for (const p of report?.platforms || []) {
            for (const c of p.campaigns || []) {
                // Platforms also list paused/idle campaigns with all-zero metrics
                if (!(c.spend || c.clicks || c.impressions)) continue;
                all.push({ ...c, platform: p.platform });
            }
        }
        return all.sort((a, b) => (b.spend || 0) - (a.spend || 0));
    }, [report]);
    const failed = (report?.platforms || []).filter(p => p.error);
    const maxSpend = Math.max(...rows.map(r => r.spend || 0), 1);
    const visible = showAll ? rows : rows.slice(0, CAMPAIGN_PAGE);

    return (
        <div className="sa-panel sa-as-campaigns">
            <h3 className="sa-panel__title"><IconTarget className="sa-icon" /> {t("Campaigns")}</h3>
            {isCombined ? (
                <p className="sa-as-note">{t("Select a domain to see its campaigns — they're fetched live per ad account.")}</p>
            ) : loading ? (
                <p className="sa-as-note">{t("Loading campaigns from the ad platforms…")}</p>
            ) : report?.error ? (
                <p className="sa-as-note sa-as-note--error">{t("Could not load campaigns.")}</p>
            ) : (
                <>
                    {failed.map(p => (
                        <p key={p.platform} className="sa-as-note sa-as-note--error">
                            {platformLabel(p.platform)}: {p.error}
                        </p>
                    ))}
                    <div className="sa-as-table-scroll">
                        <table className="sa-table">
                            <thead>
                                <tr>
                                    <th>{t("Campaign")}</th>
                                    <th>{t("Platform")}</th>
                                    <th className="sa-table__num">{t("Spend")}</th>
                                    <th className="sa-table__num">{t("Clicks")}</th>
                                    <th className="sa-table__num">{t("Impr.")}</th>
                                    <th className="sa-table__num">CTR</th>
                                    <th className="sa-table__num">CPC</th>
                                    <th className="sa-table__bar" />
                                </tr>
                            </thead>
                            <tbody>
                                {visible.map(c => {
                                    const e = efficiency(c);
                                    return (
                                        <tr key={`${c.platform}:${c.id}`}>
                                            <td className="sa-table__path" title={c.name}>
                                                {c.name}
                                                {c.status && !/^(enabled|active)$/i.test(c.status) && (
                                                    <span className="sa-as-status">{t(String(c.status).toLowerCase())}</span>
                                                )}
                                            </td>
                                            <td className="sa-as-muted">{platformLabel(c.platform)}</td>
                                            <td className="sa-table__num">{formatCurrency(c.spend, c.currency)}</td>
                                            <td className="sa-table__num">{formatCount(c.clicks)}</td>
                                            <td className="sa-table__num">{formatCount(c.impressions)}</td>
                                            <td className="sa-table__num">{formatPercent(e.ctr, 2)}</td>
                                            <td className="sa-table__num">{e.cpc != null ? formatCurrency(e.cpc, c.currency) : "—"}</td>
                                            <td className="sa-table__bar">
                                                <MiniBar value={c.spend || 0} max={maxSpend} />
                                            </td>
                                        </tr>
                                    );
                                })}
                                {!rows.length && (
                                    <tr><td colSpan={8} className="sa-as-muted">{t("No campaigns with activity in this period")}</td></tr>
                                )}
                            </tbody>
                        </table>
                    </div>
                    {rows.length > CAMPAIGN_PAGE && (
                        <button type="button" className="sa-as-more-btn" onClick={() => setShowAll(v => !v)}>
                            {showAll ? t("Show top {count}", { count: CAMPAIGN_PAGE }) : t("Show all {count} campaigns", { count: formatCount(rows.length) })}
                        </button>
                    )}
                </>
            )}
        </div>
    );
}

function AdSpendSetupCard({ domain }) {
    return (
        <div className="sa-setup">
            <div className="sa-setup__icon"><IconCash /></div>
            <h3 className="sa-setup__title">
                {domain ? t("No ad platforms connected for {domain}", { domain }) : t("No ad platforms connected")}
            </h3>
            <p className="sa-setup__body">
                {t("Connect Google Ads, Meta Ads, LinkedIn Ads, or Microsoft Ads to see combined spend, blended CAC, and budget pacing alerts here.")}
            </p>
            <Link className="sa-setup__gen-btn" to={`/settings/ad-connections?site=${encodeURIComponent(domain)}`}>
                {t("Connect an ad account")}
            </Link>
        </div>
    );
}

// Per-channel metric card — a row of clickable KPI tiles (Spend / Clicks /
// Impressions, plus a static Cost-per-click tile) above a shared line chart.
// Clicking a tile makes that metric's line the bold/highlighted one; the
// others stay visible but dimmed. Modeled on Google Ads' own campaign-report
// widget. Each metric is normalized to its own max (0-1) before plotting —
// spend/clicks/impressions live on wildly different scales, so a shared
// literal y-axis would flatten whichever series has the smallest numbers.
// CMP's validated multi-series chart palette (--c-data, --c-data-2,
// --c-data-3 in src/styles/tokens.css), so the three lines stay distinct.
const CHANNEL_METRICS = [
    { key: "spend",       label: "Spend",       color: "rgb(var(--c-data))" },
    { key: "clicks",      label: "Clicks",      color: "rgb(var(--c-data-2))" },
    { key: "impressions", label: "Impressions", color: "rgb(var(--c-data-3))" },
];

function ChannelMetricCard({ platform, currency, totals, daily }) {
    const [active, setActive] = useState("spend");

    const series = useMemo(
        () => daily.map(d => d.byPlatform?.[platform] || { spend: 0, clicks: 0, impressions: 0 }),
        [daily, platform]
    );

    const maxByMetric = useMemo(() => {
        const m = {};
        for (const metric of CHANNEL_METRICS) {
            m[metric.key] = Math.max(...series.map(s => s[metric.key] || 0), 1);
        }
        return m;
    }, [series]);

    const cpc = totals.clicks > 0 ? totals.spend / totals.clicks : null;

    const formatTile = (key, v) => {
        if (key === "spend") return formatCurrency(v, currency);
        return Math.round(v).toLocaleString(appLocale());
    };

    const W = 560, H = 140, PAD = { t: 10, r: 8, b: 8, l: 8 };
    const cW = W - PAD.l - PAD.r, cH = H - PAD.t - PAD.b;

    const pointsFor = (key) => series.map((s, i) => {
        const x = PAD.l + (series.length > 1 ? (i / (series.length - 1)) * cW : cW / 2);
        const y = PAD.t + cH - ((s[key] || 0) / maxByMetric[key]) * cH;
        return `${x},${y}`;
    }).join(" ");

    return (
        <div className="sa-channel-card">
            <h4 className="sa-channel-card__title">{platformLabel(platform)}</h4>
            <div className="sa-channel-card__tiles">
                {CHANNEL_METRICS.map(m => (
                    <button
                        key={m.key}
                        type="button"
                        className={"sa-channel-tile" + (active === m.key ? " sa-channel-tile--active" : "")}
                        style={active === m.key ? { background: m.color } : undefined}
                        onClick={() => setActive(m.key)}
                    >
                        <span className="sa-channel-tile__label">{t(m.label)}</span>
                        <span className="sa-channel-tile__value">{formatTile(m.key, totals[m.key] || 0)}</span>
                    </button>
                ))}
                <div className="sa-channel-tile sa-channel-tile--static">
                    <span className="sa-channel-tile__label">{t("Cost / click")}</span>
                    <span className="sa-channel-tile__value">{cpc != null ? formatCurrency(cpc, currency) : "—"}</span>
                </div>
            </div>
            {series.length ? (
                <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ width: "100%", display: "block" }}>
                    {CHANNEL_METRICS.filter(m => m.key !== active).map(m => (
                        <polyline key={m.key} points={pointsFor(m.key)} fill="none"
                            style={{ stroke: m.color }} strokeOpacity="0.25" strokeWidth="1.5" />
                    ))}
                    {(() => {
                        const m = CHANNEL_METRICS.find(x => x.key === active);
                        // stroke via style: SVG presentation attributes don't resolve var()
                        return <polyline points={pointsFor(active)} fill="none" style={{ stroke: m.color }} strokeWidth="2.5" />;
                    })()}
                </svg>
            ) : (
                <div className="sa-chart sa-chart--empty">{t("No data for this period")}</div>
            )}
        </div>
    );
}

export default function AdSpend() {
    document.title = `${t("Ad platforms")} | Analytics`;

    const { handle } = useParams();
    const history = useHistory();
    const location = useLocation();
    const [globalDomain, setGlobalDomain] = useContext(DomainContext);
    useSyncDomainFromRoute(handle, setGlobalDomain);

    // Resolved directly from the URL :handle during render, not from
    // globalDomain alone — useSyncDomainFromRoute's effect (which corrects
    // globalDomain from the URL) only takes effect on the *next* render, so
    // reading globalDomain directly here could still be the pre-correction
    // value. consentsDomainFromRoute reads the handle synchronously and only
    // falls back to context when there's no handle at all (matching the
    // pattern MarketingReport already uses for the same combined/per-domain
    // toggle).
    const resolvedDomain = consentsDomainFromRoute(handle, globalDomain);
    const isCombined = isCombinedOrClearDomain(resolvedDomain);
    const domainsHeaderValue = useMemo(() => toDomainsApiHeader(resolvedDomain), [resolvedDomain]);
    const domainLabel = isCombined ? null : String(resolvedDomain || "").trim().toLowerCase();

    // Views: the platforms' claims vs. your tracking, and Spend — for one
    // domain or all of them (the comparison then adds up every domain with an
    // ad connection, api/analytics-ad-compare.js).
    const params = new URLSearchParams(location.search);
    const viewParam = params.get("view");
    const view = AD_VIEWS.some((v) => v.key === viewParam) ? viewParam : "overview";
    const openView = (key) => {
        const qs = new URLSearchParams(location.search);
        if (key === "overview") qs.delete("view"); else qs.set("view", key);
        const q = qs.toString();
        history.push(`${location.pathname}${q ? `?${q}` : ""}`);
    };
    // Platform filter: ?platforms= lists the shown ones; absent = all
    const platformsParam = params.get("platforms") || "";
    const setShownPlatforms = (list, all) => {
        const qs = new URLSearchParams(location.search);
        if (!list.length || list.length === all.length) qs.delete("platforms"); else qs.set("platforms", list.join(","));
        const q = qs.toString();
        history.replace(`${location.pathname}${q ? `?${q}` : ""}`);
    };
    // Ours are counted within 7 days of an ad click, the platforms' own way
    const attrWindow = "7d";

    const [getLastDays, setLastDays] = useState(30);
    const [fromDate, setFromDate] = useState(() => {
        const d = new Date(); d.setDate(d.getDate() - 30); return d;
    });
    const [toDate, setToDate] = useState(() => new Date());

    const fromIso = useMemo(() => toIsoDate(fromDate), [fromDate]);
    const toIso   = useMemo(() => toIsoDate(toDate),   [toDate]);

    const [displayCurrency, setDisplayCurrency] = useState(readStoredCurrency);
    const changeCurrency = useCallback(c => { storeDisplayCurrency(c); setDisplayCurrency(c); }, []);

    const [tick, setTick] = useState(0);
    const { data, loading, error } = useAdSpendReport(domainsHeaderValue, fromIso, toIso, displayCurrency, tick);

    // Compare-to-previous-period header wiring (Phase 3, docs/design-audit-plan.md)
    // — same shared hook as every other Analytics page (_shared.js). The
    // previous period defaults to the same-length window right before the
    // selected one; the header's compare control overrides it.
    const compare = useCompareRange();
    const prevRange = usePrevRange(fromDate, toDate, compare);
    const { data: prevData } = useAdSpendReport(domainsHeaderValue, prevRange.fromIso, prevRange.toIso, displayCurrency, tick);
    const compareLabel = compare.compareActive ? t("vs comparison period") : t("vs previous period");

    const { data: campaignData, loading: campaignsLoading } =
        useCampaignReport(null, fromIso, toIso, displayCurrency, tick);
    // One domain: every tab uses the comparison (Spend for conversions per
    // campaign); Spend also compares each campaign's spend with the previous period.
    // Every platform connected (to this domain, or any), whatever the filter
    const allPlatforms = useMemo(() => {
        const set = new Set([
            ...(data?.sync || []).map((s) => s.platform),
            ...(data?.platforms || []).map((p) => p.platform),
        ]);
        return [...set].sort((a, b) => PLATFORM_ORDER(a) - PLATFORM_ORDER(b));
    }, [data]);
    const shownPlatforms = useMemo(() => {
        const wanted = platformsParam.split(",").filter((p) => allPlatforms.includes(p));
        return wanted.length ? wanted : allPlatforms;
    }, [platformsParam, allPlatforms]);
    const filtering = shownPlatforms.length < allPlatforms.length;
    const togglePlatform = (p) => {
        const next = shownPlatforms.includes(p) ? shownPlatforms.filter((x) => x !== p) : allPlatforms.filter((x) => x === p || shownPlatforms.includes(x));
        if (next.length) setShownPlatforms(next, allPlatforms);
    };
    const adCompare = useAdCompare(domainLabel || (isCombined ? "combined view" : null), fromIso, toIso, attrWindow, displayCurrency, tick, filtering ? shownPlatforms.join(",") : "");
    const { data: prevCampaigns } = useCampaignReport(view === "spend" ? domainLabel : null, prevRange.fromIso, prevRange.toIso, displayCurrency, tick);

    // Every amount is in displayCurrency (the API converts), so totals and
    // ratios can be summed across platforms.
    const totals     = useMemo(() => sumPlatforms(data?.platforms), [data]);
    const prevTotals = useMemo(() => sumPlatforms(prevData?.platforms), [prevData]);
    const eff     = efficiency(totals);
    const prevEff = efficiency(prevTotals);
    const cac     = data?.blendedCac?.[0]?.cac ?? null;
    const prevCac = prevData?.blendedCac?.[0]?.cac ?? null;
    const prevByPlatform = useMemo(
        () => new Map((prevData?.platforms || []).map(p => [p.platform, p])),
        [prevData]
    );
    const delta = (cur, prev, invert = false) => {
        const value = pctChange(cur, prev);
        return value == null ? undefined : { value, invert, label: compareLabel };
    };

    const maxPlatform = useMemo(() => Math.max(...(data?.platforms || []).map(p => p.amount), 1), [data]);
    const maxDomain   = useMemo(() => Math.max(...(data?.byDomain  || []).map(d => d.amount), 1), [data]);

    const showData = !loading && data && !data.noConnections;

    const [syncing, setSyncing] = useState(false);
    const [syncMsg, setSyncMsg] = useState(null);

    const handleSync = useCallback(async () => {
        if (!domainLabel || syncing) return;
        setSyncing(true);
        setSyncMsg(null);
        try {
            const qs = new URLSearchParams({ domain: domainLabel, fromDate: fromIso, toDate: toIso }).toString();
            const r = await fetch(`${ScannerHost}/api/cron-ad-sync?${qs}`, { headers: authHeaders() });
            const json = await r.json().catch(() => ({}));
            if (!r.ok) { setSyncMsg([{ text: json.error || t("Sync failed ({status}).", { status: r.status }), isError: true }]); }
            else {
                setSyncMsg(summarizeSync(json.results));
                setTick(t => t + 1);
            }
        } catch { setSyncMsg([{ text: t("Sync failed — check your connection."), isError: true }]); }
        finally { setSyncing(false); }
    }, [domainLabel, syncing, fromIso, toIso]);

    return (
        <div style={{ flex: "1", minWidth: 0 }}>
            <StickyPageTitle
                className="sa-sticky-header"
                title={t("Ad platforms")}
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
                toolbar={data && !data.noConnections ? (
                    <div className="ap-toolbar">
                        <PageTabs tabs={AD_VIEWS} active={view} onSelect={openView} label={t("Ad platform views")} />
                        {/* All domains' Spend tab adds up every platform; the filter is for the comparison */}
                        {(domainLabel || view !== "spend") && <PlatformFilter platforms={allPlatforms} shown={shownPlatforms} onToggle={togglePlatform} />}
                        <label className="ap-currency" title={t("Show amounts in")}>
                            <span className="ap-sr">{t("Show amounts in")}</span>
                            <select value={displayCurrency} onChange={(e) => changeCurrency(e.target.value)}>
                                {DISPLAY_CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
                            </select>
                        </label>
                    </div>
                ) : null}
            />
            <div className="dashboard-content">
                <div className="sa-page">
                    <RelatedPages links={[
                        { product: "cmp", label: "Ad reconciliation", to: reportsPath(localStorage.getItem("platform") || "consents", domainLabel, "/reconcile"), hint: "Ad clicks vs. visits that consented, per campaign" },
                        { product: "settings", label: "Ad connections", to: `/settings/ad-connections${domainLabel ? `?site=${encodeURIComponent(domainLabel)}` : ""}`, hint: "Connect, re-sync or disconnect ad platforms" },
                    ]} />

                    {loading && <p className="sa-notice">{t("Loading…")}</p>}
                    {error && <p className="sa-notice sa-notice--error">{error}</p>}
                    {!loading && data?.noConnections && <AdSpendSetupCard domain={domainLabel} />}

                    {showData && view !== "spend" && (
                        <div className="ap-stack">
                            {adCompare.loading && !adCompare.data && <PanelSkeleton rows={4} />}
                            {adCompare.error && <p className="sa-notice sa-notice--error">{adCompare.error}</p>}
                            {adCompare.data && !adCompare.data.connected && <AdSpendSetupCard domain={domainLabel} />}
                            {adCompare.data?.connected && (
                                <div style={{ opacity: adCompare.loading ? 0.6 : 1, transition: "opacity .15s" }} className="ap-stack">
                                    <AdCompareView d={adCompare.data} view={view} openView={openView} domain={domainLabel} />
                                    <DataSource
                                        source={t("Live from {platforms}, and your analytics' conversions from their ad clicks", { platforms: adCompare.data.platforms.map(p => platformLabel(p.platform)).join(", ") })}
                                        filters={[t("Amounts in {currency}, converted with ECB rates", { currency: adCompare.data.currency })]}
                                        helpArticle="ad-spend"
                                    />
                                </div>
                            )}
                        </div>
                    )}

                    {showData && view === "spend" && domainLabel && (
                        <SpendView
                            data={filtering ? filterSpend(data, shownPlatforms) : data}
                            prevData={filtering ? filterSpend(prevData, shownPlatforms) : prevData}
                            compare={adCompare.data?.connected ? adCompare.data : null}
                            prevCampaigns={prevCampaigns}
                            currency={displayCurrency}
                            onSync={handleSync}
                            syncing={syncing}
                            syncMsg={syncMsg}
                            openView={openView}
                            domain={domainLabel}
                        />
                    )}

                    {showData && view === "spend" && (
                        <DataSource
                            source={t("Daily data from {platforms}, synced each night", { platforms: data.platforms.map(p => platformLabel(p.platform)).join(", ") || t("your ad platforms") })}
                            filters={[t("Amounts in {currency}, converted with ECB rates", { currency: displayCurrency })]}
                            fetchedAt={data.fetchedAt}
                            helpArticle="ad-spend"
                        />
                    )}

                    {showData && view === "spend" && isCombined && (
                        <div className={"sa-as-grid" + (isCombined ? " sa-as-grid--combined" : "")}>

                            {/* Spend uses the plain up/down trend chip; the rest
                                use delta, with cost metrics inverted so cheaper
                                reads as good. */}
                            <KpiCard className="sa-as-kpi0"
                                icon={<IconCash />}
                                label={t("Total spend")}
                                value={data.spendByCurrency.length
                                    ? data.spendByCurrency.map(c => formatCurrency(c.amount, c.currency)).join(" · ")
                                    : "—"}
                                trend={pctChange(totals.spend, prevTotals.spend)}
                                sub={`${isCombined ? t("across all domains") : domainLabel} · ${data.platforms.map(p => platformLabel(p.platform)).join(", ") || t("no spend")}`}
                            />
                            <KpiCard className="sa-as-kpi1"
                                icon={<IconTrendingUp />}
                                label={t("Clicks")}
                                value={formatCount(totals.clicks)}
                                delta={delta(totals.clicks, prevTotals.clicks)}
                                sub={t("CTR {ctr} · {count} impressions", { ctr: formatPercent(eff.ctr, 2), count: formatCount(totals.impressions) })}
                            />
                            <KpiCard className="sa-as-kpi2"
                                icon={<IconGlobe />}
                                label={t("Avg. cost per click")}
                                value={eff.cpc != null ? formatCurrency(eff.cpc, displayCurrency) : "—"}
                                delta={delta(eff.cpc, prevEff.cpc, true)}
                                sub={`CPM ${eff.cpm != null ? formatCurrency(eff.cpm, displayCurrency) : "—"}`}
                            />
                            <KpiCard className="sa-as-kpi3"
                                icon={<IconTarget />}
                                label={t("Blended CAC")}
                                value={data.blendedCac?.length
                                    ? data.blendedCac.map(c => c.cac != null ? formatCurrency(c.cac, c.currency) : "—").join(" · ")
                                    : "—"}
                                delta={delta(cac, prevCac, true)}
                                sub={data.conversions?.totalQualityLeads
                                    ? (data.conversions.source === "lead_quality"
                                        ? t("spend ÷ {count} quality leads", { count: formatCount(data.conversions.totalQualityLeads) })
                                        : t("spend ÷ {count} conversion events", { count: formatCount(data.conversions.totalQualityLeads) }))
                                    : t("no conversions tracked yet")}
                            />

                            <div className="sa-chart-section sa-as-chart">
                                <h3 className="sa-chart-section__title">
                                    <IconTrendingUp className="sa-icon" /> {t("By channel")}
                                </h3>
                                {!data.platforms.length && (
                                    <div className="sa-chart sa-chart--empty">{t("No data for this period")}</div>
                                )}
                                <div className="sa-channel-cards">
                                    {data.platforms.map(p => (
                                        <ChannelMetricCard
                                            key={p.platform}
                                            platform={p.platform}
                                            currency={p.currency}
                                            totals={{ spend: p.amount, clicks: p.clicks, impressions: p.impressions }}
                                            daily={data.daily}
                                        />
                                    ))}
                                </div>
                            </div>

                            <div className="sa-panel sa-as-platforms">
                                <h3 className="sa-panel__title"><IconCash className="sa-icon" /> {t("Platform comparison")}</h3>
                                <div className="sa-as-table-scroll">
                                    <table className="sa-table">
                                        <thead>
                                            <tr>
                                                <th>{t("Platform")}</th>
                                                <th className="sa-table__num">{t("Spend")}</th>
                                                <th className="sa-table__num">{t("Share")}</th>
                                                <th className="sa-table__num">{t("Clicks")}</th>
                                                <th className="sa-table__num">CTR</th>
                                                <th className="sa-table__num">CPC</th>
                                                <th className="sa-table__num">CPM</th>
                                                <th className="sa-table__num" title={compareLabel}>{t("Δ spend")}</th>
                                                <th className="sa-table__bar" />
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {data.platforms.map(p => {
                                                const e = efficiency({ spend: p.amount, clicks: p.clicks, impressions: p.impressions });
                                                const prev = prevByPlatform.get(p.platform);
                                                const change = pctChange(p.amount, prev?.amount);
                                                return (
                                                    <tr key={p.platform}>
                                                        <td>{platformLabel(p.platform)}</td>
                                                        <td className="sa-table__num">{formatCurrency(p.amount, p.currency)}</td>
                                                        <td className="sa-table__num">{formatPercent(totals.spend > 0 ? (p.amount / totals.spend) * 100 : null)}</td>
                                                        <td className="sa-table__num">{formatCount(p.clicks)}</td>
                                                        <td className="sa-table__num">{formatPercent(e.ctr, 2)}</td>
                                                        <td className="sa-table__num">{e.cpc != null ? formatCurrency(e.cpc, p.currency) : "—"}</td>
                                                        <td className="sa-table__num">{e.cpm != null ? formatCurrency(e.cpm, p.currency) : "—"}</td>
                                                        <td className="sa-table__num sa-as-muted">
                                                            {change == null ? t("new") : `${change >= 0 ? "▲" : "▼"} ${formatPercent(Math.abs(change))}`}
                                                        </td>
                                                        <td className="sa-table__bar">
                                                            <MiniBar value={p.amount} max={maxPlatform} />
                                                        </td>
                                                    </tr>
                                                );
                                            })}
                                            {!data.platforms.length && (
                                                <tr><td colSpan={9} className="sa-as-muted">{t("No data yet")}</td></tr>
                                            )}
                                        </tbody>
                                    </table>
                                </div>
                            </div>

                            {isCombined && (
                                <div className="sa-panel sa-as-domains">
                                    <h3 className="sa-panel__title"><IconGlobe className="sa-icon" /> {t("Spend by domain")}</h3>
                                    <table className="sa-table">
                                        <thead>
                                            <tr>
                                                <th>{t("Domain")}</th>
                                                <th className="sa-table__num">{t("Spend")}</th>
                                                <th className="sa-table__bar" />
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {(data.byDomain || []).map((d, i) => (
                                                <tr key={i}>
                                                    <td className="sa-table__path" title={d.domain}>{d.domain}</td>
                                                    <td className="sa-table__num">{formatCurrency(d.amount, d.currency)}</td>
                                                    <td className="sa-table__bar">
                                                        <MiniBar value={d.amount} max={maxDomain} />
                                                    </td>
                                                </tr>
                                            ))}
                                            {!(data.byDomain || []).length && (
                                                <tr><td colSpan={3} className="sa-as-muted">{t("No data yet")}</td></tr>
                                            )}
                                        </tbody>
                                    </table>
                                </div>
                            )}

                            <CampaignTable report={campaignData} loading={campaignsLoading} isCombined={isCombined} />

                        </div>
                    )}

                </div>
            </div>
        </div>
    );
}
