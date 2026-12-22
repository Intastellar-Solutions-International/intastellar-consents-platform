const { useState, useEffect } = React;
const Link = window.ReactRouterDOM.Link;
import StickyPageTitle from "../../Components/Header/Sticky/index.js";
import { Badge, Button, Card, EmptyState, ErrorState, KpiTile, Table } from "../../Components/ui/index.js";
import { errorMessage } from "../../Functions/apiResult.js";
import { formatDate, formatNumber } from "../../Functions/format.js";
import { SHIELD_NAME } from "../../Functions/productNames.js";
import { t, tx } from "../../i18n/index.js";
import DailyChart from "./DailyChart.js";
import {
    callShield, CopyButton, reasonLabel, requireView, ScopeSelect, siteName, SiteSelect, SitesLoadError,
    useShieldRange, useShieldScope, useShieldSites, SHIELD_SYMBOL,
} from "./_shared.js";
import { SHIELD_PATHS } from "../../Functions/domainPathSegments.js";

const INSTALL_CONTACTS = `${SHIELD_PATHS.install}#contacts`;

const WIDGET_URL = "https://shield.cdn.intastellar.eu/shield";

const Code = ({ children }) => <pre className="tw-m-0 tw-whitespace-pre-wrap tw-break-all tw-text-xs">{children}</pre>;

const escapeHtml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The element for one sealed contact (see "Protected contacts" in api/_shield-widget.js). */
export function contactSnippet({ siteKey, sealed, type, text, onClick }) {
    const placeholder = text || (type === "email" ? t("Show email address") : t("Show phone number"));
    return `<script src="${WIDGET_URL}" async defer></script>

<a class="inta-shield-contact" href="#"
   data-sitekey="${siteKey}"
   data-contact="${sealed}"${text ? `\n   data-text="keep"` : ""}${onClick ? `\n   data-reveal="click"` : ""}>${escapeHtml(placeholder)}</a>`;
}

// Shown at the bottom, held back (asked to click, or refused) on top.
export const CONTACT_SERIES = [
    { key: "shown", label: "Shown", color: "rgb(var(--c-data-2))" },
    { key: "refused", label: "Held back", color: "rgb(var(--c-data-3))" },
];

/** Every day of the range, zeros where nothing was revealed: the chart always spans the header's range. */
function contactDays(rows, from, to) {
    const byDate = new Map((rows || []).map((r) => [r.date, r]));
    const out = [];
    for (let d = Date.parse(from); d <= Date.parse(to); d += 86400000) {
        const date = new Date(d).toISOString().slice(0, 10);
        out.push({ date, shown: byDate.get(date)?.shown || 0, refused: byDate.get(date)?.refused || 0 });
    }
    return out;
}

/** The contacts view for the range and site, reloaded with the scope. */
export function useContactStats({ fromIso, toIso, siteId, attempt = 0 }) {
    const [scope] = useShieldScope();
    const [data, setData] = useState(null);
    const [error, setError] = useState(null);
    useEffect(() => {
        let live = true;
        setError(null);
        callShield({ query: { view: "contacts", from: fromIso, to: toIso, ...(siteId ? { site: siteId } : {}) } })
            .then((d) => requireView(d, "totals"))
            .then((d) => { if (live) setData(d); })
            .catch((err) => { if (live) setError(errorMessage(err)); });
        return () => { live = false; };
    }, [fromIso, toIso, siteId, attempt, scope]);
    return { data, error, loading: !data && !error };
}

const heldBack = (x) => (x ? x.click + x.refused : 0);
const when = (iso) => formatDate(iso, { dateStyle: "medium", timeStyle: "short" });

/**
 * Where a site stands:
 *   open addresses found              → Has open addresses
 *   addresses shown, or pages checked → Protected
 *   nothing yet                       → Needs setup
 */
function siteStatus(s) {
    if (s.exposedAddresses > 0) return { tone: "warning", icon: "alert-triangle", label: t("Has open addresses") };
    if (s.shown + s.refused > 0 || s.pagesChecked > 0) return { tone: "success", icon: "check-circle", label: t("Protected") };
    return { tone: "neutral", icon: "minus-circle", label: t("Needs setup"), setup: true };
}

/** A link to the open-addresses card further down; scrolls instead of touching the route. */
function ToOpenAddresses({ children }) {
    const go = (e) => {
        e.preventDefault();
        document.getElementById("open-addresses")?.scrollIntoView({ behavior: "smooth", block: "start" });
    };
    return <a href="#open-addresses" onClick={go}>{children}</a>;
}

/**
 * What the page check found (api/shield-exposed.js): pages with addresses in
 * the open, or how many pages were checked and when. Only pages that load the
 * Shield script check themselves, on about 1 in 5 views.
 */
function OpenAddressesCard({ pages, checks, sites, siteId }) {
    const byId = new Map(sites.map((s) => [s.id, s]));
    const site = byId.get(siteId);
    const coverage = <p className="tw-m-0 tw-text-xs tw-text-text-muted">{t("Only pages that load the Shield script check themselves, on about 1 in 5 views.")} {t("Phone numbers are protected, and looked for, only in tel: links. A number written as plain text stays visible and isn't reported.")}</p>;
    let content;
    if (!pages || !checks) {
        content = <div style={{ height: 60 }} />;
    } else if (pages.length) {
        content = (
            <div className="tw-grid tw-gap-3">
                <ul className="tw-m-0 tw-p-0 tw-list-none tw-grid tw-gap-3 tw-text-sm">
                    {pages.slice(0, 20).map((p) => (
                        <li key={p.hostname + p.path} className="tw-grid tw-gap-0.5">
                            <span className="tw-break-all">
                                <a href={`https://${p.hostname}${p.path}`} target="_blank" rel="noopener noreferrer">{p.hostname}{p.path}</a>
                                {!siteId && byId.get(p.siteId) && <span className="tw-text-xs tw-text-text-muted"> · {siteName(byId.get(p.siteId))}</span>}
                            </span>
                            <span className="tw-text-xs tw-text-text-secondary">
                                {p.items.map((i) => `${i.sample} (${i.kind === "email" ? t("email") : t("phone")}${i.place === "link" ? `, ${t("link")}` : i.place === "schema" ? `, ${t("schema markup")}` : ""})`).join(" · ")}
                            </span>
                            <span className="tw-text-xs tw-text-text-muted">{t("Last seen {date}", { date: when(p.lastSeenAt) })}</span>
                        </li>
                    ))}
                    {pages.length > 20 && <li className="tw-text-xs tw-text-text-muted">{t("And {n} more pages.", { n: pages.length - 20 })}</li>}
                </ul>
                <p className="tw-m-0 tw-text-sm">
                    {t("To fix them all at once, turn on automatic protection: on by default in the WordPress and Umbraco plugins, one line with IntaShield.php.")}{" "}
                    <Link to={INSTALL_CONTACTS}>{t("How to set it up")}</Link>
                </p>
                {coverage}
            </div>
        );
    } else if (!checks.pages) {
        content = (
            <div className="tw-grid tw-gap-2">
                <p className="tw-m-0 tw-text-sm tw-inline-flex tw-items-center tw-gap-2 tw-flex-wrap">
                    <Badge tone="neutral" icon="minus-circle">{t("Not checked yet")}</Badge>
                    {t("No page has reported back in the last 30 days.")}
                </p>
                <p className="tw-m-0 tw-text-xs tw-text-text-muted">{tx("Pages without a form or protected contact need the site key on the script tag: {code}", { code: <code>{`data-sitekey="${site?.siteKey || "shk_…"}"`}</code> })}</p>
                {coverage}
            </div>
        );
    } else {
        content = (
            <div className="tw-grid tw-gap-2">
                <p className="tw-m-0 tw-text-sm tw-inline-flex tw-items-center tw-gap-2 tw-flex-wrap">
                    <Badge tone="success" icon="check-circle">{t("None found")}</Badge>
                    {t("{n} pages checked in the last 30 days, last on {date}.", { n: formatNumber(checks.pages), date: when(checks.lastAt) })}
                </p>
                {coverage}
            </div>
        );
    }
    return (
        <div id="open-addresses" style={{ scrollMarginTop: 96 }}>
            <Card title={t("Addresses still in the open")} description={t("Email addresses and phone numbers the page check found in the HTML, where scrapers collect them.")}>
                {content}
            </Card>
        </div>
    );
}

/** The code for one address. With "All sites" the site must be chosen: the code only works on its domains. */
function ProtectCard({ sites, siteId }) {
    const [pick, setPick] = useState(siteId);
    useEffect(() => { setPick(siteId); }, [siteId]);
    const site = sites.find((s) => s.id === pick) || null;
    const [value, setValue] = useState("");
    const [text, setText] = useState("");
    const [onClick, setOnClick] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(null);
    const [made, setMade] = useState(null);
    useEffect(() => { setMade(null); }, [pick]);
    const field = { minWidth: 0, width: "100%", boxSizing: "border-box" };

    async function make(e) {
        e.preventDefault();
        if (!site) return;
        setBusy(true);
        setError(null);
        try {
            const { contact } = await callShield({ body: { action: "seal", id: pick, value } });
            setMade({ ...contact, siteKey: site.siteKey });
        } catch (err) {
            setError(errorMessage(err));
            setMade(null);
        } finally {
            setBusy(false);
        }
    }
    const snippet = made ? contactSnippet({ ...made, text: text.trim(), onClick }) : null;

    return (
        <>
            <Card title={t("Protect one address")} description={site
                ? t("Makes the code for one address on {site}. It works only on that site's domains.", { site: siteName(site) })
                : t("Makes the code for one address. It works only on the domains of the site you choose.")}>
                <form onSubmit={make} className="tw-grid tw-gap-3">
                    {!siteId && (
                        <label className="tw-grid tw-gap-1 tw-text-sm">
                            <span>{t("Site")}</span>
                            <select className="settings-subpage__select" style={field} value={pick} onChange={(e) => setPick(e.target.value)} required>
                                <option value="" disabled>{t("Choose a site")}</option>
                                {sites.map((s) => <option key={s.id} value={s.id}>{siteName(s)}</option>)}
                            </select>
                        </label>
                    )}
                    <label className="tw-grid tw-gap-1 tw-text-sm">
                        <span>{t("Email address or phone number")}</span>
                        <input className="settings-subpage__select" style={field} value={value} onChange={(e) => { setValue(e.target.value); setMade(null); }}
                            placeholder="info@example.com" required />
                    </label>
                    <label className="tw-grid tw-gap-1 tw-text-sm">
                        <span>{t("Link text (optional)")}</span>
                        <input className="settings-subpage__select" style={field} value={text} onChange={(e) => setText(e.target.value)} placeholder={t("Email us")} />
                        <span className="tw-text-xs tw-text-text-muted">{t("Empty: the link shows the address once revealed. With text: the text stays and the link opens the address.")}</span>
                    </label>
                    <label className="tw-flex tw-gap-2 tw-items-start tw-text-sm">
                        <input type="checkbox" checked={onClick} onChange={(e) => setOnClick(e.target.checked)} className="tw-mt-1" />
                        <span className="tw-grid tw-gap-0.5">
                            <span>{t("Show only after a click")}</span>
                            <span className="tw-text-xs tw-text-text-muted">{t("Stronger: nothing is revealed until a visitor clicks. Without it, addresses appear when they scroll into view, and only visitors that look like a script have to click.")}</span>
                        </span>
                    </label>
                    <div><Button type="submit" variant="primary" loading={busy} disabled={!site}>{t("Make the code")}</Button></div>
                    {error && <p role="alert" className="settings-subpage__status settings-subpage__status--error tw-m-0">{error}</p>}
                </form>
            </Card>

            <Card title={t("Code for your page")} description={made ? t("Paste it where the address should appear. Load the script once per page.") : t("Enter an address to get the code.")}>
                {snippet ? (
                    <div className="tw-grid tw-gap-2">
                        <Code>{snippet}</Code>
                        <div><CopyButton value={snippet} label={t("Copy code")} /></div>
                        <p className="tw-m-0 tw-text-xs tw-text-text-muted">{t("The code never expires and keeps working when you create a new secret key.")}</p>
                    </div>
                ) : <p className="tw-m-0 tw-text-sm tw-text-text-muted">{t("Nothing yet.")}</p>}
            </Card>
        </>
    );
}

/**
 * Protected contacts: email addresses and phone numbers that visitors see and
 * scrapers don't. Monitoring first (figures, sites, per day, open addresses);
 * the one-address tool below; whole-site setup lives on Install.
 */
export default function ShieldContacts() {
    document.title = `${t("Emails & phones")} | ${SHIELD_NAME}`;
    const { fromIso, toIso, titleProps } = useShieldRange();
    const { sites, loading: sitesLoading, reload, error: sitesError } = useShieldSites();
    const [scope] = useShieldScope();
    const [siteId, setSiteId] = useState("");
    useEffect(() => { setSiteId(""); }, [scope]);
    const [attempt, setAttempt] = useState(0);
    const { data, error, loading } = useContactStats({ fromIso, toIso, siteId, attempt });
    const [exposed, setExposed] = useState(null);

    useEffect(() => {
        let live = true;
        setExposed(null);
        callShield({ query: { view: "exposed", ...(siteId ? { site: siteId } : {}) } })
            .then((x) => live && setExposed(x.pages || []), () => live && setExposed([]));
        return () => { live = false; };
    }, [siteId, scope, attempt]);

    const totals = data?.totals;
    const days = data ? contactDays(data.daily, data.range?.from || fromIso, data.range?.to || toIso) : [];
    const views = totals ? totals.shown + heldBack(totals) : 0;
    const reasonTotal = (data?.reasons || []).reduce((n, r) => n + r.count, 0);
    const openCount = exposed ? exposed.reduce((n, p) => n + p.items.length, 0) : 0;
    const toolbar = (
        <span className="shield-toolbar">
            <ScopeSelect />
            {sites.length > 1 && <SiteSelect sites={sites} value={siteId} onChange={setSiteId} />}
        </span>
    );

    return (
        <div style={{ flex: 1, minWidth: 0 }}>
            <StickyPageTitle title={t("Emails & phones")} titleLogo={SHIELD_SYMBOL} {...titleProps} toolbar={toolbar} />
            <div className="dashboard-content tw-pb-8">
                <p className="settings-subpage__intro">
                    {t("Protected email addresses and phone numbers are sent encrypted, so scrapers that read the HTML don't get them. The Shield script shows them to visitors after a quiet check.")}
                </p>
                {sitesError ? <SitesLoadError error={sitesError} onRetry={reload} />
                    : !sitesLoading && !sites.length ? <EmptyState icon="inbox" title={t("No sites yet")} message={t("Add one under Sites & keys.")} />
                    : error ? <ErrorState title={t("Couldn't load protected addresses")} message={error} onRetry={() => setAttempt((n) => n + 1)} />
                    : <>
                        <div className="tw-grid tw-gap-3 tw-grid-cols-2 lg:tw-grid-cols-4 tw-mb-2">
                            <KpiTile loading={loading} label={t("Shown to visitors")} value={formatNumber(totals?.shown)}
                                hint={t("No warning signs; or one, and the visitor clicked and passed an extra check.")} />
                            <KpiTile loading={loading} label={t("Asked for a click")} value={formatNumber(totals?.click)}
                                hint={t("A warning sign: a data centre network, many pages in a short time, or traits of a headless browser.")} />
                            <KpiTile loading={loading} label={t("Refused")} value={formatNumber(totals?.refused)}
                                hint={t("A browser run by a script, a known bot, a block rule, or two or more warning signs even after a click.")} />
                            <KpiTile loading={exposed == null} label={t("Still in the open")} value={formatNumber(openCount)}
                                hint={openCount
                                    ? <ToOpenAddresses>{t("See which pages, and how to fix them")}</ToOpenAddresses>
                                    : t("Addresses the page check found in the HTML, last 30 days.")} />
                        </div>
                        <p className="tw-m-0 tw-mb-4 tw-text-xs tw-text-text-muted">
                            {t("Each figure is page views with protected addresses, not single addresses.")}
                            {data?.testViews > 0 && <> {data.testViews === 1
                                ? t("1 view from a local test site (localhost) is left out.")
                                : t("{n} views from local test sites (localhost) are left out.", { n: formatNumber(data.testViews) })}</>}
                        </p>

                        <Card title={t("Sites")} padding="none" className="tw-mb-4">
                            <Table
                                caption={t("Protected addresses per site")}
                                loading={loading}
                                rows={data?.sites || []}
                                getRowKey={(s) => s.id}
                                columns={[
                                    { key: "site", header: t("Site"), render: (s) => (
                                        <span className="tw-grid">
                                            <span className="tw-text-text-primary">{siteName(s)}</span>
                                            <span className="tw-text-xs">{s.domains.join(", ")}</span>
                                        </span>
                                    ) },
                                    { key: "status", header: t("Status"), render: (s) => {
                                        const st = siteStatus(s);
                                        return (
                                            <span className="tw-inline-flex tw-items-center tw-gap-2 tw-whitespace-nowrap">
                                                <Badge tone={st.tone} icon={st.icon}>{st.label}</Badge>
                                                {st.setup && <Link to={INSTALL_CONTACTS} className="tw-text-xs">{t("Set up")}</Link>}
                                            </span>
                                        );
                                    } },
                                    { key: "shown", header: t("Shown"), align: "right", render: (s) => formatNumber(s.shown) },
                                    { key: "refused", header: t("Held back"), align: "right", hideOnMobile: true, render: (s) => formatNumber(s.refused) },
                                    { key: "open", header: t("Still in the open"), align: "right", render: (s) => (s.exposedAddresses
                                        ? <ToOpenAddresses>{formatNumber(s.exposedAddresses)}</ToOpenAddresses> : formatNumber(0)) },
                                    { key: "checked", header: t("Pages checked"), align: "right", hideOnMobile: true, render: (s) => formatNumber(s.pagesChecked) },
                                    { key: "last", header: t("Last shown"), hideOnMobile: true, render: (s) => (s.lastAt ? when(s.lastAt)
                                        : <Link to={INSTALL_CONTACTS}>{t("Never: set up")}</Link>) },
                                ]}
                            />
                        </Card>

                        <div className="tw-grid tw-gap-4 xl:tw-grid-cols-[2fr_1fr] tw-mb-4 tw-items-start">
                            <Card title={t("Page views per day")} description={t("Shown, or held back: asked for a click or refused.")}>
                                {loading ? <div style={{ height: 250 }} />
                                    : !views ? <EmptyState compact icon="inbox" title={t("Nothing revealed in this period")}
                                        message={tx("They appear once a page with a {cls} element is visited.", { cls: <code>inta-shield-contact</code> })} />
                                    : <DailyChart days={days} series={CONTACT_SERIES} label="Protected addresses shown and held back per day" />}
                            </Card>
                            <Card title={t("Why addresses were held back")}>
                                {loading ? <div style={{ height: 24 }} /> : !data.reasons.length ? (
                                    <p className="tw-m-0 tw-text-sm tw-text-text-muted">{t("Nothing held back in this period.")}</p>
                                ) : (
                                    <ul className="tw-m-0 tw-p-0 tw-list-none tw-grid tw-gap-3">
                                        {data.reasons.map((r) => (
                                            <li key={r.reason} className="tw-grid tw-gap-1">
                                                <span className="tw-flex tw-justify-between tw-gap-3 tw-text-sm">
                                                    <span className="tw-text-text-secondary">{reasonLabel(r.reason)}</span>
                                                    <span className="tw-text-text-primary tw-tabular-nums">{formatNumber(r.count)}</span>
                                                </span>
                                                {r.refused > 0 && <span className="tw-text-xs tw-text-text-muted">{t("{n} of these refused", { n: formatNumber(r.refused) })}</span>}
                                                <span aria-hidden="true" className="tw-block tw-h-1.5 tw-rounded-full tw-bg-bg-sunken">
                                                    <span className="tw-block tw-h-full tw-rounded-full" style={{ width: `${(r.count / reasonTotal) * 100}%`, background: "rgb(var(--c-data-3))" }} />
                                                </span>
                                            </li>
                                        ))}
                                        <li className="tw-text-xs tw-text-text-muted">{t("One page view can have several reasons.")}</li>
                                    </ul>
                                )}
                            </Card>
                        </div>

                        <div className="tw-mb-4"><OpenAddressesCard pages={exposed} checks={data?.checks} sites={sites} siteId={siteId} /></div>

                        <h2 className="tw-text-base tw-font-semibold tw-text-text-primary tw-mt-6 tw-mb-1">{t("Protect addresses")}</h2>
                        <p className="tw-m-0 tw-mb-3 tw-text-sm">
                            {t("Every address on a site is protected automatically by the WordPress and Umbraco plugins, or one line with IntaShield.php.")}{" "}
                            <Link to={INSTALL_CONTACTS}>{t("Set up automatic protection")}</Link>
                        </p>
                        <div className="tw-grid tw-gap-4 lg:tw-grid-cols-2 tw-items-start">
                            <ProtectCard sites={sites} siteId={siteId} />
                        </div>
                    </>}
            </div>
        </div>
    );
}

/**
 * The Overview's card: the same figures for the range, and a link here.
 */
export function ContactsSummaryCard({ fromIso, toIso, siteId, attempt }) {
    const { data, error, loading } = useContactStats({ fromIso, toIso, siteId, attempt });
    const x = data?.totals;
    const open = data?.exposed?.addresses || 0;
    const stat = (value, label, warn) => (
        <div className="tw-grid tw-gap-0.5">
            <span className={`tw-text-2xl tw-font-semibold tw-tabular-nums ${warn ? "tw-text-warning" : "tw-text-text-primary"}`}>{value}</span>
            <span className="tw-text-xs tw-text-text-muted">{label}</span>
        </div>
    );
    return (
        <Card title={t("Emails & phones")} className="tw-mb-4"
            description={t("Protected addresses: shown to visitors, held back from scrapers.")}
            actions={<Link to={SHIELD_PATHS.contacts} className="tw-text-sm">{t("Open Emails & phones")}</Link>}>
            {error ? <p role="alert" className="settings-subpage__status settings-subpage__status--error tw-m-0">{error}</p>
                : loading ? <div style={{ height: 60 }} />
                : !(x.shown + heldBack(x)) && !open ? (
                    <EmptyState compact icon="inbox" title={t("No protected addresses yet")}
                        message={t("Hide email addresses and phone numbers from scrapers: automatic with the WordPress and Umbraco plugins, or one address at a time.")} />
                ) : (
                    <div className="tw-grid tw-gap-4 tw-grid-cols-2 md:tw-grid-cols-4">
                        {stat(formatNumber(x.shown), t("Shown to visitors"))}
                        {stat(formatNumber(x.click), t("Asked for a click"))}
                        {stat(formatNumber(x.refused), t("Refused"))}
                        {stat(formatNumber(open), open ? t("Still in the open on {n} pages", { n: formatNumber(data.exposed.pages) }) : t("Still in the open"), open > 0)}
                    </div>
                )}
        </Card>
    );
}
