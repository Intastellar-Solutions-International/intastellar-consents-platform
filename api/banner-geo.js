/**
 * GET /api/banner-geo → { country, region_code, region }
 *
 * The visitor's country and region for the banner's regional defaults (CCPA
 * for California, GPC for US visitors). Replaces the banner's call to
 * ipapi.co, which sent every visitor's IP address to a US third party on
 * page load, before any consent.
 *
 * The values come from the request headers Vercel's network adds
 * (x-vercel-ip-country, x-vercel-ip-country-region), so no IP address leaves
 * our infrastructure, and nothing is stored or logged here. Same field names
 * as ipapi.co's response, so the banner's handling is unchanged: region is
 * the region's name ("California", "Syddanmark"), null when we don't know it.
 */
import { REGION_NAMES } from "./_region-names.js";

export function bannerGeo(headers = {}) {
    const country = String(headers["x-vercel-ip-country"] || "").toUpperCase();
    const region = String(headers["x-vercel-ip-country-region"] || "").toUpperCase();
    const cc = /^[A-Z]{2}$/.test(country) ? country : null;
    const code = /^[A-Z0-9]{1,3}$/.test(region) ? region : null;
    return {
        country: cc,
        region_code: code,
        region: (cc && code && REGION_NAMES[cc]?.[code]) || null,
    };
}

export default function handler(req, res) {
    // The banner runs on customers' sites, so any origin may ask
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
    if (req.method === "OPTIONS") return res.status(204).end();
    if (req.method !== "GET") {
        res.setHeader("Allow", "GET, OPTIONS");
        return res.status(405).end();
    }
    // Per visitor: never cached by a CDN or shared between visitors
    res.setHeader("Cache-Control", "private, no-store");
    return res.status(200).json(bannerGeo(req.headers));
}
