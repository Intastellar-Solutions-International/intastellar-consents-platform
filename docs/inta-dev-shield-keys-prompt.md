# Prompt: create Intastellar Shield keys on inta.dev

Paste everything below the line into a Claude Code session started in
`~/developers-portal` (the inta.dev site).

It deliberately contains **no database connection string**. inta.dev manages keys through
the Shield API with a service key that only reaches its own users' personal workspaces,
and never touches the production database. That database also holds the CMP and Analytics
data. Before pasting, set the same random `SHIELD_PORTAL_KEY` (32+ characters, e.g.
`openssl rand -hex 32`) on Vercel for the platform and in inta.dev's server environment.

---

Add an **Intastellar Shield** section to the signed-in account area of inta.dev, next to
the existing API keys page (`app/routes/account.api-keys.tsx`). **Any** signed-in inta.dev
user gets Shield keys there, including users who only signed in with **GitHub**. No
Intastellar organisation or Intastellar Consents setup is needed. The first visit is:
sign in → name the site and its domains → get the keys. After that the page lists sites,
copies the site key and secret, changes domains, creates a new secret and removes a site.
Shield is Intastellar's spam protection for website forms; "Intastellar Shield" is a
working name, so keep it in one constant.

Copy the structure, styling, i18n and copy-to-clipboard of `account.api-keys.tsx`.

## How it talks to Intastellar (server side only)

All calls go from inta.dev's **server** (loaders/actions), never from the browser.

1. **Service key:** a new server-only env var `SHIELD_PORTAL_KEY` (Intastellar gives you
   the value; the same one is set on the Shield API). Never send it to the browser, never
   log it, and never put it in client bundles. It lets inta.dev's server manage Shield keys
   **for its own users only**: their personal workspaces, never organisation sites.
2. **Whose workspace:** every request names the user in `X-Shield-Owner`, using the
   **inta.dev account id** (the `user_accounts` `_id`), e.g. `user:65f0c2a1b2…`. That's
   the same for a GitHub and an Intastellar sign-in of the same inta.dev account and doesn't
   change when the email does. Format: `<letters>:<letters, digits, . _ @ ->`, up to 100
   characters. Only send it for a signed-in user from inta.dev's own session; never take it
   from the request.
3. **Shield API:** base URL from env `SHIELD_API_BASE`, default
   `https://www.intastellarconsents.com`. Every request sends:
   ```
   Authorization: Bearer <SHIELD_PORTAL_KEY>
   X-Shield-Owner: user:<inta.dev account id>
   X-User-Email: <the user's verified email, if known>
   Content-Type: application/json
   ```
   No `Organisation` header (the API refuses it with the portal key).

### The first visit (the "no workspace yet" screen)
- `GET /api/shield-sites` → `{ "sites": [] }` means the user hasn't used Shield yet. Show one
  form: **site name** and **domains** (one per line or comma-separated) and a "Create keys"
  button, plus a sentence on what Shield is.
- Submit → `POST /api/shield-sites` with
  `{ "action": "start", "label": "My blog", "domains": "blog.example.com, localhost" }`.
  The first call opens the user's workspace and creates the site in the same request:
  ```json
  { "workspace": { "created": true },
    "sites": [ { …site… } ], "site": { …site… }, "secretKey": "shs_…" }
  ```
  Show both keys (copy buttons) and the install snippet right away. `start` is safe to
  repeat: with sites already there it only returns `{ workspace: { created: false }, sites }`
  and creates nothing. Without `domains` it just opens the workspace.
- After that, the normal page (below) with `create` for more sites.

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
| `start` | `label`, `domains` (optional) | see "The first visit" |
| `create` | `label` (optional, ≤ 80 chars), `domains` (array, or a comma/space-separated string) | `{ site, secretKey }`; 409 at 25 sites per workspace |
| `update` | `id`, `label`, `domains` | `{ site }` |
| `rotate` | `id` | `{ site, secretKey }`: the old secret stops working immediately |
| `reveal` | `id` | `{ site, secretKey }`; 409 for sites created before secrets could be shown again (tell them to use "New secret") |
| `revoke` | `id` | `{ ok: true }`: the site's forms stop working until the keys are removed from the site |

Errors come back as `{ "error": "…" }` with 400 (validation, e.g. "\"x\" isn't a valid
domain." or "At most 10 domains per site."), 401 (wrong/missing service key: a config
problem, log it server-side and show a generic error), 404 (not this user's site), 409 or
500. Show the message for 400/404/409.

Rules worth repeating in the UI:
- A domain also covers its subdomains; up to 10 per site; `localhost` allowed for testing.
  Domains don't need to be set up in Intastellar Consents.
- **Site key** `shk_…` is public (it goes in the page); the **secret key** `shs_…` stays on
  the developer's server (e.g. env var `INTA_SHIELD_SECRET`). Show it in a reveal field with
  a copy button. Don't keep it in loader data, the URL, logs or analytics longer than the
  response that shows it.
- Confirm before `rotate` and `revoke`, saying what breaks.

## The page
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
- The first-visit screen above replaces an empty state.
- Use the site's existing i18n for every text (all locales the account pages support).

## Done when
- A user signed in only with GitHub goes from sign-in to working keys in one form, with no
  Intastellar organisation or Consents setup, and can then list, create, reveal/copy, rotate
  and remove their keys. Errors give a clear message, not a crash.
- `SHIELD_PORTAL_KEY` exists only on the server; `X-Shield-Owner` always comes from the
  session, never from the browser.
- `npm run typecheck` and `npm run build` pass. Say what you couldn't verify, e.g. without
  a `SHIELD_PORTAL_KEY` to test against.
