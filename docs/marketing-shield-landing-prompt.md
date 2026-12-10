# Prompt: Intastellar Shield landing page on intastellar.eu

Paste everything below the line into a Claude Code session started in `~/website`
(intastellar.eu). The page must live at **`https://www.intastellar.eu/shield`**: every
"Protected by Intastellar Shield" badge on customer sites already links there.

---

Build the marketing landing page for **Intastellar Shield** at `/shield`: free spam
protection for website forms, an alternative to Google reCAPTCHA. "Intastellar Shield" is a
working name, so keep it in one place (a constant or one translation key family) to make a
rename easy.

If `/shield` already exists from an earlier version of this prompt, update it to match
this one instead of starting over (new sections: "It learns from you", two more cards in
"What it catches", the privacy and FAQ additions).

## Follow the site's existing patterns

Study `analytics.php` (and its `analytics/` subpages) first and build `shield.php` the same
way:
- `$pageKey`, `$pageTitle`, `$pageDescription`, `$pageOgImage`, then
  `includes/head.php` and `includes/nav.php`
- the sticky sub-header with brand + subnav
- every visible text through `t('shield.…', 'English default')` with keys added to the
  language files in `lang/` for every locale the site has
- `locale_url()` for internal links, existing button/section classes, no new CSS framework
- the URL rewrite in `.htaccess` (like `RewriteRule ^analytics/?$ /analytics.php [L]`) and in
  `router.php` if local dev routes there, an entry in `sitemap.xml`, a line in `llms.txt`
- a product entry in the main navigation/footer wherever Analytics and the cookie banner
  are listed
- an OG image at `/assets/og/shield-og.jpg` (make one in the style of the existing ones, or
  leave a clearly named placeholder and say so)

One page is enough for now (no subpages); use in-page anchors for the subnav.

## Audience and goal

Developers and site owners with a contact or signup form who get spam, use or consider
reCAPTCHA, and care about privacy and EU data. **Primary goal: get free keys.** The
secondary goal is reading the docs.

- Primary CTA **"Get free keys"** → the Intastellar Shield page in the inta.dev account
  area (find its route in `~/developers-portal/app/routes` or ask; sign-in with GitHub
  works). Secondary CTA **"Read the docs"** → `https://inta.dev/docs/shield/v1` (check it
  exists; otherwise link `https://inta.dev/docs`).
- Customers of Intastellar Consents can also create keys in the platform (Intastellar
  Shield → Sites & keys). Mention it once, near the end.

## Sections (in this order)

1. **Hero:** headline about stopping form spam without puzzles or tracking, one sentence
   below it, the two CTAs, and a small "Free · No cookies · Data stored in the EU" line.
   Visual: a simple contact form mockup with the real badge under it (shield icon +
   "Protected by Intastellar Shield", small, muted), plus a blocked spam message beside it.
2. **The problem with puzzles and trackers:** puzzles annoy real visitors, and Google
   reCAPTCHA loads Google services and sets Google cookies, which in the EU usually means asking for
   consent first. Shield shows no puzzle, sets no cookies and stores data in the EU.
3. **How it works (4 steps):**
   1. The script loads with the page.
   2. While the visitor fills in the form, their browser solves a small calculation (about
      0.3 s, invisible).
   3. On submit, the form gets a single-use token.
   4. Your server checks the token (and, optionally, the message text) with one API call.
   Forms posted without the widget, which is what most spam bots do, have no token and fail.
   One line under the steps: **when it isn't sure, it doesn't show a puzzle.** The browser
   does a harder calculation first (about a second; bots sending thousands pay for each),
   and your site can deliver the message marked "Unsure" instead of losing it.
4. **What it catches:** a grid of cards. Bots that skip the page; automated browsers; forms
   sent within 2 seconds; the hidden trap field; bot/script user agents; data-centre networks;
   too many submissions from one IP; and **written spam**: sales and SEO pitches, "add your
   business to our free directory, reply yes" offers, the sender advertising their own
   site, fake phone numbers like 1000000000, link-stuffed messages (English, German, Danish).
   Two more cards: **the same spam again** (a message like one you marked as spam is blocked
   next time, even with the name or link swapped) and **mass-sent messages** (the same text
   arriving at many different sites' forms in one week, which real enquiries almost never do).
5. **It learns from you:** a short section with a simple visual (an activity row with a
   "This was spam" / "This wasn't spam" button, and a signal that "counts 40% less").
   - Site owners see every checked submission in their dashboard and can mark one "This was
     spam" or "This wasn't spam".
   - The checks then adjust **to that site**: a signal that keeps showing up on its real
     visitors counts less there (e.g. a B2B site whose customers use company VPNs), one that
     keeps letting spam through counts more. Hard bot signals never relax.
   - Every site starts from what all sites have taught, and no single account can steer the
     others.
   - The dashboard shows what changed ("Learned from feedback").
   - The marking happens in the Intastellar Shield dashboard on intastellarconsents.com
     (sign in with an Intastellar account). Don't imply it's on inta.dev.
   Don't promise accuracy numbers or that it "gets smarter every day"; say what it does.
6. **Install in two steps:** real code.
   ```html
   <script src="https://analytics.consentsmanagement.com/api/shield-widget" async defer></script>
   <form method="post" action="/contact.php">
     …
     <div class="inta-shield" data-sitekey="shk_YOUR_SITE_KEY"></div>
     <button type="submit">Send</button>
   </form>
   ```
   ```php
   require __DIR__ . '/IntaShield.php';
   $check = IntaShield::verify(getenv('INTA_SHIELD_SECRET'));
   if (!$check['success'] && $check['verdict'] !== 'review') { http_response_code(400); exit('Please try again.'); }
   ```
   Plus one line: any language can call the verify API directly, and the response has the
   same shape as reCAPTCHA and Turnstile, so switching is mostly a URL and a field name.
7. **Works with modern sites:** plain PHP and HTML forms, AJAX/fetch forms, React and
   Next.js (late-mounted forms, re-renders), modals and several forms on one page, with no
   extra code when the form is sent through its submit event.
8. **Privacy:** no cookies, no local storage, no device fingerprinting. The only thing kept
   is a daily-changing hash of the IP for rate limiting, deleted after 30 days. Form text
   sent for the content check is checked in memory and never stored; only a similarity
   fingerprint of the message is kept (numbers the text can't be rebuilt from), so repeated
   and mass-sent spam is recognised. It's deleted after 30 days, or after a year when the
   site owner marked the submission as spam or not spam (that's what the checks learn from).
   Mouse and keyboard use is reduced to a few counts in the browser; no movements,
   keystrokes or text are sent. Everything is stored in the EU (Frankfurt). Say "designed to work without a consent banner entry", **not** "GDPR
   compliant" or any legal guarantee.
9. **Compare:** a small table: Intastellar Shield vs Google reCAPTCHA, with rows for
   puzzles shown, cookies set, where data goes, checks written content, learns from your
   feedback per site, price. Only state what's well known about reCAPTCHA (Google cookies, Google's servers, image
   challenges in v2, free tier with limits). Don't include Cloudflare Turnstile in the
   table; mention it only as "same verify response shape" in the install section.
10. **Pricing:** "Free". Keys for up to 25 sites per account; organisations in Intastellar
   Consents aren't capped. No credit card.
11. **FAQ** (7 short answers): Do visitors see anything? (Only the small badge.) Does it
    need a cookie banner entry? (It sets no cookies and stores nothing on the device.) What
    if Intastellar is unreachable? (The PHP library lets the submission through by default so
    you never lose a lead; configurable.) Can I remove the badge? (No.) Does it stop
    everything? (See below.) Where's my data? (EU.) What if a real message gets blocked?
    (Borderline messages come with an "Unsure" verdict, so your site can deliver them marked
    instead of dropping them. If one is blocked anyway, mark it "This wasn't spam" in the
    dashboard: the checks that caught it count less on your site from then on. A blocked
    message itself isn't recovered, since your server already turned it away.)
12. **Final CTA band:** "Get free keys" + "Read the docs".

## Honesty rules
- Say plainly what it doesn't stop: people paid to fill in forms by hand, or a determined
  attacker driving a normal browser slowly. The content check knows common pitches, not
  every possible spam text.
- No invented numbers (no "99.9% of spam", no customer counts, no testimonials).
- Don't mention mouse-movement or typing analysis as a protection yet: those signals are
  still being tested and don't affect the result. The privacy line about them stays.
- Don't describe internals (database tables, Vercel, secrets).

## Done when
`/shield` renders in every locale with all texts translated, the CTAs point to real URLs,
it's in the nav/footer, `sitemap.xml` and `llms.txt`, and the page passes the same
checks/build the site uses (look for scripts in `scripts/` or `composer.json`). Report
anything you couldn't verify, such as the inta.dev Shield URL or the OG image.
