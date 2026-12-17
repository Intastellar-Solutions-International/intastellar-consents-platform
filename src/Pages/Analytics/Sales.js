// Sales: revenue, orders, average order value, conversion rate and blended
// ROAS (each against the period before and the same dates last year), how
// many bookings the purchase event actually caught, weekly revenue against
// ad spend, the checkout funnel, campaigns per ad platform (clicks →
// sessions → orders → revenue, with live spend), and where sales come from.
// Backed by api/analytics-sales.js and api/ad-campaign-report.js. Shown on
// revenue dashboards (useShowsRevenue); products have their own page.
const { useState, useEffect, useMemo, useRef } = React;
const Link = window.ReactRouterDOM.Link;
import { analyticsSettingsPath, analyticsAdSpendPath, analyticsProductsPath } from "../../Functions/domainPathSegments.js";
import StickyPageTitle from "../../Components/Header/Sticky/index.js";
import { ScannerHost } from "../../API/host.js";
import {
    useAnalyticsPageChrome, authHeaders, formatPercent, formatCount, useCompareRange,
    MiniBar, KpiCard, useShowsRevenue, CURRENCY_SYMBOLS,
} from "./_shared.js";
import { IconCash, IconTarget, IconTrendingUp, IconFunnel, IconAlertTriangle, IconMegaphone, IconGlobe, IconBarChart, IconCheckCircle, IconXCircle, IconInfoCircle } from "./Icons.js";
import { useExcludeBots } from "../../Functions/botFilter.js";
import { buildCampaignGroups } from "./salesCampaigns.js";
import "./Analytics.css";
import { appLocale } from "../../Functions/format.js";
import { t } from "../../i18n/index.js";

const PLATFORM_LABEL = { google_ads: "Google Ads", meta_ads: "Meta", microsoft_ads: "Microsoft Ads", linkedin_ads: "LinkedIn Ads" };

/** Whole currency units — the KPIs and tables don't need cents. */
export function money(amount, currency) {
    const symbol = CURRENCY_SYMBOLS[currency] ?? (currency ? currency + " " : "");
    return `${symbol}${Math.round(Number(amount) || 0).toLocaleString(appLocale())}`;
}
/** Revenue per unit of spend; "—" when nothing can be attributed (no revenue) or nothing was spent. */
export function roasText(revenue, spend) {
    if (!(spend > 0) || !(revenue > 0)) return "—";
    return `${(revenue / spend).toLocaleString(appLocale(), { maximumFractionDigits: 1 })}×`;
}
function rateText(v) {
    if (v == null || !Number.isFinite(v)) return "—";
    return formatPercent(v, v < 1 ? 2 : v < 10 ? 1 : 0);
}

function channelLabel(key) {
    return key === "organic" ? t("Organic search")
        : key === "paid" ? t("Paid search & ads")
        : key === "paid_social" ? t("Paid social")
        : key === "referral" ? t("Referral")
        : t("Direct");
}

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

export function useJson(url, headers, deps) {
    const [state, setState] = useState({ loading: false, data: null, error: null });
    useEffect(() => {
        if (!url) { setState({ loading: false, data: null, error: null }); return undefined; }
        let cancelled = false;
        setState((s) => ({ ...s, loading: true, error: null }));
        fetch(url, { headers })
            .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
            .then((data) => { if (!cancelled) setState({ loading: false, data, error: null }); })
            .catch((e) => { if (!cancelled) setState({ loading: false, data: null, error: e.message }); });
        return () => { cancelled = true; };
    }, deps); // eslint-disable-line react-hooks/exhaustive-deps
    return state;
}

const yearOf = (iso) => (iso ? String(iso).slice(0, 4) : "");

/** One comparison line: "▲ 12% vs previous period". */
function Delta({ value, base, label, invert = false }) {
    if (value == null || !Number.isFinite(value)) {
        return <span className="sa-sales-delta sa-sales-delta--none">{base > 0 || base == null ? "—" : t("none")} {label}</span>;
    }
    const up = value >= 0;
    const good = invert ? !up : up;
    return (
        <span className={`sa-sales-delta sa-sales-delta--${Math.round(value) === 0 ? "flat" : good ? "good" : "bad"}`}>
            {Math.round(value) === 0 ? "±0%" : `${up ? "▲" : "▼"} ${formatPercent(Math.abs(value), 0)}`} {label}
        </span>
    );
}

function Kpi({ icon, label, metric, format, compare, sub }) {
    return (
        <KpiCard icon={icon} label={label} value={metric?.value == null ? "—" : format(metric.value)} sub={sub}>
            <span className="sa-sales-deltas">
                <Delta value={metric?.vsPrev} base={metric?.prev} label={t("vs previous period")} />
                <Delta value={metric?.vsYoy} base={metric?.yoy} label={t("vs same dates {year}", { year: yearOf(compare.yoyFrom) })} />
            </span>
        </KpiCard>
    );
}

/** Receipt pages: bookings seen against purchases tracked on each. */
function CoverageTable({ coverage }) {
    return (
        <table className="sa-table">
            <thead>
                <tr>
                    <th>{t("Receipt page")}</th>
                    <th className="sa-table__num">{t("Bookings")}</th>
                    <th className="sa-table__num">{t("Tracked")}</th>
                    <th className="sa-table__num">{t("Coverage")}</th>
                </tr>
            </thead>
            <tbody>
                {coverage.pages.map((p) => (
                    <tr key={p.page} className={p.counted ? "" : "sa-loc__row--muted"}>
                        <td className="sa-sales-wrap">{p.page}</td>
                        <td className="sa-table__num">{p.counted ? formatCount(p.bookings) : t("{views} views, not counted", { views: formatCount(p.views) })}</td>
                        <td className="sa-table__num">{formatCount(p.tracked)}</td>
                        <td className={"sa-table__num" + (p.counted && p.bookings > 0 && p.tracked === 0 ? " sa-sales-bad" : "")}>
                            {p.counted && p.bookings ? formatPercent((p.tracked / p.bookings) * 100, 0) : "—"}
                        </td>
                    </tr>
                ))}
            </tbody>
        </table>
    );
}

const STATUS = {
    bad:  { Icon: IconXCircle,       label: "Problem" },
    warn: { Icon: IconAlertTriangle, label: "Improve" },
    info: { Icon: IconInfoCircle,    label: "Note" },
    ok:   { Icon: IconCheckCircle,   label: "OK" },
};
const RANK = { bad: 0, warn: 1, info: 2, ok: 3 };
const dateText = (iso) => (iso ? new Date(iso).toLocaleDateString(appLocale()) : "—");
const pctText = (v) => formatPercent(v ?? 0, 0);

/** Words for one check from api/_sales.js shapeHealth(): title, what was found, how to fix it. */
function describe(c, ctx) {
    const { domain, coverage, event } = ctx;
    const settings = <Link to={analyticsSettingsPath(domain) + "#goals"}>{t("Analytics settings")}</Link>;
    switch (c.key) {
        case "registered": return {
            title: t("Purchase event registered"),
            detail: t("No event is registered with the type Purchase, so nothing counts as a sale."),
            fix: <>{t("Register the event your receipt page fires as Purchase, or add a dataLayer rule for it.")} {settings}</>,
        };
        case "arriving":
            if (c.status === "ok") return { title: t("Purchases are arriving"), detail: t("{orders} orders in this period, the last on {date}.", { orders: formatCount(c.orders), date: dateText(c.lastPurchaseAt) }) };
            if (c.orders > 0) return {
                title: t("Purchases stopped arriving"),
                detail: t("None since {date} ({days} days), while {sessions} sessions reached checkout.", { date: dateText(c.lastPurchaseAt), days: formatCount(c.quietDays), sessions: formatCount(c.checkoutSessions) }),
                fix: t("Check that the receipt pages still fire “{event}” — a changed page or tag stops it silently.", { event }),
            };
            return {
                title: t("No purchases in this period"),
                detail: c.lastPurchaseAt
                    ? t("The last “{event}” arrived on {date}.", { event, date: dateText(c.lastPurchaseAt) }) + (c.checkoutSessions > 0 ? " " + t("{sessions} sessions reached checkout meanwhile.", { sessions: formatCount(c.checkoutSessions) }) : "")
                    : t("“{event}” has never arrived.", { event }),
                fix: c.checkoutSessions > 0 ? t("People are checking out, so the receipt pages (including the ones after online payment) aren't firing it.") : null,
            };
        case "coverage": return {
            title: t("Every receipt page fires the purchase"),
            detail: t("{tracked} of ~{bookings} bookings tracked ({pct}).", { tracked: formatCount(c.tracked), bookings: formatCount(c.bookings), pct: pctText(c.pct) })
                + (c.missingPages.length ? " " + t("Nothing tracked on: {pages}.", { pages: c.missingPages.map((p) => `${p.page} (${formatCount(p.bookings)})`).join(", ") }) : ""),
            fix: c.status === "ok" ? null : <>{t("Fire the purchase on those pages, or add a dataLayer rule for the event they push (e.g. Universal Analytics' eec.purchase).")} {settings}</>,
            more: <>
                <CoverageTable coverage={coverage} />
                <p className="sa-history-note">{t("Bookings are counted from receipt pages with a booking id in the address, seen by every visitor with or without consent.")}</p>
            </>,
        };
        case "value": return c.status === "ok"
            ? { title: t("Purchases carry a value"), detail: t("All {total} purchase events sent a value.", { total: formatCount(c.total) }) }
            : { title: t("Purchases without a value"), detail: t("{missing} of {total} sent no value and count as 0 revenue.", { missing: formatCount(c.missing), total: formatCount(c.total) }), fix: t("Send value as a number with the purchase, or check the dataLayer rule's value path.") };
        case "currency": return c.status === "ok"
            ? { title: t("Purchases carry a currency"), detail: t("All {total} purchase events sent a currency.", { total: formatCount(c.total) }) }
            : { title: t("Purchases without a currency"), detail: t("{missing} of {total} sent no currency and are counted as EUR.", { missing: formatCount(c.missing), total: formatCount(c.total) }), fix: t("Send currency, or enter a fixed code such as DKK as the dataLayer rule's currency.") };
        case "transactionId": return c.status === "ok"
            ? { title: t("Purchases carry a transaction ID"), detail: t("Repeats of the same order are removed by it.") }
            : { title: t("Purchases without a transaction ID"), detail: t("{missing} of {total} sent none, so a repeated event counts twice and a sale can't be linked to where checkout began.", { missing: formatCount(c.missing), total: formatCount(c.total) }), fix: t("Send the order or booking number as transactionId.") };
        case "duplicates": return c.status === "ok"
            ? { title: t("No duplicate purchase events"), detail: t("Each order fired once.") }
            : { title: t("Duplicate purchase events"), detail: t("{duplicates} of {total} purchase events repeated an order already counted (a reloaded receipt, or two tags); each order counts once.", { duplicates: formatCount(c.duplicates), total: formatCount(c.total) }) };
        case "products": return c.status === "ok"
            ? { title: t("Purchases include line items"), detail: t("Products and what's bought together can be shown.") }
            : { title: t("Purchases without line items"), detail: t("{n} of {total} purchases include line items, so Products stays empty or incomplete.", { n: formatCount(c.withProducts), total: formatCount(c.total) }), fix: t("Send products (id, name, category, quantity, price), or set the dataLayer rule's line items path.") };
        case "productDates": return c.status === "ok"
            ? { title: t("Line items carry a date"), detail: t("Days between booking and the date booked are shown on Products.") }
            : { title: t("Line items without a date"), detail: t("How far ahead people book can't be shown."), fix: t("Add date (YYYY-MM-DD, e.g. the departure) to each item, if it applies.") };
        case "checkoutLink": return c.status === "ok"
            ? { title: t("Checkout steps carry the transaction ID"), detail: t("{pct} of checkout events do, so a sale keeps its source even when it completes in another visit.", { pct: pctText(c.pct) }) }
            : { title: t("Checkout steps without a transaction ID"), detail: t("{n} of {total} checkout events carry one. When the purchase lands in another visit (a payment app, the receipt opened in a new browser), the sale loses its source.", { n: formatCount(c.withTxn), total: formatCount(c.total) }), fix: t("Send the order or booking number as transactionId with begin_checkout and checkout too, once it exists.") };
        case "sources": return c.status === "ok"
            ? { title: t("Sales have a known source"), detail: t("{pct} of sales came from a channel other than direct.", { pct: pctText(c.pct) }) }
            : { title: t("Few sales have a known source"), detail: t("{n} of {orders} sales came from a channel other than direct.", { n: formatCount(c.sourced), orders: formatCount(c.orders) }), fix: t("Usually one of the checks above: purchases on pages opened from an email, or after payment in another browser, can't be traced. Tag campaign links with utm_campaign.") };
        case "spendSync": return {
            title: t("Synced ad spend is incomplete"),
            detail: t("The nightly copy has {synced} for this period; the ad accounts report {live}. Days are missing, so Ad Spend totals and the weekly chart fall short.", { synced: money(c.synced, ctx.currency), live: money(c.live, ctx.currency) }),
            fix: <>{t("Open Ad Spend, pick this period and press Sync to fetch the missing days.")} <Link to={analyticsAdSpendPath(domain)}>{t("Open Ad Spend")}</Link></>,
        };
        case "campaignTags": return c.status === "ok"
            ? { title: t("Ad campaigns are tagged"), detail: t("Every campaign with clicks brought tagged visits.") }
            : { title: t("Ad campaigns without tagged visits"), detail: t("Clicks but no visit tagged with the campaign: {names}.", { names: c.names.join(", ") }), fix: t("Add utm_campaign with the campaign's name or ID to the ads' links (or keep Google's auto-tagging on) — otherwise its sales can't be credited.") };
        default: return { title: c.key, detail: "" };
    }
}

function HealthRow({ c, ctx }) {
    const d = describe(c, ctx);
    const { Icon, label } = STATUS[c.status];
    return (
        <li className={`sa-health__item sa-health__item--${c.status}`}>
            <span className="sa-health__status"><Icon className="sa-icon" aria-hidden="true" /> {t(label)}</span>
            <div className="sa-health__body">
                <strong>{d.title}</strong>
                {d.detail && <span>{d.detail}</span>}
                {d.fix && <span className="sa-health__fix">{d.fix}</span>}
                {d.more && <details className="sa-health__more"><summary>{t("Details")}</summary>{d.more}</details>}
            </div>
        </li>
    );
}

/**
 * Tracking health check: problems and improvements first, each with the fix;
 * passing checks folded away. Sorted bad → warn → info → ok.
 */
function HealthCheck({ checks, ctx }) {
    if (!checks.length) return null;
    const sorted = [...checks].sort((a, b) => RANK[a.status] - RANK[b.status]);
    const open = sorted.filter((c) => c.status === "bad" || c.status === "warn");
    const rest = sorted.filter((c) => c.status === "ok" || c.status === "info");
    const n = (s) => checks.filter((c) => c.status === s).length;
    return (
        <div className="sa-panel sa-health">
            <div className="sa-health__head">
                <h3 className="sa-panel__title">
                    {n("bad") ? <IconXCircle className="sa-icon sa-health__icon--bad" /> : n("warn") ? <IconAlertTriangle className="sa-icon sa-health__icon--warn" /> : <IconCheckCircle className="sa-icon sa-health__icon--ok" />}
                    {" "}{t("Tracking health")}
                </h3>
                <p className="sa-health__summary">
                    {[n("bad") && t("{count} problems", { count: n("bad") }), n("warn") && t("{count} to improve", { count: n("warn") }), t("{count} of {total} checks pass", { count: n("ok"), total: checks.length })].filter(Boolean).join(" · ")}
                </p>
            </div>
            {open.length > 0 && <ul className="sa-health__list">{open.map((c) => <HealthRow key={c.key} c={c} ctx={ctx} />)}</ul>}
            {rest.length > 0 && (
                <details className="sa-health__passed" open={!open.length}>
                    <summary>{t("{count} more checks", { count: rest.length })}</summary>
                    <ul className="sa-health__list">{rest.map((c) => <HealthRow key={c.key} c={c} ctx={ctx} />)}</ul>
                </details>
            )}
        </div>
    );
}

/**
 * Tracking health, folded into the page header: an icon whose colour and
 * symbol say the worst status, a count of what needs attention, and the full
 * check list in a panel on click. Escape or a click outside closes it.
 */
function HealthButton({ checks, ctx }) {
    const [open, setOpen] = useState(false);
    const [pos, setPos] = useState(null);
    const ref = useRef(null);
    // Fixed to the window, under the button, but never past either edge — the
    // header toolbar sits mid-page, so a panel hung off the button ran off screen
    useEffect(() => {
        if (!open) return undefined;
        const place = () => {
            const btn = ref.current?.querySelector(".sa-health-btn");
            if (!btn) return;
            const r = btn.getBoundingClientRect();
            const margin = 16;
            const width = Math.min(760, window.innerWidth - margin * 2);
            const left = Math.min(Math.max(margin, r.left), window.innerWidth - width - margin);
            const top = r.bottom + 8;
            setPos({ left, top, width, maxHeight: Math.max(200, window.innerHeight - top - margin) });
        };
        place();
        window.addEventListener("resize", place);
        window.addEventListener("scroll", place, true);
        return () => { window.removeEventListener("resize", place); window.removeEventListener("scroll", place, true); };
    }, [open]);
    useEffect(() => {
        if (!open) return undefined;
        const onDown = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
        const onKey = (e) => { if (e.key === "Escape") setOpen(false); };
        document.addEventListener("mousedown", onDown);
        document.addEventListener("keydown", onKey);
        return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
    }, [open]);
    if (!checks.length) return null;
    const bad = checks.filter((c) => c.status === "bad").length;
    const warn = checks.filter((c) => c.status === "warn").length;
    const status = bad ? "bad" : warn ? "warn" : "ok";
    const { Icon } = STATUS[status];
    const label = bad
        ? t("Tracking health: {count} problems", { count: bad + warn })
        : warn ? t("Tracking health: {count} to improve", { count: warn }) : t("Tracking health: all checks pass");
    return (
        <div className="sa-health-btn__wrap" ref={ref}>
            <button type="button" className={`sa-health-btn sa-health-btn--${status}`} aria-expanded={open} aria-haspopup="dialog"
                title={label} aria-label={label} onClick={() => setOpen((o) => !o)}>
                <Icon className="sa-icon" aria-hidden="true" />
                <span className="sa-health-btn__text">{t("Tracking")}</span>
                {bad + warn > 0 && <span className="sa-health-btn__count">{bad + warn}</span>}
            </button>
            {open && pos && (
                <div className="sa-health-pop" role="dialog" aria-label={t("Tracking health")} style={pos}>
                    <HealthCheck checks={checks} ctx={ctx} />
                </div>
            )}
        </div>
    );
}

/** Mondays from the week of `from` to `to`, YYYY-MM-DD (as date_trunc('week') keys them). */
function weekKeys(from, to) {
    const out = [];
    const d = new Date(from.getFullYear(), from.getMonth(), from.getDate());
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    const end = new Date(to.getFullYear(), to.getMonth(), to.getDate());
    while (d <= end && out.length < 120) {
        out.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`);
        d.setDate(d.getDate() + 7);
    }
    return out;
}

function useWidth(ref) {
    const [w, setW] = useState(0);
    useEffect(() => {
        if (!ref.current) return undefined;
        const ro = new ResizeObserver(([e]) => setW(Math.floor(e.contentRect.width)));
        ro.observe(ref.current);
        return () => ro.disconnect();
    }, [ref]);
    return w;
}

/** A bar with 4px rounded top corners, anchored to the baseline. */
function barPath(x, y, w, h) {
    if (h <= 0 || w <= 0) return "";
    const r = Math.min(4, w / 2, h);
    return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

/** Weekly revenue beside weekly ad spend — both money, one axis. */
function WeeklyChart({ weekly, from, to, currency }) {
    const wrap = useRef(null);
    const width = useWidth(wrap);
    const [hover, setHover] = useState(null);
    const weeks = useMemo(() => {
        const byWeek = new Map(weekly.map((w) => [w.week, w]));
        return weekKeys(from, to).map((k) => byWeek.get(k) || { week: k, revenue: 0, orders: 0, spend: 0 });
    }, [weekly, from, to]);
    const hasSpend = weeks.some((w) => w.spend > 0);
    const hasImported = weeks.some((w) => w.importedRevenue > 0);
    const showLegend = hasSpend || hasImported;
    const H = 240, PAD = { t: 12, r: 8, b: 28, l: 56 };
    const innerW = Math.max(0, width - PAD.l - PAD.r), innerH = H - PAD.t - PAD.b;
    const max = Math.max(1, ...weeks.map((w) => Math.max(w.revenue, hasSpend ? w.spend : 0)));
    const step = Math.pow(10, Math.floor(Math.log10(max)));
    const top = Math.ceil(max / step) * step;
    const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * top);
    const slot = weeks.length ? innerW / weeks.length : 0;
    const gap = 2;
    const barW = Math.max(1, (slot * 0.72 - (hasSpend ? gap : 0)) / (hasSpend ? 2 : 1));
    const y = (v) => PAD.t + innerH - (v / top) * innerH;
    const labelEvery = Math.max(1, Math.ceil(weeks.length / Math.max(1, Math.floor(innerW / 64))));
    const fmtWeek = (k) => new Date(k + "T00:00:00").toLocaleDateString(appLocale(), { day: "numeric", month: "short" });
    const h = hover != null ? weeks[hover] : null;

    return (
        <div className="sa-panel sa-sales-chart">
            <div className="sa-sales-chart__head">
                <h3 className="sa-panel__title"><IconBarChart className="sa-icon" /> {hasSpend ? t("Revenue and ad spend per week") : t("Revenue per week")}</h3>
                {showLegend && (
                    <ul className="sa-sales-legend">
                        <li><span className="sa-sales-legend__swatch sa-sales-legend__swatch--revenue" /> {hasImported ? t("Revenue, tracked") : t("Revenue")}</li>
                        {hasImported && <li><span className="sa-sales-legend__swatch sa-sales-legend__swatch--imported" /> {t("Revenue from GA4")}</li>}
                        {hasSpend && <li><span className="sa-sales-legend__swatch sa-sales-legend__swatch--spend" /> {t("Ad spend")}</li>}
                    </ul>
                )}
            </div>
            <div className="sa-sales-chart__plot" ref={wrap} onMouseLeave={() => setHover(null)}>
                {width > 0 && (
                    <svg width={width} height={H} role="img" aria-label={hasSpend ? t("Revenue and ad spend per week") : t("Revenue per week")}>
                        {ticks.map((v) => (
                            <g key={v}>
                                <line x1={PAD.l} x2={width - PAD.r} y1={y(v)} y2={y(v)} className="sa-sales-chart__grid" />
                                <text x={PAD.l - 8} y={y(v)} dy="0.32em" textAnchor="end" className="sa-sales-chart__tick">
                                    {formatCount(v, { abbreviate: true })}
                                </text>
                            </g>
                        ))}
                        {weeks.map((w, i) => {
                            const x0 = PAD.l + i * slot + slot * 0.14;
                            return (
                                <g key={w.week}>
                                    <path d={barPath(x0, y(w.revenue), barW, PAD.t + innerH - y(w.revenue))} className={w.importedRevenue > 0 ? "sa-sales-chart__bar--imported" : "sa-sales-chart__bar--revenue"} />
                                    {/* the tracked part at the bottom; the GA4 part above it in the lighter shade */}
                                    {w.importedRevenue > 0 && w.revenue > w.importedRevenue && (
                                        <rect x={x0} y={y(w.revenue - w.importedRevenue)} width={barW} height={PAD.t + innerH - y(w.revenue - w.importedRevenue)} className="sa-sales-chart__bar--revenue" />
                                    )}
                                    {hasSpend && <path d={barPath(x0 + barW + gap, y(w.spend), barW, PAD.t + innerH - y(w.spend))} className="sa-sales-chart__bar--spend" />}
                                    {i % labelEvery === 0 && (
                                        <text x={PAD.l + i * slot + slot / 2} y={H - 8} textAnchor="middle" className="sa-sales-chart__tick">{fmtWeek(w.week)}</text>
                                    )}
                                    <rect x={PAD.l + i * slot} y={PAD.t} width={slot} height={innerH} fill="transparent"
                                        onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} tabIndex={-1} />
                                </g>
                            );
                        })}
                        {hover != null && <rect x={PAD.l + hover * slot} y={PAD.t} width={slot} height={innerH} className="sa-sales-chart__hover" pointerEvents="none" />}
                    </svg>
                )}
                {h && (
                    <div className="sa-sales-chart__tip" style={{ left: Math.min(Math.max(PAD.l + hover * slot + slot / 2, 90), width - 90) }}>
                        <strong>{t("Week of {date}", { date: fmtWeek(h.week) })}</strong>
                        <span><i className="sa-sales-legend__swatch sa-sales-legend__swatch--revenue" /> {t("Revenue")} {money(h.revenue, currency)} · {t("{count} orders", { count: formatCount(h.orders) })}</span>
                        {h.importedRevenue > 0 && <span><i className="sa-sales-legend__swatch sa-sales-legend__swatch--imported" /> {t("of which from GA4: {amount} · {count} orders", { amount: money(h.importedRevenue, currency), count: formatCount(h.importedOrders) })}</span>}
                        {hasSpend && <span><i className="sa-sales-legend__swatch sa-sales-legend__swatch--spend" /> {t("Ad spend")} {money(h.spend, currency)} · ROAS {roasText(h.revenue, h.spend)}</span>}
                    </div>
                )}
            </div>
            <details className="sa-sales-chart__table">
                <summary>{t("Show as table")}</summary>
                <table className="sa-table">
                    <thead><tr><th>{t("Week")}</th><th className="sa-table__num">{t("Orders")}</th><th className="sa-table__num">{t("Revenue")}</th>{hasSpend && <th className="sa-table__num">{t("Ad spend")}</th>}</tr></thead>
                    <tbody>
                        {weeks.filter((w) => w.revenue || w.spend || w.orders).map((w) => (
                            <tr key={w.week}><td>{fmtWeek(w.week)}</td><td className="sa-table__num">{formatCount(w.orders)}</td><td className="sa-table__num">{money(w.revenue, currency)}</td>{hasSpend && <td className="sa-table__num">{money(w.spend, currency)}</td>}</tr>
                        ))}
                    </tbody>
                </table>
            </details>
        </div>
    );
}

/**
 * Purchases from Google Analytics: import them (once; the nightly sync keeps
 * them current), see what's in, and switch them off. They only fill gaps —
 * an order we tracked ourselves wins (api/_ga4-orders.js).
 */
function Ga4Bar({ data, domain, include, setInclude, onImported }) {
    const [busy, setBusy] = useState(false);
    const [msg, setMsg] = useState(null);
    if (!data.ga4?.connected && !data.ga4?.status) return null;
    const st = data.ga4.status;
    const run = async (range) => {
        setBusy(true);
        setMsg(null);
        const qs = new URLSearchParams({ action: "import-ga4", domain, ...(range ? { range } : {}) });
        const r = await fetch(`${ScannerHost}/api/analytics-sales?${qs}`, { method: "POST", headers: authHeaders() }).catch(() => null);
        const body = await r?.json().catch(() => null);
        setBusy(false);
        if (!r?.ok) { setMsg({ error: true, text: body?.error || t("The import failed.") }); return; }
        setMsg({ error: false, text: t("{count} orders imported from Google Analytics.", { count: formatCount(body.result.orders) }) });
        onImported();
    };
    const date = (d) => (d ? new Date(d).toLocaleDateString(appLocale()) : "—");
    return (
        <div className="sa-panel sa-ga4-bar">
            <div className="sa-ga4-bar__text">
                <strong>{t("Purchases from Google Analytics")}</strong>
                {st ? (
                    <span>
                        {t("{count} orders imported ({from} – {to}), updated nightly. They fill the gaps: an order tracked here always wins.", { count: formatCount(st.importedOrders), from: date(st.firstDay), to: date(st.lastDay) })}
                        {include && data.imported?.orders > 0 && " " + t("In this period: {count} orders, {amount}.", { count: formatCount(data.imported.orders), amount: money(data.imported.revenue, data.currency) })}
                    </span>
                ) : (
                    <span>{t("Google Analytics is connected. Import its purchases to fill the orders this site's tracking missed — two seasons back, with line items.")}</span>
                )}
                {msg && <span className={msg.error ? "sa-sales-bad" : ""}>{msg.text}</span>}
            </div>
            <div className="sa-ga4-bar__actions">
                {st && (
                    <label className="sa-ga4-bar__switch">
                        <input type="checkbox" checked={include} onChange={(e) => setInclude(e.target.checked)} />
                        {t("Include GA4 purchases")}
                    </label>
                )}
                {data.ga4.connected && (
                    <button type="button" className={"sa-btn sa-btn--sm" + (st ? " sa-btn--ghost" : "")} disabled={busy} onClick={() => run(st ? "full" : null)}>
                        {busy ? t("Importing…") : st ? t("Re-import") : t("Import from GA4")}
                    </button>
                )}
            </div>
        </div>
    );
}

function Funnel({ steps }) {
    const first = steps[0]?.sessions || 0;
    return (
        <div className="sa-panel">
            <h3 className="sa-panel__title"><IconFunnel className="sa-icon" /> {t("Checkout funnel")}</h3>
            <p className="sa-panel__sub">{t("Consented sessions that got at least this far. Steps that fire on the same page are shown as one.")}</p>
            <ol className="sa-sales-funnel">
                {steps.map((s, i) => (
                    <li key={s.key}>
                        {i > 0 && (
                            <div className={"sa-sales-funnel__drop" + (s.worst ? " sa-sales-funnel__drop--worst" : "")}>
                                {s.dropPct > 0 ? t("{pct} lost", { pct: formatPercent(s.dropPct, 0) }) : t("none lost")}
                                {s.worst && <span> · {t("biggest drop")}</span>}
                            </div>
                        )}
                        <div className="sa-sales-funnel__step">
                            <span className="sa-sales-funnel__label">
                                {t(s.label)}
                                {s.page && <small>{s.page}</small>}
                            </span>
                            <span className="sa-sales-funnel__bar"><MiniBar value={s.sessions} max={Math.max(first, 1)} /></span>
                            <span className="sa-sales-funnel__count">{formatCount(s.sessions)}</span>
                        </div>
                    </li>
                ))}
            </ol>
        </div>
    );
}

/** Revenue per row with a bar; `label` names the key. */
function RevenueTable({ title, icon, rows, label, currency, notTraceable, empty, footer }) {
    const max = Math.max(...rows.map((r) => r.revenue), 1);
    return (
        <div className="sa-panel">
            <h3 className="sa-panel__title">{icon} {title}</h3>
            {rows.length === 0 && !notTraceable?.orders ? (
                <p className="sa-insights__empty">{empty || t("No sales in this period.")}</p>
            ) : (
                <table className="sa-table">
                    <thead>
                        <tr>
                            <th />
                            <th className="sa-table__num">{t("Orders")}</th>
                            <th className="sa-table__num">{t("Revenue")}</th>
                            <th className="sa-table__bar" />
                        </tr>
                    </thead>
                    <tbody>
                        {rows.map((r) => (
                            <tr key={r.key || "none"}>
                                <td className="sa-sales-wrap">{label(r)}</td>
                                <td className="sa-table__num">{formatCount(r.orders)}</td>
                                <td className="sa-table__num">{money(r.revenue, currency)}</td>
                                <td className="sa-table__bar"><MiniBar value={r.revenue} max={max} /></td>
                            </tr>
                        ))}
                        {notTraceable?.orders > 0 && (
                            <tr className="sa-loc__row--muted">
                                <td title={t("Visitors who declined statistics cookies have no session to trace")}>{t("Not traceable (no consent)")}</td>
                                <td className="sa-table__num">{formatCount(notTraceable.orders)}</td>
                                <td className="sa-table__num">{money(notTraceable.revenue, currency)}</td>
                                <td className="sa-table__bar" />
                            </tr>
                        )}
                    </tbody>
                </table>
            )}
            {footer}
        </div>
    );
}

function Campaigns({ groups, ads, adsLoading, currency, domain }) {
    const [open, setOpen] = useState({});
    const noAds = ads?.noConnections;
    const cell = (v, f = formatCount) => (v == null ? "—" : f(v));
    return (
        <div className="sa-panel sa-sales-campaigns">
            <h3 className="sa-panel__title">
                <IconMegaphone className="sa-icon" /> {t("Campaigns")}
                <span className="sa-panel__consent-note">
                    {adsLoading ? t("loading ad spend…") : noAds ? t("no ad accounts connected") : t("clicks and spend live from your ad accounts")}
                </span>
            </h3>
            {noAds && (
                <p className="sa-panel__sub">
                    {t("Connect Google Ads, Meta or Microsoft Ads to see clicks, spend, return on ad spend and cost per order next to each campaign.")}{" "}
                    <Link to={analyticsAdSpendPath(domain)}>{t("Open Ad Spend")}</Link>
                </p>
            )}
            {groups.length === 0 ? (
                <p className="sa-insights__empty">
                    {t("No tagged campaigns in this period. Tag campaign links with ?utm_campaign=, or connect Google Ads so visits with a gclid resolve to their campaign.")}
                </p>
            ) : (
                <div className="sa-table-scroll">
                    <table className="sa-table sa-sales-campaigns__table">
                        <thead>
                            <tr>
                                <th>{t("Campaign")}</th>
                                <th className="sa-table__num">{t("Clicks")}</th>
                                <th className="sa-table__num" title={t("Consented sessions that started from this campaign")}>{t("Sessions")}</th>
                                <th className="sa-table__num">{t("Orders")}</th>
                                <th className="sa-table__num">{t("Revenue")}</th>
                                <th className="sa-table__num">{t("Ad spend")}</th>
                                <th className="sa-table__num" title={t("Revenue per unit of ad spend")}>{t("ROAS")}</th>
                                <th className="sa-table__num">{t("Cost / order")}</th>
                            </tr>
                        </thead>
                        {groups.map((g) => {
                            const limit = open[g.platform] ? g.rows.length : 8;
                            return (
                                <tbody key={g.platform} className="sa-sales-campaigns__group">
                                    <tr className="sa-sales-campaigns__platform">
                                        <th scope="rowgroup">{PLATFORM_LABEL[g.platform] || t("Other tagged campaigns")} <span className="sa-panel__consent-note">{formatCount(g.rows.length)}</span></th>
                                        <td className="sa-table__num">{g.hasClicks ? formatCount(g.clicks) : "—"}</td>
                                        <td className="sa-table__num">{formatCount(g.sessions)}</td>
                                        <td className="sa-table__num">{formatCount(g.orders)}</td>
                                        <td className="sa-table__num">{g.revenue > 0 ? money(g.revenue, currency) : "—"}</td>
                                        <td className="sa-table__num">{g.spend > 0 ? money(g.spend, currency) : "—"}</td>
                                        <td className="sa-table__num">{roasText(g.revenue, g.spend)}</td>
                                        <td className="sa-table__num">{g.spend > 0 && g.orders > 0 ? money(g.spend / g.orders, currency) : "—"}</td>
                                    </tr>
                                    {g.rows.slice(0, limit).map((r) => (
                                        <tr key={r.id} className="sa-sales-campaigns__row">
                                            <td className="sa-sales-wrap">
                                                {r.name}
                                                {r.utmMissing && <span className="sa-sales-badge" title={t("The platform counted clicks, but no visit arrived tagged with this campaign. Add utm_campaign (or keep Google's auto-tagging on).")}>{t("UTM missing")}</span>}
                                                {r.resolvedViaClickId && <span className="sa-panel__consent-note" title={t("Resolved from the visitor's Google click id")}> · {t("via click ID")}</span>}
                                            </td>
                                            <td className="sa-table__num">{cell(r.clicks)}</td>
                                            <td className="sa-table__num">{formatCount(r.sessions)}</td>
                                            <td className="sa-table__num">{formatCount(r.orders)}</td>
                                            <td className="sa-table__num">{r.revenue > 0 ? money(r.revenue, currency) : "—"}</td>
                                            <td className="sa-table__num">{r.fromAds ? money(r.spend, currency) : "—"}</td>
                                            <td className="sa-table__num">{roasText(r.revenue, r.spend)}</td>
                                            <td className="sa-table__num">{r.spend > 0 && r.orders > 0 ? money(r.spend / r.orders, currency) : "—"}</td>
                                        </tr>
                                    ))}
                                    {g.rows.length > 8 && (
                                        <tr>
                                            <td colSpan={8}>
                                                <button type="button" className="sa-event-row__snippet-toggle" onClick={() => setOpen((o) => ({ ...o, [g.platform]: !o[g.platform] }))}>
                                                    {open[g.platform] ? t("Show fewer") : t("Show all {count}", { count: formatCount(g.rows.length) })}
                                                </button>
                                            </td>
                                        </tr>
                                    )}
                                </tbody>
                            );
                        })}
                    </table>
                </div>
            )}
            <p className="sa-history-note">
                {t("ROAS shows — where no sale could be attributed to the campaign. An order counts for the campaign that started the visit where checkout began, else the visit with the purchase, else the campaign the visitor last landed from.")}
            </p>
        </div>
    );
}

export default function AnalyticsSales() {
    document.title = "Sales | Intastellar Analytics";
    const { domain, getLastDays, setLastDays, fromDate, setFromDate, toDate, setToDate, fromIso, toIso } = useAnalyticsPageChrome();
    const compare = useCompareRange();
    const [excludeBots] = useExcludeBots();
    const revenueMode = useShowsRevenue(domain);

    // GA4 purchases on (default) or off — kept in the URL as ?ga4=off
    const [include, setIncludeState] = useState(() => new URLSearchParams(window.location.search).get("ga4") !== "off");
    const setInclude = (on) => {
        setIncludeState(on);
        const url = new URL(window.location.href);
        if (on) url.searchParams.delete("ga4"); else url.searchParams.set("ga4", "off");
        window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
    };
    const [reload, setReload] = useState(0);
    const qs = domain ? new URLSearchParams({ domain, from: fromIso, to: toIso, ...(include ? {} : { imported: "0" }) }) : null;
    const { loading, data, error } = useJson(
        qs ? `${ScannerHost}/api/analytics-sales?${qs}` : null,
        { ...authHeaders(), ExcludeBots: excludeBots ? "1" : "0" },
        [domain, fromIso, toIso, excludeBots, include, reload],
    );
    const currency = data?.currency || "EUR";
    const adQs = domain && data ? new URLSearchParams({ domain, fromDate: fromIso, toDate: toIso, displayCurrency: currency }) : null;
    const { loading: adsLoading, data: ads } = useJson(
        adQs ? `${ScannerHost}/api/ad-campaign-report?${adQs}` : null,
        authHeaders(),
        [domain, fromIso, toIso, currency, !!data],
    );

    const k = data?.kpis;
    const tot = data?.totals;
    const groups = useMemo(() => (data ? buildCampaignGroups(data.byCampaign, data.campaignSessions, ads) : []), [data, ads]);
    // Spend live from the ad accounts vs the nightly synced copy: when days are
    // missing from the sync, the synced total (and the ROAS built on it) falls
    // short — use the live total then, and say so.
    const liveSpend = useMemo(() => (ads?.platforms || [])
        .reduce((s, p) => s + (p.campaigns || []).reduce((x, c) => x + (Number(c.spend) || 0), 0), 0), [ads]);
    const syncedSpend = data?.kpis?.spend?.value || 0;
    const spendShort = liveSpend > 0 && syncedSpend < liveSpend * 0.95;
    const roasMetric = useMemo(() => {
        if (!data) return null;
        if (!spendShort) return data.kpis.roas;
        return { value: data.kpis.revenue.value / liveSpend, prev: null, yoy: null, vsPrev: null, vsYoy: null };
    }, [data, spendShort, liveSpend]);
    // The server's checks plus one that needs the live ad data
    const checks = useMemo(() => {
        if (!data) return [];
        const out = [...(data.health || [])];
        if (spendShort) out.push({ key: "spendSync", status: "warn", synced: syncedSpend, live: liveSpend });
        const adRows = groups.flatMap((g) => g.rows.filter((r) => r.fromAds && r.clicks > 0));
        if (adRows.length) {
            const untagged = adRows.filter((r) => r.utmMissing);
            out.push({ key: "campaignTags", status: untagged.length ? "warn" : "ok", names: untagged.map((r) => `${r.name} (${formatCount(r.clicks)} ${t("clicks")})`) });
        }
        return out;
    }, [data, groups, spendShort, syncedSpend, liveSpend]);

    return (
        <div style={{ flex: "1", minWidth: 0 }}>
            <StickyPageTitle
                className="sa-sticky-header"
                title="Sales"
                toolbar={data ? <HealthButton checks={checks} ctx={{ domain, coverage: data.coverage, event: data.purchaseEvent || "purchase", currency }} /> : null}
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
                <div className="sa-page sa-sales-page">
                    {!domain && <p className="sa-notice">{t("Select a domain in the header to view sales.")}</p>}
                    {domain && revenueMode === false && (
                        <p className="sa-notice">
                            {t("Sales are shown on e-commerce and booking dashboards. Change the dashboard mode to see them here.")}{" "}
                            <Link to={analyticsSettingsPath(domain)}>{t("Open Analytics settings")}</Link>
                        </p>
                    )}
                    {domain && loading && !data && <p className="sa-notice">{t("Loading…")}</p>}
                    {domain && error && <p className="sa-notice sa-notice--error">{error === "404" ? t("No analytics set up for this domain yet.") : t("Sales could not be loaded.")}</p>}

                    {data && (
                        <>
                            <Ga4Bar data={data} domain={domain} include={include} setInclude={setInclude} onImported={() => setReload((n) => n + 1)} />

                            <div className="sa-sales-kpis" aria-busy={loading}>
                                <Kpi icon={<IconCash />} label={t("Revenue")} metric={k.revenue} format={(v) => money(v, currency)} compare={data.compare}
                                    sub={data.imported?.orders > 0 ? t("incl. {amount} from GA4", { amount: money(data.imported.revenue, currency) }) : tot.refunds > 0 ? t("{count} refunds · {amount}", { count: formatCount(tot.refunds), amount: money(tot.refundValue, currency) }) : (tot.withoutValue > 0 ? t("{count} orders sent no value", { count: formatCount(tot.withoutValue) }) : null)} />
                                <Kpi icon={<IconTarget />} label={t("Orders")} metric={k.orders} format={formatCount} compare={data.compare}
                                    sub={data.imported?.orders > 0 ? t("{count} tracked here · {imported} from GA4", { count: formatCount(k.orders.value - data.imported.orders), imported: formatCount(data.imported.orders) }) : null} />
                                <Kpi icon={<IconBarChart />} label={t("Average order value")} metric={k.aov} format={(v) => money(v, currency)} compare={data.compare} />
                                <Kpi icon={<IconTrendingUp />} label={t("Conversion rate")} metric={k.rate} format={rateText} compare={data.compare}
                                    sub={t("{orders} of {sessions} consented sessions", { orders: formatCount(tot.convertedSessions), sessions: formatCount(tot.consentedSessions) })} />
                                <Kpi icon={<IconMegaphone />} label={t("Blended ROAS")} metric={roasMetric} compare={data.compare}
                                    format={(v) => `${v.toLocaleString(appLocale(), { maximumFractionDigits: 1 })}×`}
                                    sub={spendShort
                                        ? t("All revenue ÷ {amount} ad spend, live from the ad accounts (the synced spend is incomplete)", { amount: money(liveSpend, currency) })
                                        : k.spend.value > 0 ? t("All revenue ÷ {amount} ad spend", { amount: money(k.spend.value, currency) }) : t("No ad spend synced for this period")} />
                            </div>

                            <WeeklyChart weekly={data.weekly} from={fromDate} to={toDate} currency={currency} />

                            <div className="sa-sales-two" aria-busy={loading}>
                                {data.funnel.length > 0 && <Funnel steps={data.funnel} />}
                                <RevenueTable title={t("Channel")} icon={<IconTrendingUp className="sa-icon" />} rows={data.byChannel}
                                    label={(r) => channelLabel(r.key)} currency={currency} notTraceable={data.notTraceable} />
                            </div>

                            <Campaigns groups={groups} ads={ads} adsLoading={adsLoading} currency={currency} domain={domain} />

                            <div className="sa-sales-grid" aria-busy={loading}>
                                <RevenueTable title={t("Landing page")} icon={<IconTarget className="sa-icon" />} rows={data.byLanding}
                                    label={(r) => r.key || t("Unknown page")} currency={currency} />
                                <RevenueTable title={t("Country")} icon={<IconGlobe className="sa-icon" />} rows={data.byCountry}
                                    label={(r) => countryName(r.key)} currency={currency} />
                                <RevenueTable title={t("Top products")} icon={<IconCash className="sa-icon" />} rows={data.products}
                                    label={(r) => [r.name || r.key, r.category].filter(Boolean).join(" · ")} currency={currency}
                                    empty={t("No line items yet. Send products (id, name, category, quantity, price) with the purchase event to see what sells.")}
                                    footer={<p className="sa-goals-manage"><Link to={analyticsProductsPath(domain)}>{t("All products")} →</Link></p>} />
                            </div>
                        </>
                    )}
                </div>
            </div>
        </div>
    );
}
