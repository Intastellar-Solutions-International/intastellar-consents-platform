/**
 * Shield: learning from owners' feedback. Two parts:
 *
 * 1. Weights. Every submission an owner marks "spam" or "not spam" is a vote
 *    on each soft signal and wording group it carried. A signal that keeps
 *    showing up on real messages at a site counts less there; one that keeps
 *    slipping through on spam counts more. Hard signals (honeypot, automated
 *    browser …) are never relaxed. All sites together form the starting
 *    point for each site, with every workspace's say capped so no single
 *    account can steer the others.
 *
 * 2. Fingerprints. The message text becomes a MinHash: 64 numbers, keyed
 *    with a key derived from SHIELD_SECRET, so it can't be matched against
 *    guesses without it, and the text can't be rebuilt from it. Messages
 *    with mostly the same wording share most of the numbers, which gives:
 *    - known-spam (hard): like a message this workspace marked as spam, or
 *      one that two other workspaces did.
 *    - mass-sent (soft): the same text reached 5+ other workspaces' forms in
 *      7 days, which real enquiries almost never do.
 *    A near-match this workspace marked "not spam" switches both off.
 */
import crypto from "crypto";
import { BASE_PENALTY, derivedKey, SHIELD_NOT_SPAM_RETENTION_DAYS } from "./_shield.js";

// Pseudo-votes behind every estimate: it takes about this many marks to move
// a site's weight halfway, and several workspaces' worth to move everyone's.
const PRIOR_VOTES = 10;
const NETWORK_PRIOR_VOTES = 40;
// Each workspace's votes per signal count at most this much network-wide.
const WORKSPACE_CAP = 5;
const MIN_WEIGHT = 0.25;
const MAX_WEIGHT = 2;
const CACHE_MS = 5 * 60_000;

export const MIN_WORDS = 15;          // shorter messages are too alike to fingerprint
export const SAME_MESSAGE = 0.8;      // this much wording in common counts as the same message
export const MASS_SENT_WORKSPACES = 5;
export const MASS_SENT_DAYS = 7;
const CANDIDATE_LIMIT = 1000;

/** Signals feedback can reweigh: the soft ones and the wording groups. */
export const isLearnable = (feature) => feature in BASE_PENALTY || feature.startsWith("g:");

/** "Organisation 42" or the personal workspace: whose say a vote is. */
export const workspaceOf = (site) => (site.organisation_id != null ? `org:${site.organisation_id}` : site.owner_key || `site:${site.id}`);

const clamp = (v) => Math.min(MAX_WEIGHT, Math.max(MIN_WEIGHT, v));
/** A network-wide estimate as a weight, as every site without its own marks gets it. */
export const networkWeight = (n) => clamp(n.p / 0.5);

/**
 * votes: [{ feature, workspace, siteId, spam, notSpam }] (counts per site).
 * Returns { network: Map(feature → { p, spam, notSpam }), site(id) → Map(feature → weight) }.
 * A weight of 1 is the default; 0.5 halves the signal's penalty.
 */
export function computeWeights(votes) {
    const learnable = votes.filter((v) => isLearnable(v.feature));
    const add = (map, key, v) => {
        const c = map.get(key) || { spam: 0, notSpam: 0 };
        c.spam += v.spam;
        c.notSpam += v.notSpam;
        map.set(key, c);
        return c;
    };
    const perWorkspace = new Map();
    const bySite = new Map();
    const siteWorkspace = new Map();
    for (const v of learnable) {
        add(perWorkspace, `${v.workspace}|${v.feature}`, v);
        if (!bySite.has(v.siteId)) bySite.set(v.siteId, new Map());
        add(bySite.get(v.siteId), v.feature, v);
        siteWorkspace.set(v.siteId, v.workspace);
    }
    const capped = (c) => ({ spam: Math.min(c.spam, WORKSPACE_CAP), notSpam: Math.min(c.notSpam, WORKSPACE_CAP) });
    const net = new Map();
    for (const [key, c] of perWorkspace) add(net, key.slice(key.lastIndexOf("|") + 1), capped(c));
    // Before any feedback, a signal is as likely on spam as not (p = 0.5),
    // which is what its base penalty stands for.
    const pOf = (c) => (c.spam + NETWORK_PRIOR_VOTES / 2) / (c.spam + c.notSpam + NETWORK_PRIOR_VOTES);
    for (const c of net.values()) c.p = pOf(c);

    // A site starts from everyone else's experience, so its own marks aren't
    // counted twice.
    function site(siteId) {
        const weights = new Map();
        for (const [feature, n] of net) weights.set(feature, networkWeight(n));
        const workspace = siteWorkspace.get(String(siteId));
        for (const [feature, c] of bySite.get(String(siteId)) || []) {
            const n = net.get(feature);
            const own = capped(perWorkspace.get(`${workspace}|${feature}`));
            const prior = pOf({ spam: n.spam - own.spam, notSpam: n.notSpam - own.notSpam });
            const p = (c.spam + PRIOR_VOTES * prior) / (c.spam + c.notSpam + PRIOR_VOTES);
            weights.set(feature, clamp(p / 0.5));
        }
        return weights;
    }
    return { network: net, site, siteVotes: (siteId) => bySite.get(String(siteId)) || new Map() };
}

let cache = null;
export const forgetWeights = () => { cache = null; };

/** Every labelled submission's votes, cached a few minutes per instance. */
export async function loadWeights(db) {
    if (cache && cache.at > Date.now() - CACHE_MS) return cache.value;
    const { rows } = await db.query(
        `SELECT f AS feature, e.site_id, s.organisation_id, s.owner_key,
                COUNT(*) FILTER (WHERE e.spam_at IS NOT NULL)::int AS spam,
                COUNT(*) FILTER (WHERE e.not_spam_at IS NOT NULL)::int AS not_spam
           FROM shield_events e
           JOIN shield_sites s ON s.id = e.site_id
          CROSS JOIN LATERAL unnest(e.reasons || e.features) AS f
          WHERE e.kind = 'verify' AND (e.spam_at IS NOT NULL OR e.not_spam_at IS NOT NULL)
            AND e.created_at > NOW() - make_interval(days => $1)
          GROUP BY 1, 2, 3, 4`,
        [SHIELD_NOT_SPAM_RETENTION_DAYS]
    );
    const value = computeWeights(rows.map((r) => ({
        feature: r.feature, siteId: String(r.site_id), spam: r.spam, notSpam: r.not_spam,
        workspace: workspaceOf({ id: r.site_id, organisation_id: r.organisation_id, owner_key: r.owner_key }),
    })));
    cache = { at: Date.now(), value };
    return value;
}

// ---- Fingerprints ----------------------------------------------------------

const WORD = /[\p{L}\p{N}]+/gu;
const DROP = /[a-z0-9._%+-]+@[a-z0-9.-]+|\bhttps?:\/\/\S+|\bwww\.\S+/gi;
const HASHES = 64;
const BAND_ROWS = 4;  // 16 bands of 4: messages ≥ 0.8 alike share a band almost surely, < 0.2 almost never

/** Lowercased words without emails, links and bare numbers. */
export function words(text) {
    return (String(text || "").toLowerCase().replace(DROP, " ").match(WORD) || []).filter((w) => !/^\d+$/.test(w));
}

/**
 * MinHash over the message's words and word pairs: 64 numbers, the share of
 * which two messages have in common estimates how much of their wording they
 * share. Null for short messages. Swapping a name or a link in a template
 * keeps most of them.
 */
export function fingerprint(text) {
    const w = words(text);
    if (w.length < MIN_WORDS) return null;
    const shingles = new Set(w);
    for (let i = 0; i < w.length - 1; i++) shingles.add(`${w[i]} ${w[i + 1]}`);
    const key = derivedKey("shield-fingerprint");
    const mins = new Array(HASHES).fill(0xffffffff);
    for (const sh of shingles) {
        const buf = Buffer.concat(["a", "b", "c", "d"].map((k) => crypto.createHmac("sha512", key).update(`${k}|${sh}`).digest()));
        for (let i = 0; i < HASHES; i++) {
            const v = buf.readUInt32BE(i * 4);
            if (v < mins[i]) mins[i] = v;
        }
    }
    return mins.map((v) => v | 0); // as Postgres INTEGER
}

/** One number per band of BAND_ROWS hashes; near-duplicates share at least one. */
export function bands(fp) {
    const out = [];
    for (let i = 0; i < fp.length; i += BAND_ROWS) {
        out.push(crypto.createHash("sha256").update(`${i}|${fp.slice(i, i + BAND_ROWS).join(",")}`).digest().readInt32BE(0));
    }
    return out;
}

/** Estimated share of wording two fingerprints have in common, 0–1. */
export function similarity(a, b) {
    if (!a || !b || a.length !== b.length) return 0;
    let same = 0;
    for (let i = 0; i < a.length; i++) if (a[i] === b[i]) same++;
    return same / a.length;
}

/**
 * Reasons from earlier submissions like this one: [] / ["known-spam"] /
 * ["mass-sent"]. `site` needs id, organisation_id, owner_key.
 */
export async function matchMessage(db, site, fp) {
    if (!fp) return [];
    const { rows } = await db.query(
        `SELECT e.fp_hashes, e.spam_at, e.not_spam_at, e.created_at, s.id AS site_id, s.organisation_id, s.owner_key
           FROM shield_events e JOIN shield_sites s ON s.id = e.site_id
          WHERE e.fp_bands && $1::int[] AND e.kind = 'verify'
            AND e.created_at > NOW() - make_interval(days => $2)
          ORDER BY e.created_at DESC LIMIT ${CANDIDATE_LIMIT}`,
        [bands(fp), SHIELD_NOT_SPAM_RETENTION_DAYS]
    );
    return judgeMatches(workspaceOf(site), rows.filter((r) => similarity(fp, r.fp_hashes) >= SAME_MESSAGE));
}

/** The decision itself, given the near-duplicates found. Exported for tests. */
export function judgeMatches(own, near, now = Date.now()) {
    const ws = (r) => workspaceOf({ id: r.site_id, organisation_id: r.organisation_id, owner_key: r.owner_key });
    const mine = near.filter((r) => ws(r) === own);
    if (mine.some((r) => r.not_spam_at)) return [];
    const reportedBy = new Set(near.filter((r) => r.spam_at && ws(r) !== own).map(ws));
    if (mine.some((r) => r.spam_at) || reportedBy.size >= 2) return ["known-spam"];
    const since = now - MASS_SENT_DAYS * 86400000;
    const sentTo = new Set(near.filter((r) => ws(r) !== own && new Date(r.created_at).getTime() > since).map(ws));
    return sentTo.size >= MASS_SENT_WORKSPACES ? ["mass-sent"] : [];
}
