import StickyPageTitle from "../../Components/Header/Sticky/index.js";
import { Badge, Card } from "../../Components/ui/index.js";
import { SHIELD_NAME } from "../../Functions/productNames.js";
import { t } from "../../i18n/index.js";
import { CopyButton, ScopeSelect, siteName, SitePicker, useShieldSites, SitesLoadError, useSitePick, SHIELD_SYMBOL } from "./_shared.js";

// Kept in step with api/_shield.js (SHIELD_RETENTION_DAYS,
// SHIELD_NOT_SPAM_RETENTION_DAYS, TOKEN_TTL_S, CHALLENGE_TTL_S) and the
// infrastructure (Postgres and functions in Frankfurt).
const RETENTION_DAYS = 30;
const MARKED_RETENTION_DAYS = 365;
const PROVIDER = "Intastellar Solutions, International";

/**
 * Text for the site's own privacy policy, in English: it goes into the
 * customer's policy as is, so it isn't translated with the dashboard.
 */
function policyText(site) {
    const where = (site?.domains || []).join(", ") || "our website";
    return `Spam protection for our forms (${SHIELD_NAME})

To protect the forms on ${where} from spam and automated abuse, we use ${SHIELD_NAME}, provided by ${PROVIDER}. It sets no cookies, stores nothing in your browser and doesn't track you across websites.

When you use a protected form, your browser solves a small calculation and sends ${PROVIDER}: the result, whether the browser is automated, counts of how you used the form (for example how many keystrokes or pointer movements, never what you typed or where you clicked), your browser's user agent and the website's hostname (not the page path). Your IP address is used at that moment to check for data-centre networks and repeated submissions; it is stored only as a keyed hash that changes every day, so it can't be linked across days.

When the form is sent, its contents are checked for spam in memory and not stored. What is kept is the result: a score, the reasons for it, and a numeric fingerprint of the message that can't be turned back into text, used to recognise the same spam again.

These records are kept for ${RETENTION_DAYS} days, or ${MARKED_RETENTION_DAYS} days for submissions we mark as spam or not spam to improve the checks. They are stored in the EU (Frankfurt, Germany).

We do this on the basis of our legitimate interest in keeping our forms free of spam and abuse (Art. 6(1)(f) GDPR).`;
}

const COLLECTED = [
    ["From the visitor's browser", "The proof-of-work result, whether the browser is automated, counts of mouse, touch and keyboard use (no positions, no keystrokes), the user agent and the page's hostname."],
    ["IP address", "Used during the request for the data-centre and repeat checks. Stored only as a keyed hash that changes every day."],
    ["The form's contents", "Only if your server sends the fields. Checked in memory and not stored; kept are the reasons, the wording groups matched and a fingerprint that can't be turned back into text."],
    ["Your rules", "IPs, email domains and phrases you add under Allow & block, until you remove them."],
];
const NOT_COLLECTED = ["No cookies or browser storage", "No tracking across sites", "No stored messages", "No advertising profile", "No puzzles that send images to a third party"];
const RETENTION = [
    ["Checks and their reasons", "{n} days", RETENTION_DAYS],
    ["Submissions marked spam or not spam", "{n} days", MARKED_RETENTION_DAYS],
    ["Challenges and tokens", "Minutes, until they expire", null],
    ["Allow and block rules", "Until you remove them", null],
];

/** What Shield collects on one site, how long it's kept, and text for its privacy policy. */
export default function ShieldPrivacy() {
    document.title = `${t("Privacy")} | ${SHIELD_NAME}`;
    const { sites, reload, error: sitesError } = useShieldSites();
    const [siteId, setSiteId, site] = useSitePick(sites);
    const text = policyText(site);
    const toolbar = <span className="shield-toolbar"><ScopeSelect /><SitePicker sites={sites} value={siteId} onChange={setSiteId} /></span>;

    return (
        <div style={{ flex: 1, minWidth: 0 }}>
            <StickyPageTitle title={t("Privacy")} titleLogo={SHIELD_SYMBOL} toolbar={toolbar} />
            <div className="dashboard-content tw-pb-8">
                {/* What's collected doesn't depend on a site, so it shows without
                    one too; only the policy text names the site's domains. */}
                {sitesError && <div className="tw-mb-4"><SitesLoadError error={sitesError} onRetry={reload} /></div>}
                <>
                    <p className="settings-subpage__intro">
                        {site
                            ? t("What {product} collects on {site}, how long it's kept, and text for your privacy policy.", { product: SHIELD_NAME, site: siteName(site) })
                            : t("What {product} collects, how long it's kept, and text for your privacy policy.", { product: SHIELD_NAME })}
                    </p>
                    <div className="tw-flex tw-flex-wrap tw-gap-2 tw-mb-4">
                        {NOT_COLLECTED.map((x) => <Badge key={x} tone="success" icon="check-circle">{t(x)}</Badge>)}
                        <Badge tone="info" icon="globe">{t("Stored in the EU (Frankfurt)")}</Badge>
                    </div>
                    <div className="tw-grid tw-gap-4 lg:tw-grid-cols-2 tw-mb-4">
                        <Card title={t("What's collected")}>
                            <dl className="tw-m-0 tw-grid tw-gap-3 tw-text-sm">
                                {COLLECTED.map(([k, v]) => (
                                    <div key={k} className="tw-grid tw-gap-0.5">
                                        <dt className="tw-font-semibold tw-text-text-primary">{t(k)}</dt>
                                        <dd className="tw-m-0">{t(v)}</dd>
                                    </div>
                                ))}
                            </dl>
                        </Card>
                        <Card title={t("How long it's kept")}>
                            <dl className="tw-m-0 tw-grid tw-gap-3 tw-text-sm">
                                {RETENTION.map(([k, v, n]) => (
                                    <div key={k} className="tw-flex tw-justify-between tw-gap-4 tw-border-0 tw-border-b tw-border-solid tw-border-border-subtle tw-pb-2">
                                        <dt>{t(k)}</dt>
                                        <dd className="tw-m-0 tw-text-text-primary tw-font-semibold tw-text-right">{t(v, n == null ? undefined : { n })}</dd>
                                    </div>
                                ))}
                            </dl>
                            <p className="tw-text-xs tw-text-text-muted tw-mt-3 tw-mb-0">{t("Deleted automatically every day once they're older.")}</p>
                        </Card>
                    </div>
                    <Card title={t("For your privacy policy")}
                        description={t("In English, ready to paste. Adjust it to your policy's wording; it isn't legal advice, so check it with whoever handles data protection for you.")}>
                        <div className="tw-grid tw-gap-3">
                            <pre className="shield-policy">{text}</pre>
                            <div><CopyButton value={text} label={t("Copy text")} /></div>
                        </div>
                    </Card>
                </>
            </div>
        </div>
    );
}
