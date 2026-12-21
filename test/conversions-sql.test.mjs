// Integration test: runs tierCaseSql()'s actual SQL against Postgres over a
// literal VALUES list (no real table touched), same reasoning as
// test/noise-referral-sql.test.mjs. Skips if no DB connection is configured.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "./_harness.mjs";
import { tierCaseSql } from "../api/_conversions.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function loadEnvLocal() {
    const envPath = path.join(__dirname, "..", ".env.local");
    if (!fs.existsSync(envPath)) return {};
    const out = {};
    for (const line of fs.readFileSync(envPath, "utf8").split("\n")) {
        const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)\s*$/);
        if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
    return out;
}

const POSTGRES_URL = process.env.POSTGRES_URL || loadEnvLocal().POSTGRES_URL;

if (!POSTGRES_URL) {
    test("tierCaseSql SQL (skipped — no POSTGRES_URL configured)", () => {});
} else {
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: POSTGRES_URL, ssl: { rejectUnauthorized: false } });

    // [name, kind, extra_data, expectedTier]
    const cases = [
        ["form_submit", "custom", { formId: "contact" }, "lead"],
        ["form_submit", null, null, "lead"],
        ["booked", "lead", null, "lead"],
        ["purchase", "purchase", null, "sale"],
        ["add_to_cart_event", "add_to_cart", null, "checkout"],
        ["clicked_book_demo", "click", null, "intent"],
        ["scroll_depth", null, null, "micro"],
        ["something_custom", "custom", null, "micro"],
        // Forms marked "not a lead" in analytics_form_goals — by id, and by
        // action when the id is a placeholder (same as the Forms report)
        ["form_submit", "custom", { formId: "newsletter" }, "micro"],
        ["form_submit", null, { formId: "form", action: "/subscribe" }, "micro"],
        ["form_submit", null, { formId: "book-demo" }, "lead"],
    ];

    test("tierCaseSql's Postgres SQL matches every expected case", async () => {
        try {
            const values = cases.map((_, i) => `($${i * 3 + 1}::text, $${i * 3 + 2}::text, $${i * 3 + 3}::jsonb, ${i})`).join(", ");
            // The CTE stands in for the real analytics_form_goals table (a CTE
            // name shadows a table of the same name), so nothing is written.
            const sql = `
                WITH analytics_form_goals(site_id, form_id, lead_type, counts) AS (
                    VALUES ('s1', 'newsletter', NULL::text, false), ('s1', '/subscribe', NULL, false), ('s1', 'book-demo', 'Demo', true)
                )
                SELECT ace.i, ${tierCaseSql("ace", "ace")} AS tier
                FROM (SELECT 's1'::text AS site_id, v.* FROM (VALUES ${values}) AS v(name, kind, extra_data, i)) AS ace`;
            const params = cases.flatMap(([name, kind, extra]) => [name, kind, extra ? JSON.stringify(extra) : null]);
            const { rows } = await pool.query(sql, params);

            cases.forEach(([name, kind, extra, expected], i) => {
                const row = rows.find(r => r.i === i);
                assert.ok(row, `no row returned for ${name}/${kind}`);
                assert.strictEqual(row.tier, expected, `expected tier=${expected} for ${name}/${kind}/${JSON.stringify(extra)}, got ${row.tier}`);
            });
        } finally {
            await pool.end();
        }
    });
}

test("forms: sign-in, password, upload and search forms aren't leads by default", async () => {
    const { NOT_A_LEAD_PATTERN, excludedFormSql } = await import("../api/_conversions.js");
    const { NOT_A_LEAD_RE, isNotALeadByDefault } = await import("../src/Pages/Analytics/formKinds.js");
    assert.equal(NOT_A_LEAD_RE.source, NOT_A_LEAD_PATTERN, "client and server patterns must match");
    for (const f of [{ formId: "#login-form" }, { formId: "signin" }, { formId: "form", formAction: "/account/sign-in" },
        { formId: ".upload-cv" }, { formId: "lost-password" }, { formId: ".search" }, { formId: "#søg" }]) assert.ok(isNotALeadByDefault(f), JSON.stringify(f));
    for (const f of [{ formId: "#contact" }, { formId: "newsletter" }, { formId: ".tt__bar", formAction: "/fahrplan" }, { formId: "#researcher-signup" }, { formId: "blogin-teaser" }])
        assert.ok(!isNotALeadByDefault(f), JSON.stringify(f));
    const sql = excludedFormSql("ace");
    assert.match(sql, /fg\.counts = false/);
    assert.match(sql, /NOT EXISTS[\s\S]*fg\.counts = true/, "an explicit 'lead' overrides the default");
    assert.ok(!NOT_A_LEAD_PATTERN.includes("'"), "pattern is inlined in SQL");
});

test("forms: raw ids get readable names", async () => {
    const { formLabel } = await import("../src/Pages/Analytics/formKinds.js");
    const cases = {
        ".tt__bar": "Tt Bar", ".search": "Search", "#login-form": "Login Form", "contact_form": "Contact Form",
        "omnisend-form-6530eac3c6d9c8e0e6cbcad8-step-0-submit-form": "Omnisend form", "wpforms-form-412": "WPForms form",
        "gform_3": "Gravity Forms form", "._form_1ozv1_297": "Unnamed form", "/signin/v1/pwd": "/signin/v1/pwd",
        "form": "Unnamed form", "": "Unnamed form", "newsletter-a3f9b2c4d5e6f7a8": "Newsletter",
    };
    for (const [id, want] of Object.entries(cases)) assert.equal(formLabel(id), want, id);
    assert.equal(formLabel("hs-85f3a603", "hubspot"), "HubSpot form");
    const { humanizeFormLabel } = await import("../api/analytics-forms.js");
    assert.equal(humanizeFormLabel(".search"), "Search");
});
