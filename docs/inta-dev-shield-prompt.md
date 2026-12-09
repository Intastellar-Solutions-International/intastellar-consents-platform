# Prompt: add Shield (spam protection) to inta.dev

Paste everything below the line into a Claude Code session started in
`~/developers-portal` (the inta.dev site). Everything it needs to know about
the feature is included, so it doesn't need access to this repo.

---

Add developer documentation to inta.dev for a new Intastellar product: **spam protection for
website forms**, an alternative to Google reCAPTCHA and Cloudflare Turnstile. Its working name
is **Shield**. The final product name and brand aren't decided yet, so:

- Call it "Intastellar Shield" in the text.
- Use `shield` as the docs slug (`content/docs/shield/`, URLs `/docs/shield/v1/...`).
- Keep the name in as few places as possible (front matter titles, one constant if the hub
  needs one) so a later rename is a small change. Don't hard-code it into shared
  components.

## Before writing

Look at how existing products are documented and copy those conventions exactly:
`content/docs/analytics/` and `content/docs/cookie-banner/` (front matter fields such as
`title`, `description`, `hub_order`, `hub_tagline`, `order`, `lastUpdated`, the versioned link
format `/docs/<product>/v1/<page>`, and the "In this section" index page). Also check:
- how a new product is registered: `app/lib/docs.server.ts`, `app/lib/docs-versions.ts`,
  sitemap, search index (`scripts/build-search-index.mjs`) and the docs hub/home page;
- how translations are organised (`content/docs/da`, `de`, `fr`, `nl`, `pt-br`), and whether
  missing translations fall back to English. Write English first. Only add translated pages if
  every other product has them for every page; otherwise rely on the fallback and say so.
- whether `app/lib/status-targets.server.ts` should probe the new endpoints (see "Endpoints").
- the changelog (`app/lib/changelog.server.ts`): add an entry if products get manual entries.

Run `npm run typecheck` and `npm run build` at the end and fix anything you broke.

## Pages to write

1. **Overview** (`index.mdx`): what it does, how it differs from reCAPTCHA/Turnstile, how it
   works in 4 steps, privacy, limits, and links to the other pages.
2. **Getting started**: create keys in the platform, add the widget, verify on the server.
   Plain HTML form plus PHP example.
3. **Server-side verification (API)**: the siteverify reference, with examples in curl, PHP
   (no library), Node.js (fetch), and Python (requests).
4. **PHP library** (`IntaShield.php`): download, usage, fail-open behaviour.
5. **JavaScript forms**: `data-mode="manual"` and `IntaShield.execute()` for fetch/XHR
   forms.
6. **How detection works & troubleshooting**: scoring, reasons, error codes, common
   problems (CSP, token expired, testing on localhost, double submit).
7. **Migrating from reCAPTCHA / Turnstile**: a short field-by-field mapping.

Keep pages short and scannable. Lead with code. Be honest about what it doesn't stop (see Limits).

## Facts (use only these; don't invent options that aren't listed)

### What it is
- Spam protection for forms with no puzzle and no checkbox. The only thing visitors see is a small
  "Protected by Intastellar Shield" badge where the widget's `div` is placed.
- **No cookies, no local storage, no tracking.** Nothing about the visitor is stored except a
  hash of their IP that changes every day (so a visitor can't be followed across days).
  Records are deleted after 30 days. All data is stored in the EU (Frankfurt).
- **Form content:** when the site's server sends the form's fields for the content check, the
  text is checked in memory and never stored or logged. What's kept is the reason codes and a
  similarity fingerprint of the message (a set of numbers the text can't be rebuilt from), so
  the same spam is recognised when it comes again or is sent to many sites. Deleted after 30
  days, or after a year when the site owner marked the submission as spam or not spam.
- **It learns from feedback:** site owners mark submissions "spam" or "not spam" in the
  platform, and the checks adjust to that site. Don't promise accuracy numbers.
- Because it sets no cookies and stores nothing on the device, it doesn't need an entry in
  the cookie banner. Say "designed to work without consent", not a legal guarantee.

### How it works
1. The widget script loads with the page and fetches a signed **proof-of-work challenge**:
   find a number n where SHA-256(salt + n) equals a given hash. The browser solves it in the
   background (about 0.3 s at normal difficulty) while the visitor fills in the form.
2. When the form is submitted, the widget sends the solution plus a few signals to Intastellar
   and gets back a **single-use token**, which it puts in a hidden form field
   `inta-shield-response`, then submits the form.
3. The site's **server** sends the token and its **secret key** to the siteverify API.
4. The API answers `success: true/false` with a score and reasons. The server accepts or
   drops the submission.

Requests that skip the widget (bots posting straight to the form URL) have no token and fail.

### Keys
- Created by an organisation admin in the **Intastellar Consents platform → Settings → Spam
  protection**: give the site a name and its domains, click **Create keys**.
- **Site key** `shk_…` (public, goes in the page) and **secret key** `shs_…` (server only,
  shown once). Store the secret in an environment variable, e.g. `INTA_SHIELD_SECRET`.
- A domain covers its subdomains (`example.com` also allows `www.example.com`). Up to 10
  domains per site. Add `localhost` to test locally.
- The same page can: edit domains, create a new secret (the old one stops working
  immediately), remove the site, and show passed/blocked counts for the last 30 days with
  the main reasons. It also offers `IntaShield.php` for download.
- The domains don't need to be set up in Intastellar Consents.

### Widget (HTML)
```html
<script src="https://analytics.consentsmanagement.com/api/shield-widget" async defer></script>

<form method="post" action="/contact.php">
  <input name="email" type="email" required>
  <textarea name="message"></textarea>
  <div class="inta-shield" data-sitekey="shk_YOUR_SITE_KEY"></div>
  <button type="submit">Send</button>
</form>
```
- The `div` must be **inside** the `<form>`. The widget adds two hidden inputs inside it:
  `inta-shield-response` (the token) and `inta_shield_hp` (a honeypot, hidden from people and
  screen readers).
- It also shows a small badge there: a shield icon and "Protected by Intastellar Shield", linking
  to intastellar.eu. The badge is translated from the page's `<html lang>` (da, de, sv, nb, nl, fr,
  es, it, pl; English otherwise), uses the colour of the surrounding text at reduced opacity, and
  sits in a shadow root so the site's CSS doesn't affect it. Put the `div` where the badge should
  appear, typically just above the submit button. There is no option to hide it.
- Attributes on `.inta-shield`:
  - `data-sitekey` (required)
  - `data-response-field`: rename the token field (default `inta-shield-response`)
  - `data-mode="manual"`: don't hook the form's submit; call `IntaShield.execute()` yourself
  - `data-callback="fnName"`: a global function called with each new token
- JavaScript API (all take a form, the widget element or a selector):
  - `IntaShield.execute(target)` → Promise with a **new** token; also fills the hidden field
  - `IntaShield.getResponse(target)` → the current token (string, may be empty)
  - `IntaShield.reset(target)` → clears the token and prepares a new one
  - `IntaShield.render(target)` → set up a widget now (normally automatic)
  - Events: `inta-shield:token` (bubbles from the widget, `detail.token`) and
    `inta-shield:ready` on `window`. Script URL `?onload=fnName` calls `fnName` when ready.
- **Dynamic pages work without extra code** when the `div` is inside a `<form>` sent through
  its submit event:
  - The widget catches every submit before the site's own handlers, makes a new token, then
    submits again, so the site's handler (also one that calls `preventDefault()` and sends with
    `fetch(new FormData(form))`, or React's `onSubmit`) runs with the token in the form. One
    token per attempt, so AJAX forms can be sent again after an error.
  - Several forms and modals on one page: each form starts its calculation when it comes on
    screen or is first touched.
  - React/Next: widgets mounted later are found automatically; if a re-render removes the
    widget's hidden field or badge, they're put back. In an `onSubmit` that builds its own
    body, read `IntaShield.getResponse(e.currentTarget)`.
  - Not covered automatically: `form.submit()` (no submit event) and requests built without a
    `<form>`; use `data-mode="manual"` and `execute()` there.
- If the widget can't reach Intastellar, the form is still submitted, without a token, so the
  server rejects it with its own message instead of the button doing nothing.
- Needs HTTPS (or localhost): it uses the browser's Web Crypto API.
- **Content-Security-Policy**: allow `https://analytics.consentsmanagement.com` in both
  `script-src` and `connect-src`.

JavaScript-submitted forms:
```html
<div class="inta-shield" data-sitekey="shk_…" data-mode="manual"></div>
```
```js
const token = await IntaShield.execute(form);   // also fills the hidden field
await fetch('/contact.php', { method: 'POST', body: new FormData(form) });
```
Each token works once: call `execute()` again for every submission (it always returns a new
one). React example worth showing: an `onSubmit` with `e.preventDefault()` that reads
`IntaShield.getResponse(e.currentTarget)` and posts it with the component's state.

### Siteverify API
`POST https://analytics.consentsmanagement.com/api/shield-siteverify` (server-to-server only,
never from the browser, since it needs the secret).

Request: JSON or form-encoded body.
- `response` (required): the token from the `inta-shield-response` field
- secret: either the header `Authorization: Bearer shs_…` **or** a body field `secret`
- `fields` (optional): the form's fields as an object of name → value (or that object as a JSON
  string in a form-encoded body), for the content check. Leave out passwords and card numbers;
  fields with names like password, card, cvc, iban, token are ignored anyway. Limits: 50
  fields, 5,000 characters each, 20,000 in total.

```
POST /api/shield-siteverify
Authorization: Bearer shs_…
Content-Type: application/json

{ "response": "<token>" }
```
```sh
curl -X POST https://analytics.consentsmanagement.com/api/shield-siteverify \
  -H "Authorization: Bearer $INTA_SHIELD_SECRET" \
  -d "response=$TOKEN"
```

Response (same shape as Turnstile/reCAPTCHA, plus `score` and `reasons`):
```json
{
  "success": true,
  "challenge_ts": "2026-12-08T09:30:00.000Z",
  "hostname": "www.example.com",
  "score": 1,
  "reasons": [],
  "error-codes": []
}
```
- `success`: accept the submission only when this is `true`.
- `challenge_ts`: when the token was issued (ISO 8601). `hostname`: the page it was issued on.
- `score`: 0 to 1. `success` is true at 0.5 or higher.
- Tokens are **single-use** and **expire 5 minutes** after the visitor submits.

HTTP status: 200 for every verification result, including failures (check `success`). 400
when the secret is missing, 401 when the secret is wrong, 405 for anything but POST.

Error codes:
| code | meaning |
|---|---|
| `missing-input-secret` | No secret key sent |
| `invalid-input-secret` | The secret key is wrong or the site was removed |
| `missing-input-response` | The form arrived without a token, usually a bot posting directly |
| `invalid-input-response` | The token is malformed or belongs to another site |
| `timeout-or-duplicate` | The token is older than 5 minutes or was already verified |
| `low-score` | Looks like spam; see `reasons` |

### Reasons and scoring
Hard signals: any one of these sets the score to 0.
- `honeypot`: the hidden trap field was filled in
- `webdriver`: the browser reports it's automated (Selenium, Puppeteer, Playwright…)
- `too-fast`: submitted within 2 seconds of the page loading
- `bot-ua`: the user agent is a bot, a script (curl, python-requests…) or missing

Soft signals: each lowers the score by 0.3. One still passes; two fail.
- `no-interaction`: no mouse, touch or keyboard use in the form
- `hosting-network`: sent from a data-centre/cloud network
- `rate-limited`: more than 10 submissions from the same IP to the site in 10 minutes. That IP
  also gets a 10× harder proof-of-work puzzle.

Content signals: only when the server sends `fields`. Aimed at cold outreach that real people
or tools send through contact forms (directory/listing offers, "free, no commission", "reply
yes", SEO and backlinks, web design and lead-gen pitches, crypto), in English, German and Danish.
- `spam-content` (hard): the text matches three or more kinds of pitch at once
- `sales-pitch` (soft): one or two kinds; each one lowers the score by 0.3
- `promotes-own-site` (soft): the sender's own company domain (from their email address, not
  Gmail/Outlook etc.) is advertised in the message
- `fake-phone` (soft): a phone field like `1000000000`, `1234567890` or `5555555`
- `many-links` (soft): three or more links, or a link shortener (bit.ly …)

Use a real example in the docs, e.g. a "we make a travel catalogue and want to add your
business, it's free and there's no commission, send 'yes' to …" message with a fake phone
number: it fails with `spam-content`, `promotes-own-site` and `fake-phone`.

### PHP library (`IntaShield.php`)
A single file with no dependencies, for PHP 7.0+. It uses cURL, or falls back to
`file_get_contents`. Download it from Settings → Spam protection, or from
`https://analytics.consentsmanagement.com/api/shield-php`.
```php
require __DIR__ . '/IntaShield.php';

$check = IntaShield::verify(getenv('INTA_SHIELD_SECRET'));
if (!$check['success']) {
    http_response_code(400);
    exit('Your message could not be sent. Please try again.');
}
// send the mail / save the lead as before
```
- Signature: `IntaShield::verify($secret, $token = null, $failOpen = true, $fields = null)`.
  With no token it reads `$_POST['inta-shield-response']`. Returns the siteverify response as
  an array.
- **Content check is on by default:** with `$fields = null` it sends `$_POST` (without the
  Shield fields and anything that looks like a password or card number). Pass your own array
  to choose the fields, or `array()` to turn the content check off.
- **Fail-open:** if Intastellar can't be reached (network error, timeout of 5 s, 5xx), it
  returns `success => true` with `error-codes => ['service-unavailable']`, so an outage never
  costs a lead. Pass `false` as the third argument to reject instead. Mention the trade-off
  (spam gets through during an outage). Developers calling the API directly should decide
  the same thing themselves.

### Migrating from reCAPTCHA / Turnstile
| | reCAPTCHA v2/v3 | Turnstile | Intastellar Shield |
|---|---|---|---|
| Script | google.com/recaptcha/api.js | challenges.cloudflare.com/turnstile/v0/api.js | analytics.consentsmanagement.com/api/shield-widget |
| Element | `div.g-recaptcha` | `div.cf-turnstile` | `div.inta-shield` |
| Token field | `g-recaptcha-response` | `cf-turnstile-response` | `inta-shield-response` |
| Verify URL | google.com/recaptcha/api/siteverify | challenges.cloudflare.com/turnstile/v0/siteverify | analytics.consentsmanagement.com/api/shield-siteverify |
| Body | `secret`, `response` | `secret`, `response` | `secret` (or Bearer header), `response` |

`remoteip` and `idempotency_key` are **not** supported; leave them out. The response has the
same `success`, `challenge_ts`, `hostname` and `error-codes` fields, so most server code only
needs the URL and field name changed.

### Limits (say these plainly)
- It stops automated spam: bots and scripts posting in bulk. The content check also catches
  typical cold outreach typed in by people, but only the patterns it knows: a hand-written
  message that doesn't look like a pitch gets through, and an unusual real enquiry could be
  flagged. It doesn't judge the meaning of the text.
- No WordPress plugin or form-builder integrations yet. Today it works with any site where
  you can add the script and check the token on the server.
- There's no fallback challenge (no puzzle) for a visitor who is wrongly flagged.
  They'll see your server's error message. Suggest writing that message so they can contact
  you another way.

## Style
- Write for developers. Use short sentences, code first and explanation after.
- Don't promise compliance ("GDPR-compliant"). Describe what it does and doesn't store.
- Don't mention internal details (database tables, Vercel, HMAC secrets, `analytics_*`).
- When done, list the files you added or changed and anything you couldn't verify.
