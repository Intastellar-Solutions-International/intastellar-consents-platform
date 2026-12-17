// Domains (/consents/domains): every domain of the organisation in one table —
// whether the banner is live (when it last loaded), whether the domain is
// verified, its compliance status from the latest scan — with search and
// filters, the way to add a domain, and links into each domain's dashboard,
// compliance report and analytics. Compliance comes from the same per-domain
// check as Compliance overview → All domains (checkDomain).
import punycode from "punycode";
import API from "../../API/api";
import StickyPageTitle from "../../Components/Header/Sticky";
import { Badge, Button, Drawer, FilterBar, FilterSearch, FilterSelect, KpiTile, SiteIcon, Table } from "../../Components/ui";
import { fetchJsonWithTimeout } from "../../Functions/fetchWithTimeout.js";
import { formatDate, formatNumber, formatRelativeTime } from "../../Functions/format.js";
import { combineDomainCompliance, mapWithLimit } from "../../Functions/allDomainsCompliance.js";
import { dashboardPath, reportsPath, analyticsPath } from "../../Functions/domainPathSegments.js";
import { domainKey } from "../../Functions/domainVerification.js";
import useDomainVerification from "../../Functions/useDomainVerification.js";
import useDomainList from "./useDomainList.js";
import useDomainAliases from "../../Functions/useDomainAliases.js";
import { foldDomainList, suggestMerges, saveDomainAliases, removeDomainAlias, dismissedSuggestions, dismissSuggestion } from "../../Functions/domainAliases.js";
import { checkDomain } from "../Compliance/AllDomainsCompliance.js";
import { cmpSlug } from "../../Functions/cmpPlatform.js";
import Authentication from "../../Authentication/Auth.js";
import appStorage from "../../Functions/storage.js";
import { redirectToLogin } from "../../Functions/session.js";
import { t } from "../../i18n/index.js";

const { useState, useEffect, useMemo } = React;
const toUnicode = (d) => { try { return punycode.toUnicode(d); } catch { return d; } };
const Link = window.ReactRouterDOM.Link;
const useParams = window.ReactRouterDOM.useParams;
const useHistory = window.ReactRouterDOM.useHistory;

const DAY = 864e5;
const PARALLEL_CHECKS = 6;

const onLoginExpired = () => {
    appStorage.removeItem("globals");
    redirectToLogin();
};

/** Banner status from when it last loaded on the site. */
export function bannerStatus(lastSeen, now = Date.now()) {
    if (!lastSeen) return { key: "never", tone: "neutral", icon: "info", label: t("Not seen yet") };
    const age = now - lastSeen.getTime();
    if (age <= 2 * DAY) return { key: "live", tone: "success", icon: "check-circle", label: t("Live") };
    if (age <= 14 * DAY) return { key: "quiet", tone: "warning", icon: "alert-triangle", label: t("Quiet") };
    return { key: "down", tone: "danger", icon: "alert-octagon", label: t("Not seen") };
}

const LEVEL = {
    critical: { tone: "danger", icon: "alert-octagon", label: "Critical" },
    attention: { tone: "warning", icon: "alert-triangle", label: "Needs attention" },
    healthy: { tone: "success", icon: "check-circle", label: "Healthy" },
    unknown: { tone: "neutral", icon: "info", label: "No usable scan" },
    failed: { tone: "neutral", icon: "info", label: "Couldn't check" },
};
const VERIFY = {
    verified: { tone: "success", icon: "check-circle", label: "Verified" },
    expired: { tone: "warning", icon: "alert-triangle", label: "Verification expired" },
    unverified: { tone: "warning", icon: "alert-triangle", label: "Not verified" },
    none: { tone: "neutral", icon: "info", label: "Not verified" },
};

const FILTERS = [
    { value: "all", label: "All domains" },
    { value: "attention", label: "Needs attention" },
    { value: "banner", label: "Banner not live" },
    { value: "compliance", label: "Compliance issues" },
    { value: "verification", label: "Not verified" },
];

/** Anything about the domain that wants a look: the filter "Needs attention" and the KPI. */
export function needsAttention(d) {
    return d.banner.key !== "live" || d.level === "critical" || d.level === "attention" || (d.verify != null && d.verify !== "verified");
}

/**
 * One site's other addresses: remove one, or add a domain from the list as
 * another address of this site (an address that has aliases itself can't be).
 */
function AddressesPanel({ site, list, aliasRows }) {
    const [adding, setAdding] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(null);
    const own = site.aliases || [];
    const mains = new Set(aliasRows.map((r) => r.main));
    const candidates = list.filter((d) => {
        const k = domainKey(d.ascii);
        return k !== domainKey(site.ascii) && !own.includes(k) && !mains.has(k);
    });
    const run = async (fn) => {
        setBusy(true); setError(null);
        try { await fn(); } catch (e) { setError(e.message); }
        setBusy(false);
    };
    return (
        <div className="tw-flex tw-flex-col tw-gap-4">
            <p className="tw-m-0 tw-text-sm tw-text-text-secondary">
                {t("Other addresses of the same website. They show as one domain everywhere, and opening one of them opens {main}. Consent, scans and verification belong to {main}.", { main: site.domain })}
            </p>
            {own.length === 0 ? (
                <p className="tw-m-0 tw-text-sm tw-text-text-muted">{t("No other addresses yet.")}</p>
            ) : (
                <ul className="tw-m-0 tw-p-0 tw-list-none tw-flex tw-flex-col tw-gap-2">
                    {own.map((a) => (
                        <li key={a} className="tw-flex tw-items-center tw-justify-between tw-gap-3 tw-p-2 tw-rounded-md tw-border tw-border-solid tw-border-border">
                            <span className="tw-text-sm tw-text-text-primary">{toUnicode(a)}</span>
                            <Button size="sm" variant="ghost" icon="x" disabled={busy} onClick={() => run(() => removeDomainAlias(a))}>{t("Remove")}</Button>
                        </li>
                    ))}
                </ul>
            )}
            {candidates.length > 0 && (
                <div className="tw-flex tw-flex-wrap tw-items-end tw-gap-2">
                    <FilterSelect label={t("Add an address")} value={adding} onChange={setAdding}
                        options={[{ value: "", label: t("Choose a domain…") }, ...candidates.map((d) => ({ value: d.ascii, label: d.domain }))]} />
                    <Button size="sm" variant="secondary" icon="plus" disabled={busy || !adding}
                        onClick={() => run(async () => { await saveDomainAliases(site.ascii, [...own, adding]); setAdding(""); })}>
                        {t("Add")}
                    </Button>
                </div>
            )}
            {error && <p role="alert" className="tw-m-0 tw-text-sm tw-text-danger-text">{error}</p>}
        </div>
    );
}

/** "These look like one website" — merge, or never ask again for this domain. */
function MergeSuggestion({ suggestion, byKey }) {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(null);
    const main = byKey.get(suggestion.main);
    const names = suggestion.aliases.map((a) => byKey.get(a)?.domain || toUnicode(a));
    const merge = async () => {
        setBusy(true); setError(null);
        try { await saveDomainAliases(suggestion.main, suggestion.aliases); } catch (e) { setError(e.message); setBusy(false); }
    };
    return (
        <div className="tw-flex tw-flex-wrap tw-items-center tw-gap-3 tw-p-4 tw-rounded-xl tw-bg-bg-raised tw-border tw-border-solid tw-border-border-subtle">
            {main && <SiteIcon src={main.icon} name={main.company || main.domain} size={24} />}
            <div className="tw-flex tw-flex-col tw-gap-1 tw-min-w-0 tw-flex-1">
                <strong className="tw-text-sm tw-text-text-primary">{t("One website under several addresses?")}</strong>
                <span className="tw-text-sm tw-text-text-secondary">
                    {t("{names} look like other addresses of {main}", { names: names.join(", "), main: main?.domain || toUnicode(suggestion.main) })}
                    {" — "}{suggestion.reason === "analytics" ? t("Analytics already counts them as the same site.") : t("same name and icon.")}
                </span>
                {error && <span role="alert" className="tw-text-sm tw-text-danger-text">{error}</span>}
            </div>
            <div className="tw-flex tw-gap-2">
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => dismissSuggestion(suggestion.main)}>{t("Not the same")}</Button>
                <Button size="sm" variant="primary" icon="check" loading={busy} onClick={merge}>{t("Merge into {main}", { main: main?.domain || toUnicode(suggestion.main) })}</Button>
            </div>
        </div>
    );
}

export default function Domains() {
    document.title = "Domains | Intastellar Consents";
    const { id } = useParams();
    const history = useHistory();
    const addDomain = () => history.push("/settings/add-domain");
    const platform = cmpSlug(id);
    const verifyPath = `/${platform}/domains/verify`;
    const api = API[platform];
    const orgId = Authentication.getOrganisation();

    const { list, error: listError, reload: reloadList } = useDomainList(platform);
    // One row per website: other addresses (aliases) fold into their main domain
    const { aliases: aliasRows, suggestions: serverSuggestions, tick: aliasTick } = useDomainAliases();
    const sites = useMemo(() => (list ? foldDomainList(list, aliasRows) : null), [list, aliasRows]);
    const sitesKey = sites ? sites.map((d) => d.ascii).join(",") : "";
    const byKey = useMemo(() => new Map((list || []).map((d) => [domainKey(d.ascii), d])), [list]);
    const merges = useMemo(() => (list ? suggestMerges(list, aliasRows, serverSuggestions, dismissedSuggestions()) : []), [list, aliasRows, serverSuggestions, aliasTick]);
    const [addressesOf, setAddressesOf] = useState(null);
    const { statuses: verification } = useDomainVerification(sites ? sites.map((d) => d.ascii) : null, orgId);
    const [compliance, setCompliance] = useState(null);
    const [checked, setChecked] = useState(0);
    const [query, setQuery] = useState("");
    const [filter, setFilter] = useState("all");
    const [sort, setSort] = useState({ key: "domain", direction: "asc" });

    // Compliance per domain, a few at a time
    useEffect(() => {
        if (!sites?.length || !api?.getPreConsentTransfers || !api?.vendorCompliance) return undefined;
        const ac = new AbortController();
        setCompliance(null); setChecked(0);
        (async () => {
            const vendors = await fetchJsonWithTimeout(api.vendorCompliance.url, { headers: { ...api.vendorCompliance.headers } }, { signal: ac.signal, onLoginExpired }).catch(() => null);
            const rows = await mapWithLimit(sites.map((d) => d.domain), PARALLEL_CHECKS, async (domain) => {
                const row = await checkDomain(api, domain, vendors?.records || {}, ac.signal);
                if (!ac.signal.aborted) setChecked((n) => n + 1);
                return row;
            });
            if (!ac.signal.aborted) setCompliance(new Map(combineDomainCompliance(rows).domains.map((d) => [d.domain, d])));
        })().catch(() => { if (!ac.signal.aborted) setCompliance(new Map()); });
        return () => ac.abort();
    }, [sitesKey]);

    const rows = useMemo(() => (sites || []).map((d) => {
        const c = compliance?.get(d.domain);
        return {
            ...d,
            banner: bannerStatus(d.lastSeen),
            level: c ? c.level : null,
            issues: c?.count ?? null,
            scannedAt: c?.scannedAt || null,
            // null while the server's status loads
            verify: verification ? (verification.get(domainKey(d.ascii))?.type || "none") : null,
        };
    }), [sites, compliance, verification]);

    const kpis = useMemo(() => ({
        total: rows.length,
        live: rows.filter((r) => r.banner.key === "live").length,
        issues: compliance ? rows.filter((r) => r.level === "critical" || r.level === "attention").length : null,
        attention: compliance ? rows.filter(needsAttention).length : null,
    }), [rows, compliance]);

    const shown = useMemo(() => {
        const q = query.trim().toLowerCase();
        const pass = {
            all: () => true,
            attention: needsAttention,
            banner: (r) => r.banner.key !== "live",
            compliance: (r) => r.level === "critical" || r.level === "attention",
            verification: (r) => r.verify != null && r.verify !== "verified",
        }[filter] || (() => true);
        const levelRank = { critical: 0, attention: 1, failed: 2, unknown: 3, healthy: 4 };
        const bannerRank = { down: 0, never: 1, quiet: 2, live: 3 };
        const value = {
            domain: (r) => (r.company || r.domain).toLowerCase(),
            banner: (r) => bannerRank[r.banner.key] * 1e13 - (r.lastSeen?.getTime() || 0),
            level: (r) => levelRank[r.level] ?? 9,
            installed: (r) => r.installed?.getTime() || 0,
        }[sort.key];
        const dir = sort.direction === "asc" ? 1 : -1;
        return rows
            .filter((r) => pass(r) && (!q || r.domain.toLowerCase().includes(q) || (r.company || "").toLowerCase().includes(q)))
            .sort((a, b) => { const x = value(a), y = value(b); return x < y ? -dir : x > y ? dir : 0; });
    }, [rows, query, filter, sort]);

    const changeSort = (key) => setSort((s) => (s.key === key ? { key, direction: s.direction === "asc" ? "desc" : "asc" } : { key, direction: key === "installed" ? "desc" : "asc" }));
    const linkClass = "tw-text-accent-strong tw-font-semibold tw-no-underline hover:tw-underline focus-visible:tw-outline-none focus-visible:tw-shadow-focus tw-rounded-sm";

    const columns = [
        {
            key: "domain", header: t("Domain"), sortable: true,
            render: (r) => (
                <div className="tw-flex tw-items-center tw-gap-3 tw-min-w-0">
                    <SiteIcon src={r.icon} name={r.company || r.domain} size={24} />
                    <div className="tw-flex tw-flex-col tw-min-w-0">
                        <Link to={dashboardPath(platform, r.domain)} className={linkClass}>{r.company || r.domain}</Link>
                        {r.company && <span className="tw-text-xs tw-text-text-muted">{r.domain}</span>}
                        {r.aliases?.length > 0 && (
                            <button type="button" className="tw-p-0 tw-border-0 tw-bg-transparent tw-text-left tw-text-xs tw-text-text-muted tw-cursor-pointer hover:tw-text-text-primary"
                                title={r.aliases.map(toUnicode).join(", ")} onClick={() => setAddressesOf(r.ascii)}>
                                {t("+{count} addresses", { count: formatNumber(r.aliases.length) })}
                            </button>
                        )}
                    </div>
                </div>
            ),
        },
        {
            key: "banner", header: t("Banner"), sortable: true,
            render: (r) => (
                <div className="tw-flex tw-flex-col tw-gap-1">
                    <Badge tone={r.banner.tone} icon={r.banner.icon}>{r.banner.label}</Badge>
                    {r.lastSeen && <span className="tw-text-xs tw-text-text-muted" title={formatDate(r.lastSeen, { dateStyle: "medium", timeStyle: "short" })}>{t("last loaded {when}", { when: formatRelativeTime(r.lastSeen) })}</span>}
                </div>
            ),
        },
        {
            key: "level", header: t("Compliance"), sortable: true,
            render: (r) => r.level == null
                ? <span className="tw-text-xs tw-text-text-muted">{t("Checking…")}</span>
                : (
                    <div className="tw-flex tw-flex-col tw-gap-1">
                        <Link to={`${reportsPath(platform, r.domain, "/compliance")}#open-issues`} className="tw-no-underline">
                            <Badge tone={LEVEL[r.level].tone} icon={LEVEL[r.level].icon}>{t(LEVEL[r.level].label)}</Badge>
                        </Link>
                        <span className="tw-text-xs tw-text-text-muted">
                            {r.issues ? t("{count} open issues", { count: formatNumber(r.issues) }) : null}
                            {r.issues && r.scannedAt ? " · " : null}
                            {r.scannedAt ? t("scanned {date}", { date: formatDate(r.scannedAt) }) : null}
                        </span>
                    </div>
                ),
        },
        {
            key: "verify", header: t("Verification"), hideOnMobile: true,
            render: (r) => {
                if (r.verify == null) return <span className="tw-text-xs tw-text-text-muted">{t("Checking…")}</span>;
                const v = VERIFY[r.verify] || VERIFY.none;
                return (
                    <Link to={`${verifyPath}?domain=${encodeURIComponent(r.ascii)}`} className="tw-no-underline">
                        <Badge tone={v.tone} icon={v.icon}>{t(v.label)}</Badge>
                    </Link>
                );
            },
        },
        {
            key: "installed", header: t("Installed"), sortable: true, hideOnMobile: true,
            render: (r) => (r.installed ? formatDate(r.installed) : "—"),
        },
        {
            key: "open", header: t("Open"), hideOnMobile: true,
            render: (r) => (
                <div className="tw-flex tw-flex-wrap tw-gap-3 tw-text-sm">
                    <Link to={reportsPath(platform, r.domain, "/user-consents")} className={linkClass}>{t("Audit log")}</Link>
                    <Link to={analyticsPath(r.domain)} className={linkClass}>{t("Analytics")}</Link>
                    <a href={`https://${r.ascii}`} target="_blank" rel="noopener noreferrer" className={linkClass}>{t("Website")} ↗</a>
                    <button type="button" className={`${linkClass} tw-p-0 tw-border-0 tw-bg-transparent tw-cursor-pointer`} onClick={() => setAddressesOf(r.ascii)}>{t("Addresses")}</button>
                </div>
            ),
        },
    ];

    return (
        <div style={{ flex: "1", minWidth: 0 }}>
            <StickyPageTitle
                title={t("Domains")}
                toolbar={
                    <div className="tw-flex tw-gap-2">
                        <Button variant="secondary" size="sm" icon="check-circle" onClick={() => history.push(verifyPath)}>{t("Verify domains")}</Button>
                        <Button variant="primary" size="sm" icon="plus" onClick={addDomain}>{t("Add domain")}</Button>
                    </div>
                }
            />
            <main className="dashboard-content">
                <div className="tw-flex tw-flex-col tw-gap-4">
                    <p className="tw-m-0 tw-text-sm tw-text-text-secondary">
                        {t("Every domain with the Intastellar banner, whether it's live, verified and compliant. Click a domain for its dashboard.")}
                    </p>

                    <div className="tw-grid tw-gap-3 tw-grid-cols-2 lg:tw-grid-cols-4">
                        <KpiTile label={t("Domains")} value={list ? formatNumber(kpis.total) : null} loading={!list && !listError} />
                        <KpiTile label={t("Banner live")} value={list ? `${formatNumber(kpis.live)} / ${formatNumber(kpis.total)}` : null}
                            hint={t("Loaded on the site in the last 2 days")} loading={!list && !listError} />
                        <KpiTile label={t("With compliance issues")} value={kpis.issues == null ? null : formatNumber(kpis.issues)}
                            hint={kpis.issues == null && sites ? t("Checking {done} of {total}…", { done: formatNumber(checked), total: formatNumber(sites.length) }) : null}
                            loading={!list && !listError} />
                        <KpiTile label={t("Need attention")} value={kpis.attention == null ? null : formatNumber(kpis.attention)}
                            hint={t("Banner not live, compliance issues or not verified")} loading={!list && !listError} />
                    </div>

                    {merges.map((m) => <MergeSuggestion key={m.main} suggestion={m} byKey={byKey} />)}

                    <FilterBar resultCount={list ? shown.length : null} activeCount={(filter !== "all" ? 1 : 0) + (query.trim() ? 1 : 0)}
                        onClear={() => { setFilter("all"); setQuery(""); }}>
                        <FilterSearch label={t("Search")} value={query} onChange={setQuery} placeholder={t("Domain or company")} />
                        <FilterSelect label={t("Show")} value={filter} onChange={setFilter} options={FILTERS.map((f) => ({ value: f.value, label: t(f.label) }))} />
                    </FilterBar>

                    <Table
                        caption={t("Domains")}
                        columns={columns}
                        rows={shown}
                        getRowKey={(r) => r.ascii}
                        sort={sort}
                        onSortChange={changeSort}
                        loading={!list && !listError}
                        error={listError ? { message: listError, onRetry: reloadList } : null}
                        empty={list && list.length === 0
                            ? { title: t("No domains yet"), message: t("Add your first domain to install the banner."), action: <Button variant="primary" size="sm" icon="plus" onClick={addDomain}>{t("Add domain")}</Button> }
                            : { title: t("No results"), message: t("Nothing matches the current filters.") }}
                    />
                </div>
            </main>

            <Drawer open={!!addressesOf} onClose={() => setAddressesOf(null)} width="md"
                title={addressesOf ? t("Addresses of {domain}", { domain: rows.find((r) => r.ascii === addressesOf)?.domain || toUnicode(addressesOf) }) : ""}>
                {addressesOf && rows.find((r) => r.ascii === addressesOf) && (
                    <AddressesPanel site={rows.find((r) => r.ascii === addressesOf)} list={list || []} aliasRows={aliasRows} />
                )}
            </Drawer>
        </div>
    );
}
