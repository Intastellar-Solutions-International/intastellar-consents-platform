import { isCronCall } from "./_cron-auth.js";
import { getPool } from "./_db.js";
import { ensureEvidenceTables, reviewsDue, markReminded, typeLabel } from "./_evidence.js";
import { REVIEW_SOON_DAYS } from "./_evidence-coverage.js";
import { sendEvidenceEmail } from "./_evidence-mail.js";
import { emailLayout, emailEsc, emailP, emailFacts, INTASTELLAR_LOGO_ATTACHMENT } from "./_email-layout.js";

/**
 * GET /api/cron-evidence-reviews  (Vercel Cron, daily)
 *
 * Reminds whoever last uploaded or edited a document in the evidence catalog that its review date
 * (a DPA to renew, a DPF certification to check, a policy to update) is within REVIEW_SOON_DAYS,
 * or has passed. One email per person, one reminder per review date: changing the date re-arms it.
 */
const CATALOG_URL = "https://www.intastellarconsents.com/settings/evidence";
const longDate = (value) => new Date(`${value}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

export function reviewEmail(docs, now = Date.now()) {
    const today = new Date(now).toISOString().slice(0, 10);
    const overdue = docs.filter((d) => d.review_on < today).length;
    return {
        subject: overdue ? `${overdue === docs.length ? "Reviews are" : "Some reviews are"} overdue in your evidence catalog` : `${docs.length === 1 ? "A document needs" : `${docs.length} documents need`} a review soon`,
        html: emailLayout({
            heading: "Evidence due for review",
            body: emailP(`These documents in the Intastellar Consents evidence catalog reach their review date within ${REVIEW_SOON_DAYS} days, or already have. Check them, upload a new version if anything changed, and set the next review date.`)
                + emailFacts(docs.map((d) => [
                    emailEsc(d.title || typeLabel(d.vendor, d.doc_type)),
                    `${d.review_on < today ? "Overdue since" : "Review by"} ${emailEsc(longDate(d.review_on))}`,
                ])),
            cta: { label: "Open the evidence catalog", href: CATALOG_URL },
            note: "You get this because you uploaded or last edited these documents. One reminder per review date.",
        }),
        attachments: [INTASTELLAR_LOGO_ATTACHMENT],
    };
}

export default async function handler(req, res) {
    if (!isCronCall(req)) return res.status(401).json({ error: "Unauthorized" });
    try {
        const db = getPool();
        await ensureEvidenceTables(db);
        const due = await reviewsDue(db, REVIEW_SOON_DAYS);
        const byEmail = new Map();
        for (const doc of due) byEmail.set(doc.email, [...(byEmail.get(doc.email) || []), doc]);
        let sent = 0;
        for (const [email, docs] of byEmail) {
            if (await sendEvidenceEmail(email, reviewEmail(docs))) {
                await markReminded(db, docs.map((d) => d.id));
                sent++;
            }
        }
        return res.json({ documents: due.length, emails: sent });
    } catch (err) {
        console.error("[cron-evidence-reviews]", err.message);
        return res.status(500).json({ error: "Internal server error" });
    }
}
