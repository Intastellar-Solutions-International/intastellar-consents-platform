// Design of the public privacy request form (api/_dsr-form-design.js).
import assert from "node:assert/strict";
import { test } from "./_harness.mjs";
import { validateFormDesign, formDesign, formPageCss, formPreviewHtml, normalizeHex, textOn, contrast, designWarnings, accentFor } from "../api/_dsr-form-design.js";
import { formPage, confirmationEmail } from "../api/dsr-public.js";

test("form design: only known values, a colour or nothing, defaults filled in", () => {
    assert.deepEqual(validateFormDesign({ accent: "#ABC", theme: "dark", corners: "pill", font: "serif" }).design, { accent: "#aabbcc", theme: "dark", corners: "pill", font: "serif" });
    assert.deepEqual(validateFormDesign({ theme: "neon", corners: 3 }).design, { accent: "", theme: "auto", corners: "rounded", font: "system" });
    assert.match(validateFormDesign({ accent: "red; background:url(x)" }).error, /isn't a colour/);
    assert.equal(validateFormDesign([]).error, "The design settings are missing");
    assert.deepEqual(formDesign("garbage"), formDesign(null));
    assert.equal(normalizeHex("1A73E8"), "#1a73e8");
    assert.equal(normalizeHex("blue"), "");
});

test("form design: button text always reads, and a faint colour is flagged", () => {
    for (const hex of ["#ffd600", "#0a7cff", "#777777", "#e11d48", "#ffffff", "#000000"]) assert.ok(contrast(hex, textOn(hex)) >= 4.5, hex);
    assert.deepEqual(accentFor(formDesign(null), "dark"), { accent: "#c9a653", onAccent: "#000000" }, "no colour: Intastellar gold");
    assert.equal(designWarnings({ ...formDesign(null), accent: "#f4f4f4" }).length, 1, "auto: light side only");
    assert.equal(designWarnings({ ...formDesign(null), accent: "#3a3a3a", theme: "dark" }).length, 1);
    assert.equal(designWarnings({ ...formDesign(null), accent: "#0a7cff" }).length, 0);
});

test("form design: the stylesheet follows theme, corners and font, and the preview can show either side", () => {
    const auto = formPageCss({ accent: "#0a7cff" });
    assert.match(auto, /color-scheme:light dark/);
    assert.match(auto, /prefers-color-scheme:dark/);
    assert.equal((auto.match(/--accent:#0a7cff/g) || []).length, 2, "same colour in both themes");
    const dark = formPageCss({ theme: "dark", corners: "square", font: "serif" });
    assert.doesNotMatch(dark, /prefers-color-scheme/);
    assert.match(dark, /--r-button:2px/);
    assert.match(dark, /Georgia/);
    assert.match(formPageCss({ theme: "auto" }, { preview: "dark" }), /color-scheme:dark;--bg:#222/);
    const html = formPreviewHtml({}, { company: "<ASA>" });
    assert.match(html, /Ask &lt;ASA&gt; to see/);
    assert.doesNotMatch(html, /<ASA>/);
});

test("form design: the public form and its email use the organisation's design", () => {
    const form = { token: "t", company_name: "ASA", design: { accent: "#0a7cff", theme: "light", corners: "pill", font: "rounded" } };
    const page = formPage(form);
    assert.match(page, /--accent:#0a7cff;--on-accent:#000000/);
    assert.match(page, /ui-rounded/);
    assert.match(formPage({ token: "t", company_name: "ASA" }), /--accent:#8a6a1f/, "no design: as before");
    const mail = confirmationEmail(form, "en", "https://x/confirm").html;
    assert.match(mail, /bgcolor="#0a7cff"/);
    assert.match(confirmationEmail({ ...form, design: { accent: "x\" onclick" } }, "en", "https://x").html, /bgcolor="#8a6a1f"/);
});

test("privacy request form: the organisation's banner on its own subdomain", async () => {
    const { bannerDomain, bannerScripts } = await import("../api/dsr-public.js");
    assert.equal(bannerDomain({ domain: "https://www.asasoftware.aero/", custom_domain: "privacy.asasoftware.aero" }), "asasoftware.aero");
    assert.equal(bannerDomain({ custom_domain: "privacy.example.co.uk" }), "example.co.uk", "no domain set: the custom domain's parent");
    assert.equal(bannerDomain({ domain: "not a domain", custom_domain: "" }), null);
    const scripts = bannerScripts({ domain: "asasoftware.aero" });
    assert.match(scripts, /^<script src="https:\/\/downloads\.intastellarsolutions\.com\/cookieconsents\/asasoftware\.aero\/config\.js"><\/script><script src="https:\/\/consents\.cdn\.intastellarsolutions\.com\/uc\.js"><\/script>$/);
    const form = { token: "t", company_name: "ASA", domain: "asasoftware.aero" };
    assert.match(formPage(form, "", {}, "en", { banner: true }), /cookieconsents\/asasoftware\.aero\/config\.js/);
    assert.doesNotMatch(formPage(form), /config\.js/, "not on the platform's own domain");
});
