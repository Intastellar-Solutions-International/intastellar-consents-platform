const { useState, useEffect } = React;
const Link = window.ReactRouterDOM.Link;
const useLocation = window.ReactRouterDOM.useLocation;
import API from "../../API/api.js";
import StickyPageTitle from "../../Components/Header/Sticky/index.js";
import { Button, Card, Tabs, TabPanel } from "../../Components/ui/index.js";
import { SHIELD_NAME } from "../../Functions/productNames.js";
import { t, tx } from "../../i18n/index.js";
import { CopyButton, ScopeSelect, siteName, useShieldSites, SHIELD_SYMBOL } from "./_shared.js";
import { SHIELD_PATHS } from "../../Functions/domainPathSegments.js";

// The public script, on its own CDN host (middleware.js rewrites /shield there to
// api/shield-widget). The widget calls the API on the same origin it loads from.
const WIDGET_HOST = "shield.cdn.intastellar.eu";
const WIDGET_URL = `https://${WIDGET_HOST}/shield`;
const VERIFY_URL = "https://analytics.consentsmanagement.com/api/shield-siteverify";

const formSnippet = (siteKey) => `<script src="${WIDGET_URL}" async defer></script>

<form method="post" action="/contact.php">
  …
  <div class="inta-shield" data-sitekey="${siteKey}"></div>
  <button type="submit">Send</button>
</form>`;

// Emails & phones: every address on the site, automatically.
const CONTACTS_PHP = `require __DIR__ . '/IntaShield.php';

// At the top of every page (or in a shared header include):
ob_start(function ($html) {
    return IntaShield::protectPage($html, getenv('INTA_SHIELD_SECRET'), array(
        'badge' => 'footer', // "Protected by Intastellar Shield" in the footer
    ));
});

// Or one address at a time:
echo IntaShield::contact(getenv('INTA_SHIELD_SECRET'), 'info@example.com');`;

const CONTACTS_UMBRACO = `"IntaShield": {
  "ProtectContacts": true,   // the default
  "ContactBadge": true       // "Protected by Intastellar Shield" in the footer
}`;

const pageCheckSnippet = (siteKey) => `<script src="${WIDGET_URL}" data-sitekey="${siteKey}" async defer></script>`;

/**
 * Protect every email address and phone number on a site, and let pages
 * report the ones still in the open. Linked from Emails & phones (#contacts).
 */
function ContactsSetup({ siteKey }) {
    const [platform, setPlatform] = useState("wordpress");
    return (
        <Card title={t("Emails & phones")} className="tw-mb-5"
            description={t("Hide every email address and phone number on the site from address scrapers. Visitors see them after the same quiet check that protects your forms.")}
            actions={<Link to={SHIELD_PATHS.contacts} className="tw-text-sm">{t("Open Emails & phones")}</Link>}>
            <div className="tw-grid tw-gap-4 lg:tw-grid-cols-2">
                <div className="tw-grid tw-gap-2 tw-content-start tw-text-sm">
                    <span className="tw-font-semibold tw-text-text-primary">{t("1. Protect every address automatically")}</span>
                    <Tabs idPrefix="shield-contacts" label={t("Platform")} value={platform} onChange={setPlatform}
                        tabs={[{ id: "wordpress", label: "WordPress" }, { id: "umbraco", label: "Umbraco" }, { id: "php", label: "PHP" }]} />
                    <TabPanel idPrefix="shield-contacts" id="wordpress" active={platform === "wordpress"}>
                        <p className="tw-m-0">{t("Intastellar Shield plugin → Settings → Protect email addresses and phone numbers. It's on by default; the footer badge is an option next to it, or use the [intastellar_shield_badge] shortcode.")}</p>
                    </TabPanel>
                    <TabPanel idPrefix="shield-contacts" id="umbraco" active={platform === "umbraco"}>
                        <div className="tw-grid tw-gap-2">
                            <Code>{CONTACTS_UMBRACO}</Code>
                            <p className="tw-m-0 tw-text-xs">{t("In appsettings.json, with the Intastellar.Shield.Umbraco package.")}</p>
                        </div>
                    </TabPanel>
                    <TabPanel idPrefix="shield-contacts" id="php" active={platform === "php"}>
                        <div className="tw-grid tw-gap-2">
                            <Code>{CONTACTS_PHP}</Code>
                            <span><Button size="sm" icon="download" href={API.shieldPhp}>{t("Download IntaShield.php")}</Button></span>
                            <p className="tw-m-0 tw-text-xs">{t("Protects every mailto: and tel: link and every email address in the page's text, and adds the script. Each address is encrypted once and cached on your server.")}</p>
                        </div>
                    </TabPanel>
                    <p className="tw-m-0 tw-text-xs tw-text-text-muted">{t("Phone numbers are protected, and looked for, only in tel: links. A number written as plain text stays visible and isn't reported.")}</p>
                </div>
                <div className="tw-grid tw-gap-2 tw-content-start tw-text-sm">
                    <span className="tw-font-semibold tw-text-text-primary">{t("2. Let every page check itself")}</span>
                    <p className="tw-m-0">{t("Pages with the Shield script report addresses still in the open, on about 1 in 5 views. Pages without a form or protected address need the site key on the script tag:")}</p>
                    <Code>{pageCheckSnippet(siteKey)}</Code>
                    <div><CopyButton value={pageCheckSnippet(siteKey)} label={t("Copy code")} /></div>
                    <p className="tw-m-0 tw-text-xs tw-text-text-muted">{t("For a single address without a plugin, make its code under Emails & phones.")}</p>
                </div>
            </div>
        </Card>
    );
}

const PHP_SNIPPET = `require __DIR__ . '/IntaShield.php';

$check = IntaShield::verify(getenv('INTA_SHIELD_SECRET'));
if (!$check['success']) {
    http_response_code(400);
    exit('Your message could not be sent. Please try again.');
}`;

// For backends that don't use IntaShield.php: the same call it makes.
const API_SNIPPET = `POST ${VERIFY_URL}
Authorization: Bearer shs_…
Content-Type: application/json

{ "response": "<the form's inta-shield-response field>",
  "fields": { "name": "…", "email": "…", "message": "…" } }

→ { "success": true, "challenge_ts": "2026-12-08T09:30:00.000Z",
    "hostname": "www.example.com", "action": "contact",
    "score": 1, "threshold": 0.5, "verdict": "pass", "reasons": [],
    "error-codes": [] }`;

// Umbraco 17+: NuGet packages from ~/intastellar-shield-umbraco. The tag helper renders step 1.
const UMBRACO_DOCS = "https://github.com/Intastellar-Solutions-International/intastellar-shield-umbraco#readme";
const umbracoSnippet = (siteKey) => `dotnet add package Intastellar.Shield.Umbraco.Forms --prerelease
# without Umbraco Forms: Intastellar.Shield.Umbraco

// appsettings.json (the secret as the environment variable IntaShield__SecretKey)
"IntaShield": { "SiteKey": "${siteKey}" }

@* In the form (_ViewImports: @addTagHelper *, Intastellar.Shield.Umbraco) *@
<inta-shield action="contact" />

[HttpPost, ValidateIntaShield(Action = "contact")]
public IActionResult Submit(ContactModel model)
{
    if (!ModelState.IsValid) return CurrentUmbracoPage();
    …
}`;

// Same contract as the PHP library (integrations/shield-php/IntaShield.php):
// fail open when Shield can't be reached, so an outage never costs a message.
// @intastellar/shield-react (~/intastellar-shield-react): the component in the
// form, verify() in a route handler.
const REACT_DOCS = "https://www.npmjs.com/package/@intastellar/shield-react";
const reactSnippet = (siteKey) => `npm install @intastellar/shield-react

// In the form (a client component):
import { IntaShield } from "@intastellar/shield-react";
<form onSubmit={send}>
  …
  <IntaShield siteKey="${siteKey}" />
</form>

// app/api/contact/route.ts
import { verify } from "@intastellar/shield-react/server";
export async function POST(req: Request) {
  const formData = await req.formData();
  const check = await verify({ secret: process.env.INTA_SHIELD_SECRET!, formData });
  if (!check.success) return Response.json({ error: "Not sent" }, { status: 400 });
  // … accept the submission
}`;

const NODE_SNIPPET = `// Node 18+ (e.g. Express with express.urlencoded())
async function shieldPasses(body) {
  try {
    const r = await fetch("${VERIFY_URL}", {
      method: "POST",
      headers: {
        Authorization: \`Bearer \${process.env.INTA_SHIELD_SECRET}\`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        response: body["inta-shield-response"],
        fields: { name: body.name, email: body.email, message: body.message },
      }),
      signal: AbortSignal.timeout(5000),
    });
    return (await r.json()).success === true;
  } catch {
    return true; // Shield unreachable: accept rather than lose a real message
  }
}

app.post("/contact", async (req, res) => {
  if (!(await shieldPasses(req.body))) return res.status(400).send("Spam check failed");
  // … handle the message
});`;

const PYTHON_SNIPPET = `# Python 3 with requests (e.g. in a Flask or Django view)
import os, requests

def shield_passes(form):
    try:
        r = requests.post(
            "${VERIFY_URL}",
            headers={"Authorization": f"Bearer {os.environ['INTA_SHIELD_SECRET']}"},
            json={
                "response": form.get("inta-shield-response"),
                "fields": {k: form.get(k) for k in ("name", "email", "message")},
            },
            timeout=5,
        )
        return r.json().get("success") is True
    except (requests.RequestException, ValueError):
        return True  # Shield unreachable: accept rather than lose a real message`;

const CURL_SNIPPET = `curl -X POST ${VERIFY_URL} \\
  -H "Authorization: Bearer $INTA_SHIELD_SECRET" \\
  -d "response=$TOKEN"`;

const JS_SNIPPET = `<div class="inta-shield" data-sitekey="shk_…" data-mode="manual"></div>

const token = await IntaShield.execute(form);   // also fills the hidden field
await fetch('/contact.php', { method: 'POST', body: new FormData(form) });`;

const ACTION_SNIPPET = `<div class="inta-shield" data-sitekey="shk_…" data-action="contact"></div>`;

const FAIL_OPEN_NOTE = () => t("Send only the fields worth checking, never passwords or card numbers. If Intastellar Shield can't be reached, the example accepts the submission (fails open), as the PHP library and the WordPress plugin do, so an outage never costs you a real message.");

// Public test keys (TEST_SITE_KEYS / TEST_SECRETS in api/_shield.js).
const TEST_KEYS = [
    ["shk_test_always_pass", "Site key: every token passes"],
    ["shk_test_always_block", "Site key: every token fails"],
    ["shs_test_always_pass", "Secret: every check passes"],
    ["shs_test_always_fail", "Secret: every check fails"],
    ["shs_test_token_spent", "Secret: answers \"timeout-or-duplicate\""],
];

const ERROR_CODES = [
    ["missing-input-secret", "No secret key sent."],
    ["invalid-input-secret", "The secret key is wrong or the site was removed."],
    ["missing-input-response", "The form arrived without a token: usually a bot posting directly."],
    ["invalid-input-response", "The token is malformed or belongs to another site."],
    ["timeout-or-duplicate", "The token is older than 5 minutes or was already verified."],
    ["low-score", "Looks like spam; see reasons."],
];

const Code = ({ children }) => <pre className="tw-m-0 tw-whitespace-pre-wrap tw-break-all tw-text-xs">{children}</pre>;

/** The two install steps for one site key: widget in the page, check on the server. */
export function InstallSteps({ siteKey }) {
    const [server, setServer] = useState("php");
    return (
        <div className="tw-grid tw-gap-4 md:tw-grid-cols-2">
            <div className="tw-grid tw-gap-2 tw-content-start tw-text-sm">
                <span className="tw-font-semibold tw-text-text-primary">{t("1. In the page with the form")}</span>
                <Code>{formSnippet(siteKey)}</Code>
                <p className="tw-m-0 tw-text-xs">{t("Visitors see no puzzle, only a small \"Protected by Intastellar Shield\" badge where you place the div. If the site sends a Content-Security-Policy, allow {host} in script-src and connect-src.", { host: WIDGET_HOST })}</p>
            </div>
            <div className="tw-grid tw-gap-2 tw-content-start tw-text-sm">
                <span className="tw-font-semibold tw-text-text-primary">{t("2. On your server, before you accept the submission")}</span>
                <Tabs idPrefix="shield-server" label={t("Server check")} value={server} onChange={setServer}
                    tabs={[{ id: "php", label: t("PHP library") }, { id: "umbraco", label: "Umbraco" }, { id: "react", label: "React / Next.js" }, { id: "node", label: "Node.js" }, { id: "python", label: "Python" }, { id: "api", label: t("API (any language)") }]} />
                <TabPanel idPrefix="shield-server" id="php" active={server === "php"}>
                    <div className="tw-grid tw-gap-2">
                        <Code>{PHP_SNIPPET}</Code>
                        <span><Button size="sm" icon="download" href={API.shieldPhp}>{t("Download IntaShield.php")}</Button></span>
                        <p className="tw-m-0 tw-text-xs">{t("One file, PHP 7.0 or newer, no dependencies. If our service can't be reached it lets the submission through, so an outage never costs a lead; pass false as the third argument to reject instead.")}</p>
                        <p className="tw-m-0 tw-text-xs">{t("It also sends the form's fields so the text is checked for spam (passwords and card numbers are left out). Pass array() as the fourth argument to skip that.")}</p>
                    </div>
                </TabPanel>
                <TabPanel idPrefix="shield-server" id="umbraco" active={server === "umbraco"}>
                    <div className="tw-grid tw-gap-2">
                        <Code>{umbracoSnippet(siteKey)}</Code>
                        <span><Button size="sm" icon="link" href={UMBRACO_DOCS} target="_blank" rel="noopener noreferrer">{t("Package docs")}</Button></span>
                        <p className="tw-m-0 tw-text-xs">{t("Umbraco 17 or newer. The tag helper replaces step 1: it adds the script and the div to the form.")}</p>
                        <p className="tw-m-0 tw-text-xs">{t("With Umbraco Forms there's nothing to code: add the Intastellar Shield field to the form. Member login and registration are switched on in appsettings.json.")}</p>
                    </div>
                </TabPanel>
                <TabPanel idPrefix="shield-server" id="react" active={server === "react"}>
                    <div className="tw-grid tw-gap-2">
                        <Code>{reactSnippet(siteKey)}</Code>
                        <span><Button size="sm" icon="link" href={REACT_DOCS} target="_blank" rel="noopener noreferrer">{t("Package docs")}</Button></span>
                        <p className="tw-m-0 tw-text-xs">{t("React 18 or newer. The component replaces step 1: it loads the script and adds the token when the form is sent, before your onSubmit runs. For code that sends without a form, use useIntaShield() and execute().")}</p>
                        <p className="tw-m-0 tw-text-xs">{t("In Next.js server components, <ProtectedEmail> and <ProtectedPhone> hide email addresses and phone numbers from scrapers.")}</p>
                    </div>
                </TabPanel>
                <TabPanel idPrefix="shield-server" id="node" active={server === "node"}>
                    <div className="tw-grid tw-gap-2">
                        <Code>{NODE_SNIPPET}</Code>
                        <p className="tw-m-0 tw-text-xs">{FAIL_OPEN_NOTE()}</p>
                    </div>
                </TabPanel>
                <TabPanel idPrefix="shield-server" id="python" active={server === "python"}>
                    <div className="tw-grid tw-gap-2">
                        <Code>{PYTHON_SNIPPET}</Code>
                        <p className="tw-m-0 tw-text-xs">{FAIL_OPEN_NOTE()}</p>
                    </div>
                </TabPanel>
                <TabPanel idPrefix="shield-server" id="api" active={server === "api"}>
                    <div className="tw-grid tw-gap-2">
                        <Code>{API_SNIPPET}</Code>
                        <Code>{CURL_SNIPPET}</Code>
                        <p className="tw-m-0 tw-text-xs">{tx("Accept the submission only when {success} is true. The body can also be form-encoded, and the secret can be sent as a {secret} field instead of the header. The response has the same shape as Cloudflare Turnstile and reCAPTCHA.", { success: <code>success</code>, secret: <code>secret</code> })}</p>
                        <p className="tw-m-0 tw-text-xs">{tx("Send the form's fields as {fields} to have the text checked too: sales pitches, listing and SEO offers, the sender advertising their own site, fake phone numbers, lots of links. They're checked in memory and not stored. Leave passwords and card numbers out.", { fields: <code>fields</code> })}</p>
                    </div>
                </TabPanel>
            </div>
        </div>
    );
}

export default function ShieldInstall() {
    document.title = `${t("Install")} | ${SHIELD_NAME}`;
    const { sites } = useShieldSites();
    const [siteId, setSiteId] = useState("");
    const site = sites.find((s) => s.id === siteId) || sites[0];
    // Links like /shield/install#contacts: scroll there once the page has drawn.
    const { hash } = useLocation();
    useEffect(() => {
        if (!hash) return;
        const id = setTimeout(() => document.getElementById(hash.slice(1))?.scrollIntoView({ block: "start" }), 50);
        return () => clearTimeout(id);
    }, [hash, sites.length]);

    const picker = (
        <span className="tw-inline-flex tw-gap-2">
            <ScopeSelect />
            {sites.length > 1 && (
                <select className="settings-subpage__select" aria-label={t("Site")} value={site?.id || ""} onChange={(e) => setSiteId(e.target.value)}>
                    {sites.map((s) => <option key={s.id} value={s.id}>{siteName(s)}</option>)}
                </select>
            )}
        </span>
    );

    return (
        <div style={{ flex: 1, minWidth: 0 }}>
            <StickyPageTitle title={t("Install")} titleLogo={SHIELD_SYMBOL} toolbar={picker} />
            <div className="dashboard-content tw-pb-8">
                <p className="settings-subpage__intro">
                    {t("The widget solves a small calculation in the visitor's browser while they fill in the form and adds a single-use token to it. Your server sends that token to us and accepts the submission only if it passes. Forms posted without the widget, by bots that skip the page, have no token and fail.")}
                </p>

                <Card title={site ? t("Keys for {site}", { site: siteName(site) }) : t("Add a site first")} className="tw-mb-5">
                    <InstallSteps siteKey={site?.siteKey || "shk_YOUR_SITE_KEY"} />
                </Card>

                <div id="contacts" style={{ scrollMarginTop: 96 }}>
                    <ContactsSetup siteKey={site?.siteKey || "shk_YOUR_SITE_KEY"} />
                </div>

                <div className="tw-grid tw-gap-4 lg:tw-grid-cols-2">
                    <Card title={t("Forms sent with JavaScript")} description={t("For forms submitted with fetch or XHR: the widget doesn't hook the submit, you ask for a token yourself. Each token works once.")}>
                        <Code>{JS_SNIPPET}</Code>
                    </Card>
                    <Card title={t("Name your forms")} description={t("Forms are named automatically from their name, id or heading, or the page they post to. Set your own action name to keep it stable, filter by it in Activity and give the form its own pass mark under Scores.")}>
                        <div className="tw-grid tw-gap-2">
                            <Code>{ACTION_SNIPPET}</Code>
                            <p className="tw-m-0 tw-text-xs">{tx("Letters, digits, - and _, up to 32 characters. The check returns it as {action} and the mark it used as {threshold}; compare the action with the form you expected if you reuse one site key.", { action: <code>action</code>, threshold: <code>threshold</code> })}</p>
                        </div>
                    </Card>
                    <Card title={t("Test keys")} description={t("For staging and automated tests: they work on any domain, need no account and never show up in your statistics. A real secret rejects test tokens.")}>
                        <ul className="tw-m-0 tw-p-0 tw-list-none tw-grid tw-gap-2 tw-text-sm">
                            {TEST_KEYS.map(([key, text]) => (
                                <li key={key} className="tw-flex tw-flex-wrap tw-items-center tw-gap-2">
                                    <code>{key}</code>
                                    <CopyButton iconOnly label={t("Copy {key}", { key })} value={key} />
                                    <span className="tw-text-xs tw-text-text-muted">{t(text)}</span>
                                </li>
                            ))}
                        </ul>
                    </Card>
                    <Card title={t("Error codes")} description={t("In the error-codes field of the verify response.")}>
                        <ul className="tw-m-0 tw-pl-4 tw-grid tw-gap-1 tw-text-sm">
                            {ERROR_CODES.map(([code, text]) => <li key={code}><code>{code}</code>: {t(text)}</li>)}
                        </ul>
                    </Card>
                </div>
            </div>
        </div>
    );
}
