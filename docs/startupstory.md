# StartupStory.ca in this backend (Dec 29 2026)

StartupStory is the third brand served by this backend (after TTFC and ON:SITE). It has its own Sanity project
(`jqlny6yt`, never TTFC's `021qtoci`), its own admin area (`/api/console/ss`, `/api/cms-ss`) and its own public API
(`/api/public/taxonomy/5x5`, `/api/public/ss/*`). The contract is
`StartupStory/docs/CONTRACT.md` §1–6; this file covers setup and where the code differs from the contract.

Nothing here changes what TTFC or ON:SITE routes answer: StartupStory leads carry `brand: "startupstory"` and are
left out of `/api/leads`; Get featured submissions are left out of `/api/console/form-submissions`; a StartupStory
account gets 403 from every TTFC admin route (test/startupstory-access.test.js sweeps them all).

## Files

| Area | Files |
|---|---|
| Brand, roles, guard | `services/brandAccess.js` (BRANDS, `brandConfig`, SS roles), `middleware/ssAuth.js` (`requireSS`, `ssNeeds`) |
| Models | `models/Startup.js`, `FundingRound.js`, `Interview.js`, `PlacementType.js`, `Placement.js`, `Taxonomy.js`, `SsCmsChange.js`, `SsSubscriber.js`; new optional fields on `Lead.js`, `FormSubmission.js`, `User.js` (`brandRole`) |
| Rules (pure) | `services/ssTaxonomy.js`, `ssPlacements.js`, `ssQuotes.js`, `portableText.js`, `ssStartups.js`, `ssPublic.js`, `ssCmsSchema.js` |
| Outside services (stubbable) | `services/ssSanity.js`, `ssRevalidate.js`, `assemblyai.js`, `ssWriter.js` (Claude), `ssEmail.js` (Resend), `ssInterviews.js` (Cloudinary signing, minute job), `ssPlacementSync.js` |
| Routes | `routes/ssConsole.js` (/api/console/ss), `routes/cmsSs.js` (/api/cms-ss), `routes/ssPublic.js` (/api/public), `routes/forms.js` (POST /api/forms/startupstory-feature via `services/ssFeatureForm.js`), `routes/subscriptions.js` (POST /api/subscriptions, The Daily Story) |
| Tests | `test/startupstory.test.js` (rules), `test/startupstory-access.test.js` (the real app: access sweep, ranks, whitelists, rate limits) |

## Environment variables (all optional)

| Variable | Without it |
|---|---|
| `SS_SANITY_PROJECT_ID` | `jqlny6yt` |
| `SS_SANITY_DATASET` | `production` |
| `SS_SANITY_WRITE_TOKEN` | Reading published content still works (public dataset). Saving drafts to the panel works (kept in Mongo), but staging, publishing, uploads, `/seed`'s Sanity part and story sponsor labels answer **503 `not_configured`** / are skipped. `/api/cms-ss/status` says `configured: false`. |
| `SS_INBOX` | `hello@startupstory.ca` (Get featured notifications) |
| `SS_FROM` | `StartupStory <enquire@thetechfestival.com>` (must be a Resend-verified sender; set e.g. `StartupStory <hello@startupstory.ca>` once that domain is verified in Resend) |
| `SS_SITE_URL` | `https://startupstory.ca` for claim links; revalidation is skipped |
| `SS_REVALIDATE_SECRET` | Revalidation is skipped (pages refresh on their own cache timer) |
| `ASSEMBLYAI_API_KEY` | `POST /interviews/:id/transcribe` answers 503 `not_configured`; the minute job does nothing |
| `CLAIM_SECRET` | Claim links are signed with a key derived from `JWT_SECRET` |

Also used, already set for TTFC: `ANTHROPIC_API_KEY` (Claude drafts: 503 without it), `RESEND_API_KEY`,
`CLOUDINARY_*` (interview audio uploads: 503 without it), `FRONTEND_URL` (staff invite links), `JWT_SECRET`.

No secret is logged: errors log the error's name or status only.

## Setup

1. **Sanity token.** In sanity.io/manage → project `jqlny6yt` → API → Tokens, add a token with **Editor** rights
   named "TTFC backend (Render)". Put it on Render as `SS_SANITY_WRITE_TOKEN`. Add CORS origins there for
   `https://startupstory.ca`, `https://www.startupstory.ca` and `http://localhost:3000` (no credentials) if the
   site reads Sanity from the browser.
2. **Schema.** The panel writes the document shapes in `services/ssCmsSchema.js` (story, author, section, hubCell,
   ssHome, ssSettings). The Studio / site must declare the same types (contract §4).
3. **Render env vars.** Add the variables above that you want switched on; a redeploy picks them up.
4. **Custom domain `api.startupstory.ca`.** Render → the backend service → Settings → Custom Domains → add
   `api.startupstory.ca`; at the DNS host for startupstory.ca add the `CNAME api → <service>.onrender.com` that Render
   shows. Render issues the certificate. The same service then answers on both domains (no code change needed;
   CORS already allows startupstory.ca, www and `startupstory-*.vercel.app` previews).
5. **Seeding.** Sign in to the admin panel as TTFC staff (always StartupStory admin) and call
   `POST /api/console/ss/seed`. It upserts the six placement types, the 5x5 taxonomy and — with the Sanity token —
   creates (never overwrites) the six sections and the `ssHome` / `ssSettings` singletons. Safe to run again.
   The taxonomy and placement types also seed themselves on first read.
6. **People.** `POST /api/console/ss/staff/invite { email, name, brandRole }` creates a StartupStory account
   (role `brand`, brand `startupstory`) and emails a 72-hour set-password link to the admin sign-in page. TTFC staff
   need no invite.
7. **Site revalidation.** Set `SS_SITE_URL` and `SS_REVALIDATE_SECRET` (same value on Vercel). After a publish the
   backend POSTs `{SS_SITE_URL}/api/revalidate` with header `x-revalidate-secret` and `{ type, slug }`.

## Roles

`writer < editor < admin`, stored in `User.brandRole` for StartupStory accounts (no role = writer). TTFC staff
(role `admin`, signed in as the staff panel requires) are StartupStory admins. ON:SITE accounts, volunteers and
attendees are refused; StartupStory accounts must sign in with their password. Writers never receive `dealSize`,
offering prices or placement revenue, see only their own interviews, stories and leads, and can't stage or publish.

## Deviations from the contract

- **Subscribers**: a separate `SsSubscriber` model (email + list unique, `consentAt` required) rather than adding
  StartupStory to TTFC's `Subscription`, so TTFC's newsletter lists and exports are untouched.
- **Content workflow rows**: `SsCmsChange`, its own collection (TTFC's `CmsChange` is keyed to TTFC types); it also
  records each document's owner so writers can only edit their own.
- **`/api/cms-ss`** is a sibling of `/api/cms`: every save goes to unsent work (wip) first; there are no live edits.
  Extra route: `POST /:type/:id/unpublish` (editor).
- **`to-story` and `roundup-draft`** create unsent work in the panel (wip) rather than a Sanity draft, because
  writers can't stage; they answer `{ storyId }` as the contract says. An editor stages it.
- **Placements**: a placement past its `endsAt` is never live even if its status is still `live`. All six seed
  types have `maxPerTarget: 1`. Story sponsor labels (`placementTypeKey`, `sponsorName`) are written to the
  published story by the backend only (the panel can't set them) and re-synced every minute as dates pass
  (`services/ssPlacementSync.js`, `Placement.storySynced`).
- **Extra public routes**: `POST /api/public/ss/claims/verify { token }` (the claim email's link, 48 h HMAC token)
  and `GET /api/public/ss/placement-types` (labels only, no prices).
- **Claims**: a claim from the startup's own website domain gets a verify link; any other address becomes a lead
  for the team to check by hand. Both answer `{ ok: true }` (no enumeration).
- **Get featured form** answers `200 { ok: true }` (bots too, via the `_hp` honeypot); it is rate-limited per IP
  (6 / 15 min) and per email (3 / hour).
- **Invites** reuse the staff password-reset link with a StartupStory email; an email that already belongs to
  another kind of account is refused with 409 (TTFC staff: "already admin").
- **Startups**: the CSV import is editor+; writers can create and edit startups but can't publish/hide or verify
  them. Shortlisting a submission publishes its startup only with `{ publishStartup: true }`.
- **Interviews**: `DELETE /api/console/ss/interviews/:id` (admin) added; audio is kept 180 days (`deleteAfter`).
- **Overview**: for writers `leadsQualified` is `null` and `placementsEndingSoon` is `[]`.
