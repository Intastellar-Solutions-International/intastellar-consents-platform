const { useState, useEffect } = React;
import StickyPageTitle from "../../Components/Header/Sticky/index.js";
import { Button, Card, EmptyState } from "../../Components/ui/index.js";
import { errorMessage } from "../../Functions/apiResult.js";
import { SHIELD_NAME } from "../../Functions/productNames.js";
import { t, tx } from "../../i18n/index.js";
import {
    callShield, CopyButton, reasonLabel, ScopeSelect, siteName, SitePicker, SitesLoadError, useShieldSites, useSitePick, SHIELD_SYMBOL,
} from "./_shared.js";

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
    return IntaShield::protectPage($html, getenv('INTA_SHIELD_SECRET'));
});

// Or one address at a time:
echo IntaShield::contact(getenv('INTA_SHIELD_SECRET'), 'info@example.com');`;

const AUTOMATIC_FIXES = [
    ["WordPress", "Intastellar Shield plugin → Settings → Protect email addresses and phone numbers (on by default)."],
    ["Umbraco", "Intastellar.Shield.Umbraco: on by default (IntaShield:ProtectContacts in appsettings.json)."],
    ["PHP", "IntaShield::protectPage, below."],
];

/**
 * Pages where the Shield script still saw addresses in the open (sampled
 * page views, api/shield-exposed.js). Samples are masked by the browser.
 */
function ExposedCard({ pages, site }) {
    const fixes = (
        <ul className="tw-m-0 tw-pl-4 tw-grid tw-gap-1 tw-text-xs">
            {AUTOMATIC_FIXES.map(([name, text]) => <li key={name}><strong>{name}</strong>: {t(text)}</li>)}
        </ul>
    );
    if (!pages) return <Card title={t("Still visible to scrapers")}><p className="tw-m-0 tw-text-sm tw-text-text-muted">{t("Loading…")}</p></Card>;
    if (!pages.length) {
        return (
            <Card title={t("Still visible to scrapers")} description={t("Pages with the Shield script check themselves now and then for addresses shown in the open.")}>
                <div className="tw-grid tw-gap-2">
                    <p className="tw-m-0 tw-text-sm">{t("No open addresses found on {site} in the last 30 days.", { site: siteName(site) })}</p>
                    <p className="tw-m-0 tw-text-xs tw-text-text-muted">{tx("Pages without a form or protected contact need the site key on the script tag: {code}", { code: <code>{`data-sitekey="${site?.siteKey || "shk_…"}"`}</code> })}</p>
                </div>
            </Card>
        );
    }
    const total = pages.reduce((n, p) => n + p.items.length, 0);
    return (
        <Card title={t("Still visible to scrapers")} description={t("{n} addresses on {pages} pages are in the HTML, where scrapers collect them. Turn on automatic protection to hide them all:", { n: total, pages: pages.length })}>
            <div className="tw-grid tw-gap-3 md:tw-grid-cols-2">
                {fixes}
                <ul className="tw-m-0 tw-p-0 tw-list-none tw-grid tw-gap-2 tw-text-sm">
                    {pages.slice(0, 12).map((p) => (
                        <li key={p.hostname + p.path} className="tw-grid tw-gap-0.5">
                            <span className="tw-font-semibold tw-text-text-primary tw-break-all">{p.hostname}{p.path}</span>
                            <span className="tw-text-xs tw-text-text-muted">{p.items.map((i) => `${i.sample} (${i.kind === "email" ? t("email") : t("phone")}${i.place === "link" ? `, ${t("link")}` : ""})`).join(" · ")}</span>
                        </li>
                    ))}
                    {pages.length > 12 && <li className="tw-text-xs tw-text-text-muted">{t("And {n} more pages.", { n: pages.length - 12 })}</li>}
                </ul>
            </div>
        </Card>
    );
}

/**
 * Protected contacts: email addresses and phone numbers that visitors see and
 * scrapers don't. Makes the snippet for one address and shows how often the
 * site's pages revealed them.
 */
export default function ShieldContacts() {
    document.title = `${t("Emails & phones")} | ${SHIELD_NAME}`;
    const { sites, loading, reload, error: sitesError } = useShieldSites();
    const [siteId, setSiteId, site] = useSitePick(sites);
    const [value, setValue] = useState("");
    const [text, setText] = useState("");
    const [onClick, setOnClick] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(null);
    const [made, setMade] = useState(null);
    const [stats, setStats] = useState(null);
    const [exposed, setExposed] = useState(null);

    useEffect(() => {
        setMade(null);
        setStats(null);
        setExposed(null);
        if (!siteId) return;
        let live = true;
        callShield({ query: { view: "reveals", site: siteId } }).then((s) => live && setStats(s), () => live && setStats(null));
        callShield({ query: { view: "exposed", site: siteId } }).then((x) => live && setExposed(x.pages), () => live && setExposed(null));
        return () => { live = false; };
    }, [siteId]);

    async function make(e) {
        e.preventDefault();
        setBusy(true);
        setError(null);
        try {
            const { contact } = await callShield({ body: { action: "seal", id: siteId, value } });
            setMade({ ...contact, siteKey: site.siteKey });
        } catch (err) {
            setError(errorMessage(err));
            setMade(null);
        } finally {
            setBusy(false);
        }
    }

    const snippet = made ? contactSnippet({ ...made, text: text.trim(), onClick }) : null;
    const toolbar = <span className="shield-toolbar"><ScopeSelect /><SitePicker sites={sites} value={siteId} onChange={setSiteId} /></span>;

    return (
        <div style={{ flex: 1, minWidth: 0 }}>
            <StickyPageTitle title={t("Emails & phones")} titleLogo={SHIELD_SYMBOL} toolbar={toolbar} />
            <div className="dashboard-content tw-pb-8">
                <p className="settings-subpage__intro">
                    {t("Intastellar Shield keeps email addresses and phone numbers out of your page's HTML, where address scrapers collect them for spam lists. The page carries them encrypted; the Shield script shows them to visitors after the same quiet check that protects your forms. Scrapers that only read the HTML never see them, and browsers driven by scripts are refused.")}
                </p>
                {sitesError ? <SitesLoadError error={sitesError} onRetry={reload} /> : !loading && !sites.length ? <EmptyState icon="inbox" title={t("No sites yet")} message={t("Add one under Sites & keys.")} /> : (
                    <div className="tw-grid tw-gap-4 lg:tw-grid-cols-2">
                        <div className="lg:tw-col-span-2">
                            <ExposedCard pages={exposed} site={site} />
                        </div>
                        <Card title={t("Protect an address")} description={t("Makes the code for one address on {site}. It works only on that site's domains.", { site: siteName(site) })}>
                            <form onSubmit={make} className="tw-grid tw-gap-3">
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
                                <div><Button type="submit" variant="primary" loading={busy} disabled={!siteId}>{t("Make the code")}</Button></div>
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

                        <Card title={t("Every address on a PHP site")} description={t("IntaShield.php protects every mailto: and tel: link and every email address in a page's text, and adds the script. Each address is encrypted once and cached on your server.")}>
                            <Code>{PHP_PAGE_SNIPPET}</Code>
                        </Card>

                        <Card title={t("Last 30 days")} description={t("Page views that asked to show protected addresses on {site}.", { site: siteName(site) })}>
                            {!stats ? <p className="tw-m-0 tw-text-sm tw-text-text-muted">{t("Loading…")}</p> : (
                                <div className="tw-grid tw-gap-3">
                                    <div className="tw-grid tw-grid-cols-3 tw-gap-3 tw-text-sm">
                                        {[[stats.shown, t("Shown")], [stats.click, t("Asked for a click")], [stats.blocked, t("Refused")]].map(([n, label]) => (
                                            <div key={label} className="tw-grid tw-gap-0.5">
                                                <span className="tw-text-xl tw-font-semibold tw-text-text-primary">{n.toLocaleString()}</span>
                                                <span className="tw-text-xs tw-text-text-muted">{label}</span>
                                            </div>
                                        ))}
                                    </div>
                                    {stats.reasons.length > 0 && (
                                        <ul className="tw-m-0 tw-pl-4 tw-grid tw-gap-1 tw-text-xs">
                                            {stats.reasons.slice(0, 6).map((r) => <li key={r.reason}>{reasonLabel(r.reason)}: {r.count.toLocaleString()}</li>)}
                                        </ul>
                                    )}
                                    {stats.shown + stats.click + stats.blocked === 0 && <p className="tw-m-0 tw-text-xs tw-text-text-muted">{tx("None yet. They appear once a page with a {cls} element is visited.", { cls: <code>inta-shield-contact</code> })}</p>}
                                </div>
                            )}
                        </Card>
                    </div>
                )}
            </div>
        </div>
    );
}
