const { useState, useEffect } = React;
import StickyPageTitle from "../../Components/Header/Sticky/index.js";
import { Button, Card, EmptyState } from "../../Components/ui/index.js";
import { errorMessage } from "../../Functions/apiResult.js";
import { SHIELD_NAME } from "../../Functions/productNames.js";
import { t } from "../../i18n/index.js";
import { callShield, canManageKeys, ScopeSelect, siteName, SitePicker, useShieldScope, useShieldSites, SitesLoadError, useSitePick, SHIELD_SYMBOL } from "./_shared.js";

const EXAMPLE_EMAILS = "you@example.com, team@example.com";

/**
 * Who gets an email, and for what (api/cron-shield-alerts.js, hourly):
 * a site that checked tokens before and has stopped, and a jump in the
 * blocked share.
 */
export default function ShieldAlerts() {
    document.title = `${t("Alerts")} | ${SHIELD_NAME}`;
    const { sites, loading, reload, error: sitesError } = useShieldSites();
    const [scope] = useShieldScope();
    const [siteId, setSiteId, site] = useSitePick(sites);
    const [emails, setEmails] = useState("");
    const [stopped, setStopped] = useState(true);
    const [spike, setSpike] = useState(true);
    const [busy, setBusy] = useState(false);
    const [status, setStatus] = useState(null);
    const canEdit = canManageKeys(scope);

    useEffect(() => {
        if (!site) return;
        setEmails(site.alertEmails.join(", "));
        setStopped(site.alertStopped);
        setSpike(site.alertSpike);
        setStatus(null);
    }, [site?.id, site?.alertEmails?.join(","), site?.alertStopped, site?.alertSpike]);

    async function save(e) {
        e.preventDefault();
        setBusy(true);
        setStatus(null);
        try {
            await callShield({ body: { action: "alerts", id: siteId, emails, stopped, spike } });
            await reload();
            setStatus("saved");
        } catch (err) {
            setStatus(errorMessage(err));
        } finally {
            setBusy(false);
        }
    }

    const toolbar = <span className="shield-toolbar"><ScopeSelect /><SitePicker sites={sites} value={siteId} onChange={setSiteId} /></span>;
    const check = (checked, onChange, title, text) => (
        <label className="tw-flex tw-gap-3 tw-items-start tw-text-sm">
            <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} disabled={!canEdit} className="tw-mt-1" />
            <span className="tw-grid tw-gap-0.5">
                <span className="tw-text-text-primary tw-font-semibold">{title}</span>
                <span className="tw-text-xs tw-text-text-muted">{text}</span>
            </span>
        </label>
    );

    return (
        <div style={{ flex: 1, minWidth: 0 }}>
            <StickyPageTitle title={t("Alerts")} titleLogo={SHIELD_SYMBOL} toolbar={toolbar} />
            <div className="dashboard-content tw-pb-8">
                {sitesError ? <SitesLoadError error={sitesError} onRetry={reload} /> : !loading && !sites.length ? <EmptyState icon="bell" title={t("No sites yet")} message={t("Add one under Sites & keys.")} /> : (
                    <Card title={t("Email alerts for {site}", { site: siteName(site) })} description={t("Checked every hour.")}>
                        <form onSubmit={save} className="tw-grid tw-gap-4 tw-max-w-2xl">
                            {check(stopped, setStopped, t("The server stops checking"),
                                t("A site that checked submissions before gets a visitor's token that's never checked. Catches a broken form handler or a changed secret before messages slip through or get lost. Once per incident."))}
                            {check(spike, setSpike, t("Blocked share jumps"),
                                t("Over the last 24 hours, at least 10 blocked and the blocked share 25 points above the week before (and at least double). At most once a day."))}
                            <label className="tw-grid tw-gap-1 tw-text-sm">
                                <span>{t("Send to")}</span>
                                <input className="settings-subpage__select" value={emails} onChange={(e) => setEmails(e.target.value)} disabled={!canEdit}
                                    placeholder={EXAMPLE_EMAILS} />
                                <span className="tw-text-xs tw-text-text-muted">{t("Up to 10 addresses, separated by commas. Empty sends nothing.")}</span>
                            </label>
                            {canEdit ? <div><Button type="submit" variant="primary" loading={busy}>{t("Save alerts")}</Button></div>
                                : <p className="tw-m-0 tw-text-xs">{t("Organisation settings are changed by admins.")}</p>}
                            {status === "saved" && <p role="status" className="tw-m-0 tw-text-sm tw-text-success">{t("Saved.")}</p>}
                            {status && status !== "saved" && <p role="alert" className="settings-subpage__status settings-subpage__status--error tw-m-0">{status}</p>}
                        </form>
                    </Card>
                )}
            </div>
        </div>
    );
}
