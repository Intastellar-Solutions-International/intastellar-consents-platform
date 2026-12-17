// Verify domains (/consents/domains/verify): proves the organisation controls
// each of its domains. Every domain with its status from the server
// (verified, expired, not verified) and when it needs checking again; a
// domain opens a panel with its code — as a <meta> tag or in the banner's
// config — and "Check now". Used to live in Settings → Workspaces, but a
// domain belongs to the organisation, not to a workspace.
import punycode from "punycode";
import StickyPageTitle from "../../Components/Header/Sticky";
import { Badge, Button, Drawer, FilterBar, FilterSearch, FilterSelect, KpiTile, SiteIcon, Table } from "../../Components/ui";
import { formatDate, formatNumber } from "../../Functions/format.js";
import { checkDomainVerification, domainKey } from "../../Functions/domainVerification.js";
import useDomainVerification from "../../Functions/useDomainVerification.js";
import { cmpSlug } from "../../Functions/cmpPlatform.js";
import Authentication from "../../Authentication/Auth.js";
import useDomainList from "./useDomainList.js";
import useDomainAliases from "../../Functions/useDomainAliases.js";
import { foldDomainList } from "../../Functions/domainAliases.js";
import { t } from "../../i18n/index.js";

const { useState, useMemo } = React;
const Link = window.ReactRouterDOM.Link;
const useParams = window.ReactRouterDOM.useParams;

const STATUS = {
    verified: { tone: "success", icon: "check-circle", label: "Verified", rank: 3 },
    expired: { tone: "warning", icon: "alert-triangle", label: "Verification expired", rank: 1 },
    unverified: { tone: "danger", icon: "alert-octagon", label: "Not verified", rank: 0 },
    none: { tone: "danger", icon: "alert-octagon", label: "Not verified", rank: 0 },
};
const SOON_DAYS = 3;

/** "verified" that needs checking again within a few days counts as due. */
export function verifyState(v) {
    if (!v) return "none";
    if (v.type === "verified" && v.daysLeft != null && v.daysLeft <= SOON_DAYS) return "due";
    return v.type;
}

function CopyLine({ text }) {
    const [copied, setCopied] = useState(false);
    return (
        <div className="tw-flex tw-items-start tw-gap-2 tw-p-3 tw-rounded-md tw-bg-bg-sunken tw-border tw-border-solid tw-border-border">
            <code className="tw-flex-1 tw-min-w-0 tw-text-xs tw-break-all tw-text-text-primary">{text}</code>
            <Button size="sm" variant="ghost" icon={copied ? "check" : "copy"}
                onClick={() => navigator.clipboard?.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })}>
                {copied ? t("Copied") : t("Copy")}
            </Button>
        </div>
    );
}

/** One domain: its status, the code to add, and "Check now". */
function VerifyPanel({ row, orgId, onChecked }) {
    const [pending, setPending] = useState(false);
    const [result, setResult] = useState(null);
    const record = row.verification?.record;
    const token = record?.token || "";
    const s = STATUS[row.verification?.type] || STATUS.none;
    const check = async () => {
        setPending(true); setResult(null);
        // The form the server's record was made with (cykelfærgen.dk or xn--…)
        const r = await checkDomainVerification(record?.domain || row.ascii, orgId)
            .catch(() => ({ success: false, message: t("The check couldn't be run. Try again.") }));
        setPending(false); setResult(r);
        onChecked();
    };
    return (
        <div className="tw-flex tw-flex-col tw-gap-5">
            <div className="tw-flex tw-flex-col tw-gap-1">
                <Badge tone={s.tone} icon={s.icon}>{t(s.label)}</Badge>
                {record?.verifiedAt && <p className="tw-m-0 tw-text-sm tw-text-text-secondary">{t("Verified on {date}.", { date: formatDate(record.verifiedAt) })}</p>}
                {record?.nextVerificationDue && <p className="tw-m-0 tw-text-sm tw-text-text-secondary">{t("Checked again by {date} — keep the code on the site.", { date: formatDate(record.nextVerificationDue) })}</p>}
            </div>

            <section className="tw-flex tw-flex-col tw-gap-2">
                <h3 className="tw-m-0 tw-text-sm tw-font-semibold tw-text-text-primary">{t("1. Add the code to {domain}", { domain: row.domain })}</h3>
                <p className="tw-m-0 tw-text-sm tw-text-text-secondary">{t("Either as a meta tag in the <head> of the home page:")}</p>
                <CopyLine text={`<meta name="intastellar-verification" content="${token}">`} />
                <p className="tw-m-0 tw-text-sm tw-text-text-secondary">{t("…or in the Intastellar banner's configuration:")}</p>
                <CopyLine text={`window.INTA = { verification: "${token}" };`} />
            </section>

            <section className="tw-flex tw-flex-col tw-gap-2">
                <h3 className="tw-m-0 tw-text-sm tw-font-semibold tw-text-text-primary">{t("2. Publish, then check")}</h3>
                <p className="tw-m-0 tw-text-sm tw-text-text-secondary">{t("We load the home page and look for the code. It has to stay there: the domain is checked again every 14 days.")}</p>
                <div><Button variant="primary" icon="check-circle" loading={pending} onClick={check}>{pending ? t("Checking…") : t("Check now")}</Button></div>
                {result && (
                    <p role="status" className={`tw-m-0 tw-text-sm ${result.success ? "tw-text-success" : "tw-text-danger-text"}`}>
                        {result.success ? t("Verified. Thanks!") : (result.message || t("The code wasn't found on the home page yet."))}
                    </p>
                )}
            </section>
        </div>
    );
}

export default function VerifyDomains() {
    document.title = "Verify domains | Intastellar Consents";
    const { id } = useParams();
    const platform = cmpSlug(id);
    const orgId = Authentication.getOrganisation();
    const { list: allDomains, error, reload: reloadList } = useDomainList(platform);
    // Only main domains are verified; their other addresses are covered by them
    const { aliases: aliasRows } = useDomainAliases();
    const list = useMemo(() => (allDomains ? foldDomainList(allDomains, aliasRows) : null), [allDomains, aliasRows]);
    const { statuses, reload } = useDomainVerification(list ? list.map((d) => d.ascii) : null, orgId);
    const [openKey, setOpenKey] = useState(() => {
        try { const q = new URLSearchParams(window.location.search).get("domain"); return q ? domainKey(q) : null; } catch { return null; }
    });
    const [query, setQuery] = useState("");
    const [filter, setFilter] = useState("all");
    const [sort, setSort] = useState({ key: "status", direction: "asc" });
    const [bulk, setBulk] = useState(null);

    const rows = useMemo(() => (list || []).map((d) => {
        const verification = statuses?.get(domainKey(d.ascii)) || null;
        return { ...d, key: domainKey(d.ascii), verification, state: statuses ? verifyState(verification) : null };
    }), [list, statuses]);

    const counts = useMemo(() => ({
        total: rows.length,
        verified: rows.filter((r) => r.state === "verified" || r.state === "due").length,
        due: rows.filter((r) => r.state === "due" || r.state === "expired").length,
        missing: rows.filter((r) => r.state === "none" || r.state === "unverified").length,
    }), [rows]);

    const shown = useMemo(() => {
        const q = query.trim().toLowerCase();
        const pass = {
            all: () => true,
            todo: (r) => r.state !== "verified",
            verified: (r) => r.state === "verified" || r.state === "due",
        }[filter];
        const rank = (r) => (r.state === "due" ? 2 : (STATUS[r.state] || STATUS.none).rank);
        const val = {
            status: rank,
            domain: (r) => (r.company || r.domain).toLowerCase(),
            next: (r) => (r.verification?.record?.nextVerificationDue ? Date.parse(r.verification.record.nextVerificationDue) : Infinity),
        }[sort.key];
        const dir = sort.direction === "asc" ? 1 : -1;
        return rows.filter((r) => pass(r) && (!q || r.domain.toLowerCase().includes(q) || (r.company || "").toLowerCase().includes(q)))
            .sort((a, b) => { const x = val(a), y = val(b); return x < y ? -dir : x > y ? dir : 0; });
    }, [rows, query, filter, sort]);

    // "Check all": every domain that isn't verified, one after the other
    const checkAll = async () => {
        const todo = rows.filter((r) => r.state !== "verified");
        let ok = 0;
        setBulk({ done: 0, total: todo.length, ok: 0 });
        for (const [i, r] of todo.entries()) {
            const res = await checkDomainVerification(r.verification?.record?.domain || r.ascii, orgId).catch(() => null);
            if (res?.success) ok += 1;
            setBulk({ done: i + 1, total: todo.length, ok });
        }
        reload();
    };

    const open = rows.find((r) => r.key === openKey) || null;
    const changeSort = (key) => setSort((s) => (s.key === key ? { key, direction: s.direction === "asc" ? "desc" : "asc" } : { key, direction: "asc" }));
    const loading = !list && !error;

    const columns = [
        {
            key: "domain", header: t("Domain"), sortable: true,
            render: (r) => (
                <div className="tw-flex tw-items-center tw-gap-3 tw-min-w-0">
                    <SiteIcon src={r.icon} name={r.company || r.domain} size={24} />
                    <div className="tw-flex tw-flex-col tw-min-w-0">
                        <span className="tw-font-semibold tw-text-text-primary">{r.company || r.domain}</span>
                        {r.company && <span className="tw-text-xs tw-text-text-muted">{r.domain}</span>}
                        {r.aliases?.length > 0 && (
                            <span className="tw-text-xs tw-text-text-muted">
                                {t("Also covers {names}", { names: r.aliases.map((a) => { try { return punycode.toUnicode(a); } catch { return a; } }).join(", ") })}
                            </span>
                        )}
                    </div>
                </div>
            ),
        },
        {
            key: "status", header: t("Status"), sortable: true,
            render: (r) => {
                if (r.state == null) return <span className="tw-text-xs tw-text-text-muted">{t("Checking…")}</span>;
                if (r.state === "due") return <Badge tone="warning" icon="clock">{t("Re-check in {days} days", { days: formatNumber(Math.max(0, r.verification.daysLeft)) })}</Badge>;
                const s = STATUS[r.state] || STATUS.none;
                return <Badge tone={s.tone} icon={s.icon}>{t(s.label)}</Badge>;
            },
        },
        {
            key: "verifiedAt", header: t("Verified on"), hideOnMobile: true,
            render: (r) => (r.verification?.record?.verifiedAt ? formatDate(r.verification.record.verifiedAt) : "—"),
        },
        {
            key: "next", header: t("Next check"), sortable: true, hideOnMobile: true,
            render: (r) => (r.verification?.record?.nextVerificationDue ? formatDate(r.verification.record.nextVerificationDue) : "—"),
        },
        {
            key: "action", header: "", align: "right",
            render: (r) => (
                <Button size="sm" variant={r.state === "verified" ? "ghost" : "secondary"} onClick={(e) => { e.stopPropagation(); setOpenKey(r.key); }}>
                    {r.state === "verified" || r.state === "due" ? t("Details") : t("Verify")}
                </Button>
            ),
        },
    ];

    return (
        <div style={{ flex: "1", minWidth: 0 }}>
            <StickyPageTitle
                title={t("Verify domains")}
                toolbar={
                    <Button variant="secondary" size="sm" icon="refresh" loading={bulk && bulk.done < bulk.total} disabled={!statuses || counts.total === counts.verified}
                        onClick={checkAll}>
                        {bulk && bulk.done < bulk.total ? t("Checking {done} of {total}…", { done: formatNumber(bulk.done), total: formatNumber(bulk.total) }) : t("Check all unverified")}
                    </Button>
                }
            />
            <main className="dashboard-content">
                <div className="tw-flex tw-flex-col tw-gap-4">
                    <p className="tw-m-0 tw-text-sm tw-text-text-secondary">
                        {t("Verifying shows your organisation controls a domain: you add a short code to its home page and we look for it. The code has to stay — every domain is checked again every 14 days.")}{" "}
                        <Link to={`/${platform}/domains`} className="tw-text-accent-strong tw-font-semibold tw-no-underline hover:tw-underline">{t("All domains")}</Link>
                    </p>
                    {bulk && bulk.done === bulk.total && (
                        <p role="status" className="tw-m-0 tw-text-sm tw-text-text-secondary">
                            {t("{ok} of {total} domains verified in this check.", { ok: formatNumber(bulk.ok), total: formatNumber(bulk.total) })}
                        </p>
                    )}

                    <div className="tw-grid tw-gap-3 tw-grid-cols-1 sm:tw-grid-cols-3">
                        <KpiTile label={t("Verified")} value={statuses ? `${formatNumber(counts.verified)} / ${formatNumber(counts.total)}` : null} loading={loading || !statuses} />
                        <KpiTile label={t("Re-check due or expired")} value={statuses ? formatNumber(counts.due) : null}
                            hint={t("Within {days} days, or already past", { days: SOON_DAYS })} loading={loading || !statuses} />
                        <KpiTile label={t("Not verified")} value={statuses ? formatNumber(counts.missing) : null} loading={loading || !statuses} />
                    </div>

                    <FilterBar resultCount={list ? shown.length : null} activeCount={(filter !== "all" ? 1 : 0) + (query.trim() ? 1 : 0)}
                        onClear={() => { setFilter("all"); setQuery(""); }}>
                        <FilterSearch label={t("Search")} value={query} onChange={setQuery} placeholder={t("Domain or company")} />
                        <FilterSelect label={t("Show")} value={filter} onChange={setFilter} options={[
                            { value: "all", label: t("All domains") },
                            { value: "todo", label: t("Needs verifying") },
                            { value: "verified", label: t("Verified") },
                        ]} />
                    </FilterBar>

                    <Table
                        caption={t("Verify domains")}
                        columns={columns}
                        rows={shown}
                        getRowKey={(r) => r.key}
                        sort={sort}
                        onSortChange={changeSort}
                        onRowClick={(r) => setOpenKey(r.key)}
                        selectedKey={openKey}
                        loading={loading}
                        error={error ? { message: error, onRetry: reloadList } : null}
                        empty={list && list.length === 0
                            ? { title: t("No domains yet"), message: t("Add your first domain to install the banner.") }
                            : { title: t("No results"), message: t("Nothing matches the current filters.") }}
                    />
                </div>
            </main>

            <Drawer open={!!open} onClose={() => setOpenKey(null)} title={open ? t("Verify {domain}", { domain: open.domain }) : ""} width="md">
                {open && <VerifyPanel row={open} orgId={orgId} onChecked={reload} />}
            </Drawer>
        </div>
    );
}
