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

Nothing is shown on the page. The widget adds a hidden `inta-shield-response` field and a hidden
honeypot field (`inta_shield_hp`) inside the `div`.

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

`$check` also has `score` (0–1) and `reasons`, for example `["honeypot"]`, `["too-fast"]` or
`["no-interaction", "hosting-network"]`. Log them if you want to see why something was blocked.

A token works once and expires 5 minutes after the visitor submits the form. If our service is
unreachable, `verify()` lets the submission through and adds `service-unavailable`. Pass
`false` as the third argument to reject it instead.

## Forms sent with JavaScript (fetch/XHR)

```html
<div class="inta-shield" data-sitekey="shk_…" data-mode="manual"></div>
```
```js
const token = await IntaShield.execute(form);   // also fills the hidden field
fetch('/contact.php', { method: 'POST', body: new FormData(form) });
```
