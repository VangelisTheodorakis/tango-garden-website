# Handoff: registrations, analytics and the Gardeners' Area

State as of **3 Nov 2026**. Read this first when picking up work on course
registrations, tracking or the private dashboard. The site basics (Astro,
deploy by `git push`, bilingual, GDPR rules) are in [CLAUDE.md](../CLAUDE.md).

---

## 1. The pieces and how they connect

```
Visitor on a course page (tangogarden.de/pages/beginner-course, /growth-sessions, /de/…)
  │  GA4 events from the site: register_click, faq_expand, whatsapp_click,
  │  read_expect / read_prices / read_faq / read_end, pricing_tier_toggle
  ▼
Google Form (one per course, Winter 2027)  ──►  Response sheet (Google Sheets)
  │  on submit: Apps Script (apps-script/Code.gs, pasted into each form)
  ├─► GA4 Measurement Protocol: registration_submit {course}
  └─► Worker tango-garden-registration (workers/registration-email)
        renders the confirmation email + .ics from the bundled date feeds
        └─► Apps Script sends it from bookings@ via GmailApp

Gardeners' Area  tangogarden.de/gardeners-area   (Cloudflare Access, Google login)
  also: /gardeners-area/cards (flip cards), /gardeners-area/emails (Event confirmations, 7d),
  /gardeners-area#calendar (7e)
  page:  src/pages/gardeners-area.astro  (static, noindex, no GA on it)
  data:  /gardeners-area/api/report?days=7|28|90
         Worker tango-garden-gardeners (workers/gardeners-api), route on that path
         reads GA4 + both response sheets + Search Console as ga-reader@…
```

| Piece | Where | Deployed by |
|---|---|---|
| Website (incl. dashboard page, reading tracking) | `src/` | `git push origin main` (Cloudflare build) |
| Registration email Worker | `workers/registration-email/` | owner runs `npx wrangler deploy --config ./wrangler.toml` from that folder |
| Dashboard data Worker | `workers/gardeners-api/` | owner runs `npx wrangler deploy --config ./workers/gardeners-api/wrangler.toml` |
| Form script | `apps-script/Code.gs` | owner pastes it into each form's Apps Script editor |

Claude never runs `wrangler deploy` (a hook blocks it). Both Workers are
outside the site build, so a `git push` does **not** update them.

## 2. Accounts and access

- **Cloudflare:** everything lives in the **vangelis.theodorakis@tangogarden.de**
  account (`vangelis-theodorakis.workers.dev`). The van.theodorakis@gmail.com
  account has a stray old `tango-garden-registration` Worker; deploying there
  by mistake made the forms keep sending old dates once. Check with
  `npx wrangler whoami` before any deploy. The stray Worker can be deleted.
- **Zero Trust team:** `tangogarden` (`tangogarden.cloudflareaccess.com`), free
  plan. Login method: Google only, instant auth. Access app "Gardeners' Area"
  on `tangogarden.de/gardeners-area`, policy "Team" (Include → Emails),
  session 1 month.
- **Google Cloud project:** `tango-garden-seo` (number 992096888841).
  - Service account `ga-reader@tango-garden-seo.iam.gserviceaccount.com`: GA4
    Viewer on property 550087499; Viewer on both response sheets; Restricted
    user on Search Console `sc-domain:tangogarden.de`.
  - Enabled APIs: Analytics Data, Sheets, Search Console.
  - OAuth client "Sign in with Google" for Cloudflare Access lives here too.
  - Local reads (Claude): `gcloud auth print-access-token
    --impersonate-service-account=ga-reader@… --scopes=…analytics.readonly`
    (add `spreadsheets.readonly`, `webmasters.readonly` as needed).
- **GA4:** property `properties/550087499`. Custom dimensions (event scope):
  `course`, `faq_question`. The Realtime API can't show custom dimensions.

### Who can see the dashboard

Two lists, both must contain the email (the Worker checks on its own, so
Access alone is not enough to see numbers):

1. Zero Trust → Access controls → Policies → **Team** → Include → Emails.
2. The `ALLOWED_EMAILS` secret (whole list, comma-separated; replaced on each
   `put`, takes effect in seconds):
   `npx wrangler secret put ALLOWED_EMAILS --config ./workers/gardeners-api/wrangler.toml`

The email needs a Google account. Keep viewers' personal addresses out of the
repo; the Access policy is the record of who has access.

## 3. Secrets (never in the repo)

| Worker | Secret | What |
|---|---|---|
| tango-garden-gardeners | `GA_SA_KEY` | ga-reader JSON key (the downloaded file was deleted) |
| | `ACCESS_AUD` | Access app AUD tag (Additional settings → AUD tag) |
| | `ALLOWED_EMAILS` | viewer list, see above |
| Apps Script (Script Properties, per form) | `WORKER_URL` | `https://tango-garden-registration.vangelis-theodorakis.workers.dev` |
| | `COURSE_SLUG` | `growth-sessions` on the improvers form; on the beginners form unset or `regular-classes` (reported to GA4 as `beginner-course`) |
| | `GA_MEASUREMENT_ID`, `GA_API_SECRET` | GA4 Measurement Protocol |

A wrong `COURSE_SLUG` gives "Render Worker error 400: unknown course".

## 4. The dashboard: what each section reads

| Section | Source | Notes |
|---|---|---|
| The website (visits, bounce) | GA4 sessions on host tangogarden.de | visits = arrivals on any page |
| This round's sign-ups | response sheets | one per email (latest answer wins); roles from the role question; returning = same email in another course's sheet earlier, or in this course before `from`. Only counts and the sheet ID leave the Worker; the ID makes each course's "See participants" button |
| From course page to sign-up | GA4: course page sessions → `register_click` → `registration_submit` | counts, not people; plus English vs German page line |
| How far people read | GA4 `read_*` events ÷ course page visits | started 3 Nov 2026; e2e test `tests/e2e/reading-events.spec.js` |
| What people want to know | GA4 `faq_expand` (by `faq_question`), `whatsapp_click` (by page) | German FAQ questions report their English key |
| Week by week | GA4, last 12 ISO weeks | |
| Where visitors come from | GA4 default channel group | |
| What people searched for | Search Console, top 15 queries | ~2 days lag; rare queries hidden by Google |
| Gift cards | GA4: sessions on `/pages/gift-cards` (EN+DE); outbound `click` events on that page whose `linkUrl` is a wa.me link, sorted to a card by the prefilled message (`giftOf` in `report.js`); sessions with `sessionSource = giftcard` (QR scans) | the derived `whatsapp_click` has no link URL, so the card comes from GA4's own `click` event. Sales are offline and not counted |

GA4 is required for the report; Search Console and the sheets are optional:
if one fails the section says "Not connected yet" and the rest still loads
(`npx wrangler tail --config ./workers/gardeners-api/wrangler.toml` shows why).
Answers are cached 10 minutes per period. On localhost the page shows marked
demo numbers.

Code: `report.js` (GA queries + shaping, pure), `registrations.js` (sheets),
`search.js` (Search Console), `access.js` (JWT check), `ga.js` (Google token,
scopes), `worker.js` (glue). Tests: `tests/unit/gardeners-report.test.js`,
build tests for noindex / no GA on the page.

## 5. Recurring tasks

**New course round**
1. New dates in `public/assets/data/*.json` (keep `label_de` in step) → push.
2. Owner redeploys `tango-garden-registration` (it bundles the feeds; without
   this, confirmation emails show old dates).
3. If the round uses a new form: point the Apps Script at it (same Script
   Properties), and put the new sheet ID in `workers/gardeners-api/wrangler.toml`
   (`COURSE_ROUNDS`), share it with ga-reader.
4. Set that course's `from` in `COURSE_ROUNDS` to the day registration opens,
   and `spots` if it changed. Owner redeploys `tango-garden-gardeners`.

**Class time changes:** feeds, `StructuredData.astro` opening hours,
`public/llms.txt`, the build test's .ics DTSTART, then redeploy the email Worker.

**Testing a form:** submit with a `+test` address, then delete the row in the
response sheet. The sheet-based sign-ups follow; GA4's `registration_submit`
count can't be undone (see open items).

## 6. Current settings

- Both courses: 20 spots, counting from **1 Nov 2026**, so every row in the Winter 2027 sheets counts (registration opened before 1 Dec; sheets:
  beginners `15h_y4ap…`, improvers `1KF_tLD1…`, full IDs in `wrangler.toml`).
- Beginners: Thursdays 19:15–20:30. Improvers: Thursdays 20:30–21:45, from
  7 Jan 2027. Practica: 2nd and 4th Wednesday of each month.

## 7. Open items

- [ ] **Owner: redeploy `tango-garden-gardeners`** so the live data service
      has the sheets, Search Console and the 1 Dec date (last code change:
      3 Nov 2026). Until then those sections show "Not connected yet".
- [ ] **Owner: add the new viewer** to the Team policy and `ALLOWED_EMAILS`
      (requested 3 Nov 2026; address given in chat, kept out of the repo).
- [ ] Check the first real registration shows a role (not "without a role").
      If not, `roleOf` in `registrations.js` needs the form's exact answers.
- [ ] Decide how to keep test submissions out of GA4's `registration_submit`
      (options: skip `+test` emails in `Code.gs`; a GA internal-traffic filter
      for own visits; a dashboard-wide count-from date).
- [ ] Tagged links (`?utm_source=rausgegangen` etc.) for every event listing;
      see [marketing-analytics-todo.md](marketing-analytics-todo.md).
- [ ] Optional: share older response sheets (September beginners) so their
      students count as "returning".
- [ ] Optional: the site's fallback address
      `tango-garden-website.vangelis-theodorakis.workers.dev/gardeners-area`
      serves the empty page shell without login (no data: the API only runs
      on tangogarden.de). Closing it means `workers_dev = false` in the
      protected `wrangler.jsonc`; owner decision.
- [ ] Optional: delete the stray Worker in the van.theodorakis Cloudflare account.
- [ ] Ideas not started: Monday email digest of the dashboard; one-question
      survey after each course ("bring a friend?" 0–10).
- [ ] Classes page: bottom cards are equal height; the owner was asked whether
      they should size to their own text instead (no answer yet).

## 7b. Gift cards (Christmas 2026)

- **Pages:** `/pages/gift-cards` (public) and `/pages/you-ve-got-tango` (noindex, the QR page), each with a `/de` twin. Words and prices are in `src/data/giftCards.js`; `tests/unit/gift-cards.test.js` keeps prices equal to 2×/4× the practica and the 4-Class Pass in `products.js`.
- **No checkout:** each card opens WhatsApp with a prefilled message (GA4 sees it as `whatsapp_click`, the message is in the link URL). Pickup and payment at a class, a practica or an agreed time, or by post for +€2 after payment. No deadline to buy.
- **Rules:** 2 practicas = 8 weeks, 4 practicas = 16 weeks, class pass = 4 weeks, all from the first visit; up to 3 years to come for the first time; cancelled dates extend the window; the card is personal (From / To).
- **QR code on the printed card** (use a *static* code, not a dynamic one from a QR service):
  `https://tangogarden.de/pages/you-ve-got-tango?utm_source=giftcard&utm_medium=qr&utm_campaign=gift_2026`
- The QR page lists the next practicas from `practicas.json` and the beginner start from `regular-classes.json` at build time; a small script hides dates that have passed.
- **Open:** no gift-card clause in the AGB / refund policy yet; add it with the pending German legal check.

## 7c. Personal flip cards (/card/&lt;slug&gt;)

- **Editor:** `/gardeners-area/cards` (`src/pages/gardeners-area/cards.astro`), behind the same
  Access app as the dashboard. Write the card, preview it at phone and desktop size, publish,
  download its QR code (SVG/PNG, gift-card style, `src/lib/qr-style.js`), edit or delete it later.
- **Public page:** `/card/<slug>`, served by the `tango-garden-gardeners` Worker from KV
  (`workers/gardeners-api/cards-api.js`; markup in `cards.js`, shared with the editor preview).
  Styles and the flip script are site files: `public/assets/card/card.css`, `card.js`.
  noindex (meta + header), no analytics, own CSP header.
- **No rebuild, nothing in git:** publishing writes to KV and is live at once; messages never enter
  this public repo. KV is eventually consistent: an edit or delete can take up to a minute to show
  everywhere.
- **Delete** removes the card for good; its link and printed QR code then show "This card has been
  opened" (404, noindex). Unknown addresses show the same page.
- **Drafts:** "Save draft" keeps an unfinished card in KV under `draft:<id>`, listed in the editor only: no
  public page, no invoice, no emails, nothing required. Publishing it removes the draft. Published cards
  have no drafts: their edits go live on Publish.
- **Language:** each card is English or German (`lang`; older cards have none and are English). It sets
  the card's small words, its button (German: the `/de` page), the automatic date line and the card
  email. The invoice is always English.
- **Example cards** for buyers: `/card/example` and `/card/beispiel`, linked from the editor ("Example card":
  Open, Copy link). They live in the code (`EXAMPLE_CARDS` in `workers/gardeners-api/cards.js`), not in KV, so
  they can't be deleted or replaced; a change to their words needs a Worker deploy.
- The button under the opened card is always "See your gift", to that gift's part of `/pages/you-ve-got-tango` (`giftLink` in `workers/gardeners-api/cards.js`). Buyer, recipient, gift and invoice email are required; the card email is optional.
- **One-time setup (owner),** in this order:
  1. `npx wrangler kv namespace create CARDS --config ./workers/gardeners-api/wrangler.toml`
     (logged in to the tangogarden.de account) and paste the printed id into
     `workers/gardeners-api/wrangler.toml` (`[[kv_namespaces]]`).
  2. Push the site (editor page, card.css/card.js, fonts) so the assets exist.
  3. Redeploy the Worker: `npx wrangler deploy --config ./workers/gardeners-api/wrangler.toml`
     (adds the `tangogarden.de/card/*` route and the KV binding).
  4. Open `/gardeners-area/cards` in a private window: it must ask for the Google login. The Access
     app on `/gardeners-area` covers sub-paths; if it doesn't, add `gardeners-area/cards` to it.
- Jini's first card (`/pages/for-my-jini`) is a static page from before the editor; it stays as is.
- **Order and emails:** each card can carry the buyer and recipient names, the gift (2/4 practicas
  or the 1-/4-Class Pass, each at the normal or the student price, a private class, or a special class at its own price; private and special classes can have their own duration, prices from `src/data/giftCards.js`), an invoice email and a card
  email (they can be different people). Private: never on the card page. On publish the editor
  can send the **invoice** (email + PDF) to the buyer and the **card email** (link + QR PNG) to the
  recipient. Templates: `src/lib/card-emails.js` (same look as the registration email).
- **Invoices:** simplified invoice (Kleinbetragsrechnung, § 33 UStDV; all gift cards are under
  €250) with the § 19 UStG note, numbered `TG-GIFTCARD-001`, `002`… (one running count, not reset per year). Each is also stored on its own
  in KV (`invoice:<number>`) and survives deleting the card; publishing emails the invoice and the card once (each only if not sent yet), unless "Send again" is ticked when editing a published card. If the names, gift, duration or amount changed, the resent invoice is a corrected one: same number, today's date, naming the version it replaces; the original stays in KV and the correction is kept as `invoice:<number>:corrected-<n>`.
  The PDFs sent are in bookings@'s Sent folder. Have the accountant confirm the format once.
  Test sends: an invoice to an address in `TEST_EMAILS` (wrangler.toml `[vars]`) is always
  `TG-GIFTCARD-123` and nothing of it is stored, so the real count is untouched.
- **Sending:** `apps-script/CardMailer.gs`, a standalone Apps Script web app run as the account
  that sends as bookings@ (like the registration emails, no new email provider). Setup steps are at
  the top of that file; then `wrangler secret put CARD_MAIL_URL` and `CARD_MAIL_SECRET` on the
  `tango-garden-gardeners` Worker and redeploy it.

## 7d. Event confirmations (/gardeners-area/emails; called Participant emails until December 2026)

- **What:** the confirmation email for a one-off event (pop-up class, collaboration such as ESN or
  Heilandt), sent from bookings@ to each participant separately (no BCC, no copy to our own inbox).
  Until December 2026 it was a Gmail draft with everyone in BCC.
- **Flow:** fill in the event (title, date, time, place, directions, price, WhatsApp link,
  "before you come" points), add a banner (any image, made into a 1120 px JPEG in the browser),
  save. Upload the sign-up sheet (.xlsx or .csv): it is read in the browser
  (`src/lib/xlsx-cells.js`, no library) and only the addresses found go on. The event is saved,
  or type the addresses. Then "Send to me" emails the `[TEST]` version to the signed-in team member, and
  "Send N emails" emails everyone new on the list right away (N = those who didn't get it yet).
- **Nobody gets it twice:** an upload asks the mailer who already got this event's email (`contacted_`: messages from
  bookings@ in Sent or Drafts that link `/event/<slug>.ics`, found by the Gmail label `event-confirmations`, or by
  bookings@ → bookings@ for the old BCC ones) and `sendToEach_` checks again itself while sending. Gmail is the
  record, so keep the label; the script only caches hashes of the last 6 hours. If the check fails, nothing is sent.
  The Worker refuses events that are over and an older copy of a just-changed event. A draft deleted in Gmail no longer counts.
  The hand-made ESN email (28 Nov 2026) counts for an event saved with the link
  `esn-tango-class-13-dec`, the name of its calendar file.
  "Also include people who already got this email" skips the check (e.g. a change of time).
- **Sent column** in the events list: how many different people got each event's email so far,
  counted by the mailer (`sentCounts_`) from bookings@'s Sent mail by the `<slug>.ics` link in the
  body (drafts and [TEST] don't count; the hand-made ESN email does). Nothing is stored.
- **Stored:** the event (no participant data) in the CARDS KV namespace (`event:<slug>`) and its
  banner (`event-banner:<slug>`). Only when and how many drafts were made is kept, never the
  addresses. The Worker serves `tangogarden.de/event/<slug>.ics` (one-off VEVENT) and
  `/event/<slug>/banner.jpg`, so a new event needs no site commit. Deleting an event breaks both
  links, also in emails already sent: delete only after the event.
- **Email:** `src/lib/event-email.js` (shared by the editor preview and the Worker), same look as
  the ESN email of Dec 2026. Images are hosted (logo from `/assets/email/`, banner from the
  Worker), not cid: attachments, which Gmail dropped or swapped.
- **Drafts:** `CardMailer.gs` makes them (`createDraft_`, from bookings@, name "Tango Garden
  Team", reply-to hello@). Drafts land in the Drafts of the account the script runs as.
- **Setup (owner), once:** publish a new version of the card mailer (script.google.com → Deploy
  → Manage deployments → Edit → New version; same URL, no new secrets), push the site, and
  redeploy the `tango-garden-gardeners` Worker as in section 1 (adds the `tangogarden.de/event/*`
  route). The Access app on `/gardeners-area` covers the new page.
- **Check after the first test email:** links must be the real addresses (no `google.com/url`
  wrapper) and both images must show.

**Unsaved changes:** the card and event editors ask before a link, "← Events" / "All cards" or closing the tab loses
anything not saved (`src/lib/unsaved.ts`). An uploaded participant list doesn't count: it is never saved.

## 7e. Calendar (/gardeners-area#calendar)

- **What:** the Calendar button in the row on every team page (`GardenersNav.astro`) swaps the numbers for a month or year view of all
  classes, practicas and events. Everyone with dashboard access can add, change and delete entries.
- **Store:** the "Tango Garden" Google calendar of vangelis.theodorakis@tangogarden.de is the only store; the
  Worker (`workers/gardeners-api/calendar-api.js`) reads and writes it as the ga-reader service account. An
  entry added in Google shows on the dashboard (type "Other") and the other way round.
- **Managed entries:** website dates (the four feeds, read live from tangogarden.de) and Event confirmations
  events are copied into Google daily (cron trigger) and when someone opens the calendar, at most every 10
  minutes. They are read-only on the dashboard, and changes to them in Google are overwritten. Past ones are
  never removed; a feed that can't be read changes nothing. The calendar never changes the website.
- **Series:** a repeating entry is one Google event per date, tied by a private `tgSeries` tag, so "this and all
  later dates" can be moved, changed, deleted, made longer or shorter on the dashboard; in Google each date is changed on its own.
- **Planned entries:** a tick box for dates that aren't confirmed yet: pale on the dashboard, "(planned)" at the end of
  the title in Google (removing it there confirms the entry). When the website gets a date of the same type and day,
  or Event confirmations an event at the same time, the next sync deletes the planned one, unless it has notes.
- **Special days:** `src/lib/special-days.js` calculates NRW holidays, carnival, quiet and bridge days for any year.
  They are not written to Google. School holidays are a list up to summer 2030: add new years when
  schulministerium.nrw publishes them.
- **Dates that left the feeds** (autumn 2026 course, Rheinpark classes) are in `PAST_DATES` in
  `src/lib/calendar.js`. From the first sync on, Google keeps the past by itself.
- **Setup (owner), once:**
  1. Google Calendar, signed in as vangelis.theodorakis@tangogarden.de → Other calendars → + → Create new
     calendar, "Tango Garden", time zone Berlin.
  2. Its settings → Shared with → add `ga-reader@tango-garden-seo.iam.gserviceaccount.com` with "Make changes
     to events". If that choice is missing: admin.google.com → Apps → Google Workspace → Calendar → Sharing
     settings → external sharing for secondary calendars must allow changes.
  3. Turn on the Google Calendar API in the project `tango-garden-seo`:
     `https://console.cloud.google.com/apis/library/calendar-json.googleapis.com?project=tango-garden-seo`
  4. Same calendar settings → Integrate calendar → copy the Calendar ID into `GOOGLE_CALENDAR_ID` in
     `workers/gardeners-api/wrangler.toml`.
  5. Push the site, then redeploy the `tango-garden-gardeners` Worker as in section 1.

## 8. Gotchas

- Files have mixed CRLF/LF line endings; edit with tools that keep them.
- Course pages are one component (`src/components/ClassPage.astro`); German
  words come from `src/data/classPages.de.js` (`getClassPage`).
- CSP is `default-src 'self'` plus GA hosts: anything new from another host
  needs the owner's OK first.
- The `/gardeners-area/api/*` route Worker runs before the site's own Worker,
  which is why it needs no change to `wrangler.jsonc`.
- `batchRunReports` takes at most 5 requests; `runReports` splits them.
