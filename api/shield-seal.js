/**
 * POST /api/shield-seal   (server-to-server, from the site's backend)
 * Body, JSON: { secret: "shs_…", contacts: ["info@example.com", "+45 12 34 56 78", …] }
 * The secret can instead go in an "Authorization: Bearer shs_…" header.
 * Each contact may also be { type: "email" | "phone", value }.
 *
 * → { siteKey, contacts: [{ type, value, sealed } | { error }, …] } in the same order.
 *
 * For CMSs and templates that print addresses from their own content: seal
 * them here (IntaShield::protectPage in the PHP library does it for a whole
 * page and caches the results), then print the sealed value in a
 * .inta-shield-contact element. A sealed value never expires and survives a
 * new secret key, so it can be cached for good. Nothing is stored.
 *
 * The test secret shs_test_always_pass seals for the test site key
 * shk_test_always_pass, which reveals on any page.
 */
import { getPool } from "./_db.js";
import {
    ensureShieldTables, siteBySecret, testSecretMode, withShieldErrors, cleanContact, sealContact, MAX_CONTACTS_PER_REVEAL,
} from "./_shield.js";

export const MAX_CONTACTS_PER_SEAL = 200;

async function handler(req, res) {
    res.setHeader("Cache-Control", "no-store");
    if (req.method !== "POST") return res.status(405).json({ error: "method-not-allowed" });

    const body = req.body && typeof req.body === "object" ? req.body : {};
    const bearer = String(req.headers.authorization || "").match(/^Bearer\s+(shs_\S+)$/i);
    const secret = body.secret || (bearer && bearer[1]);
    if (!secret) return res.status(401).json({ error: "missing-input-secret" });
    const list = Array.isArray(body.contacts) ? body.contacts : [];
    if (!list.length) return res.status(400).json({ error: "No contacts to seal." });
    if (list.length > MAX_CONTACTS_PER_SEAL) return res.status(400).json({ error: `At most ${MAX_CONTACTS_PER_SEAL} contacts per request.` });

    let siteId, siteKey;
    const test = testSecretMode(secret);
    if (test === "pass") {
        siteId = "test:pass";
        siteKey = "shk_test_always_pass";
    } else if (test) {
        return res.status(400).json({ error: "Only shs_test_always_pass can seal test contacts." });
    } else {
        const db = getPool();
        await ensureShieldTables(db);
        const site = await siteBySecret(db, String(secret));
        if (!site) return res.status(401).json({ error: "invalid-input-secret" });
        const { rows } = await db.query(`SELECT site_key FROM shield_sites WHERE id = $1`, [site.id]);
        siteId = site.id;
        siteKey = rows[0].site_key;
    }

    const contacts = list.map((item) => {
        const c = item && typeof item === "object" ? cleanContact(item.value, item.type || null) : cleanContact(item);
        return c.error ? { error: c.error } : { ...c, sealed: sealContact(siteId, c) };
    });
    return res.status(200).json({ siteKey, contacts, perPage: MAX_CONTACTS_PER_REVEAL });
}

export default withShieldErrors(handler);
