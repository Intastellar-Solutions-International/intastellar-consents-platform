const { useState, useEffect } = React;
import StickyPageTitle from "../../Components/Header/Sticky/index.js";
import { Badge, Button, Card, EmptyState, Table } from "../../Components/ui/index.js";
import { errorMessage } from "../../Functions/apiResult.js";
import { formatDate, formatNumber } from "../../Functions/format.js";
import { SHIELD_NAME } from "../../Functions/productNames.js";
import { t } from "../../i18n/index.js";
import { AddSiteCard, NewKeysCard } from "./CreateSite.js";
import { callShield, canManageKeys, CopyButton, reasonLabel, ScopeSelect, siteName, useShieldScope, useShieldSites, SHIELD_SYMBOL } from "./_shared.js";

/**
 * Add sites, get their keys, change domains, rotate the secret, remove.
 * Organisation keys are for admins; everyone manages their personal ones.
 */
export default function ShieldSites() {
    document.title = `${t("Sites & keys")} | ${SHIELD_NAME}`;
    const { sites, loading, error, reload } = useShieldSites();
    const [scope, setScope] = useShieldScope();
    const [actionError, setActionError] = useState(null);
    const [revealed, setRevealed] = useState(null); // { site, secretKey } — only in memory while shown
    // Keys shown for one scope don't belong on screen in the other.
    useEffect(() => { setRevealed(null); }, [scope]);
    const [busyId, setBusyId] = useState(null);

    async function siteAction(site, action) {
        let body = { action, id: site.id };
        if (action === "update") {
            const next = window.prompt(t("Domains for {site}, separated by commas. Each also covers its subdomains.", { site: siteName(site) }), site.domains.join(", "));
            if (next == null) return;
            body = { ...body, label: site.label, domains: next };
        }
        if (action === "rotate" && !window.confirm(t("Create a new secret key for {site}? The old one stops working right away, so update the website at the same time.", { site: siteName(site) }))) return;
        if (action === "revoke" && !window.confirm(t("Remove {site}? Its forms stop accepting submissions until the keys are taken off the website.", { site: siteName(site) }))) return;
        setBusyId(site.id);
        setActionError(null);
        try {
            const data = await callShield({ body });
            if (data.secretKey) {
                setRevealed({ site: data.site, secretKey: data.secretKey });
                window.scrollTo({ top: 0, behavior: "smooth" });
            }
            else if (action === "revoke" && revealed?.site.id === site.id) setRevealed(null);
            await reload();
        } catch (err) {
            setActionError(errorMessage(err));
        } finally {
            setBusyId(null);
        }
    }

    // shk_df52…dd74: keys are long and the copy button carries the full value.
    const shortKey = (key) => (key && key.length > 16 ? `${key.slice(0, 8)}…${key.slice(-4)}` : key);
    const keyRow = (label, children) => (
        <span className="tw-grid tw-grid-cols-[4.5rem_auto] tw-items-center tw-gap-x-2">
            <span className="tw-text-xs tw-text-text-muted">{label}</span>
            <span className="tw-inline-flex tw-items-center tw-gap-1 tw-whitespace-nowrap">{children}</span>
        </span>
    );

    const columns = [
        {
            key: "site", header: t("Site"),
            render: (s) => (
                <span className="tw-grid">
                    <span className="tw-inline-flex tw-items-center tw-gap-2 tw-text-text-primary">
                        {siteName(s)}
                        {s.origin === "inta.dev" && <Badge title={t("Created on inta.dev")}>inta.dev</Badge>}
                    </span>
                    <span className="tw-text-xs">{s.domains.join(", ")}</span>
                </span>
            ),
        },
        {
            key: "keys", header: t("Keys"),
            render: (s) => (
                <span className="tw-grid tw-gap-1">
                    {keyRow(t("Site key"), <>
                        <code title={s.siteKey}>{shortKey(s.siteKey)}</code>
                        <CopyButton iconOnly label={t("Copy site key")} value={s.siteKey} onError={setActionError} />
                    </>)}
                    {keyRow(t("Secret key"), s.secretViewable ? <>
                        <code>{s.secretPrefix}…</code>
                        <CopyButton iconOnly label={t("Copy secret key")} onError={setActionError}
                            value={() => callShield({ body: { action: "reveal", id: s.id } }).then((d) => d.secretKey)} />
                        <Button size="sm" variant="ghost" iconOnly icon="eye" aria-label={t("Show secret key")} title={t("Show secret key")}
                            onClick={() => siteAction(s, "reveal")} disabled={busyId === s.id} />
                    </> : <>
                        <code>{s.secretPrefix}…</code>
                        <span className="tw-text-xs" title={t("Created before keys could be shown again. Create a new secret to see it here.")}>{t("Hidden")}</span>
                    </>)}
                </span>
            ),
        },
        {
            key: "last30", header: t("Last 30 days"), hideOnMobile: true,
            render: (s) => {
                const top = Object.entries(s.last30.reasons).sort((a, b) => b[1] - a[1]).slice(0, 3)
                    .map(([r, n]) => `${reasonLabel(r)}: ${n}`).join("\n");
                return (
                    <span className="tw-grid tw-whitespace-nowrap tw-tabular-nums">
                        <span>{t("{n} passed", { n: formatNumber(s.last30.passed) })}</span>
                        <span title={top || undefined}>{t("{n} blocked", { n: formatNumber(s.last30.blocked) })}</span>
                    </span>
                );
            },
        },
        { key: "createdAt", header: t("Created"), hideOnMobile: true, render: (s) => <span className="tw-whitespace-nowrap">{formatDate(s.createdAt, { dateStyle: "medium" })}</span> },
        {
            key: "actions", header: "", align: "right",
            render: (s) => (
                <span className="tw-inline-flex tw-flex-wrap tw-justify-end tw-gap-2">
                    <Button size="sm" onClick={() => siteAction(s, "update")} disabled={busyId === s.id}>{t("Domains")}</Button>
                    <Button size="sm" onClick={() => siteAction(s, "rotate")} disabled={busyId === s.id}>{t("New secret")}</Button>
                    <Button size="sm" variant="danger" loading={busyId === s.id} onClick={() => siteAction(s, "revoke")}>{t("Remove")}</Button>
                </span>
            ),
        },
    ];

    return (
        <div style={{ flex: 1, minWidth: 0 }}>
            <StickyPageTitle title={t("Sites & keys")} titleLogo={SHIELD_SYMBOL} toolbar={<ScopeSelect />} />
            <div className="dashboard-content tw-pb-8">
                <p className="settings-subpage__intro">
                    {t("Stops spam bots on your website's forms. Visitors see no puzzles and get no cookies: their browser does a small calculation while they fill in the form, and your server checks the result. Each site gets a public site key for the page and a secret key for the server.")}
                </p>

                {!canManageKeys(scope) ? (
                    <EmptyState icon="shield-ban" title={t("Organisation keys are managed by admins")}
                        message={t("Switch to Personal to create and manage your own keys.")}
                        action={{ label: t("Switch to Personal"), onClick: () => setScope("personal") }} />
                ) : <>
                    <AddSiteCard first={!loading && !sites.length} onCreated={(created) => { setRevealed(created); reload(); }} />
                    {revealed && <NewKeysCard site={revealed.site} secretKey={revealed.secretKey} onDone={() => setRevealed(null)} />}
                    {actionError && <p role="alert" className="settings-subpage__status settings-subpage__status--error tw-mb-3">{actionError}</p>}
                    <Card title={t("Sites")} padding="none">
                        <Table
                            caption={t("Sites with spam protection")}
                            columns={columns}
                            rows={sites}
                            getRowKey={(s) => s.id}
                            loading={loading && !sites.length}
                            error={error ? { title: t("Couldn't load the sites"), message: errorMessage(error), onRetry: reload } : null}
                            empty={{ title: t("No sites yet"), message: t("Add one above to get its keys.") }}
                        />
                    </Card>
                </>}
            </div>
        </div>
    );
}
