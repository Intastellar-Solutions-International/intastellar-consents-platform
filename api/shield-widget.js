/**
 * GET /api/shield-widget — the Shield browser script (api/_shield-widget.js).
 * Public URL: https://shield.cdn.intastellar.eu/shield (middleware.js rewrites it here on that host).
 */
import { WIDGET_SCRIPT } from "./_shield-widget.js";

export default function handler(req, res) {
    res.setHeader("Content-Type", "application/javascript; charset=utf-8");
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Cache-Control", "public, max-age=300, s-maxage=3600");
    return res.status(200).send(WIDGET_SCRIPT);
}
