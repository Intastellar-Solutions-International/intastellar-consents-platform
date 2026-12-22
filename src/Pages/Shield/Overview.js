const { useState, useEffect } = React;
const Link = window.ReactRouterDOM.Link;
const useHistory = window.ReactRouterDOM.useHistory;
import StickyPageTitle from "../../Components/Header/Sticky/index.js";
import { Badge, Card, EmptyState, ErrorState, KpiTile, Table } from "../../Components/ui/index.js";
import { errorMessage } from "../../Functions/apiResult.js";
import { formatDate, formatNumber, formatPercent } from "../../Functions/format.js";
import { SHIELD_NAME } from "../../Functions/productNames.js";
import { t } from "../../i18n/index.js";
import DailyChart from "./DailyChart.js";
import { ContactsSummaryCard } from "./Contacts.js";
import { AddSiteCard, NewKeysCard } from "./CreateSite.js";
import { callShield, canManageKeys, fillDays, reasonLabel, requireView, ScopeSelect, siteName, SiteSelect, useShieldRange, useShieldScope, useShieldSites, SitesLoadError, SHIELD_SYMBOL } from "./_shared.js";

const blockRate = (passed, blocked) => (passed + blocked ? (blocked / (passed + blocked)) * 100 : null);

/**
 * How the integration behaves: siteverify's speed, and tokens that expire,
 * get reused or never arrive at all.
 */
function HealthCard({ siteId, fromIso, toIso, attempt, scope }) {
    const [data, setData] = useState(null);
    const [error, setError] = useState(null);
    useEffect(() => {
        let cancelled = false;
        setData(null);
        setError(null);
        callShield({ query: { view: "health", from: fromIso, to: toIso, ...(siteId ? { site: siteId } : {}) } })
            .then((d) => requireView(d, "verifyMs"))
            .then((d) => { if (!cancelled) setData(d); })
            .catch((err) => { if (!cancelled) setError(errorMessage(err)); });
        return () => { cancelled = true; };
    }, [siteId, fromIso, toIso, attempt, scope]);

    const ms = (v) => (v == null ? "—" : t("{n} ms", { n: formatNumber(v) }));
    const share = (n) => (data?.verifies ? formatPercent((n / data.verifies) * 100) : "—");
    const row = (label, value, hint, warn) => (
        <div className="tw-flex tw-justify-between tw-gap-4 tw-py-2 tw-border-0 tw-border-b tw-border-solid tw-border-border-subtle">
            <span className="tw-grid">
                <span className="tw-text-text-primary">{label}</span>
                {hint && <span className="tw-text-xs tw-text-text-muted">{hint}</span>}
            </span>
            <span className={`tw-tabular-nums tw-text-right ${warn ? "tw-text-warning" : "tw-text-text-primary"}`}>{value}</span>
        </div>
    );
    const problems = data ? data.expired + data.reused : 0;
    return (
        <Card title={t("Widget health")} description={t("How the check on your server behaves in this period.")}>
            {error ? <p role="alert" className="settings-subpage__status settings-subpage__status--error tw-m-0">{error}</p>
                : !data ? <div style={{ height: 120 }} />
                : !data.verifies && !data.tokens ? <EmptyState compact icon="clock" title={t("Nothing to measure yet")} message={t("It fills in once forms are sent and checked.")} />
                : <div className="tw-text-sm">
                    {row(t("Check response time"), `${ms(data.verifyMs.p50)} · ${t("95%: {v}", { v: ms(data.verifyMs.p95) })}`, t("Median, and what 95% of checks stay under"))}
                    {row(t("Expired tokens"), `${formatNumber(data.expired)} (${share(data.expired)})`, t("Checked more than 5 minutes after the form was sent"), data.expired > 0)}
                    {row(t("Reused tokens"), `${formatNumber(data.reused)} (${share(data.reused)})`, t("Checked a second time: a retry, or a copied token"), data.reused > 0)}
                    {row(t("Sent without a token"), formatNumber(data.missing), t("Usually bots posting straight to your server"))}
                    {row(t("Tokens handed out"), formatNumber(data.tokens), t("One per form sent through the widget"))}
                    {problems > 0 && <p className="tw-text-xs tw-text-text-muted tw-mt-2 tw-mb-0">{t("Expired or reused tokens mostly mean the form is checked late or twice. Check right when the form arrives, once.")}</p>}
                </div>}
        </Card>
    );
}

/** Checks this calendar month, against the plan's limit once there is one. */
function UsageCard({ usage }) {
    const pct = usage?.limit ? Math.min(100, (usage.checks / usage.limit) * 100) : null;
    const month = usage ? formatDate(`${usage.month}-15T12:00:00Z`, { month: "long", year: "numeric" }) : "";
    return (
        <Card title={t("Usage")} description={usage ? t("Checks in {month}, across all sites here.", { month }) : undefined}>
            {!usage ? <div style={{ height: 80 }} /> : (
                <div className="tw-grid tw-gap-2">
                    <p className="tw-m-0 tw-text-2xl tw-font-semibold tw-text-text-primary tw-tabular-nums">
                        {usage.limit ? t("{n} of {limit}", { n: formatNumber(usage.checks), limit: formatNumber(usage.limit) }) : formatNumber(usage.checks)}
                    </p>
                    {pct != null ? (
                        <span aria-hidden="true" className="tw-block tw-h-2 tw-rounded-full tw-bg-bg-sunken">
                            <span className="tw-block tw-h-full tw-rounded-full" style={{ width: `${pct}%`, background: pct >= 90 ? "rgb(var(--c-warning))" : "rgb(var(--c-data-2))" }} />
                        </span>
                    ) : <p className="tw-m-0 tw-text-xs tw-text-text-muted">{t("No monthly limit.")}</p>}
                    <p className="tw-m-0 tw-text-xs tw-text-text-muted">{t("Each check your server makes counts once. Test keys don't count.")}</p>
                </div>
            )}
        </Card>
    );
}

/**
 * What owners' spam / not-spam marks have changed: for a site its own
 * weights, for all sites what every site starts from.
 */
function LearnedCard({ siteId, scope, attempt }) {
    const history = useHistory();
    const [data, setData] = useState(null);
    const [error, setError] = useState(null);
    useEffect(() => {
        let cancelled = false;
        setData(null);
        setError(null);
        callShield({ query: { view: "learning", ...(siteId ? { site: siteId } : {}) } })
            .then((d) => requireView(d, "signals"))
            .then((d) => { if (!cancelled) setData(d); })
            .catch((err) => { if (!cancelled) setError(errorMessage(err)); });
        return () => { cancelled = true; };
    }, [siteId, scope, attempt]);

    const marks = data ? data.marks.spam + data.marks.notSpam : 0;
    const observed = data?.observed || [];
    return (
        <Card title={t("Learned from feedback")} className="tw-mb-4"
            description={siteId
                ? t("How much each signal counts on this site, after the marks in Activity. Marks on other sites move it a little too.")
                : t("What every site starts from, learned from marks on all sites. Pick a site to see its own.")}>
            {error ? <p role="alert" className="settings-subpage__status settings-subpage__status--error tw-m-0">{error}</p>
                : !data ? <div style={{ height: 60 }} />
                : !data.signals.length ? (
                    <EmptyState compact icon="trending-up" title={t("Nothing learned yet")}
                        message={t("In Activity, mark blocked submissions that were real and passed ones that were spam. The checks adjust to this site from the first marks.")}
                        action={{ label: t("Open Activity"), onClick: () => history.push("/shield/activity") }} />
                ) : (
                    <>
                        {marks > 0 && (
                            <p className="tw-text-sm tw-mt-0 tw-mb-3">
                                {t("{spam} marked as spam, {notSpam} as not spam.", { spam: formatNumber(data.marks.spam), notSpam: formatNumber(data.marks.notSpam) })}
                            </p>
                        )}
                        <ul className="tw-m-0 tw-p-0 tw-list-none tw-grid tw-gap-x-6 tw-gap-y-3 md:tw-grid-cols-2">
                            {data.signals.map((x) => {
                                const share = Math.round((x.penalty / x.base) * 100);
                                const less = share < 100;
                                return (
                                    <li key={x.feature} className="tw-flex tw-justify-between tw-items-start tw-gap-3 tw-text-sm">
                                        <span className="tw-grid">
                                            <span className="tw-text-text-primary">{reasonLabel(x.feature)}</span>
                                            <span className="tw-text-xs tw-text-text-muted">
                                                {t("{spam} spam · {notSpam} not spam", { spam: formatNumber(x.spam), notSpam: formatNumber(x.notSpam) })}
                                            </span>
                                        </span>
                                        <Badge tone={share === 100 ? "neutral" : less ? "info" : "warning"} icon={share === 100 ? "minus-circle" : less ? "arrow-down" : "arrow-up"}>
                                            {share === 100 ? t("Unchanged") : less ? t("Counts {n}% less", { n: 100 - share }) : t("Counts {n}% more", { n: share - 100 })}
                                        </Badge>
                                    </li>
                                );
                            })}
                        </ul>
                    </>
                )}
            {observed.length > 0 && (
                <div className="tw-mt-4 tw-pt-4 tw-border-t tw-border-border-subtle">
                    <h3 className="tw-text-sm tw-font-semibold tw-text-text-primary tw-m-0">{t("Being tested")}</h3>
                    <p className="tw-text-xs tw-mt-1 tw-mb-3">
                        {t("How visitors moved and typed. Recorded for the last 30 days but not counted yet: compare how often each shows up on spam and on real messages.")}
                        {data.devExcluded > 0 && <> {data.devExcluded === 1
                            ? t("1 submission from a local test site (localhost) is left out.")
                            : t("{n} submissions from local test sites (localhost) are left out.", { n: formatNumber(data.devExcluded) })}</>}
                    </p>
                    <ul className="tw-m-0 tw-p-0 tw-list-none tw-grid tw-gap-x-6 tw-gap-y-3 md:tw-grid-cols-2">
                        {observed.map((x) => (
                            <li key={x.feature} className="tw-grid tw-text-sm">
                                <span className="tw-flex tw-justify-between tw-gap-3">
                                    <span className="tw-text-text-primary">{reasonLabel(x.feature)}</span>
                                    <span className="tw-tabular-nums">{formatPercent(data.checked ? (x.total / data.checked) * 100 : null)}</span>
                                </span>
                                <span className="tw-text-xs tw-text-text-muted">
                                    {x.total === 1 ? t("1 submission") : t("{n} submissions", { n: formatNumber(x.total) })}
                                    {" · "}
                                    {t("{blocked} blocked · {spam} marked spam · {notSpam} marked not spam", {
                                        blocked: formatNumber(x.blocked), spam: formatNumber(x.spam), notSpam: formatNumber(x.notSpam),
                                    })}
                                </span>
                            </li>
                        ))}
                    </ul>
                </div>
            )}
        </Card>
    );
}

// A token is redeemed and checked within seconds; give the server this long
// before saying it skipped the check.
const VERIFY_GRACE_MS = 10 * 60 * 1000;

/**
 * Whether a site is set up end to end, all time:
 *   nothing recorded                         → Not installed yet
 *   widget loaded, nobody submitted          → Ready, waiting for first submission
 *   a person submitted, no check 10 min on   → Server isn't checking tokens
 *   tokens are being checked                 → Checking
 * Only submissions that passed or were unsure count as "a person
 * submitted" (lastSolveAt): a bot alone shouldn't raise the warning.
 */
function serverCheck(site) {
    const solveAt = site.lastSolveAt ? Date.parse(site.lastSolveAt) : 0;
    const verifyAt = site.lastVerifiedAt ? Date.parse(site.lastVerifiedAt) : 0;
    if (solveAt > verifyAt && Date.now() - solveAt > VERIFY_GRACE_MS) {
        return { tone: "warning", icon: "alert-triangle", label: t("Server isn't checking tokens"),
            title: t("A form was sent with a token, but your server never checked it. Until it does, spam still gets through.") };
    }
    if (verifyAt) return { tone: "success", icon: "check-circle", label: t("Checking") };
    if (site.widgetSeenAt || solveAt || site.tokens > 0) {
        return { tone: "info", icon: "clock", label: t("Ready, waiting for first submission"),
            title: t("The widget is live on the site. Nobody has sent the form yet.") };
    }
    return { tone: "neutral", icon: "minus-circle", label: t("Not installed yet"), install: true };
}

/** From the first day with submissions (at least a week), so a new setup isn't a month of empty bars. */
function fromFirstData(days, minDays = 7) {
    const first = days.findIndex((d) => d.passed + d.blocked > 0);
    if (first <= 0) return days;
    return days.slice(Math.min(first, Math.max(0, days.length - minDays)));
}

export default function ShieldOverview() {
    document.title = `${t("Overview")} | ${SHIELD_NAME}`;
    const { fromIso, toIso, titleProps } = useShieldRange();
    const { sites, loading: sitesLoading, reload: reloadSites, error: sitesError } = useShieldSites();
    const [scope, setScope] = useShieldScope();
    const [siteId, setSiteId] = useState("");
    const [created, setCreated] = useState(null); // first site's keys, shown before the dashboard
    useEffect(() => { setSiteId(""); setCreated(null); }, [scope]);
    const [data, setData] = useState(null);
    const [error, setError] = useState(null);
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        let cancelled = false;
        setError(null);
        callShield({ query: { view: "overview", from: fromIso, to: toIso, ...(siteId ? { site: siteId } : {}) } })
            .then((d) => requireView(d, "totals"))
            .then((d) => { if (!cancelled) setData(d); })
            .catch((err) => { if (!cancelled) setError(errorMessage(err)); });
        return () => { cancelled = true; };
    }, [fromIso, toIso, siteId, attempt, scope]);

    const title = (
        <StickyPageTitle title={t("Overview")} titleLogo={SHIELD_SYMBOL} {...titleProps}
            toolbar={<span className="shield-toolbar">
                <ScopeSelect />
                {sites.length > 1 && <SiteSelect sites={sites} value={siteId} onChange={setSiteId} />}
            </span>} />
    );

    // First site just made here: its keys and install steps, then the dashboard.
    if (created) {
        return (
            <div style={{ flex: 1, minWidth: 0 }}>
                {title}
                <div className="dashboard-content tw-pb-8">
                    <NewKeysCard site={created.site} secretKey={created.secretKey}
                        doneLabel={t("Go to the overview")} onDone={() => { setCreated(null); setAttempt((n) => n + 1); }} />
                </div>
            </div>
        );
    }

    // The list failed to load: say so — never offer "Protect your first form"
    // to someone whose sites just didn't arrive.
    if (sitesError) {
        return (
            <div style={{ flex: 1, minWidth: 0 }}>
                {title}
                <div className="dashboard-content tw-pb-8"><SitesLoadError error={sitesError} onRetry={reloadSites} /></div>
            </div>
        );
    }

    // First visit: name the site and its domains, get the keys, here.
    if (!sitesLoading && !sites.length) {
        return (
            <div style={{ flex: 1, minWidth: 0 }}>
                {title}
                <div className="dashboard-content tw-pb-8">
                    <p className="settings-subpage__intro">
                        {t("Add a site to get its keys, put the widget in the form, and check each submission on your server. Visitors see no puzzles and get no cookies.")}
                    </p>
                    {canManageKeys(scope) ? (
                        <AddSiteCard first title={t("Protect your first form")}
                            onCreated={(c) => { setCreated(c); reloadSites(); }} />
                    ) : (
                        <EmptyState icon="shield-ban" title={t("No sites in this organisation yet")}
                            message={t("An admin can add one, or switch to Personal to create your own keys.")}
                            action={{ label: t("Switch to Personal"), onClick: () => setScope("personal") }} />
                    )}
                </div>
            </div>
        );
    }

    const totals = data?.totals;
    const loading = !data && !error;
    const allDays = data ? fillDays(data.daily, data.range?.from || fromIso, data.range?.to || toIso) : [];
    const days = fromFirstData(allDays);
    const reasonTotal = (data?.reasons || []).reduce((n, r) => n + r.count, 0);

    return (
        <div style={{ flex: 1, minWidth: 0 }}>
            {title}
            <div className="dashboard-content tw-pb-8">
                {error ? <ErrorState title={t("Couldn't load spam protection")} message={error} onRetry={() => setAttempt((n) => n + 1)} /> : <>
                    <div className="tw-grid tw-gap-3 tw-grid-cols-2 lg:tw-grid-cols-4 tw-mb-4">
                        <KpiTile loading={loading} label={t("Submissions checked")} value={formatNumber(totals?.checked)} hint={t("Verified by your server")} />
                        <KpiTile loading={loading} label={t("Passed")} value={formatNumber(totals?.passed)}
                            hint={totals?.spam ? t("{n} marked as spam", { n: formatNumber(totals.spam) }) : undefined} />
                        <KpiTile loading={loading} label={t("Blocked")} value={formatNumber(totals?.blocked)}
                            hint={totals?.notSpam ? t("{n} marked as not spam", { n: formatNumber(totals.notSpam) }) : undefined} />
                        <KpiTile loading={loading} label={t("Blocked share")} value={formatPercent(blockRate(totals?.passed || 0, totals?.blocked || 0))}
                            noData={totals && !totals.checked ? t("No submissions in this period") : undefined} />
                    </div>

                    <div className="tw-grid tw-gap-4 xl:tw-grid-cols-[2fr_1fr] tw-mb-4">
                        <Card title={t("Submissions per day")}
                            description={days.length < allDays.length ? t("From {date}, the first day with submissions.", { date: formatDate(`${days[0].date}T12:00:00Z`, { day: "numeric", month: "short" }) }) : undefined}>
                            {loading ? <div style={{ height: 250 }} /> : <DailyChart days={days} />}
                        </Card>
                        <Card title={t("Why submissions were blocked")} description={t("One submission can have several reasons.")}>
                            {!data?.reasons?.length ? (
                                <EmptyState compact icon="check-circle" title={t("Nothing blocked")} message={t("No blocked submissions in this period.")} />
                            ) : (
                                <ul className="tw-m-0 tw-p-0 tw-list-none tw-grid tw-gap-3">
                                    {data.reasons.map((r) => (
                                        <li key={r.reason} className="tw-grid tw-gap-1">
                                            <span className="tw-flex tw-justify-between tw-gap-3 tw-text-sm">
                                                <span className="tw-text-text-secondary">{reasonLabel(r.reason)}</span>
                                                <span className="tw-text-text-primary tw-tabular-nums">{formatNumber(r.count)}</span>
                                            </span>
                                            {r.notSpam > 0 && (
                                                <span className="tw-text-xs tw-text-text-muted">
                                                    {t("{n} of these marked as not spam", { n: formatNumber(r.notSpam) })}
                                                </span>
                                            )}
                                            <span aria-hidden="true" className="tw-block tw-h-1.5 tw-rounded-full tw-bg-bg-sunken">
                                                <span className="tw-block tw-h-full tw-rounded-full" style={{ width: `${(r.count / reasonTotal) * 100}%`, background: "rgb(var(--c-data-3))" }} />
                                            </span>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </Card>
                    </div>

                    <ContactsSummaryCard fromIso={fromIso} toIso={toIso} siteId={siteId} attempt={attempt} />

                    <LearnedCard siteId={siteId} scope={scope} attempt={attempt} />

                    <div className="tw-grid tw-gap-4 xl:tw-grid-cols-[2fr_1fr] tw-mb-4">
                        <HealthCard siteId={siteId} fromIso={fromIso} toIso={toIso} attempt={attempt} scope={scope} />
                        <UsageCard usage={data?.usage} />
                    </div>

                    <Card title={t("Sites")} padding="none">
                        <Table
                            caption={t("Spam protection per site")}
                            loading={loading}
                            rows={data?.sites || []}
                            getRowKey={(s) => s.id}
                            columns={[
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
                                { key: "passed", header: t("Passed"), align: "right", render: (s) => formatNumber(s.passed) },
                                { key: "blocked", header: t("Blocked"), align: "right", render: (s) => formatNumber(s.blocked) },
                                { key: "rate", header: t("Blocked share"), align: "right", hideOnMobile: true, render: (s) => formatPercent(blockRate(s.passed, s.blocked)) },
                                {
                                    key: "check", header: t("Server check"),
                                    render: (s) => {
                                        const c = serverCheck(s);
                                        return (
                                            <span className="tw-inline-flex tw-items-center tw-gap-2 tw-whitespace-nowrap">
                                                <Badge tone={c.tone} icon={c.icon} title={c.title}>{c.label}</Badge>
                                                {c.install && <Link to="/shield/install" className="tw-text-xs">{t("Install")}</Link>}
                                            </span>
                                        );
                                    },
                                },
                                { key: "last", header: t("Last checked"), hideOnMobile: true, render: (s) => (s.lastVerifiedAt ? formatDate(s.lastVerifiedAt, { dateStyle: "medium", timeStyle: "short" }) : t("Never")) },
                            ]}
                            empty={{ title: t("No sites yet"), message: t("Add one under Sites & keys.") }}
                        />
                    </Card>
                </>}
            </div>
        </div>
    );
}
