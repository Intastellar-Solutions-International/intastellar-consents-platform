import StickyPageTitle from "../../Components/Header/Sticky/index.js";
import { useAnalyticsPage, KpiCard, ConsentBar, IndustryBenchmarkNote, useCompareRange, useShowsRevenue } from "./_shared.js";
import { IconShieldCheck, IconBarChart } from "./Icons.js";
import { ConsentImpactPanel } from "./ReportPanels.js";
import { ConsentRevenuePanel } from "./ConsentRevenue.js";
import { ConsentRatesBridge } from "../../Components/ProductBridge/index.js";
import "./Analytics.css";
import RelatedPages from "../../Components/RelatedPages/index.js";
import { reportsPath } from "../../Functions/domainPathSegments.js";
import { appLocale } from "../../Functions/format.js";
import { t } from "../../i18n/index.js";

export default function AnalyticsConsent() {
    document.title = "Consent | Intastellar Analytics";

    const {
        domain, hasDomain, getLastDays, setLastDays, fromDate, setFromDate, toDate, setToDate,
        fromIso, toIso, data, loading, error, showData,
    } = useAnalyticsPage();
    // Revenue amounts in "Consent and revenue" only on revenue dashboards
    const revenueMode = useShowsRevenue(domain);

    // Compare-to-previous-period header wiring (Phase 3, docs/design-audit-plan.md).
    const compare = useCompareRange();

    return (
        <div style={{ flex: "1", minWidth: 0 }}>
            <StickyPageTitle
                className="sa-sticky-header"
                title="Consent"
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
                    <RelatedPages links={[
                        { product: "cmp", label: "Compliance", to: reportsPath(localStorage.getItem("platform") || "consents", domain, "/compliance"), hint: "Cookies and vendors that load before consent" },
                        { product: "settings", label: "Legal basis", to: "/settings/legal-basis", hint: "Which services may run before consent" },
                    ]} />
                    {!hasDomain && (
                        <p className="sa-notice">Select a domain in the header to view consent data.</p>
                    )}
                    {hasDomain && loading && <p className="sa-notice">Loading&hellip;</p>}
                    {hasDomain && error && <p className="sa-notice sa-notice--error">{error}</p>}
                    {hasDomain && !loading && data?.noSiteKey && (
                        <p className="sa-notice">No analytics set up for this domain yet.</p>
                    )}
                    {hasDomain && !loading && data?.noData && (
                        <p className="sa-notice">No data for the selected period.</p>
                    )}

                    {showData && (() => {
                        const { stat, func, adv } = data.consent;
                        const total = data.totals.total;
                        const statRate = stat.yes + stat.no > 0
                            ? Math.round((stat.yes / (stat.yes + stat.no)) * 100)
                            : 0;
                        const funcRate = func.yes + func.no > 0
                            ? Math.round((func.yes / (func.yes + func.no)) * 100)
                            : 0;
                        const advRate = adv.yes + adv.no > 0
                            ? Math.round((adv.yes / (adv.yes + adv.no)) * 100)
                            : 0;
                        return (
                            <div className="sa-consent-page-grid">

                                {/* Two rates, both named: of every page view (what analytics
                                    can see — the same figure as the impact estimator below),
                                    and of the visitors who answered the banner (what the
                                    industry benchmark compares). Showing one unnamed number
                                    here and the other below read as a contradiction. */}
                                <KpiCard className="sa-cg-kpi1"
                                    icon={<IconShieldCheck />}
                                    label="Statistics consent"
                                    value={(total > 0 ? Math.round((stat.yes / total) * 100) : 0) + "%"}
                                    sub={t("of all page views · {rate} of visitors who answered the banner ({yes} yes · {no} no)", { rate: statRate + "%", yes: stat.yes.toLocaleString(appLocale()), no: stat.no.toLocaleString(appLocale()) })}
                                    variant={statRate < 20 ? "warn" : null}
                                >
                                    <IndustryBenchmarkNote benchmark={data.industryBenchmark} actualPct={statRate} />
                                </KpiCard>
                                <KpiCard className="sa-cg-kpi2"
                                    icon={<IconShieldCheck />}
                                    label="Functional consent"
                                    value={funcRate + "%"}
                                    sub={`${func.yes.toLocaleString(appLocale())} yes · ${func.no.toLocaleString(appLocale())} no`}
                                    variant={funcRate < 20 ? "warn" : null}
                                />
                                <KpiCard className="sa-cg-kpi3"
                                    icon={<IconShieldCheck />}
                                    label="Advertising consent"
                                    value={advRate + "%"}
                                    sub={`${adv.yes.toLocaleString(appLocale())} yes · ${adv.no.toLocaleString(appLocale())} no`}
                                    variant={advRate < 20 ? "warn" : null}
                                />
                                <KpiCard className="sa-cg-kpi4"
                                    icon={<IconBarChart />}
                                    label="Total events"
                                    value={total.toLocaleString(appLocale())}
                                    sub={`${data.totals.minimal.toLocaleString(appLocale())} minimal · ${data.totals.full.toLocaleString(appLocale())} full`}
                                />

                                <div className="sa-panel sa-cg-bars">
                                    <h3 className="sa-panel__title"><IconShieldCheck className="sa-icon" /> Consent rates</h3>
                                    <div className="sa-consent-list">
                                        <ConsentBar label="Statistics"  yes={stat.yes} no={stat.no} />
                                        <ConsentBar label="Functional"  yes={func.yes} no={func.no} />
                                        <ConsentBar label="Advertising" yes={adv.yes}  no={adv.no}  />
                                    </div>

                                    <div className="sa-panel__divider" />

                                    <h3 className="sa-panel__sub-title">Event breakdown</h3>
                                    <div className="sa-consent-list">
                                        <div className="sa-consent-row">
                                            <span className="sa-consent-row__label">With consent</span>
                                            <div className="sa-bar">
                                                <div className="sa-bar__seg"
                                                    style={{
                                                        width: total > 0 ? Math.round((data.totals.full / total) * 100) + "%" : "0%",
                                                        background: "rgba(74,222,128,0.75)",
                                                    }}
                                                    title={`Full: ${data.totals.full}`}
                                                />
                                            </div>
                                            <span className="sa-consent-row__pct">
                                                {total > 0 ? Math.round((data.totals.full / total) * 100) : 0}%
                                            </span>
                                        </div>
                                        <div className="sa-consent-row">
                                            <span className="sa-consent-row__label">Minimal only</span>
                                            <div className="sa-bar">
                                                <div className="sa-bar__seg"
                                                    style={{
                                                        width: total > 0 ? Math.round((data.totals.minimal / total) * 100) + "%" : "0%",
                                                        background: "rgba(192,159,83,0.55)",
                                                    }}
                                                    title={`Minimal: ${data.totals.minimal}`}
                                                />
                                            </div>
                                            <span className="sa-consent-row__pct">
                                                {total > 0 ? Math.round((data.totals.minimal / total) * 100) : 0}%
                                            </span>
                                        </div>
                                    </div>
                                </div>

                            </div>
                        );
                    })()}

                    {/* The CMP's banner acceptance next to this page's statistics consent */}
                    {showData && domain && (
                        <ConsentRatesBridge
                            platform={localStorage.getItem("platform") || "consents"}
                            domain={domain}
                            fromIso={fromIso}
                            toIso={toIso}
                            statisticsConsent={data.totals?.consentRate}
                        />
                    )}

                    {/* Moved here from Overview (Home now shows insights only) */}
                    {showData && <ConsentImpactPanel impact={data.consentImpact} modelled={data.modelled} />}
                    {showData && domain && <ConsentRevenuePanel domain={domain} from={data.from} to={data.to} revenueMode={revenueMode} />}
                </div>
            </div>
        </div>
    );
}
