# Intastellar Shield for plain PHP sites

Spam protection for forms. It needs no cookies and has no puzzles. The browser solves a small
proof-of-work task (about 0.3 s) while the visitor fills in the form. On submit it gets a
single-use token, which your PHP checks with us.

## 1. Get keys

In the platform, go to **Settings → Spam protection**, add the site's domains, and click **Create keys**.
You get a **site key** (`shk_…`, public) and a **secret key** (`shs_…`, shown once). The same
page lets you download `IntaShield.php`. Keep the secret key on the server only, for example
in an environment variable `INTA_SHIELD_SECRET`.

## 2. In the page with the form

```html
<script src="https://analytics.consentsmanagement.com/api/shield-widget" async defer></script>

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

If the site sends a Content-Security-Policy, allow `https://analytics.consentsmanagement.com` in
both `script-src` and `connect-src`.

## 3. In the PHP that handles the form

```php
require __DIR__ . '/IntaShield.php';

$check = IntaShield::verify(getenv('INTA_SHIELD_SECRET'));
if (!$check['success']) {
    http_response_code(400);
    exit('Your message could not be sent. Please try again.');
}
// … send the mail / save the lead as before
```

`verify()` also sends the form's fields (`$_POST`, without the Shield fields and anything that
looks like a password or card number), so the text is checked too: sales pitches, listing and
SEO offers, the sender advertising their own website, fake phone numbers like `1000000000`, and
lots of links. The fields are checked in memory and not stored; only the reason codes are kept.
Pass your own array as the fourth argument, or `array()` to skip the content check:

```php
$check = IntaShield::verify(getenv('INTA_SHIELD_SECRET'), null, true, array('message' => $message));
```

`$check` also has `score` (0–1) and `reasons`, for example `["honeypot"]`, `["too-fast"]` or
`["no-interaction", "hosting-network"]`. Log them if you want to see why something was blocked.

A token works once and expires 5 minutes after the visitor submits the form. If our service is
unreachable, `verify()` lets the submission through and adds `service-unavailable`. Pass
`false` as the third argument to reject it instead.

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
  "score": 1, "reasons": [], "error-codes": [] }
```

Accept the submission only when `success` is `true`. Each token can be verified once.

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
(each lowers the score by 0.3).

## Forms sent with JavaScript (fetch/XHR)

```html
<div class="inta-shield" data-sitekey="shk_…" data-mode="manual"></div>
```
```js
const token = await IntaShield.execute(form);   // also fills the hidden field
fetch('/contact.php', { method: 'POST', body: new FormData(form) });
```
