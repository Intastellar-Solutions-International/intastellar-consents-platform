// The public privacy request form: region rules, conditional fields, server checks and the submit flow.
import assert from "node:assert/strict";
import vm from "node:vm";
import { test } from "./_harness.mjs";
import { validatePublicSubmission, replyTime, typeAllowedIn, regionRegulation, validateFormDetails, missingFormDetails, FOLLOW_UP_TYPES, REQUEST_TYPES, anonymizeExpiredRequests } from "../api/_dsr.js";
import { formPage, newRequestEmail, verifyStarted, submitForm, signStartedForTest, REGION_SCRIPT, REGION_SCRIPT_HASH } from "../api/dsr-public.js";
import { FORM_LANGUAGES, FORM_TEXT } from "../api/_dsr-public-i18n.js";
import { createHash } from "node:crypto";

const NOW = 1_800_000_000_000;
const form = { token: "t1", company_name: "Shop A/S", default_regulation: "GDPR", details: { contact_channels: ["Customer account", "Newsletter"], reply_days: 30 } };
const good = { email: "a@b.dk", type: "access", region: "GDPR", started: NOW - 10000 };
const check = (extra, f = form) => validatePublicSubmission({ ...good, ...extra }, f, NOW);

test("public form rules: one month in the EU, EEA and UK, the organisation's days elsewhere, the law as fallback", () => {
    assert.equal(replyTime("GDPR", form).key, "next_reply_month");
    assert.equal(replyTime("UK_GDPR", form).key, "next_reply_month");
    assert.deepEqual(replyTime("CCPA", form), { key: "next_reply_days", days: 30 });
    assert.deepEqual(replyTime("LGPD", { ...form, details: {} }), { key: "next_reply_law" });
    assert.equal(replyTime("default", form).key, "next_reply_month", "somewhere else follows the form's default regulation");
    assert.equal(replyTime("default", { ...form, default_regulation: "PIPEDA" }).key, "next_reply_days");
});

test("public form rules: opt-out of sale or sharing is California only", () => {
    assert.ok(typeAllowedIn("opt_out", "CCPA"));
    assert.ok(!typeAllowedIn("opt_out", "GDPR"));
    assert.ok(typeAllowedIn("withdraw_consent", "GDPR"));
    assert.deepEqual(check({ type: "opt_out", region: "GDPR" }).errors, { type: "error_opt_out_region" });
    assert.equal(check({ type: "opt_out", region: "CCPA" }).regulation, "CCPA");
    assert.equal(regionRegulation("default", { default_regulation: "CCPA" }), "CCPA");
    assert.equal(check({ type: "opt_out", region: "default" }, { ...form, default_regulation: "CCPA" }).type, "opt_out");
});

test("public form rules: the page moves an opt-out choice back to access when the region leaves California", () => {
    const radios = { "type-opt_out": { checked: true }, "type-access": { checked: false } };
    let listener;
    const document = { addEventListener: (_, fn) => { listener = fn; }, getElementById: (id) => radios[id] };
    vm.runInNewContext(REGION_SCRIPT, { document });
    const select = (value) => listener({ target: { name: "region", value, form: { getAttribute: () => "CCPA" } } });
    select("CCPA");
    assert.equal(radios["type-opt_out"].checked, true, "still California: kept");
    select("GDPR");
    assert.equal(radios["type-access"].checked, true);
    assert.equal(REGION_SCRIPT_HASH, `'sha256-${createHash("sha256").update(REGION_SCRIPT).digest("base64")}'`);
    assert.match(formPage(form), /data-opt-out="CCPA"/);
    assert.match(formPage({ ...form, default_regulation: "CCPA" }), /data-opt-out="CCPA default"/);
});

test("public form: every field is checked on the server, and all errors come back at once", () => {
    const v = check({ email: "nope", type: "made_up", region: "Mars", contact: "Carrier pigeon", on_behalf: "1" });
    assert.deepEqual(v.errors, { email: "error_email", region: "error_region", type: "error_type", contact: "error_contact", behalf_name: "error_behalf_name", behalf_relationship: "error_behalf_relationship" });
    assert.equal(v.error, "error_email");
    assert.equal(check({ contact: "Newsletter" }).submission.contact, "Newsletter");
    assert.equal(check({ contact: "other" }).submission.contact, "other");
    assert.equal(check({ contact: "Newsletter" }, { ...form, details: {} }).errors.contact, "error_contact", "only the organisation's own options");
});

test("public form: answers to questions that don't apply are dropped", () => {
    for (const type of FOLLOW_UP_TYPES) assert.equal(check({ type, [`follow_up_${type}`]: "Wrong address" }).submission.follow_up, "Wrong address", type);
    assert.equal(check({ type: "erasure", follow_up_rectification: "left over" }).submission, null, "a follow-up for another type");
    assert.equal(check({ type: "rectification", follow_up_objection: "x" }).submission, null);
    assert.equal(check({ behalf_name: "Kim", behalf_relationship: "Parent" }).submission, null, "for someone else not ticked");
    assert.deepEqual(check({ on_behalf: "1", behalf_name: "Kim", behalf_relationship: "Parent", message: "Hi" }).submission, { on_behalf: { name: "Kim", relationship: "Parent" }, message: "Hi" });
    assert.equal(check({ message: "Hi" }).notes, "", "the person's message is kept apart from internal notes");
});

test("public form: withdrawal of consent is a request type everywhere", () => {
    assert.ok(REQUEST_TYPES.some((t) => t.id === "withdraw_consent"));
    for (const { id } of FORM_LANGUAGES) {
        for (const t of REQUEST_TYPES) assert.match(FORM_TEXT[id][`type_${t.id}`], /\([^()]+\)$/, `${id}: plain words then (legal term)`);
        for (const t of FOLLOW_UP_TYPES) assert.ok(FORM_TEXT[id][`fu_${t}`], `${id}.fu_${t}`);
        assert.match(FORM_TEXT[id].next_reply_days, /\{days\}/, id);
    }
});

test("public form page: cards in a fieldset, follow-ups and reply times for each choice, errors linked to fields", () => {
    const html = formPage(form, "", { email: "x", type: "rectification", on_behalf: "1" }, "en", { errors: { email: "error_email", behalf_name: "error_behalf_name" } });
    assert.match(html, /<fieldset class="types" id="f-type"><legend>What would you like us to do\?<\/legend>/);
    assert.match(html, /id="type-rectification" value="rectification" checked/);
    for (const t of FOLLOW_UP_TYPES) assert.match(html, new RegExp(`id="fu-${t}"`));
    assert.match(html, /form:has\(#type-objection:checked\) #fu-objection\{display:block\}/);
    assert.match(html, /<li class="reply reply-GDPR">You get an answer within one month\.<\/li>/);
    assert.match(html, /<li class="reply reply-CCPA">You get an answer within 30 days\.<\/li>/);
    assert.match(html, /<div class="err" id="errors" role="alert" tabindex="-1" autofocus>.*<a href="#f-email">Please enter a valid email address\.<\/a>/s);
    assert.match(html, /id="f-email"[^>]*aria-describedby="f-email-hint f-email-err" aria-invalid="true"/);
    assert.match(html, /<span class="field-err" id="f-behalf_name-err">/);
    assert.match(html, /id="f-on_behalf" name="on_behalf" value="1" checked/);
    assert.match(html, /<div class="hp" aria-hidden="true" inert>.*tabindex="-1"/s);
    assert.match(html, /<label for="f-contact">How have you been in contact with us\?/);
    assert.doesNotMatch(formPage({ ...form, details: {} }), /f-contact/, "no options set: not asked");
});

test("public form page: the about section shows only the details that are set", () => {
    const bare = formPage({ ...form, details: {} });
    assert.match(bare, /complain to a data protection supervisory authority/);
    assert.doesNotMatch(bare, /<dl>|Read the privacy notice/);
    const full = formPage({ ...form, details: { controller: "Shop A/S", address: "Street 1\n2100 Copenhagen", privacy_email: "privacy@shop.dk", privacy_url: "https://shop.dk/privacy", authority_name: "Datatilsynet", authority_url: "https://www.datatilsynet.dk/" } });
    assert.match(full, /<dt>Data controller<\/dt><dd>Shop A\/S<\/dd>/);
    assert.match(full, /Street 1<br>2100 Copenhagen/);
    assert.match(full, /href="mailto:privacy@shop\.dk"/);
    assert.match(full, /<a href="https:\/\/www\.datatilsynet\.dk\/" rel="noopener">Datatilsynet<\/a>/);
    assert.doesNotMatch(full, /Registration number/);
});

test("form details: cleaned on save, unsafe links refused, missing ones listed for the admin", () => {
    const { details } = validateFormDetails({ controller: " Shop A/S ", privacy_url: "shop.dk/privacy", contact_channels: "Newsletter\n\nNewsletter\nShop", reply_days: "45", privacy_email: "PRIVACY@SHOP.DK" });
    assert.equal(details.controller, "Shop A/S");
    assert.equal(details.privacy_url, "https://shop.dk/privacy");
    assert.deepEqual(details.contact_channels, ["Newsletter", "Shop"]);
    assert.equal(details.reply_days, 45);
    assert.equal(details.privacy_email, "privacy@shop.dk");
    assert.ok(validateFormDetails({ privacy_url: "javascript:alert(1)" }).error);
    assert.ok(validateFormDetails({ reply_days: "120" }).error);
    assert.ok(validateFormDetails({ privacy_email: "nope" }).error);
    assert.ok(validateFormDetails({ contact_channels: Array.from({ length: 11 }, (_, i) => `c${i}`) }).error);
    assert.equal(missingFormDetails(null).length, 10);
    assert.ok(!missingFormDetails(details).includes("Data controller (legal name)"));
    assert.ok(missingFormDetails(details).includes("Postal address"));
});

test("team email: flags what the person added, never the text itself", () => {
    const request = { id: 7, type: "rectification", regulation: "GDPR", received_at: NOW, due_at: NOW, submission: { follow_up: "My secret address", on_behalf: { name: "Kim Doe", relationship: "Parent" }, contact: "Newsletter" } };
    const { html } = newRequestEmail(form, request);
    assert.match(html, /Someone else/);
    assert.match(html, /Newsletter/);
    assert.doesNotMatch(html, /My secret address|Kim Doe|Parent/);
});

test("spam timer: only a time this server signed counts", () => {
    const signed = formPage(form).match(/name="started" value="([^"]+)"/)[1];
    assert.ok(verifyStarted(signed) > 0);
    assert.equal(verifyStarted(String(Date.now() - 60000)), undefined, "a bare number");
    assert.equal(verifyStarted(`${Number(signed.split(".")[0]) - 60000}.${signed.split(".")[1]}`), undefined, "a changed time");
});

// A database that answers the handler's queries, in order of what it asks
function fakeDb({ form: stored, recent = 0, submissions = [] }) {
    const calls = [];
    return {
        calls,
        async query(sql, params) {
            calls.push(sql);
            if (/FROM dsr_public_forms WHERE token/.test(sql)) return { rows: stored ? [stored] : [] };
            if (/COUNT\(\*\) FILTER/.test(sql)) return { rows: [{ by_ip: recent, by_form: recent }] };
            if (/INSERT INTO dsr_public_submissions/.test(sql)) { submissions.push(JSON.parse(params[2])); return { rows: [] }; }
            return { rows: [] };
        },
    };
}
const response = () => {
    const res = { headers: {}, setHeader(k, v) { res.headers[k] = v; }, status(c) { res.code = c; return res; }, send(b) { res.body = b; return res; }, end() { return res; } };
    return res;
};

test("submit flow: a valid request is stored for confirmation and answered with 'check your email'", async () => {
    const submissions = [];
    const sent = [];
    const res = response();
    await submitForm({ headers: { "x-forwarded-for": "1.2.3.4" }, body: { email: "A@B.dk", type: "objection", region: "GDPR", follow_up_objection: "Marketing calls", follow_up_rectification: "ignored", started: signStartedForTest(Date.now() - 10000) } }, res, fakeDb({ form, submissions }), form, "en", { sendEmail: async (to) => { sent.push(to); return true; } });
    assert.equal(res.code, 200);
    assert.match(res.body, /Check your email/);
    assert.deepEqual(sent, ["a@b.dk"]);
    assert.equal(submissions[0].type, "objection");
    assert.deepEqual(submissions[0].submission, { follow_up: "Marketing calls" });
    assert.match(res.headers["Content-Security-Policy"], new RegExp(`script-src ${REGION_SCRIPT_HASH.replace(/[+/]/g, "\\$&")};`), "only the form's own script may run");
});

test("submit flow: errors return the form with every answer kept; bots get the same page as people", async () => {
    const res = response();
    await submitForm({ headers: {}, body: { email: "nope", type: "opt_out", region: "GDPR", name: "Kim", started: signStartedForTest(Date.now() - 10000) } }, res, fakeDb({ form }), form, "en", { sendEmail: async () => true });
    assert.equal(res.code, 400);
    assert.match(res.body, /href="#f-email"/);
    assert.match(res.body, /Opting out of sale or sharing applies in California/);
    assert.match(res.body, /value="Kim"/);
    const bot = response();
    let mailed = false;
    await submitForm({ headers: {}, body: { ...good, started: String(Date.now() - 10000) } }, bot, fakeDb({ form }), form, "en", { sendEmail: async () => { mailed = true; return true; } });
    assert.equal(bot.code, 200);
    assert.match(bot.body, /Check your email/);
    assert.equal(mailed, false);
    const busy = response();
    await submitForm({ headers: {}, body: { ...good, started: signStartedForTest(Date.now() - 10000) } }, busy, fakeDb({ form, recent: 99 }), form, "en", { sendEmail: async () => true });
    assert.equal(busy.code, 429, "rate limit still applies");
});

test("retention: the form answers are removed with the other personal details", async () => {
    const sql = [];
    await anonymizeExpiredRequests({ query: async (q) => { sql.push(q); return { rows: [] }; } });
    assert.match(sql[0], /submission = NULL/);
});
