// Domain aliases, the pure part (no browser APIs), so tests can import it:
// one key per domain, folding aliases into their main domain, and merge
// suggestions. src/Functions/domainAliases.js wraps it with the cached list.
import punycode from "punycode";

// One key per domain however it's written: lower case, no "www.", ASCII (xn--)
export function domainKey(domain) {
    const d = String(domain || "").trim().toLowerCase().replace(/^www\./, "");
    try { return punycode.toASCII(d); } catch { return d; }
}
const unicode = (d) => { try { return punycode.toUnicode(d); } catch { return d; } };

/** The main domain of an alias (written the way the input was), else the domain itself. */
export function mainOf(domain, list = []) {
    const hit = list.find((r) => r.alias === domainKey(domain));
    if (!hit) return domain;
    return /xn--/.test(String(domain)) ? hit.main : unicode(hit.main);
}

/** A main domain's aliases (ASCII). */
export function aliasesOf(domain, list = []) {
    const k = domainKey(domain);
    return list.filter((r) => r.main === k).map((r) => r.alias);
}

/** Domain entries ({ domain, … }) without the aliases; each main gets `aliases`. */
export function foldDomainList(entries, list = []) {
    const aliasSet = new Set(list.map((r) => r.alias));
    return entries
        .filter((e) => e.domain === "combined view" || !aliasSet.has(domainKey(e.domain)))
        .map((e) => (e.domain === "combined view" ? e : { ...e, aliases: aliasesOf(e.domain, list) }));
}

/**
 * Merges to suggest: { main, aliases[], reason: "analytics" | "same-name" }, all ASCII.
 *  - Analytics already treats some domains as another address of a site
 *    (approved cross-site domains): the server's suggestions, kept to
 *    domains that are in this CMP list.
 *  - Domains with the same company name and the same icon. The main is the
 *    Analytics site if one is in the group, else the one whose banner loaded
 *    most recently.
 * Domains already an alias or already given aliases, and dismissed mains, are left out.
 * `list`: [{ ascii, company, icon, lastSeen }].
 */
export function suggestMerges(list, aliasRows = [], serverSuggestions = [], dismissed = []) {
    const inList = new Map(list.map((d) => [domainKey(d.ascii), d]));
    const taken = new Set([...aliasRows.map((r) => r.alias), ...aliasRows.map((r) => r.main)]);
    const skip = new Set(dismissed.map(domainKey));
    const out = new Map();
    const add = (main, aliases, reason) => {
        if (skip.has(main) || taken.has(main) || !inList.has(main)) return;
        const free = aliases.filter((a) => a !== main && inList.has(a) && !taken.has(a));
        if (!free.length) return;
        const prev = out.get(main);
        out.set(main, { main, aliases: [...new Set([...(prev?.aliases || []), ...free])].sort(), reason: prev?.reason || reason });
    };
    const analyticsMains = new Set();
    for (const s of serverSuggestions) {
        const main = domainKey(s.main);
        analyticsMains.add(main);
        add(main, (s.aliases || []).map(domainKey), "analytics");
    }
    const groups = new Map();
    for (const [k, d] of inList) {
        if (!d.company || !d.icon) continue;
        const g = `${d.company.trim().toLowerCase()}|${d.icon}`;
        if (!groups.has(g)) groups.set(g, []);
        groups.get(g).push(k);
    }
    for (const members of groups.values()) {
        if (members.length < 2) continue;
        const main = members.find((m) => analyticsMains.has(m))
            || [...members].sort((a, b) => (inList.get(b).lastSeen?.getTime() || 0) - (inList.get(a).lastSeen?.getTime() || 0) || a.length - b.length)[0];
        add(main, members, "same-name");
    }
    // An address suggested under two mains goes to the first only
    const used = new Set();
    return [...out.values()].map((s) => ({ ...s, aliases: s.aliases.filter((a) => !used.has(a) && !out.has(a) && (used.add(a), true)) }))
        .filter((s) => s.aliases.length);
}
