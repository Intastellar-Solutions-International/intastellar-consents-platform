const { useState, useEffect } = React;
const Link = window.ReactRouterDOM.Link;
import StickyPageTitle from "../../Components/Header/Sticky/index.js";
import { Badge, Button, Card, EmptyState, ErrorState, KpiTile, Table } from "../../Components/ui/index.js";
import { errorMessage } from "../../Functions/apiResult.js";
import { formatDate, formatNumber, formatPercent } from "../../Functions/format.js";
import { SHIELD_NAME } from "../../Functions/productNames.js";
import { t, tx } from "../../i18n/index.js";
import DailyChart from "./DailyChart.js";
import {
    callShield, CopyButton, reasonLabel, requireView, ScopeSelect, siteName, SitePicker, SiteSelect, SitesLoadError,
    useShieldRange, useShieldScope, useShieldSites, SHIELD_SYMBOL,
} from "./_shared.js";
import { SHIELD_PATHS } from "../../Functions/domainPathSegments.js";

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

const PHP_PAGE_SNIPPET = `require __DIR__ . '/IntaShield.php';

// At the top of every page (or in a shared header include):
ob_start(function ($html) {
    return IntaShield::protectPage($html, getenv('INTA_SHIELD_SECRET'), array(
        'badge' => 'footer', // "Protected by Intastellar Shield" in the footer
    ));
});

// Or one address at a time:
echo IntaShield::contact(getenv('INTA_SHIELD_SECRET'), 'info@example.com');`;

const AUTOMATIC_FIXES = [
    ["WordPress", "Intastellar Shield plugin → Settings → Protect email addresses and phone numbers (on by default)."],
    ["Umbraco", "Intastellar.Shield.Umbraco: on by default (IntaShield:ProtectContacts in appsettings.json)."],
    ["PHP", "IntaShield::protectPage, below."],
];

// Shown at the bottom, held back (asked to click, or refused) on top.
export const CONTACT_SERIES = [
    { key: "shown", label: "Shown", color: "rgb(var(--c-data-2))" },
    { key: "refused", label: "Held back", color: "rgb(var(--c-data-3))" },
];

/** Every day of the range, zeros where nothing was revealed. */
function contactDays(rows, from, to) {
    const byDate = new Map((rows || []).map((r) => [r.date, r]));
    const out = [];
    for (let d = Date.parse(from); d <= Date.parse(to); d += 86400000) {
        const date = new Date(d).toISOString().slice(0, 10);
        out.push({ date, shown: byDate.get(date)?.shown || 0, refused: byDate.get(date)?.refused || 0 });
    }
    // From the first day with reveals (at least a week), like the Overview.
    const first = out.findIndex((x) => x.shown + x.refused > 0);
    return first <= 0 ? out : out.slice(Math.min(first, Math.max(0, out.length - 7)));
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

/**
 * Pages where the Shield script still saw addresses in the open (sampled
 * page views, api/shield-exposed.js). Samples are masked by the browser.
 */
function ExposedCard({ pages, sites, siteId }) {
    const site = sites.find((s) => s.id === siteId);
    const where = site ? siteName(site) : t("your sites");
    const fixes = (
        <ul className="tw-m-0 tw-pl-4 tw-grid tw-gap-1 tw-text-xs">
            {AUTOMATIC_FIXES.map(([name, text]) => <li key={name}><strong>{name}</strong>: {t(text)}</li>)}
        </ul>
    );
    if (!pages) return <Card title={t("Still visible to scrapers")}><div style={{ height: 60 }} /></Card>;
    if (!pages.length) {
        return (
            <Card title={t("Still visible to scrapers")} description={t("Pages with the Shield script check themselves now and then for addresses shown in the open.")}>
                <div className="tw-grid tw-gap-2">
                    <p className="tw-m-0 tw-text-sm tw-inline-flex tw-items-center tw-gap-2">
                        <Badge tone="success" icon="check-circle">{t("All hidden")}</Badge>
                        {t("No open addresses found on {site} in the last 30 days.", { site: where })}
                    </p>
                    <p className="tw-m-0 tw-text-xs tw-text-text-muted">{tx("Pages without a form or protected contact need the site key on the script tag: {code}", { code: <code>{`data-sitekey="${site?.siteKey || "shk_…"}"`}</code> })}</p>
                </div>
            </Card>
        );
    }
    const total = pages.reduce((n, p) => n + p.items.length, 0);
    const byId = new Map(sites.map((s) => [s.id, s]));
    return (
        <Card title={t("Still visible to scrapers")} description={t("{n} addresses on {pages} pages are in the HTML, where scrapers collect them. Turn on automatic protection to hide them all:", { n: total, pages: pages.length })}>
            <div className="tw-grid tw-gap-3 md:tw-grid-cols-2">
                {fixes}
                <ul className="tw-m-0 tw-p-0 tw-list-none tw-grid tw-gap-2 tw-text-sm">
                    {pages.slice(0, 12).map((p) => (
                        <li key={p.hostname + p.path} className="tw-grid tw-gap-0.5">
                            <span className="tw-font-semibold tw-text-text-primary tw-break-all">
                                {p.hostname}{p.path}
                                {!siteId && byId.get(p.siteId) && <span className="tw-font-normal tw-text-xs tw-text-text-muted"> · {siteName(byId.get(p.siteId))}</span>}
                            </span>
                            <span className="tw-text-xs tw-text-text-muted">{p.items.map((i) => `${i.sample} (${i.kind === "email" ? t("email") : t("phone")}${i.place === "link" ? `, ${t("link")}` : ""})`).join(" · ")}</span>
                        </li>
                    ))}
                    {pages.length > 12 && <li className="tw-text-xs tw-text-text-muted">{t("And {n} more pages.", { n: pages.length - 12 })}</li>}
                </ul>
            </div>
        </Card>
    );
}

/** The code for one address: a site, the address, optional text, optional click. */
function ProtectCard({ sites, siteId }) {
    const [pick, setPick] = useState(siteId || sites[0]?.id || "");
    useEffect(() => { if (siteId) setPick(siteId); else if (!sites.some((s) => s.id === pick)) setPick(sites[0]?.id || ""); }, [siteId, sites]);
    const site = sites.find((s) => s.id === pick) || null;
    const [value, setValue] = useState("");
    const [text, setText] = useState("");
    const [onClick, setOnClick] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(null);
    const [made, setMade] = useState(null);
    useEffect(() => { setMade(null); }, [pick]);

    async function make(e) {
        e.preventDefault();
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
            <Card title={t("Protect an address")} description={t("Makes the code for one address on {site}. It works only on that site's domains.", { site: siteName(site) })}>
                <form onSubmit={make} className="tw-grid tw-gap-3">
                    {!siteId && sites.length > 1 && (
                        <label className="tw-grid tw-gap-1 tw-text-sm">
                            <span>{t("Site")}</span>
                            <SitePicker sites={sites} value={pick} onChange={setPick} />
                        </label>
                    )}
                    <div className="tw-grid tw-gap-3 sm:tw-grid-cols-2">
                        <label className="tw-grid tw-gap-1 tw-text-sm">
                            <span>{t("Email address or phone number")}</span>
                            <input className="settings-subpage__select" value={value} onChange={(e) => { setValue(e.target.value); setMade(null); }}
                                placeholder="info@example.com" required />
                        </label>
                        <label className="tw-grid tw-gap-1 tw-text-sm">
                            <span>{t("Link text (optional)")}</span>
                            <input className="settings-subpage__select" value={text} onChange={(e) => setText(e.target.value)} placeholder={t("Email us")} />
                        </label>
                    </div>
                    <span className="tw-text-xs tw-text-text-muted">{t("Empty: the link shows the address once revealed. With text: the text stays and the link opens the address.")}</span>
                    <label className="tw-flex tw-gap-2 tw-items-start tw-text-sm">
                        <input type="checkbox" checked={onClick} onChange={(e) => setOnClick(e.target.checked)} className="tw-mt-1" />
                        <span className="tw-grid tw-gap-0.5">
                            <span>{t("Show only after a click")}</span>
                            <span className="tw-text-xs tw-text-text-muted">{t("Stronger: nothing is revealed until a visitor clicks. Without it, addresses appear when they scroll into view, and only visitors that look like a script have to click.")}</span>
                        </span>
                    </label>
                    <div><Button type="submit" variant="primary" loading={busy} disabled={!pick}>{t("Make the code")}</Button></div>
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
 * scrapers don't. How often pages showed them, what was held back and why,
 * which addresses are still in the open; then the tools to protect more.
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
                    {t("Intastellar Shield keeps email addresses and phone numbers out of your page's HTML, where address scrapers collect them for spam lists. The page carries them encrypted; the Shield script shows them to visitors after the same quiet check that protects your forms. Scrapers that only read the HTML never see them, and browsers driven by scripts are refused.")}
                </p>
                {sitesError ? <SitesLoadError error={sitesError} onRetry={reload} />
                    : !sitesLoading && !sites.length ? <EmptyState icon="inbox" title={t("No sites yet")} message={t("Add one under Sites & keys.")} />
                    : error ? <ErrorState title={t("Couldn't load protected addresses")} message={error} onRetry={() => setAttempt((n) => n + 1)} />
                    : <>
                        <div className="tw-grid tw-gap-3 tw-grid-cols-2 lg:tw-grid-cols-4 tw-mb-4">
                            <KpiTile loading={loading} label={t("Shown to visitors")} value={formatNumber(totals?.shown)}
                                hint={totals?.clicked ? t("{n} after a click", { n: formatNumber(totals.clicked) }) : t("Page views that showed protected addresses")} />
                            <KpiTile loading={loading} label={t("Asked for a click")} value={formatNumber(totals?.click)}
                                hint={t("Looked automated, so the visitor had to click first")} />
                            <KpiTile loading={loading} label={t("Refused")} value={formatNumber(totals?.refused)}
                                hint={views ? t("{p} of page views", { p: formatPercent((totals.refused / views) * 100) }) : t("Scripts and scrapers turned away")} />
                            <KpiTile loading={exposed == null} label={t("Still in the open")}
                                value={formatNumber(exposed ? exposed.reduce((n, p) => n + p.items.length, 0) : 0)}
                                hint={exposed?.length ? t("On {n} pages, last 30 days", { n: formatNumber(exposed.length) }) : t("Found on your pages, last 30 days")} />
                        </div>

                        <div className="tw-grid tw-gap-4 xl:tw-grid-cols-[2fr_1fr] tw-mb-4">
                            <Card title={t("Page views per day")} description={t("Shown, or held back: asked for a click or refused.")}>
                                {loading ? <div style={{ height: 250 }} />
                                    : !views ? <EmptyState compact icon="inbox" title={t("Nothing revealed in this period")}
                                        message={tx("They appear once a page with a {cls} element is visited.", { cls: <code>inta-shield-contact</code> })} />
                                    : <DailyChart days={days} series={CONTACT_SERIES} label="Protected addresses shown and held back per day" />}
                            </Card>
                            <Card title={t("Why addresses were held back")} description={t("One page view can have several reasons.")}>
                                {loading ? <div style={{ height: 120 }} /> : !data.reasons.length ? (
                                    <EmptyState compact icon="check-circle" title={t("Nothing held back")} message={t("Every page view in this period was shown the addresses.")} />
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
                                    </ul>
                                )}
                            </Card>
                        </div>

                        <div className="tw-mb-4"><ExposedCard pages={exposed} sites={sites} siteId={siteId} /></div>

                        {sites.length > 1 && !siteId && (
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
                                        { key: "shown", header: t("Shown"), align: "right", render: (s) => formatNumber(s.shown) },
                                        { key: "refused", header: t("Held back"), align: "right", render: (s) => formatNumber(s.refused) },
                                        { key: "open", header: t("Still in the open"), align: "right", render: (s) => (s.exposedAddresses
                                            ? <Badge tone="warning" icon="alert-triangle">{formatNumber(s.exposedAddresses)}</Badge>
                                            : formatNumber(0)) },
                                        { key: "last", header: t("Last shown"), hideOnMobile: true, render: (s) => (s.lastAt ? formatDate(s.lastAt, { dateStyle: "medium", timeStyle: "short" }) : t("Never")) },
                                    ]}
                                />
                            </Card>
                        )}

                        <h2 className="tw-text-base tw-font-semibold tw-text-text-primary tw-mt-6 tw-mb-3">{t("Protect more addresses")}</h2>
                        <div className="tw-grid tw-gap-4 lg:tw-grid-cols-2">
                            <ProtectCard sites={sites} siteId={siteId} />
                            <Card title={t("Every address on a PHP site")} description={t("IntaShield.php protects every mailto: and tel: link and every email address in a page's text, and adds the script. Each address is encrypted once and cached on your server.")}>
                                <Code>{PHP_PAGE_SNIPPET}</Code>
                            </Card>
                            <Card title={t("Automatic on WordPress and Umbraco")} description={t("The plugins protect every address on every page, with no code. Only the script is needed.")}>
                                {fixesList()}
                            </Card>
                        </div>
                    </>}
            </div>
        </div>
    );
}

function fixesList() {
    return (
        <ul className="tw-m-0 tw-pl-4 tw-grid tw-gap-1 tw-text-sm">
            {AUTOMATIC_FIXES.slice(0, 2).map(([name, text]) => <li key={name}><strong>{name}</strong>: {t(text)}</li>)}
        </ul>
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
