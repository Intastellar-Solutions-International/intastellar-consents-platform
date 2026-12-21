const { useState, useEffect } = React;
import StickyPageTitle from "../../Components/Header/Sticky/index.js";
import { Badge, Button, Card, EmptyState, Table } from "../../Components/ui/index.js";
import { errorMessage } from "../../Functions/apiResult.js";
import { formatDate } from "../../Functions/format.js";
import { SHIELD_NAME } from "../../Functions/productNames.js";
import { t } from "../../i18n/index.js";
import { callShield, canManageKeys, ScopeSelect, siteName, SitePicker, useShieldScope, useShieldSites, SitesLoadError, useSitePick, SHIELD_SYMBOL } from "./_shared.js";

const TYPES = {
    ip: { label: "IP address", placeholder: "203.0.113.7 or 203.0.113.0/24", hint: "Your office or a test machine. An IPv4 range is written like 203.0.113.0/24." },
    "email-domain": { label: "Email domain", placeholder: "partner.com", hint: "Any email address in the form's fields at this domain or its subdomains." },
    phrase: { label: "Phrase", placeholder: "guest post offer", hint: "Anywhere in the form's fields, upper or lower case. Block only." },
    network: { label: "Network (ASN)", placeholder: "AS16509", hint: "Every visitor on this provider's network, e.g. a hosting company bots run from. Intastellar Analytics lists them under Bots → Suspicious traffic. Block only." },
};
const BLOCK_ONLY = new Set(["phrase", "network"]);

/**
 * The owner's own allow and block lists for one site. Block wins over
 * allow, and allow over Shield's checks. IPs are matched when the widget
 * gets its token; email domains and phrases when your server checks it
 * (send the form's fields for those).
 */
export default function ShieldRules() {
    document.title = `${t("Allow & block")} | ${SHIELD_NAME}`;
    const { sites, loading: sitesLoading, reload: reloadSites, error: sitesError } = useShieldSites();
    const [scope] = useShieldScope();
    const [siteId, setSiteId, site] = useSitePick(sites);
    const [rules, setRules] = useState(null);
    const [error, setError] = useState(null);
    const [attempt, setAttempt] = useState(0);
    const [list, setList] = useState("block");
    const [type, setType] = useState("phrase");
    const [value, setValue] = useState("");
    const [note, setNote] = useState("");
    const [busy, setBusy] = useState(false);
    const [formError, setFormError] = useState(null);
    const canEdit = canManageKeys(scope);

    useEffect(() => {
        if (!siteId) return undefined;
        let cancelled = false;
        setRules(null);
        setError(null);
        callShield({ query: { view: "rules", site: siteId } })
            .then((d) => { if (!cancelled) setRules(Array.isArray(d.rules) ? d.rules : []); })
            .catch((err) => { if (!cancelled) setError(errorMessage(err)); });
        return () => { cancelled = true; };
    }, [siteId, attempt, scope]);

    // Phrases can only be blocked.
    useEffect(() => { if (list === "allow" && BLOCK_ONLY.has(type)) setType("ip"); }, [list, type]);

    async function add(e) {
        e.preventDefault();
        setBusy(true);
        setFormError(null);
        try {
            const { rule } = await callShield({ body: { action: "rule-add", id: siteId, list, type, value, note } });
            setRules((r) => [rule, ...(r || []).filter((x) => x.id !== rule.id)]);
            setValue("");
            setNote("");
        } catch (err) {
            setFormError(errorMessage(err));
        } finally {
            setBusy(false);
        }
    }

    async function remove(rule) {
        setBusy(true);
        setFormError(null);
        try {
            await callShield({ body: { action: "rule-remove", id: siteId, ruleId: rule.id } });
            setRules((r) => r.filter((x) => x.id !== rule.id));
        } catch (err) {
            setFormError(errorMessage(err));
        } finally {
            setBusy(false);
        }
    }

    const toolbar = <span className="shield-toolbar"><ScopeSelect /><SitePicker sites={sites} value={siteId} onChange={setSiteId} /></span>;
    if (sitesError || (!sitesLoading && !sites.length)) {
        return (
            <div style={{ flex: 1, minWidth: 0 }}>
                <StickyPageTitle title={t("Allow & block")} titleLogo={SHIELD_SYMBOL} toolbar={toolbar} />
                <div className="dashboard-content tw-pb-8">{sitesError
                    ? <SitesLoadError error={sitesError} onRetry={reloadSites} />
                    : <EmptyState icon="shield-ban" title={t("No sites yet")} message={t("Add one under Sites & keys.")} />}</div>
            </div>
        );
    }

    return (
        <div style={{ flex: 1, minWidth: 0 }}>
            <StickyPageTitle title={t("Allow & block")} titleLogo={SHIELD_SYMBOL} toolbar={toolbar} />
            <div className="dashboard-content tw-pb-8">
                <p className="settings-subpage__intro">
                    {t("Your own rules for {site}, on top of Shield's checks. Allowed submissions pass whatever the checks say; blocked ones fail. If both match, block wins. Email domains and phrases need the form's fields sent with the check.", { site: siteName(site) })}
                </p>
                {canEdit ? (
                    <Card title={t("Add a rule")} className="tw-mb-4">
                        <form onSubmit={add} className="tw-grid tw-gap-3 md:tw-grid-cols-[auto_auto_2fr_1fr_auto] tw-items-end">
                            <label className="tw-grid tw-gap-1 tw-text-sm">
                                <span>{t("List")}</span>
                                <select className="settings-subpage__select shield-compact" value={list} onChange={(e) => setList(e.target.value)}>
                                    <option value="block">{t("Block")}</option>
                                    <option value="allow">{t("Allow")}</option>
                                </select>
                            </label>
                            <label className="tw-grid tw-gap-1 tw-text-sm">
                                <span>{t("Type")}</span>
                                <select className="settings-subpage__select shield-compact" value={type} onChange={(e) => setType(e.target.value)}>
                                    {Object.entries(TYPES).filter(([k]) => !(list === "allow" && BLOCK_ONLY.has(k)))
                                        .map(([k, v]) => <option key={k} value={k}>{t(v.label)}</option>)}
                                </select>
                            </label>
                            <label className="tw-grid tw-gap-1 tw-text-sm">
                                <span>{t(TYPES[type].label)}</span>
                                <input className="settings-subpage__select" value={value} onChange={(e) => setValue(e.target.value)}
                                    placeholder={TYPES[type].placeholder} required maxLength={200} />
                            </label>
                            <label className="tw-grid tw-gap-1 tw-text-sm">
                                <span>{t("Note (optional)")}</span>
                                <input className="settings-subpage__select" value={note} onChange={(e) => setNote(e.target.value)} maxLength={120} placeholder={t("e.g. Office Copenhagen")} />
                            </label>
                            <Button type="submit" variant="primary" icon="plus" loading={busy} disabled={!value.trim()}>{t("Add")}</Button>
                        </form>
                        <p className="tw-text-xs tw-mt-2 tw-mb-0">{t(TYPES[type].hint)}</p>
                        {formError && <p role="alert" className="settings-subpage__status settings-subpage__status--error tw-mt-3 tw-mb-0">{formError}</p>}
                    </Card>
                ) : <p className="tw-text-sm">{t("Organisation settings are changed by admins.")}</p>}

                <Card title={t("Rules")} padding="none">
                    <Table
                        caption={t("Allow and block rules")}
                        loading={!rules && !error}
                        error={error ? { title: t("Couldn't load the rules"), message: error, onRetry: () => setAttempt((n) => n + 1) } : null}
                        rows={rules || []}
                        getRowKey={(r) => r.id}
                        columns={[
                            { key: "list", header: t("List"), render: (r) => r.list === "allow"
                                ? <Badge tone="success" icon="check-circle">{t("Allow")}</Badge>
                                : <Badge tone="danger" icon="x-circle">{t("Block")}</Badge> },
                            { key: "type", header: t("Type"), render: (r) => t(TYPES[r.type]?.label || r.type) },
                            { key: "value", header: t("Value"), render: (r) => <code className="tw-break-all">{r.type === "network" ? `AS${r.value}` : r.value}</code> },
                            { key: "note", header: t("Note"), hideOnMobile: true, render: (r) => r.note || "—" },
                            { key: "created", header: t("Added"), hideOnMobile: true, render: (r) => <span className="tw-whitespace-nowrap">{formatDate(r.createdAt, { dateStyle: "medium" })}</span> },
                            { key: "remove", header: "", align: "right", render: (r) => canEdit
                                ? <Button size="sm" variant="ghost" icon="x" disabled={busy} onClick={() => remove(r)} aria-label={t("Remove rule {value}", { value: r.value })}>{t("Remove")}</Button>
                                : null },
                        ]}
                        empty={{ title: t("No rules yet"), message: t("Shield's own checks decide every submission.") }}
                    />
                </Card>
            </div>
        </div>
    );
}
