// Products: per product units, orders, revenue, share and the change against
// the same dates last year; what's bought together; days from booking to the
// item's date (a departure, a check-in); channel and country per product.
// Backed by api/analytics-sales.js?view=products. Needs the purchase event to
// send line items (products: id, name, category, quantity, price, date).
const { useState, useMemo } = React;
const Link = window.ReactRouterDOM.Link;
import { analyticsSalesPath } from "../../Functions/domainPathSegments.js";
import StickyPageTitle from "../../Components/Header/Sticky/index.js";
import { ScannerHost } from "../../API/host.js";
import { useAnalyticsPageChrome, authHeaders, formatPercent, formatCount, useCompareRange, MiniBar } from "./_shared.js";
import { IconCash, IconFunnel, IconClock, IconTarget } from "./Icons.js";
import { money, useJson } from "./Sales.js";
import "./Analytics.css";
import { appLocale } from "../../Functions/format.js";
import { t } from "../../i18n/index.js";

const CHANNEL = { organic: "Organic search", paid: "Paid search & ads", paid_social: "Paid social", referral: "Referral", direct: "Direct", untraced: "Not traceable" };
const LEAD_LABEL = { "0to1": "Same or next day", "2to7": "2–7 days", "8to30": "8–30 days", "31to90": "1–3 months", over90: "Over 3 months" };

let countryNames = null;
function countryName(code) {
    if (!code) return t("Unknown country");
    try {
        countryNames = countryNames || new Intl.DisplayNames([appLocale()], { type: "region" });
        return countryNames.of(code) || code;
    } catch {
        return code;
    }
}

/** "Direct 60% · Paid 40%" from revenue per key. */
function shares(list, label) {
    const total = list.reduce((s, x) => s + x.revenue, 0);
    if (!total) return "—";
    return list.slice(0, 3).map((x) => `${label(x.key)} ${formatPercent((x.revenue / total) * 100, 0)}`).join(" · ");
}

function Trend({ value }) {
    if (value == null || !Number.isFinite(value)) return <span className="sa-sales-delta sa-sales-delta--none">—</span>;
    const up = value >= 0;
    return <span className={`sa-sales-delta sa-sales-delta--${Math.round(value) === 0 ? "flat" : up ? "good" : "bad"}`}>{up ? "▲" : "▼"} {formatPercent(Math.abs(value), 0)}</span>;
}

export default function AnalyticsProducts() {
    document.title = "Products | Intastellar Analytics";
    const { domain, getLastDays, setLastDays, fromDate, setFromDate, toDate, setToDate, fromIso, toIso } = useAnalyticsPageChrome();
    const compare = useCompareRange();
    const [sort, setSort] = useState("revenue");
    const qs = domain ? new URLSearchParams({ domain, from: fromIso, to: toIso, view: "products" }) : null;
    const { loading, data, error } = useJson(qs ? `${ScannerHost}/api/analytics-sales?${qs}` : null, authHeaders(), [domain, fromIso, toIso]);
    const currency = data?.currency || "EUR";
    const lastYear = data?.compare?.yoyFrom?.slice(0, 4);
    const rows = useMemo(() => [...(data?.products || [])].sort((a, b) => (b[sort] ?? -Infinity) - (a[sort] ?? -Infinity)), [data, sort]);
    const maxShare = Math.max(1, ...rows.map((r) => r.share));
    const sortHead = (key, label) => (
        <th className="sa-table__num">
            <button type="button" className="sa-sales-sort" aria-pressed={sort === key} onClick={() => setSort(key)}>{label}{sort === key ? " ↓" : ""}</button>
        </th>
    );

    return (
        <div style={{ flex: "1", minWidth: 0 }}>
            <StickyPageTitle
                className="sa-sticky-header"
                title="Products"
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
                <div className="sa-page sa-sales-page" aria-busy={loading}>
                    {!domain && <p className="sa-notice">{t("Select a domain in the header to view products.")}</p>}
                    {domain && loading && !data && <p className="sa-notice">{t("Loading…")}</p>}
                    {domain && error && <p className="sa-notice sa-notice--error">{t("Products could not be loaded.")}</p>}

                    {data && rows.length === 0 && (
                        <div className="sa-panel">
                            <h3 className="sa-panel__title"><IconCash className="sa-icon" /> {t("No products in this period")}</h3>
                            <p className="sa-panel__sub">
                                {t("This page needs the purchase event to send each line item. Add a date to bookings (departure, check-in) to see how far ahead people book.")}
                            </p>
                            <pre className="sa-event-row__snippet">{`intaAnalytics.track('purchase', {
  value: 664, currency: 'DKK', transactionId: 'BOOKING-ID',
  products: [
    { id: 'ADULT', name: 'Adult ticket', category: 'Tickets', quantity: 2, price: 200, date: '2026-07-14' },
    { id: 'BIKE',  name: 'Bicycle',      category: 'Add-ons', quantity: 2, price: 132, date: '2026-07-14' },
  ],
});`}</pre>
                            <p className="sa-goals-manage"><Link to={analyticsSalesPath(domain)}>← {t("Sales")}</Link></p>
                        </div>
                    )}

                    {data && rows.length > 0 && (
                        <>
                            <div className="sa-panel sa-sales-products">
                                <h3 className="sa-panel__title">
                                    <IconCash className="sa-icon" /> {t("Products")}
                                    <span className="sa-panel__consent-note">
                                        {t("{revenue} from {orders} orders · {lastYear} same dates: {last}", { revenue: money(data.revenue, currency), orders: formatCount(data.orders), lastYear, last: money(data.lastYearRevenue, currency) })}
                                    </span>
                                </h3>
                                <div className="sa-table-scroll">
                                    <table className="sa-table">
                                        <thead>
                                            <tr>
                                                <th>{t("Product")}</th>
                                                {sortHead("units", t("Units"))}
                                                {sortHead("orders", t("Orders"))}
                                                {sortHead("revenue", t("Revenue"))}
                                                {sortHead("share", t("Share"))}
                                                {sortHead("vsYoy", t("vs {year}", { year: lastYear }))}
                                                {data.hasLeadTimes && <th className="sa-table__num" title={t("Median days from booking to the item's date")}>{t("Booked ahead")}</th>}
                                                <th>{t("Channel")}</th>
                                                <th>{t("Country")}</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {rows.map((r) => (
                                                <tr key={r.key}>
                                                    <td className="sa-sales-wrap">{r.name || r.key}{r.category && <small className="sa-sales-muted"> · {r.category}</small>}</td>
                                                    <td className="sa-table__num">{formatCount(r.units)}</td>
                                                    <td className="sa-table__num">{formatCount(r.orders)}</td>
                                                    <td className="sa-table__num">{money(r.revenue, currency)}</td>
                                                    <td className="sa-table__num sa-sales-share"><MiniBar value={r.share} max={maxShare} /> {formatPercent(r.share, 0)}</td>
                                                    <td className="sa-table__num"><Trend value={r.vsYoy} /></td>
                                                    {data.hasLeadTimes && <td className="sa-table__num">{r.leadTime.median != null ? t("{days} days", { days: formatCount(r.leadTime.median) }) : "—"}</td>}
                                                    <td className="sa-sales-wrap sa-sales-muted">{shares(r.channels, (k) => t(CHANNEL[k] || k))}</td>
                                                    <td className="sa-sales-wrap sa-sales-muted">{shares(r.countries, countryName)}</td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            </div>

                            <div className="sa-sales-two">
                                <div className="sa-panel">
                                    <h3 className="sa-panel__title"><IconFunnel className="sa-icon" /> {t("Bought together")}</h3>
                                    {data.together.length === 0 ? (
                                        <p className="sa-insights__empty">{t("No orders with more than one product in this period.")}</p>
                                    ) : (
                                        <table className="sa-table">
                                            <thead><tr><th>{t("Products")}</th><th className="sa-table__num">{t("Orders")}</th><th className="sa-table__num" title={t("Share of the first product's orders that include the second")}>{t("Attach rate")}</th></tr></thead>
                                            <tbody>
                                                {data.together.map((p) => (
                                                    <tr key={`${p.a}|${p.b}`}>
                                                        <td className="sa-sales-wrap">{p.a} + {p.b}</td>
                                                        <td className="sa-table__num">{formatCount(p.orders)}</td>
                                                        <td className="sa-table__num">{p.ofA != null ? formatPercent(p.ofA, 0) : "—"}</td>
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    )}
                                </div>
                                <div className="sa-panel">
                                    <h3 className="sa-panel__title"><IconClock className="sa-icon" /> {t("Days between booking and the date booked")}</h3>
                                    {!data.hasLeadTimes ? (
                                        <p className="sa-insights__empty">{t("Send a date with each line item (date: 'YYYY-MM-DD', the departure or check-in) to see how far ahead people book.")}</p>
                                    ) : (
                                        <>
                                            <p className="sa-panel__sub">{t("Half of the items are booked {days} days or less ahead.", { days: formatCount(data.leadTime.median) })}</p>
                                            <ul className="sa-goal-bars">
                                                {data.leadTime.buckets.map((b) => (
                                                    <li key={b.key}>
                                                        <span>{t(LEAD_LABEL[b.key])}</span>
                                                        <MiniBar value={b.count} max={Math.max(1, ...data.leadTime.buckets.map((x) => x.count))} />
                                                        <span className="sa-goal-bars__n">{formatCount(b.count)}</span>
                                                    </li>
                                                ))}
                                            </ul>
                                        </>
                                    )}
                                </div>
                            </div>
                            <p className="sa-goals-manage"><Link to={analyticsSalesPath(domain)}>← {t("Sales")}</Link></p>
                        </>
                    )}
                </div>
            </div>
        </div>
    );
}
