/**
 * GET /api/shield-php — downloads IntaShield.php, the server-side check for
 * plain PHP sites (integrations/shield-php). Linked from Settings → Spam protection.
 */
import { readFileSync } from "fs";

const SOURCE = readFileSync(new URL("../integrations/shield-php/IntaShield.php", import.meta.url), "utf8");

export default function handler(req, res) {
    res.setHeader("Content-Type", "application/x-httpd-php; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="IntaShield.php"');
    res.setHeader("Cache-Control", "public, max-age=300, s-maxage=3600");
    return res.status(200).send(SOURCE);
}
