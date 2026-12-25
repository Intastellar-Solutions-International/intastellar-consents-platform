import { DomainContext, WorkspaceContext } from "../../App.js";
import useAllDomainsCompliance, { allDomainsOf } from "./useAllDomainsCompliance.js";
import { t } from "../../i18n/index.js";
import { StatusPill } from "../ui/HealthPill.js";
import useDomainHealth from "./useDomainHealth.js";
import useDomainCompliance from "./useDomainCompliance.js";
import { isCombinedOrClearDomain, reportsPath } from "../../Functions/domainPathSegments.js";
import { issueBreakdownText } from "../../Functions/transferCompliance.js";

const { useContext, useMemo } = React;

const LEVEL = {
    critical: { status: "error", word: "Critical" },
    attention: { status: "warning", word: "Needs attention" },
    healthy: { status: "ok", word: "Healthy" },
    unknown: { status: "unknown", word: "Status unknown" },
};
const LOGGING_WORD = { ok: "active", warning: "delayed", error: "no recent consents", unknown: "unknown" };

function issueSummary({ scanned, breakdown }) {
    if (!scanned) return "No cookie scan for this domain yet.";
    return issueBreakdownText(breakdown);
}

/** All domains: the worst level, with how many domains are at it; it read "Unknown" before. */
function AllDomainsPill({ summary }) {
    const platform = localStorage.getItem("platform") || "consents";
    const to = `${reportsPath(platform, null, "/compliance")}`;
    if (!summary) return <StatusPill status="unknown" word={t("Checking all domains…")} to={to} />;
    const { critical, attention, healthy } = summary.levels;
    const notChecked = summary.levels.unknown + summary.levels.failed;
    const title = t("{critical} critical, {attention} need attention, {healthy} healthy, {unchecked} not checked", { critical, attention, healthy, unchecked: notChecked });
    if (critical) return <StatusPill status="error" word={critical === 1 ? t("1 domain critical") : t("{count} domains critical", { count: critical })} title={title} to={to} />;
    if (attention) return <StatusPill status="warning" word={attention === 1 ? t("1 domain needs attention") : t("{count} domains need attention", { count: attention })} title={title} to={to} />;
    if (healthy) return <StatusPill status="ok" word={t("All checked domains healthy")} title={title} to={to} />;
    return <StatusPill status="unknown" word={t("No domain checked yet")} title={title} to={to} />;
}

/** Top-bar status for the selected domain: compliance, and consent logging on its own (new shell only). */
export default function DomainHealthPill() {
    const [currentDomain] = useContext(DomainContext);
    const [workspace] = useContext(WorkspaceContext);
    const checks = useDomainHealth(currentDomain);
    const compliance = useDomainCompliance(currentDomain);
    const combined = isCombinedOrClearDomain(currentDomain);
    const domains = useMemo(() => allDomainsOf(workspace), [workspace]);
    // All domains: how many are critical or need attention (shared with Compliance → All domains)
    const all = useAllDomainsCompliance(localStorage.getItem("platform") || "consents", domains, { enabled: combined });
    if (combined) return <AllDomainsPill summary={all.summary} />;
    const logging = checks?.[0];
    const level = LEVEL[compliance?.level] || LEVEL.unknown;
    const platform = localStorage.getItem("platform") || "consents";
    return (
        <>
            {logging && <StatusPill status={logging.status} word={`Consent logging: ${LOGGING_WORD[logging.status]}`} title={logging.detail} className="shell-logging-pill" />}
            <StatusPill
                status={level.status}
                word={<>{level.word}{compliance?.count > 0 && <span className="shell-issue-count"> · {compliance.count} issue{compliance.count === 1 ? "" : "s"}</span>}</>}
                title={compliance ? issueSummary(compliance) : "Checking the latest scan…"}
                to={`${reportsPath(platform, currentDomain, "/compliance")}#open-issues`}
                onClick={() => document.getElementById("open-issues")?.scrollIntoView({ behavior: "smooth" })}
            />
        </>
    );
}
