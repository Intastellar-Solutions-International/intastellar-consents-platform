const { useState, useEffect, useMemo } = React;
import { ScannerHost } from "../../API/host.js";
import { KpiCard, formatPercent, formatCurrency, toIsoDate, authHeaders } from "./_shared.js";
import { IconTarget, IconTrendingUp, IconGlobe } from "./Icons.js";
import { useExcludeBots } from "../../Functions/botFilter.js";
import { toUnicodeDomain } from "../../Functions/cachedDomains.js";
import { appLocale } from "../../Functions/format.js";
import { t } from "../../i18n/index.js";

/*
 * Search Console linked with first-party analytics (api/analytics-search-keywords.js):
 * estimated conversions per keyword, and per landing page Google's clicks next to
 * the organic visits, sessions and conversions we tracked. Search engines never
 * send the keyword with a visit, so keyword numbers are estimates: a page's
 * conversions split by each query's share of its Google clicks.
 */
export function useSearchKeywords(domain, fromDate, toDate, enabled) {
    const [excludeBots] = useExcludeBots();
    const [state, setState] = useState({ loading: false, data: null, error: null });
    useEffect(() => {
        if (!enabled || !domain) return undefined;
        let cancelled = false;
        setState((s) => ({ ...s, loading: true, error: null }));
        const qs = new URLSearchParams({ domain, from: toIsoDate(fromDate), to: toIsoDate(toDate) }).toString();
        fetch(`${ScannerHost}/api/analytics-search-keywords?${qs}`, { headers: { ...authHeaders(), ExcludeBots: excludeBots ? "1" : "0" } })
            .then((r) => r.json().then((body) => ({ ok: r.ok, body })))
            .then(({ ok, body }) => {
                if (cancelled) return;
                if (!ok) setState({ loading: false, data: null, error: body?.error || t("Couldn't load keyword data.") });
                else setState({ loading: false, data: body, error: null });
            })
            .catch(() => { if (!cancelled) setState({ loading: false, data: null, error: t("Couldn't load keyword data.") }); });
        return () => { cancelled = true; };
    }, [domain, fromDate, toDate, enabled, excludeBots]);
    return state;
}

const fmtInt = (v) => (v == null ? "—" : Math.round(v).toLocaleString(appLocale()));
// Estimates: one decimal below 10, so 0.4 of a conversion doesn't read as 0
const fmtEst = (v) => {
    if (v == null) return "—";
    if (v === 0) return "0";
    return "≈ " + v.toLocaleString(appLocale(), { maximumFractionDigits: v < 10 ? 1 : 0 });
};
const fmtPos = (v) => (v == null ? "—" : v.toLocaleString(appLocale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 }));
const hostLabel = (h) => { try { return toUnicodeDomain(h); } catch { return h; } };
const EMPTY = { color: "rgba(130,130,130,0.55)", fontSize: "0.8rem" };

function StateNote({ state }) {
    if (state.loading && !state.data) return <p className="sa-notice">{t("Matching Search Console with your analytics…")}</p>;
    if (state.error) return <p className="sa-notice">{state.error}</p>;
    if (state.data?.noSite) return <p className="sa-notice">{t("Add this domain to Analytics to see which searches lead to conversions.")}</p>;
    return null;
}

function EstimateNote() {
    return (
        <p className="sa-muted" style={{ margin: 0, maxWidth: "80ch", fontSize: "0.8rem" }}>
            {t("Search engines don't send the search term with a visit, so no tracking tool sees a visitor's keyword. These numbers are estimates: each landing page's conversions from Google, split by each search term's share of that page's clicks in Search Console. Sessions and conversions cover visitors who accepted statistics cookies.")}
        </p>
    );
}

export function KeywordsView({ state, showRevenue }) {
    const d = state.data;
    const [filter, setFilter] = useState("");
    const [limit, setLimit] = useState(50);
    const rows = useMemo(() => {
        const f = filter.trim().toLowerCase();
        return (d?.keywords || []).filter((k) => !f || k.query.toLowerCase().includes(f));
    }, [d, filter]);
    if (!d || d.noSite || !d.keywords) return <StateNote state={state} />;
    const tot = d.totals;
    const revenue = showRevenue && d.currency;
    const money = (cents) => formatCurrency(cents, d.currency, { cents: true });

    return (
        <>
            <div className="sa-kpi-row">
                <KpiCard icon={<IconTarget />} label={t("Conversions from Google")} value={fmtInt(tot.googleConversions)}
                    sub={t("{n} consented sessions from Google search", { n: fmtInt(tot.googleSessions) })} />
                <KpiCard icon={<IconTrendingUp />} label={t("Organic conversion rate")} value={tot.rate != null ? formatPercent(tot.rate) : "—"} />
                <KpiCard icon={<IconGlobe />} label={t("Clicks with a known keyword")} value={tot.keywordCoverage != null ? formatPercent(tot.keywordCoverage * 100) : "—"}
                    sub={t("Google hides rare searches")} />
                {revenue ? <KpiCard icon={<IconTrendingUp />} label={t("Revenue from Google")} value={money(tot.revenueCents)} /> : null}
            </div>

            <EstimateNote />

            <div className="ga4-two-col">
                <div className="sa-panel">
                    <h3 className="sa-panel__title"><IconTrendingUp className="sa-icon" /> {t("Keywords worth ranking higher")}
                        <span className="sa-panel__consent-note">{t("convert, but rank 4–20")}</span>
                    </h3>
                    <table className="sa-table">
                        <thead>
                            <tr>
                                <th>{t("Keyword")}</th>
                                <th className="sa-table__num">{t("Avg. position")}</th>
                                <th className="sa-table__num">{t("Impressions")}</th>
                                <th className="sa-table__num">{t("Est. conversions")}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {d.opportunities.map((k) => (
                                <tr key={k.query}>
                                    <td title={k.query}>{k.query}</td>
                                    <td className="sa-table__num">{fmtPos(k.position)}</td>
                                    <td className="sa-table__num">{fmtInt(k.impressions)}</td>
                                    <td className="sa-table__num">{fmtEst(k.estConversions)}</td>
                                </tr>
                            ))}
                            {!d.opportunities.length && <tr><td colSpan={4} style={EMPTY}>{t("No converting keyword ranks between 4 and 20 in this period.")}</td></tr>}
                        </tbody>
                    </table>
                </div>

                <div className="sa-panel">
                    <h3 className="sa-panel__title"><IconGlobe className="sa-icon" /> {t("Conversions without a keyword")}</h3>
                    <table className="sa-table">
                        <tbody>
                            <tr>
                                <td>{t("Hidden searches")}
                                    <div className="sa-muted" style={{ fontSize: "0.75rem" }}>{t("Google withholds rare search terms for privacy")}</div>
                                </td>
                                <td className="sa-table__num">{fmtEst(tot.hidden.conversions)}</td>
                            </tr>
                            <tr>
                                <td>{t("Pages without Search Console clicks")}
                                    <div className="sa-muted" style={{ fontSize: "0.75rem" }}>{t("Mostly Google Maps / Business Profile and Discover visits")}</div>
                                </td>
                                <td className="sa-table__num">{fmtEst(tot.unmatched.conversions)}</td>
                            </tr>
                            {tot.otherDomains.hosts.length > 0 && (
                                <tr>
                                    <td>{t("Other domains")}
                                        <div className="sa-muted" style={{ fontSize: "0.75rem" }}>
                                            {t("Not in this Search Console property: {hosts}", { hosts: tot.otherDomains.hosts.map(hostLabel).join(", ") })}
                                        </div>
                                    </td>
                                    <td className="sa-table__num">{fmtInt(tot.otherDomains.conversions)}</td>
                                </tr>
                            )}
                        </tbody>
                    </table>
                </div>
            </div>

            <div className="sa-panel">
                <h3 className="sa-panel__title"><IconTarget className="sa-icon" /> {t("Conversions by keyword")}
                    <input
                        type="search"
                        className="sa-select"
                        style={{ marginLeft: "auto", minWidth: 200 }}
                        placeholder={t("Filter keywords")}
                        aria-label={t("Filter keywords")}
                        value={filter}
                        onChange={(e) => { setFilter(e.target.value); setLimit(50); }}
                    />
                </h3>
                <table className="sa-table">
                    <thead>
                        <tr>
                            <th>{t("Keyword")}</th>
                            <th className="sa-table__num">{t("Clicks")}</th>
                            <th className="sa-table__num">{t("Avg. position")}</th>
                            <th className="sa-table__num">{t("Est. sessions")}</th>
                            <th className="sa-table__num">{t("Est. conversions")}</th>
                            <th className="sa-table__num">{t("Conv. rate")}</th>
                            {revenue ? <th className="sa-table__num">{t("Est. revenue")}</th> : null}
                            <th>{t("Top landing page")}</th>
                        </tr>
                    </thead>
                    <tbody>
                        {rows.slice(0, limit).map((k) => (
                            <tr key={k.query}>
                                <td title={k.query}>{k.query}</td>
                                <td className="sa-table__num">{fmtInt(k.clicks)}</td>
                                <td className="sa-table__num">{fmtPos(k.position)}</td>
                                <td className="sa-table__num">{fmtEst(k.estSessions)}</td>
                                <td className="sa-table__num">{fmtEst(k.estConversions)}</td>
                                <td className="sa-table__num">{k.estRate != null ? formatPercent(k.estRate) : "—"}</td>
                                {revenue ? <td className="sa-table__num">{k.estRevenueCents ? "≈ " + money(k.estRevenueCents) : "—"}</td> : null}
                                <td className="sa-table__path" title={k.pages[0] ? k.pages[0].host + k.pages[0].path : ""}>{k.pages[0]?.path || "—"}</td>
                            </tr>
                        ))}
                        {!rows.length && <tr><td colSpan={revenue ? 8 : 7} style={EMPTY}>{t("No keywords for this period")}</td></tr>}
                    </tbody>
                </table>
                {rows.length > limit && (
                    <button type="button" className="sa-event-row__snippet-toggle" onClick={() => setLimit((l) => l + 100)}>
                        {t("Show more ({n} left)", { n: rows.length - limit })}
                    </button>
                )}
            </div>
        </>
    );
}

export function LandingPagesView({ state, showRevenue }) {
    const d = state.data;
    const [limit, setLimit] = useState(50);
    if (!d || d.noSite || !d.pages) return <StateNote state={state} />;
    const tot = d.totals;
    const revenue = showRevenue && d.currency;
    const money = (cents) => formatCurrency(cents, d.currency, { cents: true });
    const cols = revenue ? 10 : 9;

    return (
        <>
            <div className="sa-kpi-row">
                <KpiCard icon={<IconTarget />} label={t("Search Console clicks")} value={fmtInt(tot.gscClicks)} sub={t("{n} impressions", { n: fmtInt(tot.gscImpressions) })} />
                <KpiCard icon={<IconGlobe />} label={t("Tracked visits from Google")} value={fmtInt(tot.googleEntries)}
                    sub={t("Includes Maps, Business Profile and Discover")} />
                <KpiCard icon={<IconGlobe />} label={t("Other search engines")} value={fmtInt(tot.otherSearchEntries)} sub={t("Bing, DuckDuckGo, Ecosia… no keyword data")} />
                <KpiCard icon={<IconTrendingUp />} label={t("Organic conversions")} value={fmtInt(tot.conversions)}
                    sub={t("{n} consented organic sessions", { n: fmtInt(tot.sessions) })} />
            </div>

            <p className="sa-muted" style={{ margin: 0, maxWidth: "80ch", fontSize: "0.8rem" }}>
                {t("Each landing page with Google's clicks, impressions and ranking next to what your analytics tracked: visits from search (every visitor, no consent needed), and the sessions that started there and converted (visitors who accepted statistics cookies).")}
            </p>

            <div className="sa-panel">
                <h3 className="sa-panel__title"><IconGlobe className="sa-icon" /> {t("Landing pages from search")}</h3>
                <table className="sa-table">
                    <thead>
                        <tr>
                            <th>{t("Page")}</th>
                            <th className="sa-table__num">{t("Clicks")}</th>
                            <th className="sa-table__num">{t("Impressions")}</th>
                            <th className="sa-table__num">{t("Avg. position")}</th>
                            <th className="sa-table__num" title={t("Page views arriving from Google search, all visitors")}>{t("Visits from Google")}</th>
                            <th className="sa-table__num">{t("Sessions")}</th>
                            <th className="sa-table__num">{t("Conversions")}</th>
                            <th className="sa-table__num">{t("Conv. rate")}</th>
                            {revenue ? <th className="sa-table__num">{t("Revenue")}</th> : null}
                            <th>{t("Top keywords")}</th>
                        </tr>
                    </thead>
                    <tbody>
                        {d.pages.slice(0, limit).map((p) => (
                            <tr key={p.host + p.path}>
                                <td className="sa-table__path" title={p.host + p.path}>
                                    {p.path}
                                    {!p.inProperty && <div className="sa-muted" style={{ fontSize: "0.72rem" }}>{t("{host} · other property", { host: hostLabel(p.host) })}</div>}
                                </td>
                                <td className="sa-table__num">{fmtInt(p.clicks)}</td>
                                <td className="sa-table__num">{fmtInt(p.impressions)}</td>
                                <td className="sa-table__num">{fmtPos(p.position)}</td>
                                <td className="sa-table__num">{fmtInt(p.googleEntries)}</td>
                                <td className="sa-table__num">{fmtInt(p.sessions)}</td>
                                <td className="sa-table__num">{fmtInt(p.conversions)}</td>
                                <td className="sa-table__num">{p.rate != null ? formatPercent(p.rate) : "—"}</td>
                                {revenue ? <td className="sa-table__num">{p.revenueCents ? money(p.revenueCents) : "—"}</td> : null}
                                <td className="sa-muted" style={{ fontSize: "0.78rem" }} title={p.topQueries.join(", ")}>{p.topQueries.join(", ") || "—"}</td>
                            </tr>
                        ))}
                        {!d.pages.length && <tr><td colSpan={cols} style={EMPTY}>{t("No search traffic for this period")}</td></tr>}
                    </tbody>
                </table>
                {d.pages.length > limit && (
                    <button type="button" className="sa-event-row__snippet-toggle" onClick={() => setLimit((l) => l + 100)}>
                        {t("Show more ({n} left)", { n: d.pages.length - limit })}
                    </button>
                )}
            </div>
        </>
    );
}
