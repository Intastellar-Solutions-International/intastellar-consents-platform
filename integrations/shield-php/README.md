# Intastellar Shield for plain PHP sites

Spam protection for forms. It needs no cookies and has no puzzles. The browser solves a small
proof-of-work task (about 0.3 s) while the visitor fills in the form. On submit it gets a
single-use token, which your PHP checks with us.

## 1. Get keys

In the platform, go to **Intastellar Shield → Sites & keys** (or use the Intastellar Shield
page on inta.dev), add the site's domains, and click **Create keys**. You get a **site key**
(`shk_…`, public) and a **secret key** (`shs_…`), which you can copy again later from the same
page. Keep the secret key on the server only, for example
in an environment variable `INTA_SHIELD_SECRET`.

## 2. In the page with the form

```html
<script src="https://shield.cdn.intastellar.eu/shield" async defer></script>

<form method="post" action="/contact.php">
  <input name="email" type="email" required>
  <textarea name="message"></textarea>
  <div class="inta-shield" data-sitekey="shk_YOUR_SITE_KEY"></div>
  <button type="submit">Send</button>
</form>
```

Visitors see no puzzle. Where you place the `div`, the widget shows a small "Protected by
Intastellar Shield" badge (in the page's language, in the colour of the surrounding text). It also
adds a hidden `inta-shield-response` field and a hidden honeypot field (`inta_shield_hp`) inside the
`div`.

If the site sends a Content-Security-Policy, allow `https://shield.cdn.intastellar.eu` in
both `script-src` and `connect-src`.

## 3. In the PHP that handles the form

```php
require __DIR__ . '/IntaShield.php';

$check = IntaShield::verify(getenv('INTA_SHIELD_SECRET'));
if (!$check['success'] && $check['verdict'] !== 'review') {
    http_response_code(400);
    exit('Your message could not be sent. Please try again.');
}
if ($check['verdict'] === 'review') {
    $subject = '[Unsure] ' . $subject;   // the checks weren't sure: send it, marked
}
// … send the mail / save the lead as before
```

`verdict` is `pass`, `review` or `block`. `review` means the checks weren't sure (a score
between 0.35 and 0.65, with no hard reason). Sending those marked, instead of dropping them,
means a real enquiry is never lost to a borderline score. Mark them in the platform's Activity
page (they show as "Unsure"); those marks teach the checks the most. If you only check
`success`, it works as before: unsure messages from 0.5 up pass, the rest are blocked.

Before an unsure visitor gets a token, their browser does a second, harder proof-of-work task
(about a second). People hardly notice it; a bot sending thousands of messages pays for every one.

`verify()` also sends the form's fields (`$_POST`, without the Shield fields and anything that
looks like a password or card number), so the text is checked too: sales pitches, listing and
SEO offers, the sender advertising their own website, fake phone numbers like `1000000000`, and
lots of links. The fields are checked in memory and not stored. What's kept is the reason codes and a
similarity fingerprint of the message (numbers the text can't be rebuilt from), so the same
spam is recognised when it's sent again or to many sites.
Pass your own array as the fourth argument, or `array()` to skip the content check:

```php
$check = IntaShield::verify(getenv('INTA_SHIELD_SECRET'), null, true, array('message' => $message));
```

`$check` also has `score` (0–1) and `reasons`, for example `["honeypot"]`, `["too-fast"]` or
`["no-interaction", "hosting-network"]`. Log them if you want to see why something was blocked.

A token works once and expires 5 minutes after the visitor submits the form. If our service is
unreachable, `verify()` lets the submission through and adds `service-unavailable`. Pass
`false` as the third argument to reject it instead.

## Naming forms, thresholds and your own lists

Forms are named automatically: from the form's `name` or `id` (unless it's generated, like a
GUID), its `aria-label`, its heading, or the page it posts to (`/contact.php` → `contact`).
Set your own action name to keep it stable when the page changes:

```html
<div class="inta-shield" data-sitekey="shk_YOUR_SITE_KEY" data-action="contact"></div>
```

```php
$check = IntaShield::verify(getenv('INTA_SHIELD_SECRET'));
if (!$check['success'] || ($check['action'] ?? null) !== 'contact') { /* reject */ }
```

The response also has `threshold`, the pass mark used: by default 0.5. Change it for the
site or per form under **Scores** in the dashboard. Allow and block lists (an office IP, a
partner's email domain, a spam phrase) are under **Allow & block**. Email domains and phrases
need the form's fields, which IntaShield.php sends by default.

## Protecting email addresses and phone numbers

Scrapers collect addresses from page HTML for spam lists. Shield keeps them out of the HTML: the
page carries them encrypted, and the Shield script shows them to visitors after the same quiet
check that protects forms. Scrapers that only read the HTML never see them; browsers driven by
scripts are refused, and visitors that look like a script (a data centre network, headless traits,
many pages in a row) have to click first.

For a whole site, wrap the output once, at the top of every page or in a shared header include:

```php
require __DIR__ . '/IntaShield.php';

ob_start(function ($html) {
    return IntaShield::protectPage($html, getenv('INTA_SHIELD_SECRET'));
});
```

`protectPage()` replaces every `mailto:` and `tel:` link, and every email address written in
the page's text, and adds the script if the page doesn't load it. Links keep their own text
("Email us"); links and text that showed the address show "Show email address" / "Show phone
number" until it's revealed. Addresses in `<head>`, `<script>`, `<style>`, `<textarea>` and in
attributes other than `href` are left alone. Phone numbers are only protected in `tel:` links.
In schema markup (`<script type="application/ld+json">`) the `@` of each email address is written
as the JSON escape `\u0040`: search engines read the same address, scrapers searching the HTML
for `name@domain` don't find it.

Each address is encrypted once by Intastellar and cached in a file (in the system temp folder,
or `cacheDir`), so after the first view a page costs no request. If that fails, the page is
left as it was. Options:

```php
IntaShield::protectPage($html, $secret, array(
    'cacheDir'  => __DIR__ . '/cache',
    'emailText' => 'Vis e-mailadresse',
    'phoneText' => 'Vis telefonnummer',
    'script'    => false,   // you load the Shield script yourself
    'badge'     => 'footer', // "Protected by Intastellar Shield" at the end of the last <footer>
));

echo IntaShield::contact($secret, 'info@example.com');            // a link showing the address
echo IntaShield::contact($secret, '+45 12 34 56 78', 'Call us');  // keeps its text
echo IntaShield::badge();   // the badge, wherever you want it (under the contact details, say)
```

Every protected address says so by itself: while it waits for a click it carries the Shield
symbol, and on hover it shows "Protected by Intastellar Shield" (unless the link has its own
`title`). For the badge as well, use `'badge' => 'footer'` or print `IntaShield::badge()`;
without PHP it's `<div class="inta-shield-badge"></div>` on a page that loads the Shield script.

Without PHP, make the code for one address under **Emails & phones** in the dashboard, or
encrypt addresses from any backend:

```
POST https://analytics.consentsmanagement.com/api/shield-seal
Authorization: Bearer shs_YOUR_SECRET_KEY
Content-Type: application/json

{ "contacts": ["info@example.com", "+45 12 34 56 78"] }

→ { "siteKey": "shk_…", "contacts": [{ "type": "email", "value": "info@example.com", "sealed": "v1.…" }, …] }
```

and print each one as:

```html
<a class="inta-shield-contact" href="#" data-sitekey="shk_…" data-contact="v1.…">Show email address</a>
```

`data-text="keep"` keeps the element's text instead of replacing it with the address, and
`data-reveal="click"` shows nothing until the visitor clicks. Encrypted values never expire,
work only on the site's own domains, and keep working when you create a new secret key.

## Test keys

For staging and automated tests. They work on any domain, need no account and never show up
in the statistics. A real secret rejects tokens made with a test site key.

| Key | Behaviour |
| --- | --- |
| `shk_test_always_pass` | Site key: every token passes |
| `shk_test_always_block` | Site key: every token fails |
| `shs_test_always_pass` | Secret: every check passes |
| `shs_test_always_fail` | Secret: every check fails |
| `shs_test_token_spent` | Secret: answers `timeout-or-duplicate` |

## Verifying without IntaShield.php (any language)

Your server makes the same call that `IntaShield.php` makes:

```
POST https://analytics.consentsmanagement.com/api/shield-siteverify
Authorization: Bearer shs_YOUR_SECRET_KEY
Content-Type: application/json

{ "response": "<the form's inta-shield-response field>",
  "fields": { "name": "…", "email": "…", "message": "…" } }
```

`fields` is optional: the form's fields as name → value, for the content check.
```sh
curl -X POST https://analytics.consentsmanagement.com/api/shield-siteverify \
  -H "Authorization: Bearer $INTA_SHIELD_SECRET" \
  -d "response=$TOKEN"
```

You can also send the body form-encoded, and send the secret as a `secret` field instead of
the header. The response has the same shape as Cloudflare Turnstile and reCAPTCHA:

```json
{ "success": true, "challenge_ts": "2026-12-08T09:30:00.000Z", "hostname": "www.example.com",
  "score": 1, "reasons": [], "verdict": "pass", "error-codes": [] }
```

Accept the submission when `success` is `true`. Also accepting `"verdict": "review"` (unsure),
marked for checking, means borderline messages aren't lost. Each token can be verified once.

| error code | meaning |
|---|---|
| `missing-input-secret` | No secret key sent |
| `invalid-input-secret` | The secret key is wrong or the site was removed |
| `missing-input-response` | The form arrived without a token, usually a bot posting directly |
| `invalid-input-response` | The token is malformed or belongs to another site |
| `timeout-or-duplicate` | The token is older than 5 minutes or was already verified |
| `low-score` | Looks like spam; see `reasons` |

Content reasons (only when `fields` is sent): `spam-content` (several kinds of sales/listing/SEO
pitch at once: fails on its own), `sales-pitch`, `promotes-own-site`, `fake-phone`, `many-links`
(each lowers the score by 0.3 by default), `known-spam` (the same text as a message marked as
spam: fails on its own) and `mass-sent` (the same text reached many other sites' forms this
week: lowers the score by 0.4). The soft penalties adapt per site to the "spam" / "not spam"
marks in the platform's Activity page.

## Forms sent with JavaScript, React/Next, modals, several forms

Nothing extra is needed when the `div` is inside a `<form>` that is sent through its submit
event, including forms whose own handler calls `preventDefault()` and sends with `fetch`:

- The widget catches the submit before your handlers, puts a **new token** in the form, then
  submits again, so your handler runs as usual with the token in `new FormData(form)`. Every
  attempt gets its own token, so the form can be sent again after an error.
- In a React `onSubmit` that builds its own request body, read the token with
  `IntaShield.getResponse(event.currentTarget)` (or listen for the `inta-shield:token` event).
- Widgets that appear later (React/Next mounting, modals, wizard steps) are found
  automatically, and if a re-render removes the hidden field or badge they're put back.
- A form starts its small calculation when it comes on screen or is first touched, so hidden
  modals and many forms on one page don't all work at once.

Code that sends without a submit event (`form.submit()`, a request built from component state
with no `<form>`) uses manual mode:

```html
<div class="inta-shield" data-sitekey="shk_…" data-mode="manual"></div>
```
```js
const token = await IntaShield.execute('#contact');   // a new token each call; also fills the hidden field
await fetch('/contact.php', { method: 'POST', body: JSON.stringify({ ...data, 'inta-shield-response': token }) });
```

The script loads `async`; to call it as soon as it's ready, add `?onload=myFunction` to the
script URL or listen for `inta-shield:ready` on `window`. `IntaShield.reset(target)` clears the
token and prepares a new one.
