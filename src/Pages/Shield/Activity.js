const { useState, useEffect } = React;
import StickyPageTitle from "../../Components/Header/Sticky/index.js";
import { Badge, Card, Pagination, Table } from "../../Components/ui/index.js";
import { errorMessage } from "../../Functions/apiResult.js";
import { formatDateTime } from "../../Functions/format.js";
import { t } from "../../i18n/index.js";
import { callShield, reasonLabel, requireView, siteName, SiteSelect, useShieldRange, useShieldSites } from "./_shared.js";

/** Every submission a site's server checked, newest first. */
export default function ShieldActivity() {
    document.title = `${t("Activity")} | ${t("Spam protection")} | Intastellar Consents`;
    const { fromIso, toIso, titleProps } = useShieldRange();
    const { sites } = useShieldSites();
    const [siteId, setSiteId] = useState("");
    const [outcome, setOutcome] = useState("");
    const [page, setPage] = useState(0);
    const [data, setData] = useState(null);
    const [error, setError] = useState(null);
    const [attempt, setAttempt] = useState(0);

    useEffect(() => { setPage(0); }, [fromIso, toIso, siteId, outcome]);

    useEffect(() => {
        let cancelled = false;
        setData(null);
        setError(null);
        const query = { view: "activity", from: fromIso, to: toIso, offset: page * 50 };
        if (siteId) query.site = siteId;
        if (outcome) query.outcome = outcome;
        callShield({ query })
            .then((d) => requireView(d, "rows"))
            .then((d) => { if (!cancelled) setData(d); })
            .catch((err) => { if (!cancelled) setError(errorMessage(err)); });
        return () => { cancelled = true; };
    }, [fromIso, toIso, siteId, outcome, page, attempt]);

    const byId = new Map(sites.map((s) => [s.id, s]));
    const toolbar = (
        <span className="tw-inline-flex tw-gap-2">
            {sites.length > 1 && <SiteSelect sites={sites} value={siteId} onChange={setSiteId} />}
            <select className="settings-subpage__select" aria-label={t("Result")} value={outcome} onChange={(e) => setOutcome(e.target.value)}>
                <option value="">{t("All results")}</option>
                <option value="passed">{t("Passed")}</option>
                <option value="blocked">{t("Blocked")}</option>
            </select>
        </span>
    );

    return (
        <div style={{ flex: 1, minWidth: 0 }}>
            <StickyPageTitle title={t("Activity")} {...titleProps} toolbar={toolbar} />
            <div className="dashboard-content tw-pb-8">
                <Card padding="none">
                    <Table
                        caption={t("Checked submissions")}
                        loading={!data && !error}
                        error={error ? { title: t("Couldn't load the activity"), message: error, onRetry: () => setAttempt((n) => n + 1) } : null}
                        rows={data?.rows || []}
                        getRowKey={(r, i) => `${r.at}-${i}`}
                        columns={[
                            { key: "at", header: t("Time"), render: (r) => formatDateTime(r.at) },
                            { key: "site", header: t("Site"), render: (r) => siteName(byId.get(r.siteId)) },
                            {
                                key: "result", header: t("Result"),
                                render: (r) => r.success
                                    ? <Badge tone="success" icon="check-circle">{t("Passed")}</Badge>
                                    : <Badge tone="danger" icon="x-circle">{t("Blocked")}</Badge>,
                            },
                            {
                                key: "reasons", header: t("Why"),
                                render: (r) => (r.reasons?.length ? r.reasons.map(reasonLabel).join(" · ") : "—"),
                            },
                            { key: "score", header: t("Score"), align: "right", hideOnMobile: true, render: (r) => (r.score != null ? r.score.toFixed(1) : "—") },
                            { key: "hostname", header: t("Page"), hideOnMobile: true, render: (r) => r.hostname || "—" },
                        ]}
                        empty={{ title: t("No submissions"), message: t("Nothing was checked in this period with these filters.") }}
                    />
                    {data && data.total > data.limit && (
                        <div className="tw-p-3">
                            <Pagination page={page} pageSize={data.limit} total={data.total} onChange={setPage} />
                        </div>
                    )}
                </Card>
            </div>
        </div>
    );
}
