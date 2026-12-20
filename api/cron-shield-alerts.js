import { isCronCall } from "./_cron-auth.js";
/**
 * Cron: /api/cron-shield-alerts (hourly, vercel.json)
 *
 * Emails a Shield site's alert list (shield_sites.alert_emails, default the
 * site's creator) when:
 *   - stopped: a site whose server checked tokens before has a token handed
 *     to a likely person (passed or unsure solve) that was never checked
 *     10+ minutes on: the integration broke, and messages either slip
 *     through unchecked or get dropped. Once per incident.
 *   - spike: the blocked share over the last 24 hours is well above the
 *     week before (see spikeDue). At most once a day.
 * Email via Resend (RESEND_API_KEY), like the analytics alerts.
 */
import { getPool } from "./_db.js";
import { ensureShieldTables } from "./_shield.js";
import { emailLayout, emailEsc, emailP, emailFacts, EMAIL_FONT } from "./_email-layout.js";

// Working product name, as in src/Functions/productNames.js.
const SHIELD_NAME = "Intastellar Shield";

const DASHBOARD = "https://www.intastellarconsents.com";
export const STOPPED_GRACE_MS = 10 * 60 * 1000;
// Older than this, an unchecked token is history, not a broken integration.
const STOPPED_LOOKBACK_MS = 48 * 60 * 60 * 1000;
const SPIKE_MIN_BLOCKED = 10;
const SPIKE_MIN_CHECKED = 10;
const SPIKE_EVERY_MS = 24 * 60 * 60 * 1000;

/** The site checked tokens before, a person's token since went unchecked, and we haven't said so yet. */
export function stoppedDue({ lastVerifiedAt, lastSolveAt, alertedAt }, now = Date.now()) {
    if (!lastVerifiedAt || !lastSolveAt) return false;
    const solve = new Date(lastSolveAt).getTime();
    if (solve <= new Date(lastVerifiedAt).getTime()) return false;
    if (now - solve < STOPPED_GRACE_MS || now - solve > STOPPED_LOOKBACK_MS) return false;
    return !alertedAt || new Date(alertedAt).getTime() < solve;
}

/**
 * Last 24 h against the 7 days before: enough volume, at least 25
 * percentage points above the usual share and at least double it.
 */
export function spikeDue({ checked, blocked, baseChecked, baseBlocked, alertedAt }, now = Date.now()) {
    if (checked < SPIKE_MIN_CHECKED || blocked < SPIKE_MIN_BLOCKED) return false;
    if (alertedAt && now - new Date(alertedAt).getTime() < SPIKE_EVERY_MS) return false;
    const share = blocked / checked;
    const base = baseChecked ? baseBlocked / baseChecked : 0;
    return share >= base + 0.25 && share >= base * 2;
}

async function sendEmail({ to, subject, html }) {
    const key = process.env.RESEND_API_KEY;
    if (!key || !to.length) return false;
    const r = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from: process.env.RESEND_FROM || "alerts@intastellarconsents.com", to, subject, html }),
    }).catch((e) => { console.error("[cron-shield-alerts] email:", e.message); return null; });
    return Boolean(r && r.ok);
}

const pct = (n) => `${Math.round(n * 100)}%`;
const brand = `<span style="${EMAIL_FONT}font-size:18px;font-weight:700;color:#1c1c1c">${emailEsc(SHIELD_NAME)}</span>`;
const siteName = (s) => s.label || s.domains?.[0] || "your site";

function stoppedEmail(site) {
    const name = emailEsc(siteName(site));
    return emailLayout({
        brand,
        badge: { text: `Alert · ${name}`, tone: "critical" },
        heading: `${siteName(site)} stopped checking submissions`,
        body: emailP(`A visitor sent a form on <strong>${name}</strong> with a ${emailEsc(SHIELD_NAME)} token, but your server never checked it. Until it does, spam gets through, or real messages are dropped if your form needs the check.`)
            + emailP("Common causes: a changed or rotated secret key, a form handler that was replaced, or a server that can't reach the check."),
        cta: { label: "Open Activity", href: `${DASHBOARD}/shield/activity` },
        note: "You get this once per incident. Change who gets alerts under Shield → Alerts.",
    });
}

function spikeEmail(site, s) {
    const name = emailEsc(siteName(site));
    const base = s.baseChecked ? s.baseBlocked / s.baseChecked : 0;
    return emailLayout({
        brand,
        badge: { text: `Alert · ${name}`, tone: "critical" },
        heading: `More submissions blocked on ${siteName(site)}`,
        body: emailP(`In the last 24 hours ${emailEsc(SHIELD_NAME)} blocked <strong>${pct(s.blocked / s.checked)}</strong> of submissions on <strong>${name}</strong>, against ${pct(base)} the week before. Usually a spam wave; if real people are being blocked, mark them in Activity.`)
            + emailFacts([["Checked (24 h)", String(s.checked)], ["Blocked (24 h)", String(s.blocked)], ["Blocked share, 7 days before", pct(base)]]),
        cta: { label: "Open Activity", href: `${DASHBOARD}/shield/activity` },
        note: "At most one of these a day. Change who gets alerts under Shield → Alerts.",
    });
}

export default async function handler(req, res) {
    if (!isCronCall(req)) return res.status(401).json({ error: "Unauthorized" });
    if (req.method !== "GET" && req.method !== "POST") return res.status(405).end();
    const db = getPool();
    await ensureShieldTables(db);
    const { rows } = await db.query(`
        SELECT s.id, s.label, s.domains, s.owner_email, s.alert_emails, s.alert_spike, s.alert_stopped, s.alert_spike_at, s.alert_stopped_at,
               (SELECT MAX(e.created_at) FROM shield_events e WHERE e.site_id = s.id AND e.kind = 'verify') AS last_verified_at,
               (SELECT MAX(e.created_at) FROM shield_events e WHERE e.site_id = s.id AND e.kind = 'solve'
                   AND (e.success OR e.verdict = 'review')) AS last_solve_at,
               COUNT(e.id) FILTER (WHERE e.created_at > NOW() - INTERVAL '24 hours')::int AS checked,
               COUNT(e.id) FILTER (WHERE e.created_at > NOW() - INTERVAL '24 hours' AND NOT e.success)::int AS blocked,
               COUNT(e.id) FILTER (WHERE e.created_at <= NOW() - INTERVAL '24 hours')::int AS base_checked,
               COUNT(e.id) FILTER (WHERE e.created_at <= NOW() - INTERVAL '24 hours' AND NOT e.success)::int AS base_blocked
          FROM shield_sites s
          LEFT JOIN shield_events e ON e.site_id = s.id AND e.kind = 'verify' AND e.created_at > NOW() - INTERVAL '8 days'
         WHERE s.revoked_at IS NULL AND (s.alert_spike OR s.alert_stopped)
         GROUP BY s.id`);

    const sent = { stopped: 0, spike: 0 };
    for (const site of rows) {
        const to = site.alert_emails ?? (site.owner_email ? [site.owner_email] : []);
        if (!to.length) continue;
        if (site.alert_stopped && stoppedDue({ lastVerifiedAt: site.last_verified_at, lastSolveAt: site.last_solve_at, alertedAt: site.alert_stopped_at })) {
            if (await sendEmail({ to, subject: `${siteName(site)}: submissions aren't being checked`, html: stoppedEmail(site) })) {
                await db.query(`UPDATE shield_sites SET alert_stopped_at = NOW() WHERE id = $1`, [site.id]);
                sent.stopped++;
            }
        }
        const stats = { checked: site.checked, blocked: site.blocked, baseChecked: site.base_checked, baseBlocked: site.base_blocked, alertedAt: site.alert_spike_at };
        if (site.alert_spike && spikeDue(stats)) {
            if (await sendEmail({ to, subject: `${siteName(site)}: more submissions blocked than usual`, html: spikeEmail(site, stats) })) {
                await db.query(`UPDATE shield_sites SET alert_spike_at = NOW() WHERE id = $1`, [site.id]);
                sent.spike++;
            }
        }
    }
    return res.status(200).json({ ok: true, sites: rows.length, sent });
}
