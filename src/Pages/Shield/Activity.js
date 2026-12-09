const { useState, useEffect } = React;
import StickyPageTitle from "../../Components/Header/Sticky/index.js";
import { Badge, Button, Card, Pagination, Table } from "../../Components/ui/index.js";
import { errorMessage } from "../../Functions/apiResult.js";
import { formatDateTime } from "../../Functions/format.js";
import { SHIELD_NAME } from "../../Functions/productNames.js";
import { t } from "../../i18n/index.js";
import { callShield, reasonLabel, requireView, ScopeSelect, siteName, SiteSelect, useShieldRange, useShieldScope, useShieldSites, SHIELD_SYMBOL } from "./_shared.js";

/**
 * Every submission a site's server checked, newest first. Blocked ones can be
 * marked "this wasn't spam": the false-positive data for tuning the checks
 * (Overview counts them per reason). Marking doesn't bring the message back.
 */
export default function ShieldActivity() {
    document.title = `${t("Activity")} | ${SHIELD_NAME}`;
    const { fromIso, toIso, titleProps } = useShieldRange();
    const { sites } = useShieldSites();
    const [scope] = useShieldScope();
    const [siteId, setSiteId] = useState("");
    const [outcome, setOutcome] = useState("");
    const [page, setPage] = useState(0);
    const [data, setData] = useState(null);
    const [error, setError] = useState(null);
    const [attempt, setAttempt] = useState(0);
    const [busyId, setBusyId] = useState(null);
    const [markError, setMarkError] = useState(null);

    async function markNotSpam(row, undo = false) {
        setBusyId(row.id);
        setMarkError(null);
        try {
            const r = await callShield({ body: { action: "not-spam", eventId: row.id, undo } });
            setData((d) => ({ ...d, rows: d.rows.map((x) => (x.id === row.id ? { ...x, notSpamAt: r.notSpamAt } : x)) }));
        } catch (err) {
            setMarkError(errorMessage(err));
        } finally {
            setBusyId(null);
        }
    }

    useEffect(() => { setPage(0); }, [fromIso, toIso, siteId, outcome, scope]);
    useEffect(() => { setSiteId(""); }, [scope]);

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
    }, [fromIso, toIso, siteId, outcome, page, attempt, scope]);

    const byId = new Map(sites.map((s) => [s.id, s]));
    const toolbar = (
        <span className="tw-inline-flex tw-gap-2">
            <ScopeSelect />
            {sites.length > 1 && <SiteSelect sites={sites} value={siteId} onChange={setSiteId} />}
            <select className="settings-subpage__select" aria-label={t("Result")} value={outcome} onChange={(e) => setOutcome(e.target.value)}>
                <option value="">{t("All results")}</option>
                <option value="passed">{t("Passed")}</option>
                <option value="blocked">{t("Blocked")}</option>
                <option value="not-spam">{t("Marked as not spam")}</option>
            </select>
        </span>
    );

    return (
        <div style={{ flex: 1, minWidth: 0 }}>
            <StickyPageTitle title={t("Activity")} titleLogo={SHIELD_SYMBOL} {...titleProps} toolbar={toolbar} />
            <div className="dashboard-content tw-pb-8">
                {markError && <p role="alert" className="settings-subpage__status settings-subpage__status--error tw-mb-3">{markError}</p>}
                <Card padding="none">
                    <Table
                        caption={t("Checked submissions")}
                        loading={!data && !error}
                        error={error ? { title: t("Couldn't load the activity"), message: error, onRetry: () => setAttempt((n) => n + 1) } : null}
                        rows={data?.rows || []}
                        getRowKey={(r, i) => `${r.at}-${i}`}
                        columns={[
                            { key: "at", header: t("Time"), render: (r) => <span className="tw-whitespace-nowrap">{formatDateTime(r.at)}</span> },
                            { key: "site", header: t("Site"), render: (r) => siteName(byId.get(r.siteId)) },
                            {
                                key: "result", header: t("Result"),
                                render: (r) => r.success
                                    ? <Badge tone="success" icon="check-circle">{t("Passed")}</Badge>
                                    : <Badge tone="danger" icon="x-circle">{t("Blocked")}</Badge>,
                            },
                            {
                                key: "reasons", header: t("Reason"),
                                render: (r) => (r.reasons?.length ? r.reasons.map(reasonLabel).join(" · ") : "—"),
                            },
                            {
                                key: "feedback", header: "", align: "right",
                                render: (r) => {
                                    if (r.success) return null;
                                    if (r.notSpamAt) {
                                        return (
                                            <span className="tw-inline-flex tw-items-center tw-gap-2 tw-whitespace-nowrap">
                                                <Badge tone="info" icon="check">{t("Marked as not spam")}</Badge>
                                                <Button size="sm" variant="ghost" loading={busyId === r.id} onClick={() => markNotSpam(r, true)}>{t("Undo")}</Button>
                                            </span>
                                        );
                                    }
                                    return (
                                        <Button size="sm" loading={busyId === r.id} onClick={() => markNotSpam(r)}
                                            title={t("Tells us the checks got this one wrong. It doesn't bring the message back.")}>
                                            {t("This wasn't spam")}
                                        </Button>
                                    );
                                },
                            },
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
