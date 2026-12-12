# Prompt: Intastellar Shield WordPress plugin

Start a new folder first (`mkdir ~/intastellar-shield-wordpress && cd ~/intastellar-shield-wordpress && git init`),
then paste everything below the line into a Claude Code session started there. It's its own
plugin, separate from the cookie table plugin in `intastellar-consents-platorm/wordpress/`.

---

Build **Intastellar Shield for WordPress**: a plugin that protects WordPress forms with
Intastellar Shield, our free spam protection (an alternative to Google reCAPTCHA: no
puzzles, no cookies, data stored in the EU). "Intastellar Shield" is a working name: keep
the product name in one constant, and the plugin slug/prefix neutral enough to keep.

## Names and basics
- Folder and slug `intastellar-shield/`, main file `intastellar-shield.php`, text domain
  `intastellar-shield`, function/option prefix `intashield_`, class prefix `IntaShield_`.
- PHP 7.4+, WordPress 6.0+, no Composer dependencies at runtime, no build step needed to
  run. License **GPL-2.0-or-later** (needed for wordpress.org).
- Structure: `includes/` (core, settings, one file per integration), `assets/` (small admin
  CSS/JS only if needed), `languages/`, `readme.txt`, `uninstall.php`.
- WordPress coding standards; every input sanitised, every output escaped, nonces and
  `manage_options` on every admin action.

## How Shield works (what the plugin wraps)
1. **Widget (browser):** the page loads
   `<script src="https://shield.cdn.intastellar.eu/shield" async defer></script>`
   and each protected form contains `<div class="inta-shield" data-sitekey="shk_…"></div>`.
   The widget solves a small proof-of-work task in the background, and on submit puts a
   single-use token in a hidden field `inta-shield-response` (it also adds a honeypot field
   `inta_shield_hp` and shows a small "Protected by Intastellar Shield" badge). It handles
   AJAX forms, several forms per page, modals and forms added later on its own: it catches
   the submit event, adds a **fresh token per attempt** and re-submits, so the form's own
   AJAX code runs as usual. Forms sent without a submit event need
   `data-mode="manual"` and `await IntaShield.execute(form)`.
2. **Verify (server):** `POST https://analytics.consentsmanagement.com/api/shield-siteverify`,
   JSON body `{ "secret": "shs_…", "response": "<token>", "fields": { name: value, … } }`
   (or the secret as `Authorization: Bearer shs_…`). Response, same shape as
   reCAPTCHA/Turnstile: `{ success, challenge_ts, hostname, score, reasons, verdict, "error-codes" }`.
   `verdict` is `pass`, `review` or `block`. `review` means the checks weren't sure (score
   0.35–0.65, no hard reason); `success` is true for the upper half of that band only.
   Each token verifies once and expires after 5 minutes. A form posted without a token gets
   `missing-input-response`. A wrong secret answers 401 `invalid-input-secret`.
   `fields` is optional and turns on the written-content check (sales pitches, SEO and
   listing offers, fake phone numbers, link stuffing, repeated or mass-sent spam). The text
   is checked in memory and not stored.
3. **Reference implementation:** port the logic of
   `~/intastellar-consents-platorm/integrations/shield-php/IntaShield.php` (read it and its
   README first) to WordPress HTTP (`wp_remote_post`, 5 s timeout): same skipped-field regex
   (never send passwords, card numbers, nonces, tokens, the Shield fields), same UTF-8
   handling, same **fail-open**: if the service can't be reached (timeout, 5xx, not JSON),
   let the submission through with `error-codes: ["service-unavailable"]`, unless the site
   owner turned fail-open off.

## Settings (Settings → Intastellar Shield)
- **Site key** and **secret key**. Get them free on inta.dev (link to the Intastellar
  Shield page in the inta.dev account area; find its route in
  `~/developers-portal/app/routes` or ask) or, for Intastellar Consents customers, in the
  platform under Intastellar Shield → Sites & keys. Remind that the site's domain must be
  listed on the keys (subdomains are covered; add `localhost` for local testing).
- The secret can also come from a constant `INTA_SHIELD_SECRET` in `wp-config.php`, which
  wins and makes the field read-only. Never print the saved secret back into the page: show
  only its first 8 characters and a "Replace" button.
- **Test connection** button (admin AJAX with nonce): call siteverify with the secret and a
  dummy token. `200` with `invalid-input-response` = keys OK; `401` = wrong secret;
  network error = can't reach Intastellar (show the error). Also check the site key format
  (`shk_` + 32 hex).
- **What to protect** (checkboxes, each shown only when that plugin is active): comments,
  login, registration, lost password, Contact Form 7, WPForms, Gravity Forms, Elementor Pro
  forms, WooCommerce (login, registration, lost password; checkout off by default).
- **Check the written message** (on by default) = send the form's fields for the content check.
- **If Intastellar can't be reached:** let submissions through (default) / block them.
- **Unsure messages** (verdict `review`): deliver them marked (default) / block them.
  Marked means: comments go to the moderation queue (`pre_comment_approved` → 0) with a
  note; form plugins get "[Unsure]" in the notification email's subject (CF7
  `wpcf7_mail_components`, WPForms/Gravity Forms/Elementor notification filters; find each
  in the plugin's source) and, where the plugin stores entries, a note on the entry. Login,
  registration and lost password ignore `review` and go by `success`.
- **Skip for logged-in users** (on by default for comments; never skips login itself).
- **Recent checks:** the last 50 results in one option (time, which form, passed/blocked,
  reason codes, verdict; **no form content, no IPs, no emails**), with human labels for the reason
  codes, and a link to the Intastellar Shield dashboard
  (`https://www.intastellarconsents.com/shield/activity`) where owners can mark "This was
  spam" / "This wasn't spam" so the checks learn their site. Clear button.
- Until both keys are saved, protect nothing, and show one admin notice linking to the
  settings page (dismissible, only for admins).

## Putting the widget in forms
- Enqueue the widget script **only on requests that render a protected form** (register it
  globally, enqueue it from the integration that prints the `div`). WordPress 6.3+:
  `wp_enqueue_script` with `'strategy' => 'async'`; older: add `async` via
  `script_loader_tag`. Don't pass a version query string (the URL must stay exact).
- One helper prints the `div` (escaped site key). The badge stays visible: there's no
  option to hide it.
- Works with full-page caching: nothing per-visitor is printed server-side (no nonces in the
  widget markup). The challenge and token come from the browser.
- A `[intastellar_shield]` shortcode and a PHP API for custom forms and themes:
  `intastellar_shield_render()` (prints the div) and `intastellar_shield_verify( $fields = null )`
  returning the siteverify array (`success`, `score`, `reasons`, `error-codes`).
- Filters/actions for developers: `intastellar_shield_verify_url` (point at a local API),
  `intastellar_shield_fields` (what's sent for the content check), `intastellar_shield_skip`
  (bool, per form), `intastellar_shield_result` (action after every check),
  `intastellar_shield_error_message`.

## Integrations
Hook names change between versions: check each against the current version of that plugin
(read its source in `wp-content/plugins` of the test site) before relying on it.

- **Comments:** div before the submit button (`comment_form_submit_field` filter); verify in
  `preprocess_comment`, for new comments from the front end only (not admin replies, not
  pingbacks/trackbacks, not REST/XML-RPC). On failure `wp_die()` with a friendly message and
  a back link (HTTP 400), like core does for empty comments.
- **Login:** div in `login_form`; verify in the `authenticate` filter (priority above 20,
  return `WP_Error`) **only for requests from wp-login.php's form** (skip XML-RPC, REST,
  application passwords, WP-CLI, and when `$_POST` has no `log`). Never lock admins out:
  fail-open applies, and a constant `INTA_SHIELD_DISABLE_LOGIN` turns it off without the
  admin UI. Mention it in the settings screen.
- **Registration / lost password:** `register_form` + `registration_errors`,
  `lostpassword_form` + `lostpassword_post` (multisite: `signup_extra_fields` +
  `wpmu_validate_user_signup`).
- **Contact Form 7:** add the div to every CF7 form (`wpcf7_form_elements`) unless the form
  already contains the `[intastellar_shield]` form-tag (register that tag too). Verify in the
  `wpcf7_spam` filter (return true = spam, and `$submission->add_spam_log()` with the
  reasons). CF7 submits with fetch after the submit event: no manual mode needed.
- **WPForms:** div via `wpforms_display_submit_before`; verify in `wpforms_process_before`
  (set the form's header error).
- **Gravity Forms:** div via `gform_submit_button` (prepend); verify in `gform_validation`
  (mark the result invalid with a message). Multi-page forms: only on the last page.
- **Elementor Pro forms:** div before the submit button of the form widget; verify in
  `elementor_pro/forms/validation` (`$ajax_handler->add_error_message()`).
- **WooCommerce:** login, registration and lost-password forms on My Account
  (`woocommerce_login_form`, `woocommerce_register_form`, `woocommerce_lostpassword_form`,
  and their `_process_` / validation hooks). Checkout is opt-in (`woocommerce_review_order_before_submit`
  + `woocommerce_after_checkout_validation`); classic checkout only in this version, say
  clearly in the UI that the block checkout isn't covered yet.
- Every integration: verify once per submission, treat `review` as the "Unsure messages"
  setting says, use the same user-facing message
  ("Your message couldn't be sent. Please try again."), translatable and filterable, log the
  result to Recent checks.

## Privacy and wordpress.org
- `wp_add_privacy_policy_content()` with suggested text: the widget loads from Intastellar
  (EU, Frankfurt), sets no cookies and stores nothing on the visitor's device; the visitor's
  IP is only kept as a daily-changing hash for rate limiting, deleted after 30 days; form
  text sent for the spam check isn't stored (only a similarity fingerprint the text can't be
  rebuilt from); mouse and keyboard use is reduced to counts in the browser. Say "designed to
  work without a cookie consent", **not** "GDPR compliant" or any legal guarantee.
- `readme.txt` in wordpress.org format: description, install steps, FAQ (Do visitors see a
  puzzle? Is it free? Can I hide the badge? (No.) What if Intastellar is down? What doesn't
  it stop? (People paid to fill in forms by hand.)), and the required **"External services"**
  section: what is sent and when — from the browser to `shield.cdn.intastellar.eu` (script,
  challenge, solve) and from the server to `analytics.consentsmanagement.com` (siteverify) — with links to
  Intastellar's terms and privacy policy (find them on `https://www.intastellar.eu`; ask if
  unsure). No invented numbers or testimonials.
- `uninstall.php` deletes the plugin's options (not the keys in wp-config).
- Translations: all strings through `__()` / `esc_html__()`; generate `languages/intastellar-shield.pot`
  (`wp i18n make-pot`) and add `.po`/`.mo` for da, de, sv, nb, nl, fr, es, it and pl.

## Testing
Use `npx @wp-now/wp-now start` or WordPress Playground (there's a local copy in
`~/.wordpress-playground`) or `wp-env`, whichever runs here. Install CF7, WPForms Lite,
WooCommerce and Elementor (Gravity Forms and Elementor Pro are paid: if they aren't
available, write the integration from their docs and say it's untested).

The site's domain must be on the keys: create test keys with `localhost` as a domain. For
each protected form check:
1. A normal submission in a real browser (Playwright or Puppeteer, typing with pauses,
   waiting more than 2 s) passes.
2. The same form posted with `curl` without a token is blocked with the friendly message.
3. A message like "We make a travel catalogue and want to add your business for free. No
   commission. Reply yes." is blocked when the content check is on.
4. A submission answered with `"verdict": "review"` (point `intastellar_shield_verify_url`
   at a small local stub that returns one) is delivered with "[Unsure]" in the subject, a
   comment lands in moderation, and with the setting on "block" both are rejected.
5. With `intastellar_shield_verify_url` pointed at an unreachable URL, the submission passes
   (fail-open) and is blocked when fail-open is off.
6. Login still works with the keys removed, and with the constant set.
Also run the Plugin Check plugin (`plugin-check`) and PHPCS with the WordPress standard if
available, and PHP 7.4 syntax compatibility (`php -l` under 7.4 if installed).

## Done when
The plugin installs from a zip, the settings page saves and tests the keys, every
integration listed above is protected and verified as described (or clearly marked
untested), `readme.txt` and the privacy text are written, translations exist for the nine
languages, and the checks above pass. End with a short report: what was tested in a real
browser, what wasn't, and anything you had to guess (hook names, the inta.dev URL, the
terms and privacy URLs).
