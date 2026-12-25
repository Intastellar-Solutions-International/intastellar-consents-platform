const { useState, useMemo, useEffect } = React;
import StickyPageTitle from "../../Components/Header/Sticky";
import { defaultCompareWindowForPrimary } from "../../Components/Filter/filterDatePresets.js";
import API from "../../API/api";
const useParams = window.ReactRouterDOM.useParams;
import { fetchJsonWithTimeout } from "../../Functions/fetchWithTimeout.js";
import { useExcludeBots } from "../../Functions/botFilter.js";
import { requestPortfolioPdf, downloadBlob } from "../../Functions/auditReportPdf.js";
import appStorage from "../../Functions/storage.js";
import { redirectToLogin } from "../../Functions/session.js";
import { appLocale } from "../../Functions/format.js";
import { t } from "../../i18n/index.js";
import { Badge, Button, Card, KpiTile, Table, EmptyState, ErrorState, SkeletonCard } from "../../Components/ui";
import {
    portfolioBenchmark, BENCHMARK_METRICS, MAX_PORTFOLIO_DOMAINS, MIN_BENCHMARK_RECORDS,
} from "../../../api/_portfolio-benchmark.js";

const FIELD = "tw-h-10 tw-w-full tw-px-2 tw-bg-bg-sunken tw-text-text-primary tw-border tw-border-solid tw-border-border-strong tw-rounded-md tw-font-sans tw-text-sm focus-visible:tw-outline-none focus-visible:tw-shadow-focus";
const LABEL = "tw-flex tw-flex-col tw-gap-1 tw-text-xs tw-text-text-muted tw-min-w-0";
const SLOTS_KEY = "portfolioBenchmarkDomains";
const DEVICE_COLOURS = { mobile: "rgb(var(--c-data))", desktop: "rgb(var(--c-data-2))", tablet: "rgb(var(--c-data-3))" };
const DEVICE_LABELS = { mobile: "Mobile", desktop: "Desktop", tablet: "Tablet" };

const ymd = (d) => d.toISOString().split("T")[0];
const pct = (v) => (v == null ? "—" : `${new Intl.NumberFormat(appLocale(), { maximumFractionDigits: 1 }).format(v)}%`);
const num = (v) => new Intl.NumberFormat(appLocale()).format(Number(v) || 0);
const pts = (v) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${new Intl.NumberFormat(appLocale(), { maximumFractionDigits: 1 }).format(Math.abs(v))} ${t("pts")}`;
const isSame = (v) => v == null || Math.abs(v) < 0.05;

function diffTone(v, goodWhen) {
    if (isSame(v) || !goodWhen) return "tw-text-text-muted";
    return (goodWhen === "up" ? v > 0 : v < 0) ? "tw-text-success" : "tw-text-danger-text";
}

/** The saved selection, kept to domains the user still has; else the first five. */
function initialSlots(domainNames) {
    let saved = [];
    try { saved = JSON.parse(localStorage.getItem(SLOTS_KEY) || "[]"); } catch { /* ignore */ }
    const kept = Array.isArray(saved) ? saved.filter((d) => domainNames.includes(d)) : [];
    const picked = kept.length ? kept : domainNames.slice(0, MAX_PORTFOLIO_DOMAINS);
    return Array.from({ length: MAX_PORTFOLIO_DOMAINS }, (_, i) => picked[i] || "");
}

export default function Compare({ domains }) {
    document.title = `${t("Portfolio benchmark")} | Intastellar Consents | CMP`;
    const { id } = useParams();
    const [excludeBots] = useExcludeBots();

    const initialLastDays = localStorage.getItem("settings") != null ? JSON.parse(localStorage.getItem("settings")).dateRange : 30;
    const [getLastDays, setLastDays] = useState(initialLastDays);
    const [fromDate, setFromDate] = useState(() => new Date(new Date().setDate(new Date().getDate() - (initialLastDays - 1))));
    const [toDate, setToDate] = useState(() => new Date());
    const [compareRange, setCompareRange] = useState(0);
    const [previousPeriod, setPreviousPeriod] = useState(() => defaultCompareWindowForPrimary(fromDate, toDate).start);
    const [previousPeriod2, setPreviousPeriod2] = useState(() => defaultCompareWindowForPrimary(fromDate, toDate).end);

    const domainNames = useMemo(
        () => (domains || []).map((d) => d?.domain).filter((d) => d && d !== "combined view"),
        [domains]
    );
    const [slots, setSlots] = useState(() => initialSlots(domainNames));
    // Domains arrive after the first render on a cold load.
    useEffect(() => {
        if (domainNames.length && !slots.some(Boolean)) setSlots(initialSlots(domainNames));
    }, [domainNames]);
    const chosen = useMemo(() => slots.filter(Boolean), [slots]);

    const [rows, setRows] = useState(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState(null);
    const [attempt, setAttempt] = useState(0);
    const [exporting, setExporting] = useState(false);
    const [exportError, setExportError] = useState(null);

    function setSlot(index, value) {
        setSlots((prev) => {
            const next = prev.map((d, j) => (j !== index && d === value ? "" : d));
            next[index] = value || "";
            try { localStorage.setItem(SLOTS_KEY, JSON.stringify(next.filter(Boolean))); } catch { /* ignore */ }
            return next;
        });
    }

    // One getInteractions call per domain, the same figures the dashboard and
    // the PDF use. Any change of domains, period or bot filter reloads.
    useEffect(() => {
        if (!chosen.length) { setRows(null); setError(null); return undefined; }
        const ac = new AbortController();
        const onLoginExpired = () => { appStorage.removeItem("globals"); redirectToLogin(); };
        setLoading(true);
        setError(null);
        Promise.all(chosen.map((name) => fetchJsonWithTimeout(API[id].getInteractions.url, {
            method: API[id].getInteractions.method,
            headers: { ...API[id].getInteractions.headers, Domains: name, FromDate: ymd(fromDate), ToDate: ymd(toDate) },
            body: JSON.stringify({ workspaceId: null }),
        }, { signal: ac.signal, onLoginExpired }).then((consent) => {
            if (!consent || typeof consent !== "object" || consent.error != null) {
                throw new Error(typeof consent?.error === "string" ? consent.error : t("The server returned no statistics."));
            }
            return { name, consent };
        })))
            .then((result) => { if (!ac.signal.aborted) { setRows(result); setLoading(false); } })
            .catch((err) => {
                if (err.kind === "aborted" || ac.signal.aborted) return;
                setRows(null);
                setError(err.message);
                setLoading(false);
            });
        return () => ac.abort();
    }, [id, chosen.join("|"), ymd(fromDate), ymd(toDate), excludeBots, attempt]);

    const bench = useMemo(() => (rows ? portfolioBenchmark(rows) : null), [rows]);

    async function exportPdf() {
        setExporting(true);
        setExportError(null);
        try {
            const result = await requestPortfolioPdf(id, chosen, ymd(fromDate), ymd(toDate));
            if (result.ok) downloadBlob(result.blob, `Portfolio_Benchmark_${ymd(fromDate)}_to_${ymd(toDate)}.pdf`);
            else if (result.error) setExportError(result.error);
        } catch (err) {
            setExportError(err.message);
        } finally {
            setExporting(false);
        }
    }

    const toolbar = (
        <Button variant="secondary" size="sm" icon="download" loading={exporting} disabled={!bench || loading || exporting} onClick={exportPdf}>
            {exporting ? t("Exporting…") : t("Export PDF")}
        </Button>
    );

    return (
        <>
            <StickyPageTitle
                title={t("Portfolio benchmark")}
                toolbar={toolbar}
                numberofDays={setLastDays}
                getLastDays={getLastDays}
                fromDate={fromDate}
                toDate={toDate}
                setFromDate={setFromDate}
                setToDate={setToDate}
                previousPeriod={previousPeriod}
                previousPeriod2={previousPeriod2}
                compareRange={compareRange}
                setCompareRange={setCompareRange}
                setCompareWindowStart={setPreviousPeriod}
                setCompareWindowEnd={setPreviousPeriod2}
            />
            <div className="dashboard-content tw-flex tw-flex-col tw-gap-5">
                <Card
                    title={t("Domains to compare")}
                    description={t("Choose up to five domains. Each is measured against the portfolio: every consent record of the chosen domains counted together.")}
                >
                    <div className="tw-grid tw-grid-cols-1 sm:tw-grid-cols-2 lg:tw-grid-cols-5 tw-gap-3">
                        {slots.map((value, i) => (
                            <label key={i} className={LABEL}>
                                {t("Domain {n}", { n: i + 1 })}
                                <select className={FIELD} value={value} onChange={(e) => setSlot(i, e.target.value)} style={{ colorScheme: "dark" }}>
                                    <option value="">{t("None")}</option>
                                    {domainNames.map((d) => (
                                        <option key={d} value={d} disabled={slots.some((x, j) => j !== i && x === d)}>{d}</option>
                                    ))}
                                </select>
                            </label>
                        ))}
                    </div>
                    {exportError && <p className="tw-m-0 tw-mt-3 tw-text-sm tw-text-danger-text" role="alert">{t("The PDF could not be created: {error}", { error: exportError })}</p>}
                </Card>

                {!chosen.length ? (
                    <Card><EmptyState title={t("No domains chosen")} message={t("Choose one or more domains above to compare them.")} /></Card>
                ) : error ? (
                    <Card><ErrorState title={t("Couldn't load the comparison")} message={error} onRetry={() => setAttempt((n) => n + 1)} /></Card>
                ) : loading || !bench ? (
                    <>
                        <SkeletonCard height={110} label={t("Loading the comparison…")} />
                        <SkeletonCard height={280} label={t("Loading the comparison…")} />
                    </>
                ) : (
                    <Results bench={bench} />
                )}
            </div>
        </>
    );
}

function Results({ bench }) {
    const { portfolio, domains, comparable } = bench;
    const thin = domains.length - comparable;
    return (
        <>
            <div className="tw-grid tw-grid-cols-2 lg:tw-grid-cols-4 tw-gap-4">
                <KpiTile label={t("Banner acceptance")} value={pct(portfolio.rates.accept)} hint={t("Portfolio, all records together")} />
                <KpiTile label={t("Essential only")} value={pct(portfolio.rates.essential)} hint={t("Portfolio, all records together")} />
                <KpiTile label={t("Consent records")} value={num(portfolio.counts.total)} />
                <KpiTile
                    label={t("Domains compared")}
                    value={num(domains.length)}
                    hint={thin > 0 ? t("{n} with too little data to rank", { n: thin }) : undefined}
                />
            </div>
            <div className="tw-grid tw-grid-cols-1 xl:tw-grid-cols-5 tw-gap-5">
                <AcceptanceCard bench={bench} className="xl:tw-col-span-3" />
                <DeviceCard bench={bench} className="xl:tw-col-span-2" />
            </div>
            <BenchmarkTable bench={bench} />
        </>
    );
}

function RankBadge({ d }) {
    if (d.lowData) return <Badge tone="neutral" icon="info" title={t("Fewer than {n} consent decisions in this period", { n: MIN_BENCHMARK_RECORDS })}>{t("Too little data")}</Badge>;
    if (d.highest) return <Badge tone="success" icon="arrow-up">{t("Highest")}</Badge>;
    if (d.lowest) return <Badge tone="warning" icon="arrow-down">{t("Lowest")}</Badge>;
    return null;
}

function AcceptanceCard({ bench, className }) {
    const avg = bench.portfolio.rates.accept;
    const rows = [...bench.domains].sort((a, b) => (b.rates.accept ?? -1) - (a.rates.accept ?? -1));
    return (
        <Card
            className={className}
            title={t("Banner acceptance by domain")}
            description={t("Share of banner decisions that accepted all. The dashed line is the portfolio: {rate}.", { rate: pct(avg) })}
        >
            <ul className="tw-m-0 tw-p-0 tw-list-none tw-flex tw-flex-col tw-gap-4">
                {rows.map((d) => (
                    <li key={d.name} className="tw-min-w-0">
                        <div className="tw-flex tw-flex-wrap tw-items-baseline tw-justify-between tw-gap-x-3 tw-gap-y-1">
                            <span className="tw-flex tw-items-center tw-gap-2 tw-min-w-0">
                                <span className="tw-text-sm tw-text-text-primary tw-truncate">{d.name}</span>
                                <RankBadge d={d} />
                            </span>
                            <span className="tw-text-sm tw-tabular-nums tw-whitespace-nowrap">
                                <span className="tw-font-semibold tw-text-text-primary">{pct(d.rates.accept)}</span>
                                {!isSame(d.diff.accept) && <span className={`tw-ml-2 tw-text-xs ${diffTone(d.diff.accept, d.lowData ? null : "up")}`}>{pts(d.diff.accept)}</span>}
                                <span className="tw-ml-2 tw-text-xs tw-text-text-muted">{t("{n} records", { n: num(d.counts.total) })}</span>
                            </span>
                        </div>
                        <div className="tw-relative tw-h-3 tw-mt-2 tw-rounded-full tw-bg-white/10" role="img" aria-label={t("{domain}: {rate} accepted all, portfolio {avg}", { domain: d.name, rate: pct(d.rates.accept), avg: pct(avg) })}>
                            {d.rates.accept != null && <div className={`tw-h-full tw-rounded-full ${d.lowData ? "tw-bg-white/30" : "tw-bg-data"}`} style={{ width: `${Math.min(100, d.rates.accept)}%` }} />}
                            {avg != null && <div className="tw-absolute tw--top-1 tw--bottom-1 tw-border-0 tw-border-l-2 tw-border-dashed tw-border-text-primary" style={{ left: `${Math.min(100, avg)}%` }} aria-hidden="true" />}
                        </div>
                    </li>
                ))}
            </ul>
        </Card>
    );
}

function DeviceCard({ bench, className }) {
    const rows = [...bench.domains.map((d) => ({ name: d.name, devices: d.devices })), { name: t("Portfolio"), devices: bench.portfolio.devices, total: true }];
    return (
        <Card className={className} title={t("Devices")} description={t("Share of banner decisions by device.")}>
            <ul className="tw-m-0 tw-p-0 tw-list-none tw-flex tw-flex-col tw-gap-3">
                {rows.map((r) => (
                    <li key={r.name} className="tw-min-w-0">
                        <p className={`tw-m-0 tw-text-sm tw-truncate ${r.total ? "tw-font-semibold tw-text-text-primary" : "tw-text-text-secondary"}`}>{r.name}</p>
                        {r.devices.total > 0 ? (
                            <div className="tw-flex tw-h-3 tw-mt-1 tw-rounded-full tw-overflow-hidden tw-bg-white/10" role="img"
                                aria-label={Object.keys(DEVICE_LABELS).map((k) => `${t(DEVICE_LABELS[k])} ${pct(r.devices[k])}`).join(", ")}>
                                {Object.keys(DEVICE_LABELS).map((k) => (r.devices[k] > 0
                                    ? <div key={k} style={{ width: `${r.devices[k]}%`, background: DEVICE_COLOURS[k] }} title={`${t(DEVICE_LABELS[k])} ${pct(r.devices[k])}`} />
                                    : null))}
                            </div>
                        ) : <p className="tw-m-0 tw-mt-1 tw-text-xs tw-text-text-muted">{t("No data recorded for this period.")}</p>}
                    </li>
                ))}
            </ul>
            <p className="tw-m-0 tw-mt-4 tw-flex tw-flex-wrap tw-gap-x-4 tw-gap-y-1 tw-text-xs tw-text-text-muted">
                {Object.keys(DEVICE_LABELS).map((k) => (
                    <span key={k} className="tw-flex tw-items-center tw-gap-1">
                        <span className="tw-w-3 tw-h-3 tw-rounded-xs" style={{ background: DEVICE_COLOURS[k] }} />
                        {t(DEVICE_LABELS[k])} {pct(bench.portfolio.devices[k])}
                    </span>
                ))}
            </p>
        </Card>
    );
}

function BenchmarkTable({ bench }) {
    const metricCell = (m) => (row) => (
        <span className="tw-inline-flex tw-flex-col tw-items-end tw-tabular-nums">
            <span className={row.portfolio ? "tw-font-semibold tw-text-text-primary" : "tw-text-text-primary"}>{pct(row.rates[m.key])}</span>
            {!row.portfolio && !isSame(row.diff[m.key]) && <span className={`tw-text-xs ${diffTone(row.diff[m.key], row.lowData ? null : m.goodWhen)}`}>{pts(row.diff[m.key])}</span>}
        </span>
    );
    const columns = [
        {
            key: "name", header: t("Domain"),
            render: (row) => row.portfolio
                ? <span className="tw-font-semibold tw-text-text-primary">{t("Portfolio")}</span>
                : <span className="tw-flex tw-items-center tw-gap-2 tw-min-w-0"><span className="tw-text-text-primary tw-truncate">{row.name}</span><RankBadge d={row} /></span>,
        },
        { key: "records", header: t("Records"), align: "right", render: (row) => <span className="tw-tabular-nums">{num(row.counts.total)}</span> },
        ...BENCHMARK_METRICS.map((m, i) => ({ key: m.key, header: t(m.label), align: "right", hideOnMobile: i > 1, render: metricCell(m) })),
    ];
    const rows = [...bench.domains, { name: "__portfolio", portfolio: true, counts: bench.portfolio.counts, rates: bench.portfolio.rates }];
    return (
        <Card
            padding="none"
            title={t("Benchmark")}
            description={t("Each rate with its difference from the portfolio in percentage points. Green is better for the site, red is worse.")}
        >
            <Table columns={columns} rows={rows} getRowKey={(r) => r.name} caption={t("Portfolio benchmark")} stickyHeader={false} />
            <p className="tw-m-0 tw-px-5 tw-py-4 tw-text-xs tw-text-text-muted">
                {t("Marketing, Functional and Analytics are opt-in rates and include visitors who accepted all. A custom choice records one category per decision, so these rates are a lower bound.")}
            </p>
        </Card>
    );
}
