const { useState } = React;
import { Button, Card } from "../../Components/ui/index.js";
import { errorMessage } from "../../Functions/apiResult.js";
import { t } from "../../i18n/index.js";
import { InstallSteps } from "./Install.js";
import { callShield, CopyButton, getShieldScope, siteName } from "./_shared.js";

/**
 * Name + domains → keys, shared by the Overview's first visit and Sites &
 * keys. A personal first site goes through "start", which also opens the
 * person's workspace; everything else is "create".
 */
export function AddSiteCard({ title = t("Add a site"), first = false, onCreated, className = "tw-mb-5" }) {
    const [label, setLabel] = useState("");
    const [domains, setDomains] = useState("");
    const [creating, setCreating] = useState(false);
    const [error, setError] = useState(null);

    async function submit(event) {
        event.preventDefault();
        setCreating(true);
        setError(null);
        try {
            const action = first && getShieldScope() === "personal" ? "start" : "create";
            const data = await callShield({ body: { action, label, domains } });
            if (!data.site || !data.secretKey) throw new Error(t("This workspace already has sites. Reload the page to see them."));
            setLabel("");
            setDomains("");
            onCreated?.({ site: data.site, secretKey: data.secretKey });
        } catch (err) {
            setError(errorMessage(err));
        } finally {
            setCreating(false);
        }
    }

    return (
        <Card title={title} className={className}>
            <form onSubmit={submit} className="tw-grid tw-gap-3 sm:tw-grid-cols-[1fr_2fr_auto] tw-items-end">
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
            {error && <p role="alert" className="settings-subpage__status settings-subpage__status--error tw-mt-3 tw-mb-0">{error}</p>}
        </Card>
    );
}

function CopyField({ value, label }) {
    return (
        <label className="tw-grid tw-gap-1 tw-text-sm">
            <span>{label}</span>
            <span className="tw-flex tw-gap-2 tw-items-center">
                <input className="settings-subpage__select tw-font-mono" readOnly value={value} onFocus={(e) => e.target.select()} />
                <CopyButton value={value} />
            </span>
        </label>
    );
}

/** A site's keys right after creating (or rotating), with the install steps. */
export function NewKeysCard({ site, secretKey, onDone, doneLabel = t("Done") }) {
    return (
        <Card title={t("Keys for {site}", { site: siteName(site) })} className="tw-mb-5">
            <div role="status" className="tw-grid tw-gap-4">
                <p className="tw-m-0">{t("Keep the secret key on the server only, for example in an environment variable INTA_SHIELD_SECRET. Never put it in the page.")}</p>
                <div className="tw-grid tw-gap-3 md:tw-grid-cols-2">
                    <CopyField label={t("Site key (public)")} value={site.siteKey} />
                    <CopyField label={t("Secret key")} value={secretKey} />
                </div>
                <InstallSteps siteKey={site.siteKey} />
                {onDone && <div><Button size="sm" onClick={onDone}>{doneLabel}</Button></div>}
            </div>
        </Card>
    );
}
