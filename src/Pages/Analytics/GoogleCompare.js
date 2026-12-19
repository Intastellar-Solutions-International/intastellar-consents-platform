const { useMemo } = React;
import { appLocale } from "../../Functions/format.js";
import { t } from "../../i18n/index.js";
import "./GoogleCompare.css";

/*
 * Shared pieces of the "Google vs. your data" pages (Search Console and
 * Google Analytics 4). One colour rule on both: Google's numbers are indigo
 * (--c-data-2) and dashed, the site's own analytics green (--c-data) and
 * solid; gold only marks the active tab.
 */

export const fmtInt = (v) => (v == null || !Number.isFinite(Number(v)) ? "—" : Math.round(Number(v)).toLocaleString(appLocale()));
export const fmtShare = (v) => (v == null || !Number.isFinite(v) ? "—" : `${Math.round(v * 100)}%`);

/** View tabs for the sticky header's toolbar slot. */
export function PageTabs({ tabs, active, onSelect, label }) {
    return (
        <nav className="gc-tabs" aria-label={label}>
            {tabs.map((tab) => (
                <button
                    key={tab.key}
                    type="button"
                    className={"gc-tabs__tab" + (tab.key === active ? " --active" : "")}
                    aria-current={tab.key === active ? "page" : undefined}
                    onClick={() => onSelect(tab.key)}
                >
                    {tab.label}
                </button>
            ))}
        </nav>
    );
}

/** Small colour key: kind "google" (indigo, dashed) or "ours" (green, solid). */
export function SeriesKey({ kind, children }) {
    return <span className={"gc-key gc-key--" + kind}><span className="gc-key__line" aria-hidden="true" />{children}</span>;
}

/** Horizontal bar of a 0–1 share with its percentage. */
export function ShareBar({ value, warnBelow = 0.5 }) {
    const pct = value == null ? 0 : Math.max(0, Math.min(1, value)) * 100;
    return (
        <span className="gc-share">
            <span className="gc-share__track" aria-hidden="true"><span className="gc-share__fill" style={{ width: `${pct}%` }} /></span>
            <span className={"gc-share__pct" + (value != null && value < warnBelow ? " --low" : "")}>{fmtShare(value)}</span>
        </span>
    );
}

/** One bar split into parts: [{ key, value, label, sub, tone }] (tone: google, declined, blocked, other, ours). */
export function StackBar({ parts, label }) {
    const visible = parts.filter((p) => p.value > 0);
    const total = visible.reduce((s, p) => s + p.value, 0) || 1;
    return (
        <div className="gc-stack">
            <div className="gc-stack__bar" role="img" aria-label={label}>
                {visible.map((p) => <span key={p.key} className={"gc-stack__seg --" + p.tone} style={{ width: `${(p.value / total) * 100}%` }} />)}
            </div>
            <div className="gc-stack__legend" style={{ gridTemplateColumns: `repeat(${Math.max(parts.length, 1)}, minmax(0, 1fr))` }}>
                {parts.map((p) => (
                    <div key={p.key}>
                        <div className="gc-stack__name"><span className={"gc-swatch --" + p.tone} aria-hidden="true" />{p.label}</div>
                        <div className="gc-stack__value">{p.value == null ? "—" : (p.approx ? "≈ " : "") + fmtInt(p.value)}</div>
                        {p.sub ? <div className="gc-stack__sub">{p.sub}</div> : null}
                    </div>
                ))}
            </div>
        </div>
    );
}

/**
 * Two daily series on one chart: `google` dashed indigo, `ours` solid green,
 * the gap between them shaded. data: [{ date, google, ours }].
 */
export function CompareChart({ data, googleLabel, oursLabel, height = 240 }) {
    const W = 800, H = height, L = 44, R = 10, T = 12, B = 28;
    const geo = useMemo(() => {
        const rows = data || [];
        const max = Math.max(1, ...rows.map((r) => Math.max(r.google || 0, r.ours || 0)));
        const nice = niceMax(max);
        const x = (i) => L + (rows.length > 1 ? (i / (rows.length - 1)) * (W - L - R) : (W - L - R) / 2);
        const y = (v) => T + (1 - (v || 0) / nice) * (H - T - B);
        const line = (key) => rows.map((r, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(r[key]).toFixed(1)}`).join(" ");
        const gap = rows.length
            ? `${line("ours")} ${rows.map((_, i) => `L${x(rows.length - 1 - i).toFixed(1)} ${y(rows[rows.length - 1 - i].google).toFixed(1)}`).join(" ")} Z`
            : "";
        const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => ({ v: Math.round(nice * f), y: y(nice * f) }));
        const labels = rows.length ? [0, Math.floor((rows.length - 1) / 2), rows.length - 1].map((i) => ({ x: x(i), d: rows[i].date })) : [];
        return { google: line("google"), ours: line("ours"), gap, ticks, labels };
    }, [data, H]);
    const fmtDay = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString(appLocale(), { day: "numeric", month: "short", timeZone: "UTC" });
    const totals = (data || []).reduce((s, r) => ({ g: s.g + (r.google || 0), o: s.o + (r.ours || 0) }), { g: 0, o: 0 });

    return (
        <div className="gc-chart">
            <svg viewBox={`0 0 ${W} ${H}`} role="img"
                aria-label={t("{google}: {g} in total; {ours}: {o} in total", { google: googleLabel, g: fmtInt(totals.g), ours: oursLabel, o: fmtInt(totals.o) })}>
                {geo.ticks.map((tk) => (
                    <g key={tk.v}>
                        <line x1={L} x2={W - R} y1={tk.y} y2={tk.y} className="gc-chart__grid" />
                        <text x={L - 8} y={tk.y + 4} textAnchor="end" className="gc-chart__axis">{fmtInt(tk.v)}</text>
                    </g>
                ))}
                {geo.labels.map((l, i) => (
                    <text key={l.d} x={l.x} y={H - 6} textAnchor={i === 0 ? "start" : i === geo.labels.length - 1 ? "end" : "middle"} className="gc-chart__axis">{fmtDay(l.d)}</text>
                ))}
                <path d={geo.gap} className="gc-chart__gap" />
                <path d={geo.ours} className="gc-chart__ours" />
                <path d={geo.google} className="gc-chart__google" />
            </svg>
            <div className="gc-chart__keys">
                <SeriesKey kind="ours">{oursLabel}</SeriesKey>
                <SeriesKey kind="google">{googleLabel}</SeriesKey>
            </div>
        </div>
    );
}

function niceMax(v) {
    const p = 10 ** Math.floor(Math.log10(v));
    for (const m of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p;
    return 10 * p;
}

/** Figure pair for a KPI tile: Google's value, then ours below in green. */
export function CompareTile({ label, google, googleNote, ours, oursNote }) {
    return (
        <div className="gc-tile">
            <div className="gc-tile__label">{label}</div>
            <div className="gc-tile__google"><span className="gc-tile__value">{google}</span>{googleNote ? <span className="gc-tile__note">{googleNote}</span> : null}</div>
            <div className="gc-tile__ours">{ours}{oursNote ? <span className="gc-tile__muted"> {oursNote}</span> : null}</div>
        </div>
    );
}
