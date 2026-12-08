// Creates Shield keys for a site and prints them once (only a hash of the
// secret is stored).
//
//   vercel env pull .env.shield --environment=production
//   node --env-file=.env.shield scripts/shield-create-site.mjs "Client name" example.com [www.other.dk …] [--org=<id>]
//
// A domain also covers its subdomains. Add "localhost" to test locally.

import { getPool } from "../api/_db.js";
import { ensureShieldTables, newSiteKey, newSecretKey, sha256Hex } from "../api/_shield.js";

const args = process.argv.slice(2);
const org = args.find(a => a.startsWith("--org="));
const [label, ...domains] = args.filter(a => !a.startsWith("--"));
if (!label || !domains.length) {
    console.error('Usage: node scripts/shield-create-site.mjs "Label" domain [domain …] [--org=<id>]');
    process.exit(1);
}

const db = getPool();
await ensureShieldTables(db);
const siteKey = newSiteKey();
const secretKey = newSecretKey();
await db.query(
    `INSERT INTO shield_sites (organisation_id, label, domains, site_key, secret_hash, secret_prefix)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [org ? Number(org.slice(6)) : null, label, domains.map(d => d.toLowerCase()), siteKey, sha256Hex(secretKey), secretKey.slice(0, 12)]
);
console.log(`Site:       ${label} (${domains.join(", ")})`);
console.log(`Site key:   ${siteKey}`);
console.log(`Secret key: ${secretKey}   ← shown once`);
await db.end();
