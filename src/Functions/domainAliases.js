// Domain aliases: one website under several addresses (api/cmp-domain-aliases.js).
// Aliases fold into their main domain in the domain picker, and an alias in
// a link opens the main domain. Cached in localStorage so the header folds
// synchronously on reload; refreshed from the server at login.
import Authentication from "../Authentication/Auth";
import { ScannerHost } from "../API/host.js";
import * as logic from "./domainAliasLogic.js";
import { domainKey } from "./domainAliasLogic.js";

const KEY = "domain_aliases";
export const ALIASES_EVENT = "inta:domain-aliases";
const URL_ = `${ScannerHost}/api/cmp-domain-aliases`;

function headers() {
    return { Authorization: Authentication.getToken(), Organisation: String(Authentication.getOrganisation()), "Content-Type": "application/json" };
}
function read() {
    try { const v = JSON.parse(localStorage.getItem(KEY)); return Array.isArray(v) ? v : []; } catch { return []; }
}
function store(list) {
    try { localStorage.setItem(KEY, JSON.stringify(list || [])); } catch { /* storage blocked */ }
    try { window.dispatchEvent(new Event(ALIASES_EVENT)); } catch { /* not in a browser */ }
}

export async function loadDomainAliases() {
    const res = await fetch(URL_, { headers: headers() });
    if (!res.ok) throw new Error(`Aliases unavailable (${res.status})`);
    const data = await res.json();
    store(data.aliases || []);
    return data;
}

export async function saveDomainAliases(main, aliases) {
    const res = await fetch(URL_, { method: "PUT", headers: headers(), body: JSON.stringify({ main, aliases }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Could not save (${res.status})`);
    store(data.aliases || []);
    return data.aliases;
}

export async function removeDomainAlias(alias) {
    const res = await fetch(`${URL_}?alias=${encodeURIComponent(alias)}`, { method: "DELETE", headers: headers() });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Could not remove (${res.status})`);
    store(data.aliases || []);
    return data.aliases;
}

const DISMISSED = "domain_alias_dismissed";
export function dismissedSuggestions() {
    try { const v = JSON.parse(localStorage.getItem(DISMISSED)); return Array.isArray(v) ? v : []; } catch { return []; }
}
export function dismissSuggestion(main) {
    try { localStorage.setItem(DISMISSED, JSON.stringify([...new Set([...dismissedSuggestions(), domainKey(main)])])); } catch { /* storage blocked */ }
    try { window.dispatchEvent(new Event(ALIASES_EVENT)); } catch { /* not in a browser */ }
}


// The pure helpers, defaulting to the cached alias list
export const mainOf = (domain, list = read()) => logic.mainOf(domain, list);
export const aliasesOf = (domain, list = read()) => logic.aliasesOf(domain, list);
export const foldDomainList = (entries, list = read()) => logic.foldDomainList(entries, list);
export const suggestMerges = logic.suggestMerges;
