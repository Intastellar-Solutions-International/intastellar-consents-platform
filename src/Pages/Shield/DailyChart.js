const { useState, useEffect, useRef } = React;
import { niceTicks } from "../Analytics/TrendLineChart.js";
import { formatDate, formatNumber } from "../../Functions/format.js";
import { t } from "../../i18n/index.js";

// Submissions per day, passed and blocked stacked. Inline SVG like the
// Analytics charts (TrendLineChart.js). Colours are the platform's data
// tokens; identity also comes from the legend and the tooltip, never from
// colour alone.
const SERIES = [
    { key: "passed", label: "Passed", color: "rgb(var(--c-data-2))" },
    { key: "blocked", label: "Blocked", color: "rgb(var(--c-data-3))" },
];
const HEIGHT = 220;
const PAD = { top: 12, right: 8, bottom: 26, left: 40 };
const GAP = 2;     // surface gap between stacked segments
const RADIUS = 4;  // rounded data end, square at the baseline

// A bar with only its top corners rounded.
function barPath(x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h);
    return `M${x},${y + h}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h}Z`;
}

const dayLabel = (iso, opts) => formatDate(new Date(`${iso}T12:00:00Z`), opts);

/**
 * series: two stacked series, bottom first ({ key, label, color }); label:
 * the chart's accessible name. Defaults are submissions passed / blocked.
 */
export default function DailyChart({ days, series = SERIES, label = "Passed and blocked submissions per day" }) {
    const [low, high] = series;
    const wrapRef = useRef(null);
    const [width, setWidth] = useState(640);
    const [hover, setHover] = useState(null);

    useEffect(() => {
        const el = wrapRef.current;
        if (!el || typeof ResizeObserver === "undefined") return;
        const ro = new ResizeObserver(([entry]) => setWidth(Math.max(280, Math.round(entry.contentRect.width))));
        ro.observe(el);
        return () => ro.disconnect();
    }, []);

    const plotW = width - PAD.left - PAD.right;
    const plotH = HEIGHT - PAD.top - PAD.bottom;
    // Counts are whole numbers: below 4 a day, niceTicks' 0.5 steps round to
    // the same label twice (duplicate keys, repeated "1"), so step by 1 there.
    const peak = Math.max(0, ...days.map((d) => d[low.key] + d[high.key]));
    const ticks = peak < 4 ? Array.from({ length: Math.max(1, peak) + 1 }, (_, i) => i) : [...new Set(niceTicks(peak, 4))];
    const max = ticks[ticks.length - 1] || 1;
    const y = (v) => PAD.top + plotH - (v / max) * plotH;
    const band = plotW / Math.max(1, days.length);
    const barW = Math.max(2, Math.min(28, band * 0.7));
    const labelEvery = Math.max(1, Math.ceil(days.length / Math.max(2, Math.floor(plotW / 72))));
    const hovered = hover != null ? days[hover] : null;

    return (
        <div>
            <div className="tw-flex tw-gap-4 tw-text-xs tw-text-text-secondary tw-mb-2" aria-hidden="true">
                {series.map((s) => (
                    <span key={s.key} className="tw-inline-flex tw-items-center tw-gap-1">
                        <span style={{ width: 10, height: 10, borderRadius: 2, background: s.color, display: "inline-block" }} />
                        {t(s.label)}
                    </span>
                ))}
            </div>
            <div ref={wrapRef} className="tw-relative" onMouseLeave={() => setHover(null)}>
                <svg width={width} height={HEIGHT} role="img" aria-label={t(label)} style={{ display: "block", maxWidth: "100%" }}>
                    {ticks.map((v) => (
                        <g key={v}>
                            <line x1={PAD.left} x2={width - PAD.right} y1={y(v)} y2={y(v)} stroke="rgb(var(--c-white) / 0.08)" />
                            <text x={PAD.left - 6} y={y(v) + 4} textAnchor="end" fontSize="11" fill="var(--color-text-muted)">{formatNumber(v)}</text>
                        </g>
                    ))}
                    {days.map((d, i) => {
                        const x = PAD.left + i * band + (band - barW) / 2;
                        const passed = d[low.key], blocked = d[high.key];
                        const passedTop = y(passed);
                        const blockedTop = y(passed + blocked);
                        const dim = hover != null && hover !== i;
                        return (
                            <g key={d.date} opacity={dim ? 0.55 : 1}>
                                {passed > 0 && (
                                    <path d={blocked > 0
                                        ? `M${x},${y(0)}V${passedTop}H${x + barW}V${y(0)}Z`
                                        : barPath(x, passedTop, barW, y(0) - passedTop, RADIUS)} fill={low.color} />
                                )}
                                {blocked > 0 && (
                                    <path d={barPath(x, blockedTop, barW, Math.max(1, passedTop - blockedTop - (passed > 0 ? GAP : 0)), RADIUS)} fill={high.color} />
                                )}
                                {i % labelEvery === 0 && (
                                    <text x={x + barW / 2} y={HEIGHT - 8} textAnchor="middle" fontSize="11" fill="var(--color-text-muted)">
                                        {dayLabel(d.date, { day: "numeric", month: "short" })}
                                    </text>
                                )}
                                {/* Hit target: the whole day column, larger than the bar. */}
                                <rect x={PAD.left + i * band} y={PAD.top} width={band} height={plotH} fill="transparent" onMouseEnter={() => setHover(i)} />
                            </g>
                        );
                    })}
                    <line x1={PAD.left} x2={width - PAD.right} y1={y(0)} y2={y(0)} stroke="rgb(var(--c-white) / 0.18)" />
                </svg>
                {hovered && (
                    <div className="tw-absolute tw-pointer-events-none tw-rounded-md tw-bg-bg-raised tw-px-3 tw-py-2 tw-text-xs tw-shadow-md tw-border tw-border-solid tw-border-border"
                        style={{ top: 0, left: Math.min(width - 160, Math.max(0, PAD.left + hover * band + band / 2 - 80)), width: 160 }}>
                        <p className="tw-m-0 tw-mb-1 tw-text-text-primary tw-font-semibold">{dayLabel(hovered.date, { weekday: "short", day: "numeric", month: "short" })}</p>
                        {series.map((s) => (
                            <p key={s.key} className="tw-m-0 tw-flex tw-justify-between tw-gap-3 tw-text-text-secondary">
                                <span className="tw-inline-flex tw-items-center tw-gap-1">
                                    <span style={{ width: 8, height: 8, borderRadius: 2, background: s.color, display: "inline-block" }} />{t(s.label)}
                                </span>
                                <span className="tw-text-text-primary tw-tabular-nums">{formatNumber(hovered[s.key])}</span>
                            </p>
                        ))}
                    </div>
                )}
            </div>
            <table className="tw-sr-only">
                <caption>{t(label)}</caption>
                <thead><tr><th scope="col">{t("Date")}</th>{series.map((s) => <th key={s.key} scope="col">{t(s.label)}</th>)}</tr></thead>
                <tbody>{days.map((d) => <tr key={d.date}><th scope="row">{d.date}</th><td>{d[low.key]}</td><td>{d[high.key]}</td></tr>)}</tbody>
            </table>
        </div>
    );
}
