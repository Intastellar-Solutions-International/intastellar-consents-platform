# Prompt: create Intastellar Shield keys on inta.dev

Paste everything below the line into a Claude Code session started in
`~/developers-portal` (the inta.dev site).

It deliberately contains **no database connection string**. inta.dev
manages keys through the platform's existing API, signed in as the developer, and
never touches the production database. That database also holds the CMP and Analytics
data. A direct connection would also bypass how secrets are stored (hashed and
encrypted with `SHIELD_SECRET`), which inta.dev would then need too.

---

Add an **Intastellar Shield** section to the signed-in account area of inta.dev, next to
the existing API keys page (`app/routes/account.api-keys.tsx`). Any signed-in developer
manages their own Shield keys there; no Intastellar organisation is needed: list sites, create keys, copy the site key and secret, change domains, create
a new secret, and remove a site. Shield is Intastellar's spam protection for website
forms; "Intastellar Shield" is a working name, so keep it in one constant.

Copy the structure, styling, i18n and copy-to-clipboard of `account.api-keys.tsx`.

## How it talks to Intastellar (server side only)

All calls go from inta.dev's **server** (loaders/actions), never from the browser. Don't
add a database connection or new secrets for this. The developer's Intastellar Accounts
sign-in is the authorisation.

1. **Token:** the Intastellar sign-in SDK keeps the developer's token in the `inta_acc`
   cookie on inta.dev, so it arrives with every request. Read it in the loader/action.
   **Check first** what it contains: it must decode to a JWT whose payload has
   `iss: "Intastellar Account"`, either as the raw JWT or as base64 of the whole JWT. Both
   are accepted as-is. Never split a base64 value on "." yourself. Never log the token or
   send it to the browser. If the cookie is missing or the API answers 401, show "Sign in
   again" and link to the existing login.
2. **Whose keys (no organisation needed):** by default the keys are the developer's own:
   send **no** `Organisation` header and the API covers the sites created by that signed-in
   account. That's the normal case on inta.dev.
   Optionally, a developer who is in an Intastellar organisation can switch to that
   organisation's keys (the same ones its admins see in the Intastellar Consents platform).
   List them with `POST https://apis.intastellarsolutions.com/analytics/settings/getOrganisation`,
   headers `Authorization: Bearer <token>`, `Content-Type: application/json`, body
   `{ "organisationMember": "<email>" }`. The answer is a list of organisations (`id`, `name`,
   …), possibly wrapped in `organisations` or `data`; an empty list is normal. Show a small
   switcher, "Personal" (default) plus each organisation, only when the list isn't empty, and
   keep the choice in the URL (`?org=<id>`). Personal keys stay personal; there's no moving them
   into an organisation yet.
3. **Shield API:** base URL from an env var `SHIELD_API_BASE`, default
   `https://www.intastellarconsents.com`. Every request sends:
   ```
   Authorization: Bearer <token>
   X-User-Email: <signed-in email>
   Content-Type: application/json
   Organisation: <organisation id>     ← only when an organisation is chosen
   ```
   Personal: the API confirms the token with Intastellar Accounts (401 when it isn't a valid
   session). Organisation: it also checks membership (403 otherwise).

### `GET {SHIELD_API_BASE}/api/shield-sites`
```json
{ "sites": [{
    "id": "12", "label": "Contact form", "domains": ["example.com", "localhost"],
    "siteKey": "shk_…", "secretPrefix": "shs_8147343…", "secretViewable": true,
    "createdAt": "2026-12-08T09:30:00.000Z",
    "last30": { "passed": 41, "blocked": 7, "reasons": { "honeypot": 3, "too-fast": 4 } }
}] }
```

### `POST {SHIELD_API_BASE}/api/shield-sites`, body `{ "action": … }`
| action | body | answer |
|---|---|---|
| `create` | `label` (optional, ≤ 80 chars), `domains` (array, or a comma/space-separated string) | `{ site, secretKey }` |
| `update` | `id`, `label`, `domains` | `{ site }` |
| `rotate` | `id` | `{ site, secretKey }`: the old secret stops working immediately |
| `reveal` | `id` | `{ site, secretKey }`; 409 for sites created before secrets could be shown again (tell them to use "New secret"); 400 "Unknown action" on platform versions without it (then hide "Show"/"Copy secret") |
| `revoke` | `id` | `{ ok: true }`: the site's forms stop working until the keys are removed from the site |

Errors come back as `{ "error": "…" }` with 400 (validation, e.g. "\"x\" isn't a valid
domain." or "At most 10 domains per site."), 401, 403, 404 or 500. Show the message.

Rules worth repeating in the UI:
- A domain also covers its subdomains; up to 10 per site; `localhost` allowed for testing.
  Domains don't need to be set up in Intastellar Consents.
- **Site key** `shk_…` is public (it goes in the page); the **secret key** `shs_…` stays on
  the developer's server (e.g. env var `INTA_SHIELD_SECRET`). Show it in a reveal field with
  a copy button. Don't keep it in loader data, the URL, logs or analytics longer than the
  response that shows it.
- Confirm before `rotate` and `revoke`, saying what breaks.

## The page
- The Personal/organisation switcher (only for developers in an organisation) in the header
  row, beside the title.
- "Add a site": name + domains → create → show both keys once with copy buttons, plus the
  install snippet with the new site key filled in:
  ```html
  <script src="https://analytics.consentsmanagement.com/api/shield-widget" async defer></script>
  <div class="inta-shield" data-sitekey="shk_…"></div>
  ```
  and link to the Shield docs on inta.dev (`/docs/shield/v1/getting-started`) if they exist.
- Sites table: name + domains, site key (shortened `shk_df52…dd74`, icon copy button),
  secret (`shs_8147…`, icon buttons to copy and show; copying fetches it with `reveal` in
  the same click), passed/blocked in the last 30 days, and actions: Domains, New secret,
  Remove. Keep keys on one line; don't let columns squeeze them.
- Empty state explaining what Shield is in one sentence, with "Add a site".
- Use the site's existing i18n for every text (all locales the account pages support).

## Done when
- Signed in, any developer can list, create, reveal/copy, rotate and remove their own keys
  without belonging to an organisation; members can also manage their organisation's keys.
  401/403/409/500 give a clear message, not a crash.
- No database connection, no Shield secret, no token leaves inta.dev's server.
- `npm run typecheck` and `npm run build` pass. Say what you couldn't verify, such as the
  `inta_acc` format, if you had no signed-in session to test with.
