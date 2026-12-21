// The app behind the sign-in dialog: a static stand-in for the shell
// (header, sidebar, KPI cards, a chart and a table), blurred by
// LoginPage.css. No data and no requests: nobody is signed in yet, so the
// real pages can't render. Hidden from screen readers and inert.
import logo from "../Components/Header/logo.svg";
import logoAnalytics from "../Components/Header/logo-analytics.svg";

// Fixed shapes, so the backdrop looks the same on every visit.
const LINE = [38, 44, 41, 52, 49, 58, 55, 63, 60, 71, 66, 74, 70, 82, 78, 86];
const BARS = [62, 70, 58, 76, 81, 72, 85, 79, 88, 74, 90, 84];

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
    return (
        <div className="int-backdrop" aria-hidden="true" inert="">
            <div className="int-backdrop__header">
                <img src={product === "analytics" ? logoAnalytics : logo} alt="" className="int-backdrop__logo" />
                <span className="int-backdrop__pill int-backdrop__pill--wide" />
                <span className="int-backdrop__spacer" />
                <span className="int-backdrop__pill" />
                <span className="int-backdrop__avatar" />
            </div>
            <div className="int-backdrop__body">
                <nav className="int-backdrop__rail">
                    {[64, 48, 72, 56, 0, 60, 44, 68, 52].map((width, i) => width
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
                                <span className={`int-backdrop__delta${i === 2 ? " int-backdrop__delta--down" : ""}`} />
                            </div>
                        ))}
                    </div>
                    <div className="int-backdrop__row">
                        <div className="int-backdrop__card int-backdrop__card--chart">
                            <span className="int-backdrop__text int-backdrop__text--label" />
                            {product === "analytics" ? <AreaChart /> : <BarChart />}
                        </div>
                        <div className="int-backdrop__card">
                            <span className="int-backdrop__text int-backdrop__text--label" />
                            <span className="int-backdrop__donut" />
                            {[80, 64, 48].map((width) => (
                                <span key={width} className="int-backdrop__text" style={{ width: `${width}%` }} />
                            ))}
                        </div>
                    </div>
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
