const { useState, useEffect } = window.React;
import API from "../../../API/api.js";
import SideNav from "../../../Components/Header/SideNav.js";
import { reportsLinks } from "../../../Components/Header/SideNavLinks/index.js";
import StickyPageTitle from "../../../Components/Header/Sticky/index.js";
import { Button, Card, Table } from "../../../Components/ui/index.js";
import { readJsonResult, errorMessage } from "../../../Functions/apiResult.js";
import { readCachedDomains } from "../../../Functions/cachedDomains.js";
import { formatDate } from "../../../Functions/format.js";
import { getOrg } from "../../../Functions/storage.js";
import "../Style.css";

const CONSENT_LOG_URL = "https://apis.intastellarsolutions.com/cmp/consent-log";

/** One call to analytics/settings/api-keys; `action` is list | create | revoke. */
async function callApiKeys(action, fields = {}) {
    const response = await fetch(API.settings.apiKeys.url, {
        method: API.settings.apiKeys.method,
        headers: API.settings.apiKeys.headers,
        body: JSON.stringify({ organisationId: getOrg()?.id, action, ...fields }),
    });
    const data = await readJsonResult(response, "The API key request failed.");
    // A 200 whose body isn't JSON (e.g. a PHP warning printed first) parses to null.
    if (!data || typeof data !== "object") throw new Error("The server sent a response that couldn't be read. Check the server's PHP error log.");
    return data;
}

const when = (value) => (value ? formatDate(new Date(String(value).replace(" ", "T") + "Z"), { dateStyle: "medium", timeStyle: "short" }) : "Never");

export default function ApiKeys() {
    document.title = "API keys | Settings | Intastellar Consents | CMP";
    const domains = readCachedDomains();
    const [keys, setKeys] = useState([]);
    const [listLoading, setListLoading] = useState(true);
    const [listError, setListError] = useState(null);
    const [domain, setDomain] = useState(domains[0] || "");
    const [label, setLabel] = useState("WordPress");
    const [creating, setCreating] = useState(false);
    const [createError, setCreateError] = useState(null);
    const [created, setCreated] = useState(null); // { key, domain } — shown once, never stored
    const [copied, setCopied] = useState(false);
    const [revokingId, setRevokingId] = useState(null);

    function loadKeys() {
        setListLoading(true);
        setListError(null);
        return callApiKeys("list")
            .then((data) => setKeys(Array.isArray(data?.keys) ? data.keys : []))
            .catch((err) => setListError(errorMessage(err)))
            .finally(() => setListLoading(false));
    }

    async function createKey(event) {
        event.preventDefault();
        if (!domain) return;
        setCreating(true);
        setCreateError(null);
        setCopied(false);
        try {
            const data = await callApiKeys("create", { domain, label });
            setCreated({ key: data.key, domain: data.domain });
            await loadKeys();
        } catch (err) {
            setCreateError(errorMessage(err));
        } finally {
            setCreating(false);
        }
    }

    async function revokeKey(key) {
        if (!window.confirm(`Revoke ${key.prefix}… for ${key.domain}? Anything using it stops working right away.`)) return;
        setRevokingId(key.id);
        try {
            await callApiKeys("revoke", { id: key.id });
            await loadKeys();
        } catch (err) {
            setListError(errorMessage(err));
        } finally {
            setRevokingId(null);
        }
    }

    async function copyKey() {
        try {
            await navigator.clipboard.writeText(created.key);
            setCopied(true);
        } catch { /* the key stays selectable in the field */ }
    }

    useEffect(() => { loadKeys(); }, []);

    const columns = [
        { key: "domain", header: "Domain", render: (k) => <span className="tw-text-text-primary">{k.domain}</span> },
        { key: "label", header: "Label", render: (k) => k.label || "—" },
        { key: "prefix", header: "Key", render: (k) => <code>{k.prefix}…</code> },
        { key: "createdAt", header: "Created", hideOnMobile: true, render: (k) => when(k.createdAt) },
        { key: "lastUsedAt", header: "Last used", render: (k) => when(k.lastUsedAt) },
        {
            key: "actions", header: "", align: "right",
            render: (k) => <Button size="sm" variant="danger" loading={revokingId === k.id} onClick={() => revokeKey(k)}>Revoke</Button>,
        },
    ];

    return (
        <>
            <SideNav links={reportsLinks} title="Settings" />
            <main className="dashboard-content settings-subpage settings-subpage--wide">
                <StickyPageTitle title="API keys" />
                <p className="settings-subpage__intro">
                    An API key lets one of your sites read its own consent log from its server, for integrations
                    where nobody signs in with Intastellar Accounts. (The WordPress plugin doesn't need one: the
                    site admin signs in there instead.) Each key works for one domain only.
                    Keep it on your server: anyone with the key can read that domain's consent records.
                    Revoking a key disconnects whatever uses it straight away.
                </p>

                <Card title="Create a key" className="tw-mb-5">
                    <form onSubmit={createKey} className="tw-grid tw-gap-3 sm:tw-grid-cols-[1fr_1fr_auto] tw-items-end">
                        <label className="tw-grid tw-gap-1 tw-text-sm">
                            <span>Domain</span>
                            <select className="settings-subpage__select" value={domain} onChange={(e) => setDomain(e.target.value)} disabled={!domains.length}>
                                {!domains.length && <option value="">No domains yet</option>}
                                {domains.map((d) => <option key={d} value={d}>{d}</option>)}
                            </select>
                        </label>
                        <label className="tw-grid tw-gap-1 tw-text-sm">
                            <span>Label</span>
                            <input className="settings-subpage__select" value={label} maxLength={80} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. WordPress" />
                        </label>
                        <Button type="submit" variant="primary" icon="plus" loading={creating} disabled={!domain}>Create key</Button>
                    </form>
                    {createError && <p role="alert" className="settings-subpage__status settings-subpage__status--error tw-mt-3 tw-mb-0">{createError}</p>}
                    {created && (
                        <div className="settings-subpage__status tw-mt-4 tw-mb-0" role="status">
                            <p className="tw-m-0 tw-mb-2">
                                Your key for <strong>{created.domain}</strong>. Copy it now: it won't be shown again.
                            </p>
                            <div className="tw-flex tw-gap-2 tw-items-center">
                                <input className="settings-subpage__select tw-font-mono" readOnly value={created.key} onFocus={(e) => e.target.select()} aria-label="New API key" />
                                <Button size="sm" icon={copied ? "check" : "copy"} onClick={copyKey}>{copied ? "Copied" : "Copy"}</Button>
                            </div>
                        </div>
                    )}
                </Card>

                <Card title="Active keys" padding="none" className="tw-mb-5">
                    <Table
                        caption="Active API keys"
                        columns={columns}
                        rows={keys}
                        getRowKey={(k) => k.id}
                        loading={listLoading && !keys.length}
                        error={listError ? { title: "Couldn't load the keys", message: listError, onRetry: loadKeys } : null}
                        empty={{ title: "No API keys yet", message: "Create one above for an integration." }}
                    />
                </Card>

                <Card title="Using the API" description="For developers connecting something other than the WordPress plugin.">
                    <pre className="tw-m-0 tw-whitespace-pre-wrap tw-break-all tw-text-xs">{`GET ${CONSENT_LOG_URL}?from=2026-11-01&to=2026-11-30&limit=50&offset=0
X-Api-Key: inta_ck_…

→ { domain, from, to, total, offset, limit, rows: [{ timestamp, visitor,
    choices: { necessary, functional, analytics, marketing }, method,
    regulation, country, region, language, page, bannerVersion,
    legalBasis: { framework, purposes } }] }`}</pre>
                </Card>
            </main>
        </>
    );
}
