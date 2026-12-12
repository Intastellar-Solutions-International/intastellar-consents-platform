const { useState, useEffect, useCallback } = React;
import StickyPageTitle from "../../Components/Header/Sticky/index.js";
import { Badge, Button, Card, Drawer, Pagination, Table } from "../../Components/ui/index.js";
import { errorMessage } from "../../Functions/apiResult.js";
import { formatDateTime, formatNumber } from "../../Functions/format.js";
import { SHIELD_NAME } from "../../Functions/productNames.js";
import { t } from "../../i18n/index.js";
import { Icon } from "../../Components/ui/icons.js";
import { callShield, downloadShield, passScoreFor, reasonLabel, requireView, ScopeSelect, siteName, SiteSelect, useShieldRange, useShieldScope, useShieldSites, SHIELD_SYMBOL } from "./_shared.js";

function ResultBadge({ row }) {
    if (row.verdict === "review") {
        return <Badge tone="warning" icon="help-circle" title={t("The checks weren't sure. Sites set up for it deliver these marked for checking. Marking it teaches the checks the most.")}>{t("Unsure")}</Badge>;
    }
    return row.success
        ? <Badge tone="success" icon="check-circle">{t("Passed")}</Badge>
        : <Badge tone="danger" icon="x-circle">{t("Blocked")}</Badge>;
}

// A passed submission's reasons only lowered its score; saying so keeps
// "Too many submissions from one IP" on a passed row from reading like a block.
const flaggedButPassed = (row) => row.success && row.verdict !== "review" && row.reasons?.length > 0;

/** What a submission was judged on, for deciding "this was spam" or not. */
function SubmissionDetails({ row, site, actions }) {
    const pass = passScoreFor(site, row.action);
    const item = (label, value) => (
        <div className="tw-grid tw-gap-0.5">
            <dt className="tw-text-xs tw-text-text-muted">{label}</dt>
            <dd className="tw-m-0 tw-text-text-primary">{value}</dd>
        </div>
    );
    const list = (items) => (
        <ul className="tw-m-0 tw-pl-4 tw-grid tw-gap-1">{items.map((r) => <li key={r}>{reasonLabel(r)}</li>)}</ul>
    );
    return (
        <div className="tw-grid tw-gap-5">
            <dl className="tw-m-0 tw-grid tw-gap-4 tw-grid-cols-2">
                {item(t("Time"), formatDateTime(row.at))}
                {item(t("Site"), siteName(site))}
                {item(t("Result"), <ResultBadge row={row} />)}
                {item(t("Score"), row.score == null ? "—" : (
                    <span title={t("From 0 (certainly a bot) to 1. Passes at {pass} or above.", { pass: formatNumber(pass, { minimumFractionDigits: 2 }) })}>
                        {formatNumber(row.score, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        <span className="tw-text-text-muted tw-text-xs"> / 1 · {t("passes at {pass}", { pass: formatNumber(pass, { minimumFractionDigits: 2 }) })}</span>
                    </span>
                ))}
                {item(t("Sent from"), row.hostname || "—")}
                {item(t("Form"), row.action ? <code>{row.action}</code> : "—")}
            </dl>
            <section>
                <h3 className="tw-text-sm tw-font-semibold tw-text-text-primary tw-m-0 tw-mb-2">
                    {flaggedButPassed(row) ? t("Flagged, but passed") : t("Counted against it")}
                </h3>
                {row.reasons?.length ? list(row.reasons) : <p className="tw-m-0">{t("Nothing: every check looked like a person.")}</p>}
                {flaggedButPassed(row) && (
                    <p className="tw-text-xs tw-text-text-muted tw-mt-2 tw-mb-0">{t("These lowered the score but not below the pass mark.")}</p>
                )}
            </section>
            {/* Right after the reasons: this is where the call gets made. */}
            <section className="tw-grid tw-gap-2 tw-p-3 tw-rounded-lg tw-border tw-border-solid tw-border-border-subtle">
                <h3 className="tw-text-sm tw-font-semibold tw-text-text-primary tw-m-0">{t("Was this spam?")}</h3>
                <p className="tw-text-xs tw-text-text-muted tw-m-0">
                    {t("Your mark teaches the checks for this site. It doesn't bring a blocked message back.")}
                </p>
                <div>{actions}</div>
            </section>
            {row.observed?.length > 0 && (
                <section>
                    <h3 className="tw-text-sm tw-font-semibold tw-text-text-primary tw-m-0 tw-mb-2">{t("Being tested")}</h3>
                    {list(row.observed)}
                    <p className="tw-text-xs tw-text-text-muted tw-mt-2 tw-mb-0">{t("Recorded while being tested; doesn't affect the result yet.")}</p>
                </section>
            )}
            <p className="tw-text-xs tw-text-text-muted tw-m-0">
                {t("The message itself isn't stored, only a fingerprint for spotting the same text again.")}
            </p>
        </div>
    );
}

/**
 * Every submission a site's server checked, newest first. Each can be marked:
 * a blocked one "this wasn't spam", a passed one "this was spam", an unsure
 * one (verdict "review") either. Shield
 * learns from both (api/_shield-learn.js) and the Overview shows what changed.
 * Marking doesn't bring a blocked message back.
 */
export default function ShieldActivity() {
    document.title = `${t("Activity")} | ${SHIELD_NAME}`;
    const { fromIso, toIso, titleProps } = useShieldRange();
    const { sites } = useShieldSites();
    const [scope] = useShieldScope();
    const [siteId, setSiteId] = useState("");
    const [outcome, setOutcome] = useState("");
    const [action, setAction] = useState(""); // "" all, "-" without a name
    const [exporting, setExporting] = useState(false);
    const [page, setPage] = useState(0);
    const [data, setData] = useState(null);
    const [error, setError] = useState(null);
    const [attempt, setAttempt] = useState(0);
    const [busyId, setBusyId] = useState(null);
    const [markError, setMarkError] = useState(null);
    const [openId, setOpenId] = useState(null);
    const closeDrawer = useCallback(() => setOpenId(null), []);

    async function mark(row, label) {
        setBusyId(row.id);
        setMarkError(null);
        try {
            const r = await callShield({ body: { action: "feedback", eventId: row.id, label } });
            setData((d) => ({ ...d, rows: d.rows.map((x) => (x.id === row.id ? { ...x, notSpamAt: r.notSpamAt, spamAt: r.spamAt } : x)) }));
        } catch (err) {
            setMarkError(errorMessage(err));
        } finally {
            setBusyId(null);
        }
    }

    // Shown in the row and in the details panel.
    // inPanel: the details panel offers both marks, so a call can go either way.
    function markButtons(r, inPanel = false) {
        if (r.notSpamAt || r.spamAt) {
            return (
                <span className="tw-inline-flex tw-items-center tw-gap-2 tw-whitespace-nowrap">
                    <Badge tone="info" icon="check">{r.spamAt ? t("Marked as spam") : t("Marked as not spam")}</Badge>
                    <Button size="sm" variant="ghost" loading={busyId === r.id} onClick={() => mark(r, null)}>{t("Undo")}</Button>
                </span>
            );
        }
        const spam = (
            <Button size="sm" loading={busyId === r.id} onClick={() => mark(r, "spam")}
                title={t("Spam got through. The checks get stricter on this site with signals like these, and the same message is blocked if it comes again.")}>
                {t("This was spam")}
            </Button>
        );
        const notSpam = (
            <Button size="sm" loading={busyId === r.id} onClick={() => mark(r, "not-spam")}
                title={t("The checks got this one wrong: they'll count less on this site. It doesn't bring the message back.")}>
                {t("This wasn't spam")}
            </Button>
        );
        if (r.verdict === "review" || inPanel) return <span className="tw-inline-flex tw-flex-wrap tw-gap-2">{spam}{notSpam}</span>;
        return r.success ? spam : notSpam;
    }

    useEffect(() => { setPage(0); }, [fromIso, toIso, siteId, outcome, action, scope]);
    useEffect(() => { setSiteId(""); }, [scope]);

    useEffect(() => {
        let cancelled = false;
        setData(null);
        setError(null);
        const query = { view: "activity", from: fromIso, to: toIso, offset: page * 50 };
        if (siteId) query.site = siteId;
        if (outcome) query.outcome = outcome;
        if (action) query.action = action;
        callShield({ query })
            .then((d) => requireView(d, "rows"))
            .then((d) => { if (!cancelled) setData(d); })
            .catch((err) => { if (!cancelled) setError(errorMessage(err)); });
        return () => { cancelled = true; };
    }, [fromIso, toIso, siteId, outcome, action, page, attempt, scope]);

    const byId = new Map(sites.map((s) => [s.id, s]));

    // The same filters as the table, up to 10,000 rows.
    async function exportCsv() {
        setExporting(true);
        setMarkError(null);
        try {
            const query = { view: "export", from: fromIso, to: toIso };
            if (siteId) query.site = siteId;
            if (outcome) query.outcome = outcome;
            if (action) query.action = action;
            await downloadShield(query, `shield-activity-${fromIso}-${toIso}.csv`);
        } catch (err) {
            setMarkError(errorMessage(err));
        } finally {
            setExporting(false);
        }
    }
    const openRow = openId ? data?.rows.find((r) => r.id === openId) : null;
    const toolbar = (
        <span className="shield-toolbar">
            <ScopeSelect />
            {sites.length > 1 && <SiteSelect sites={sites} value={siteId} onChange={setSiteId} />}
            {(data?.actions?.length > 0 || action) && (
                <select className="settings-subpage__select" aria-label={t("Form")} value={action} onChange={(e) => setAction(e.target.value)}>
                    <option value="">{t("All forms")}</option>
                    {(data?.actions || []).map((a) => <option key={a} value={a}>{a}</option>)}
                    <option value="-">{t("Without a form name")}</option>
                </select>
            )}
            <select className="settings-subpage__select" aria-label={t("Result")} value={outcome} onChange={(e) => setOutcome(e.target.value)}>
                <option value="">{t("All results")}</option>
                <option value="passed">{t("Passed")}</option>
                <option value="blocked">{t("Blocked")}</option>
                <option value="review">{t("Unsure")}</option>
                <option value="not-spam">{t("Marked as not spam")}</option>
                <option value="spam">{t("Marked as spam")}</option>
            </select>
        </span>
    );

    return (
        <div style={{ flex: 1, minWidth: 0 }}>
            <StickyPageTitle title={t("Activity")} titleLogo={SHIELD_SYMBOL} {...titleProps} toolbar={toolbar} />
            <div className="dashboard-content tw-pb-8">
                {markError && <p role="alert" className="settings-subpage__status settings-subpage__status--error tw-mb-3">{markError}</p>}
                <div className="tw-flex tw-justify-end tw-mb-3">
                    <Button size="sm" icon="download" loading={exporting} disabled={!data?.total}
                        title={t("Time, site, form, result, score and reasons. No IP addresses, messages or anything else about the visitor.")}
                        onClick={exportCsv}>{t("Export CSV")}</Button>
                </div>
                <Card padding="none">
                    <Table
                        caption={t("Checked submissions")}
                        className="shield-activity-table"
                        loading={!data && !error}
                        error={error ? { title: t("Couldn't load the activity"), message: error, onRetry: () => setAttempt((n) => n + 1) } : null}
                        rows={data?.rows || []}
                        columns={[
                            { key: "at", header: t("Time"), render: (r) => <span className="tw-whitespace-nowrap">{formatDateTime(r.at)}</span> },
                            {
                                key: "site", header: t("Site"),
                                render: (r) => (
                                    <span className="tw-grid">
                                        <span>{siteName(byId.get(r.siteId))}</span>
                                        {r.action && <span className="tw-text-xs tw-text-text-muted">{r.action}</span>}
                                    </span>
                                ),
                            },
                            { key: "result", header: t("Result"), render: (r) => <ResultBadge row={r} /> },
                            {
                                key: "reasons", header: t("Reason"),
                                render: (r) => (
                                    <span className="tw-grid">
                                        <span>
                                            {flaggedButPassed(r) && <span className="tw-text-text-muted">{t("Flagged, but passed:")} </span>}
                                            {r.reasons?.length ? r.reasons.map(reasonLabel).join(" · ") : "—"}
                                        </span>
                                        {r.observed?.length > 0 && (
                                            <span className="tw-text-xs tw-text-text-muted" title={t("Recorded while being tested; doesn't affect the result yet.")}>
                                                {t("Being tested: {list}", { list: r.observed.map(reasonLabel).join(" · ") })}
                                            </span>
                                        )}
                                    </span>
                                ),
                            },
                            {
                                key: "feedback", header: "", align: "right",
                                render: (r) => <span onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>{markButtons(r)}</span>,
                            },
                            {
                                key: "open", header: <span className="tw-sr-only">{t("Details")}</span>, width: 32,
                                render: () => <span className="shield-row-chevron" title={t("Show details")}><Icon name="chevron-right" size={16} /></span>,
                            },
                        ]}
                        onRowClick={(r) => setOpenId(r.id)}
                        selectedKey={openId}
                        getRowKey={(r) => r.id}
                        empty={{ title: t("No submissions"), message: t("Nothing was checked in this period with these filters.") }}
                    />
                    {data && data.total > data.limit && (
                        <div className="tw-p-3">
                            <Pagination page={page} pageSize={data.limit} total={data.total} onChange={setPage} />
                        </div>
                    )}
                </Card>
            </div>
            <Drawer open={Boolean(openRow)} onClose={closeDrawer} title={t("Submission")}>
                {openRow && <SubmissionDetails row={openRow} site={byId.get(openRow.siteId)} actions={markButtons(openRow, true)} />}
            </Drawer>
        </div>
    );
}
