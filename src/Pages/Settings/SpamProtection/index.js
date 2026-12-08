const { useState, useEffect } = window.React;
import API from "../../../API/api.js";
import SideNav from "../../../Components/Header/SideNav.js";
import { reportsLinks } from "../../../Components/Header/SideNavLinks/index.js";
import StickyPageTitle from "../../../Components/Header/Sticky/index.js";
import { Button, Card, Table } from "../../../Components/ui/index.js";
import { readJsonResult, errorMessage } from "../../../Functions/apiResult.js";
import { formatDate } from "../../../Functions/format.js";
import { t, tx } from "../../../i18n/index.js";
import "../Style.css";

const WIDGET_URL = "https://analytics.consentsmanagement.com/api/shield-widget";
const VERIFY_URL = "https://analytics.consentsmanagement.com/api/shield-siteverify";

// For backends that don't use IntaShield.php: the same call it makes.
const VERIFY_EXAMPLE = `POST ${VERIFY_URL}
Authorization: Bearer shs_…
Content-Type: application/json

{ "response": "<the form's inta-shield-response field>",
  "fields": { "name": "…", "email": "…", "message": "…" } }

→ { "success": true, "challenge_ts": "2026-12-08T09:30:00.000Z",
    "hostname": "www.example.com", "score": 1, "reasons": [],
    "error-codes": [] }`;

const VERIFY_CURL = `curl -X POST ${VERIFY_URL} \\
  -H "Authorization: Bearer $INTA_SHIELD_SECRET" \\
  -d "response=$TOKEN"`;

const ERROR_CODES = [
    ["missing-input-secret", "No secret key sent."],
    ["invalid-input-secret", "The secret key is wrong or the site was removed."],
    ["missing-input-response", "The form arrived without a token: usually a bot posting directly."],
    ["invalid-input-response", "The token is malformed or belongs to another site."],
    ["timeout-or-duplicate", "The token is older than 5 minutes or was already verified."],
    ["low-score", "Looks like spam; see reasons."],
];

// Why a submission was blocked, as siteverify reports it (api/_shield.js).
const REASONS = {
    "honeypot": "Filled in the hidden trap field",
    "webdriver": "Automated browser",
    "too-fast": "Sent within 2 seconds",
    "bot-ua": "Bot or script user agent",
    "no-interaction": "No mouse, touch or keyboard use",
    "hosting-network": "From a data centre network",
    "rate-limited": "Too many submissions from one IP",
    "spam-content": "Spam text (sales pitch, listing offer, SEO)",
    "sales-pitch": "Sales-like wording",
    "promotes-own-site": "Advertises the sender's own website",
    "fake-phone": "Fake phone number",
    "many-links": "Many links or a link shortener",
};

async function callShield(body) {
    const response = await fetch(API.shieldSites.url, body
        ? { method: "POST", headers: API.shieldSites.headers, body: JSON.stringify(body) }
        : { headers: API.shieldSites.headers });
    const data = await readJsonResult(response, t("The spam protection request failed."));
    if (!data || typeof data !== "object") throw new Error(t("The server sent a response that couldn't be read."));
    return data;
}

function CopyField({ value, label }) {
    const [copied, setCopied] = useState(false);
    async function copy() {
        try {
            await navigator.clipboard.writeText(value);
            setCopied(true);
        } catch { /* the value stays selectable in the field */ }
    }
    return (
        <label className="tw-grid tw-gap-1 tw-text-sm">
            <span>{label}</span>
            <span className="tw-flex tw-gap-2 tw-items-center">
                <input className="settings-subpage__select tw-font-mono" readOnly value={value} onFocus={(e) => e.target.select()} />
                <Button size="sm" icon={copied ? "check" : "copy"} onClick={copy}>{copied ? t("Copied") : t("Copy")}</Button>
            </span>
        </label>
    );
}

function snippets(siteKey) {
    return {
        html: `<script src="${WIDGET_URL}" async defer></script>

<form method="post" action="/contact.php">
  …
  <div class="inta-shield" data-sitekey="${siteKey}"></div>
  <button type="submit">Send</button>
</form>`,
        php: `require __DIR__ . '/IntaShield.php';

$check = IntaShield::verify(getenv('INTA_SHIELD_SECRET'));
if (!$check['success']) {
    http_response_code(400);
    exit('Your message could not be sent. Please try again.');
}`,
    };
}

export default function SpamProtection() {
    document.title = `${t("Spam protection")} | ${t("Settings")} | Intastellar Consents | CMP`;
    const [sites, setSites] = useState([]);
    const [listLoading, setListLoading] = useState(true);
    const [listError, setListError] = useState(null);
    const [label, setLabel] = useState("");
    const [domains, setDomains] = useState("");
    const [creating, setCreating] = useState(false);
    const [createError, setCreateError] = useState(null);
    const [revealed, setRevealed] = useState(null); // { site, secretKey } — shown once, never stored
    const [busyId, setBusyId] = useState(null);

    function loadSites() {
        setListLoading(true);
        setListError(null);
        return callShield()
            .then((data) => setSites(Array.isArray(data?.sites) ? data.sites : []))
            .catch((err) => setListError(errorMessage(err)))
            .finally(() => setListLoading(false));
    }

    async function createSite(event) {
        event.preventDefault();
        setCreating(true);
        setCreateError(null);
        try {
            const data = await callShield({ action: "create", label, domains });
            setRevealed({ site: data.site, secretKey: data.secretKey });
            setLabel("");
            setDomains("");
            await loadSites();
        } catch (err) {
            setCreateError(errorMessage(err));
        } finally {
            setCreating(false);
        }
    }

    async function siteAction(site, action) {
        let body = { action, id: site.id };
        if (action === "update") {
            const next = window.prompt(t("Domains for {site}, separated by commas. Each also covers its subdomains.", { site: site.label || site.domains[0] }), site.domains.join(", "));
            if (next == null) return;
            body = { ...body, label: site.label, domains: next };
        }
        if (action === "rotate" && !window.confirm(t("Create a new secret key for {site}? The old one stops working right away, so update the website at the same time.", { site: site.label || site.domains[0] }))) return;
        if (action === "revoke" && !window.confirm(t("Remove {site}? Its forms stop accepting submissions until the keys are taken off the website.", { site: site.label || site.domains[0] }))) return;
        setBusyId(site.id);
        try {
            const data = await callShield(body);
            if (data.secretKey) setRevealed({ site: data.site, secretKey: data.secretKey });
            else if (action === "revoke" && revealed?.site.id === site.id) setRevealed(null);
            await loadSites();
        } catch (err) {
            setListError(errorMessage(err));
        } finally {
            setBusyId(null);
        }
    }

    useEffect(() => { loadSites(); }, []);

    const columns = [
        {
            key: "site", header: t("Site"),
            render: (s) => (
                <span className="tw-grid">
                    <span className="tw-text-text-primary">{s.label || s.domains[0]}</span>
                    <span className="tw-text-xs">{s.domains.join(", ")}</span>
                </span>
            ),
        },
        { key: "siteKey", header: t("Site key"), hideOnMobile: true, render: (s) => <code className="tw-break-all">{s.siteKey}</code> },
        { key: "passed", header: t("Passed (30 days)"), align: "right", render: (s) => s.last30.passed.toLocaleString() },
        {
            key: "blocked", header: t("Blocked (30 days)"), align: "right",
            render: (s) => {
                const top = Object.entries(s.last30.reasons).sort((a, b) => b[1] - a[1]).slice(0, 3)
                    .map(([r, n]) => `${t(REASONS[r] || r)}: ${n}`).join("\n");
                return <span title={top || undefined}>{s.last30.blocked.toLocaleString()}</span>;
            },
        },
        { key: "createdAt", header: t("Created"), hideOnMobile: true, render: (s) => formatDate(s.createdAt, { dateStyle: "medium" }) },
        {
            key: "actions", header: "", align: "right",
            render: (s) => (
                <span className="tw-inline-flex tw-gap-2">
                    <Button size="sm" onClick={() => siteAction(s, "update")} disabled={busyId === s.id}>{t("Domains")}</Button>
                    <Button size="sm" onClick={() => siteAction(s, "rotate")} disabled={busyId === s.id}>{t("New secret")}</Button>
                    <Button size="sm" variant="danger" loading={busyId === s.id} onClick={() => siteAction(s, "revoke")}>{t("Remove")}</Button>
                </span>
            ),
        },
    ];

    const code = revealed ? snippets(revealed.site.siteKey) : null;

    return (
        <>
            <SideNav links={reportsLinks} title={t("Settings")} />
            <main className="dashboard-content settings-subpage settings-subpage--wide">
                <StickyPageTitle title={t("Spam protection")} />
                <p className="settings-subpage__intro">
                    {t("Stops spam bots on your website's forms. Visitors see no puzzles and get no cookies: their browser does a small calculation while they fill in the form, and your server checks the result. Each site gets a public site key for the page and a secret key for the server.")}
                </p>

                <Card title={t("Add a site")} className="tw-mb-5">
                    <form onSubmit={createSite} className="tw-grid tw-gap-3 sm:tw-grid-cols-[1fr_2fr_auto] tw-items-end">
                        <label className="tw-grid tw-gap-1 tw-text-sm">
                            <span>{t("Name")}</span>
                            <input className="settings-subpage__select" value={label} maxLength={80} onChange={(e) => setLabel(e.target.value)} placeholder={t("e.g. Contact form")} />
                        </label>
                        <label className="tw-grid tw-gap-1 tw-text-sm">
                            <span>{t("Domains")}</span>
                            <input className="settings-subpage__select" value={domains} onChange={(e) => setDomains(e.target.value)} placeholder={t("example.com, staging.example.com")} required />
                        </label>
                        <Button type="submit" variant="primary" icon="plus" loading={creating} disabled={!domains.trim()}>{t("Create keys")}</Button>
                    </form>
                    <p className="tw-text-xs tw-mt-2 tw-mb-0">{t("A domain also covers its subdomains. Add localhost to test on your own computer.")}</p>
                    {createError && <p role="alert" className="settings-subpage__status settings-subpage__status--error tw-mt-3 tw-mb-0">{createError}</p>}
                </Card>

                {revealed && (
                    <Card title={t("Keys for {site}", { site: revealed.site.label || revealed.site.domains[0] })} className="tw-mb-5">
                        <div role="status" className="tw-grid tw-gap-4">
                            <p className="tw-m-0">{t("Copy the secret key now: it won't be shown again. Keep it on the server only, for example in an environment variable INTA_SHIELD_SECRET.")}</p>
                            <div className="tw-grid tw-gap-3 md:tw-grid-cols-2">
                                <CopyField label={t("Site key (public)")} value={revealed.site.siteKey} />
                                <CopyField label={t("Secret key")} value={revealed.secretKey} />
                            </div>
                            <div className="tw-grid tw-gap-3 md:tw-grid-cols-2">
                                <div className="tw-grid tw-gap-1 tw-text-sm">
                                    <span>{t("1. In the page with the form")}</span>
                                    <pre className="tw-m-0 tw-whitespace-pre-wrap tw-break-all tw-text-xs">{code.html}</pre>
                                </div>
                                <div className="tw-grid tw-gap-1 tw-text-sm">
                                    <span>{tx("2. In the PHP that handles the form, with {file}", { file: <code>IntaShield.php</code> })}</span>
                                    <pre className="tw-m-0 tw-whitespace-pre-wrap tw-break-all tw-text-xs">{code.php}</pre>
                                    <span><Button size="sm" icon="download" href={API.shieldPhp}>{t("Download IntaShield.php")}</Button></span>
                                </div>
                            </div>
                            <div>
                                <Button size="sm" onClick={() => setRevealed(null)}>{t("Done")}</Button>
                            </div>
                        </div>
                    </Card>
                )}

                <Card title={t("Verify with the API")} description={t("For servers that don't use IntaShield.php, in any language. Verify each token once, from your server, before you accept the submission.")} className="tw-mb-5">
                    <div className="tw-grid tw-gap-4 md:tw-grid-cols-2">
                        <div className="tw-grid tw-gap-3 tw-content-start">
                            <pre className="tw-m-0 tw-whitespace-pre-wrap tw-break-all tw-text-xs">{VERIFY_EXAMPLE}</pre>
                            <pre className="tw-m-0 tw-whitespace-pre-wrap tw-break-all tw-text-xs">{VERIFY_CURL}</pre>
                        </div>
                        <div className="tw-grid tw-gap-2 tw-content-start tw-text-sm">
                            <p className="tw-m-0">{tx("Accept the submission only when {success} is true. The body can also be form-encoded, and the secret can be sent as a {secret} field instead of the header. The response has the same shape as Cloudflare Turnstile and reCAPTCHA.", { success: <code>success</code>, secret: <code>secret</code> })}</p>
                            <p className="tw-m-0">{tx("Send the form's fields as {fields} to have the text checked too: sales pitches, listing and SEO offers, the sender advertising their own site, fake phone numbers, lots of links. They're checked in memory and not stored. Leave passwords and card numbers out.", { fields: <code>fields</code> })}</p>
                            <ul className="tw-m-0 tw-pl-4 tw-grid tw-gap-1">
                                {ERROR_CODES.map(([code, text]) => <li key={code}><code>{code}</code>: {t(text)}</li>)}
                            </ul>
                        </div>
                    </div>
                </Card>

                <Card title={t("Sites")} padding="none" className="tw-mb-5">
                    <Table
                        caption={t("Sites with spam protection")}
                        columns={columns}
                        rows={sites}
                        getRowKey={(s) => s.id}
                        loading={listLoading && !sites.length}
                        error={listError ? { title: t("Couldn't load the sites"), message: listError, onRetry: loadSites } : null}
                        empty={{ title: t("No sites yet"), message: t("Add one above to get its keys.") }}
                    />
                </Card>
            </main>
        </>
    );
}
