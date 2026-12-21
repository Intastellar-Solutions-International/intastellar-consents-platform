// The app behind the sign-in dialog: a static stand-in for the shell
// (header, sidebar, KPI cards, a chart and a table), blurred by
// LoginPage.css. No data and no requests: nobody is signed in yet, so the
// real pages can't render. Hidden from screen readers and inert.
import { productLogo } from "./productLogos.js";

// Fixed shapes, so the backdrop looks the same on every visit.
const LINE = [38, 44, 41, 52, 49, 58, 55, 63, 60, 71, 66, 74, 70, 82, 78, 86];
const BARS = [62, 70, 58, 76, 81, 72, 85, 79, 88, 74, 90, 84];
// Shield: submissions per day as [passed, blocked], and blocked reasons.
const SHIELD_DAYS = [[30, 8], [42, 12], [36, 20], [48, 10], [40, 26], [55, 14], [46, 18], [60, 22], [52, 12], [58, 30], [50, 16], [64, 20], [56, 24], [62, 14]];
const SHIELD_REASONS = [100, 72, 48, 30, 18];

// Sidebar rows (label widths in %); 0 = a section gap. Shield's sidebar is
// one flat list (buildShieldLinks), the others are grouped.
const RAIL = {
    cmp: [64, 48, 72, 56, 0, 60, 44, 68, 52],
    analytics: [64, 48, 72, 56, 0, 60, 44, 68, 52],
    shield: [56, 48, 40, 68, 44, 64, 46, 42],
};

function AreaChart() {
    const w = 600, h = 180;
    const step = w / (LINE.length - 1);
    const points = LINE.map((v, i) => `${(i * step).toFixed(1)},${(h - (v / 100) * h).toFixed(1)}`);
    return (
        <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="int-backdrop__chart-svg">
            <polygon points={`0,${h} ${points.join(" ")} ${w},${h}`} className="int-backdrop__area" />
            <polyline points={points.join(" ")} className="int-backdrop__line" />
        </svg>
    );
}

// Passed (blue) with blocked (orange) stacked on top, like Shield's DailyChart.
function ShieldChart() {
    return (
        <div className="int-backdrop__bars int-backdrop__bars--shield">
            {SHIELD_DAYS.map(([passed, blocked], i) => (
                <span key={i} className="int-backdrop__stack" style={{ height: `${passed + blocked}%` }}>
                    <span className="int-backdrop__stack-blocked" style={{ flexGrow: blocked }} />
                    <span className="int-backdrop__stack-passed" style={{ flexGrow: passed }} />
                </span>
            ))}
        </div>
    );
}

// "Why submissions were blocked": label and count over a thin bar.
function ShieldReasons() {
    return SHIELD_REASONS.map((share) => (
        <span key={share} className="int-backdrop__reason">
            <span className="int-backdrop__reason-text">
                <span className="int-backdrop__text" style={{ width: `${35 + share / 4}%` }} />
                <span className="int-backdrop__text int-backdrop__text--count" />
            </span>
            <span className="int-backdrop__meter"><span style={{ width: `${share}%` }} /></span>
        </span>
    ));
}

function BarChart() {
    return (
        <div className="int-backdrop__bars">
            {BARS.map((v, i) => (
                <span key={i} className="int-backdrop__bar" style={{ height: `${v}%` }}>
                    <span style={{ height: `${(100 - v) / 2 + 10}%` }} />
                </span>
            ))}
        </div>
    );
}

export default function AppBackdrop({ product = "cmp" }) {
    const shield = product === "shield";
    return (
        <div className="int-backdrop" aria-hidden="true" inert="">
            <div className="int-backdrop__header">
                <img src={productLogo(product).src} alt="" className="int-backdrop__logo" />
                <span className="int-backdrop__pill int-backdrop__pill--wide" />
                <span className="int-backdrop__spacer" />
                <span className="int-backdrop__pill" />
                <span className="int-backdrop__avatar" />
            </div>
            <div className="int-backdrop__body">
                <nav className="int-backdrop__rail">
                    {(RAIL[product] || RAIL.cmp).map((width, i) => width
                        ? <span key={i} className={`int-backdrop__nav${i === 0 ? " int-backdrop__nav--active" : ""}`}><i /><b style={{ width: `${width}%` }} /></span>
                        : <span key={i} className="int-backdrop__nav-gap" />)}
                </nav>
                <div className="int-backdrop__page">
                    <div className="int-backdrop__title">
                        <span className="int-backdrop__text int-backdrop__text--title" />
                        <span className="int-backdrop__pill" />
                    </div>
                    <div className="int-backdrop__kpis">
                        {[0, 1, 2, 3].map((i) => (
                            <div key={i} className="int-backdrop__card">
                                <span className="int-backdrop__text int-backdrop__text--label" />
                                <span className="int-backdrop__text int-backdrop__text--value" />
                                {shield
                                    // Shield's tiles carry a hint line, not a change.
                                    ? <span className="int-backdrop__text int-backdrop__text--hint" />
                                    : <span className={`int-backdrop__delta${i === 2 ? " int-backdrop__delta--down" : ""}`} />}
                            </div>
                        ))}
                    </div>
                    <div className="int-backdrop__row">
                        <div className="int-backdrop__card int-backdrop__card--chart">
                            <span className="int-backdrop__text int-backdrop__text--label" />
                            {shield ? <ShieldChart /> : product === "analytics" ? <AreaChart /> : <BarChart />}
                        </div>
                        <div className="int-backdrop__card">
                            <span className="int-backdrop__text int-backdrop__text--label" />
                            {shield ? <ShieldReasons /> : <>
                                <span className="int-backdrop__donut" />
                                {[80, 64, 48].map((width) => (
                                    <span key={width} className="int-backdrop__text" style={{ width: `${width}%` }} />
                                ))}
                            </>}
                        </div>
                    </div>
                    {shield && (
                        // Widget health and Usage.
                        <div className="int-backdrop__row">
                            <div className="int-backdrop__card">
                                <span className="int-backdrop__text int-backdrop__text--label" />
                                <span className="int-backdrop__text" style={{ width: "85%" }} />
                                <span className="int-backdrop__text" style={{ width: "60%" }} />
                            </div>
                            <div className="int-backdrop__card">
                                <span className="int-backdrop__text int-backdrop__text--label" />
                                <span className="int-backdrop__text int-backdrop__text--value" />
                                <span className="int-backdrop__meter"><span style={{ width: "38%" }} /></span>
                            </div>
                        </div>
                    )}
                    <div className="int-backdrop__card int-backdrop__table">
                        {[0, 1, 2, 3, 4].map((i) => (
                            <span key={i} className="int-backdrop__table-row">
                                <span className="int-backdrop__text" />
                                <span className="int-backdrop__text" />
                                <span className="int-backdrop__text" />
                            </span>
                        ))}
                    </div>
                </div>
            </div>
        </div>
    );
}
