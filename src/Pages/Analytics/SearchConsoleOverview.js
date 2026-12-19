const { useMemo } = React;
import { formatPercent, formatCurrency } from "./_shared.js";
import { toUnicodeDomain } from "../../Functions/cachedDomains.js";
import { appLocale } from "../../Functions/format.js";
import { t } from "../../i18n/index.js";
import { CompareChart, SeriesKey, fmtInt } from "./GoogleCompare.js";

/*
 * Search Console overview, "Google vs. your data": Google's impressions and
 * clicks flowing into the visits, sessions and conversions the site's own
 * analytics tracked (api/analytics-search-keywords.js), and why Google's
 * clicks and the tracked visits never match.
 */

const fmtEst = (v) => {
    if (v == null) return "—";
    if (v === 0) return "0";
    return "≈ " + v.toLocaleString(appLocale(), { maximumFractionDigits: v < 10 ? 1 : 0 });
};
const fmtPos = (v) => (v == null ? "—" : v.toLocaleString(appLocale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 }));
const hostLabel = (h) => { try { return toUnicodeDomain(h); } catch { return h; } };
const EMPTY = { color: "var(--color-text-muted)", fontSize: "13px" };

/** A landing page whose Google visits far outnumber its Search Console clicks (Maps, Business Profile, Discover, untagged ads). */
const mostlyMaps = (p) => p.inProperty && p.googleEntries >= 10 && p.googleEntries > (p.clicks || 0) * 2;

export default function SearchConsoleOverview({ state, coverage, showRevenue, onOpen }) {
    const d = state.data;
    const chart = useMemo(
        () => (d?.daily || []).map((r) => ({ date: r.date, google: r.clicks, ours: r.visits })),
        [d],
    );
    if (state.loading && !d) return <p className="sa-notice">{t("Matching Search Console with your analytics…")}</p>;
    if (state.error) return <p className="sa-notice">{state.error}</p>;
    if (!d || !d.totals) return null;

    const tot = d.totals;
    const money = (cents) => formatCurrency(cents, d.currency, { cents: true });
    const revenue = showRevenue && d.currency && tot.revenueCents > 0;
    const inPropertyVisits = Math.max(0, tot.googleEntries - (tot.otherDomains?.googleEntries || 0));
    const beyondClicks = inPropertyVisits - tot.gscClicks;
    const converting = (d.keywords || []).filter((k) => k.estConversions > 0).slice(0, 8);
    const pages = (d.pages || []).slice(0, 10);
    const noSite = d.noSite;

    return (
        <>
            <section className="sa-panel" aria-labelledby="sc-funnel-h">
                <h3 id="sc-funnel-h" className="sa-panel__title">{t("From search to sale")}</h3>
                <div className="gc-funnel">
                    <div className="gc-funnel__step">
                        <div className="gc-funnel__label">{t("Impressions")}</div>
                        <div className="gc-funnel__value">{fmtInt(tot.gscImpressions)}</div>
                        <div className="gc-funnel__sub">{t("Search Console")}</div>
                    </div>
                    <div className="gc-funnel__step">
                        <div className="gc-funnel__label">{t("Clicks")}</div>
                        <div className="gc-funnel__value">{fmtInt(tot.gscClicks)}</div>
                        <div className="gc-funnel__sub">{tot.gscImpressions > 0 ? t("{pct} click-through rate", { pct: formatPercent((tot.gscClicks / tot.gscImpressions) * 100) }) : t("Search Console")}</div>
                    </div>
                    <div className="gc-funnel__step --ours">
                        <div className="gc-funnel__label">{t("Visits from Google")}</div>
                        <div className="gc-funnel__value">{noSite ? "—" : fmtInt(inPropertyVisits)}</div>
                        <div className="gc-funnel__sub">{t("Every visitor, no consent needed")}</div>
                    </div>
                    <div className="gc-funnel__step --ours">
                        <div className="gc-funnel__label">{t("Consented sessions")}</div>
                        <div className="gc-funnel__value">{noSite ? "—" : fmtInt(tot.googleSessions)}</div>
                        <div className="gc-funnel__sub">{t("Accepted statistics cookies")}</div>
                    </div>
                    <div className="gc-funnel__step --ours">
                        <div className="gc-funnel__label">{t("Conversions")}</div>
                        <div className="gc-funnel__value">{noSite ? "—" : fmtInt(tot.googleConversions)}</div>
                        <div className="gc-funnel__sub">{revenue ? money(tot.revenueCents) : (tot.rate != null ? t("{pct} of sessions", { pct: formatPercent(tot.rate) }) : "")}</div>
                    </div>
                </div>
                <div className="gc-funnel__keys">
                    <SeriesKey kind="google">{t("Google's numbers")}</SeriesKey>
                    <SeriesKey kind="ours">{t("Your analytics")}</SeriesKey>
                </div>
                {noSite && <p className="gc-note" style={{ marginTop: "var(--space-3)" }}>{t("Add this domain to Analytics to see which searches lead to conversions.")}</p>}
            </section>

            <div className="gc-grid-3">
                <section className="sa-panel gc-span-2" aria-labelledby="sc-trend-h">
                    <h3 id="sc-trend-h" className="sa-panel__title">{t("Clicks vs. tracked visits")}</h3>
                    <CompareChart data={chart} googleLabel={t("Clicks in Search Console")} oursLabel={t("Visits from Google you tracked")} />
                </section>

                <section className="sa-panel" aria-labelledby="sc-why-h">
                    <h3 id="sc-why-h" className="sa-panel__title">{t("Why the numbers differ")}</h3>
                    <div className="gc-sum">
                        <div className="gc-sum__row"><span>{t("Clicks in Search Console")}</span><span>{fmtInt(tot.gscClicks)}</span></div>
                        {beyondClicks >= 0 ? (
                            <div className="gc-sum__row">
                                <span>+ {t("Other Google traffic")}<span className="gc-sum__hint" style={{ display: "block" }}>{t("Maps, Business Profile, Discover, and ad clicks without a click ID: Search Console doesn't count them")}</span></span>
                                <span>≈ {fmtInt(beyondClicks)}</span>
                            </div>
                        ) : (
                            <div className="gc-sum__row">
                                <span>− {t("Clicks that never became a visit")}<span className="gc-sum__hint" style={{ display: "block" }}>{t("The visitor left before the page loaded, or blocked tracking")}</span></span>
                                <span>≈ {fmtInt(-beyondClicks)}</span>
                            </div>
                        )}
                        <div className="gc-sum__row --total"><span>{t("Visits from Google you tracked")}</span><span className="gc-ours-num">{fmtInt(inPropertyVisits)}</span></div>
                        {tot.otherDomains?.hosts?.length > 0 && (
                            <p className="gc-note" style={{ marginTop: "var(--space-2)" }}>
                                {t("{n} more visits from Google went to {hosts}, which this Search Console property doesn't cover.", {
                                    n: fmtInt(tot.otherDomains.googleEntries), hosts: tot.otherDomains.hosts.map(hostLabel).join(", "),
                                })}
                            </p>
                        )}
                    </div>
                </section>
            </div>

            <div className="gc-grid-2">
                <section className="sa-panel" aria-labelledby="sc-conv-h">
                    <h3 id="sc-conv-h" className="sa-panel__title">{t("Keywords that convert")}
                        <button type="button" className="gc-link" style={{ marginLeft: "auto" }} onClick={() => onOpen("keywords")}>{t("All keywords →")}</button>
                    </h3>
                    <table className="sa-table">
                        <thead>
                            <tr>
                                <th scope="col">{t("Keyword")}</th>
                                <th scope="col" className="sa-table__num">{t("Clicks")}</th>
                                <th scope="col" className="sa-table__num">{t("Est. conversions")}</th>
                                <th scope="col" className="sa-table__num">{t("Conv. rate")}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {converting.map((k) => (
                                <tr key={k.query}>
                                    <th scope="row" className="gc-rowhead" title={k.query}>{k.query}</th>
                                    <td className="sa-table__num">{fmtInt(k.clicks)}</td>
                                    <td className="sa-table__num gc-ours-num">{fmtEst(k.estConversions)}</td>
                                    <td className="sa-table__num">{k.estRate != null ? formatPercent(k.estRate) : "—"}</td>
                                </tr>
                            ))}
                            {!converting.length && <tr><td colSpan={4} style={EMPTY}>{t("No conversions could be traced to a keyword in this period.")}</td></tr>}
                        </tbody>
                    </table>
                </section>

                <section className="sa-panel" aria-labelledby="sc-opp-h">
                    <h3 id="sc-opp-h" className="sa-panel__title">{t("Worth ranking higher")}
                        <span className="sa-panel__consent-note">{t("convert, but rank 4–20")}</span>
                    </h3>
                    <table className="sa-table">
                        <thead>
                            <tr>
                                <th scope="col">{t("Keyword")}</th>
                                <th scope="col" className="sa-table__num">{t("Avg. position")}</th>
                                <th scope="col" className="sa-table__num">{t("Impressions")}</th>
                                <th scope="col" className="sa-table__num">{t("Est. conversions")}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {(d.opportunities || []).map((k) => (
                                <tr key={k.query}>
                                    <th scope="row" className="gc-rowhead" title={k.query}>{k.query}</th>
                                    <td className="sa-table__num">{fmtPos(k.position)}</td>
                                    <td className="sa-table__num">{fmtInt(k.impressions)}</td>
                                    <td className="sa-table__num gc-ours-num">{fmtEst(k.estConversions)}</td>
                                </tr>
                            ))}
                            {!d.opportunities?.length && <tr><td colSpan={4} style={EMPTY}>{t("No converting keyword ranks between 4 and 20 in this period.")}</td></tr>}
                        </tbody>
                    </table>
                </section>
            </div>

            <section className="sa-panel" aria-labelledby="sc-pages-h">
                <h3 id="sc-pages-h" className="sa-panel__title">{t("Landing pages: Google's view next to yours")}
                    <button type="button" className="gc-link" style={{ marginLeft: "auto" }} onClick={() => onOpen("landing")}>{t("All landing pages →")}</button>
                </h3>
                <div style={{ overflowX: "auto" }}>
                    <table className="sa-table" style={{ minWidth: 820 }}>
                        <thead>
                            <tr>
                                <th scope="col">{t("Page")}</th>
                                <th scope="col" className="sa-table__num">{t("Clicks")}</th>
                                <th scope="col" className="sa-table__num">{t("Avg. position")}</th>
                                <th scope="col" className="sa-table__num">{t("Visits from Google")}</th>
                                <th scope="col" className="sa-table__num">{t("Sessions")}</th>
                                <th scope="col" className="sa-table__num">{t("Conversions")}</th>
                                <th scope="col" className="sa-table__num">{t("Conv. rate")}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {pages.map((p) => (
                                <tr key={`${p.host}|${p.path}`}>
                                    <th scope="row" className="gc-rowhead" title={`${hostLabel(p.host)}${p.path}`}>
                                        {p.path}
                                        {!p.inProperty && <span className="gc-flag">{t("On {host}, not in this property", { host: hostLabel(p.host) })}</span>}
                                        {mostlyMaps(p) && <span className="gc-flag">{t("Most visits from Google here aren't Search Console clicks")}</span>}
                                    </th>
                                    <td className="sa-table__num">{fmtInt(p.clicks)}</td>
                                    <td className="sa-table__num">{fmtPos(p.position)}</td>
                                    <td className="sa-table__num gc-ours-num">{fmtInt(p.googleEntries)}</td>
                                    <td className="sa-table__num gc-ours-num">{fmtInt(p.sessions)}</td>
                                    <td className="sa-table__num gc-ours-num">{fmtInt(p.conversions)}</td>
                                    <td className="sa-table__num">{p.rate != null ? formatPercent(p.rate) : "—"}</td>
                                </tr>
                            ))}
                            {!pages.length && <tr><td colSpan={7} style={EMPTY}>{t("No search traffic for this period")}</td></tr>}
                        </tbody>
                    </table>
                </div>
            </section>

            <div className="gc-grid-3">
                <section className="sa-panel">
                    <h3 className="sa-panel__title">{t("Clicks with a known keyword")}</h3>
                    <div className="gc-stat__value">{tot.keywordCoverage != null ? formatPercent(tot.keywordCoverage * 100, 0) : "—"}</div>
                    <div className="gc-stat__sub">{t("Google hides rare searches")}</div>
                </section>
                <section className="sa-panel">
                    <h3 className="sa-panel__title">{t("Organic conversion rate")}</h3>
                    <div className="gc-stat__value">{tot.rate != null ? formatPercent(tot.rate) : "—"}</div>
                    <div className="gc-stat__sub">{d.siteRate != null ? t("{pct} across the whole site", { pct: formatPercent(d.siteRate) }) : ""}</div>
                </section>
                <section className="sa-panel">
                    <h3 className="sa-panel__title">{t("Indexing")}
                        <button type="button" className="gc-link" style={{ marginLeft: "auto" }} onClick={() => onOpen("coverage")}>{t("Details →")}</button>
                    </h3>
                    <div className="gc-stat__value">{coverage?.total > 0 ? fmtInt(coverage.indexed) : "—"}</div>
                    <div className="gc-stat__sub">
                        {coverage?.total > 0
                            ? t("indexed · {n} not indexed", { n: fmtInt(coverage.notIndexed) })
                            : t("Still checking your sitemap's pages")}
                    </div>
                </section>
            </div>
        </>
    );
}
