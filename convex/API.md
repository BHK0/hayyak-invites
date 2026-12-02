# Backend API (for the frontend)

Status: **deployed to dev** (`npx convex dev --once` clean). All names below are live in
`convex/_generated/api` as `api.<module>.<function>`. Shapes match `src/lib/types.ts` where
that file already had them; extra fields are additive.

Conventions

- Every function except `me.get` and the auth functions throws `ConvexError<string>` with an
  **Arabic** message when the caller is signed out / not allowed / not admin, or on any user
  error. `e.data` is the Arabic string (your `errorText()` already handles it).
- Ids are Convex ids (strings). Times are epoch **ms**. Phones are digits `9665XXXXXXXX`
  (a non-guest conversation may also be `bsuid:<id>` when Meta hides the number).
- `(admin)` = admin only. Everything else = any allowed user (admin or member).
- "query" = reactive (`useQuery`); "mutation" = `useMutation`; "action" = `useAction`.

## Auth (Convex Auth 2.x, component based, Google only)

Module `api.auth`:

- `auth.signOut`, `auth.refreshSession` (mutations), `auth.isAuthenticated` (query) — pass these to
  `<ConvexAuthProvider client={convex} api={{ refreshSession: api.auth.refreshSession, signOut: api.auth.signOut, isAuthenticated: api.auth.isAuthenticated }}>`
  from `@convex-dev/auth/react`.
- Google: `import { useSignInWithGoogle, useOauth } from "@convex-dev/auth/methods/google/react"`,
  then `const { signIn } = useSignInWithGoogle(api.auth)`; `await signIn()` navigates to Google
  (optional `{ redirectTo }`: must be on an allowed origin: `SITE_URL`'s origin,
  `http://localhost:5173`, `http://127.0.0.1:5173`).
  After the redirect back, `useOauth().flowError` is `null` or
  `{ error: "ACCESS_DENIED" | "EXPIRED" | "INVALID_FLOW" } | { error: "OTHER_ERROR", cause }`.
  A refused email (not on the allowlist, or not verified by Google) is refused **at sign-in**
  by the server with a ConvexError whose data is `"هذا البريد غير مسموح له باستخدام التطبيق"` or
  `"لم يؤكّد Google هذا البريد، لا يمكن تسجيل الدخول"`; expect it as `OTHER_ERROR` with that
  ConvexError as `cause` (untested until the Google OAuth client exists).
- Google OAuth redirect URI to register: `<VITE_CONVEX_SITE_URL>/oauth/google/callback`.
- `AUTH_GOOGLE_ID` / `AUTH_GOOGLE_SECRET` are not set yet: sign-in fails until they are.

## me

- `me.get` query `{}` →
  `{ status: "signedIn", email, role: "admin" | "member" } | { status: "notAllowed", email? } | { status: "signedOut" }`.
  Never throws. A user removed from the allowlist becomes `notAllowed` on the next call.

## dashboard

- `dashboard.get` query `{}` →
  ```ts
  {
    totals: CountSet,                                  // non-test guests only
    byCategory: Array<CountSet & { category: string }>, // the 8 fixed categories in order (+ any unknown)
    unreadConversations: number,
    testMode: boolean,
    account: AccountState,                              // see settings.get
  }
  type CountSet = { total; sent; confirmed; declined; noAnswer } // numbers; sent = invitationSentAt set
  ```

## guests

Guest doc: `{ _id, name, phone, category, greetingName?, notes?, rsvp: "none"|"confirmed"|"declined", rsvpAt?, rsvpSource?: "button"|"manual"|"import", invitationSentAt?, order, isTest, source?: "import"|"seed"|"manual", createdAt, updatedAt, conversationId? }`

- `guests.list` query `{ search?, category?, rsvp? }` → `Guest[]` (test guests first, then sheet order:
  fixed category order, then `order`). Search matches name, greetingName, notes, and phone digits
  (≥3 digits; `05…` or `9665…` both work).
- `guests.get` query `{ id }` → `Guest | null`
- `guests.create` mutation `{ name, phone, category, greetingName?, notes?, rsvp? }` → `Id<"guests">`.
  `phone` accepts `05XXXXXXXX`, `5XXXXXXXX`, `+9665…`, Arabic digits; stored `9665XXXXXXXX`; unique.
- `guests.update` mutation `{ id, name, phone, category, greetingName?, notes?, rsvp? }` → `null`
  (empty greetingName/notes clear them; `rsvp` change is recorded as manual).
- `guests.setRsvp` mutation `{ id, rsvp }` → `null`
- `guests.remove` mutation `{ id }` → `null` (admin)

Categories: import `CATEGORIES` from `convex/lib/categories.ts` (same list/order as `src/lib/categories.ts`).

## templates

Template doc: `{ _id, name, language: "ar", metaCategory: "MARKETING"|"UTILITY", purpose: "invitation"|"rsvp"|"reminder"|"custom", bodyText, exampleName, buttons: {text, action: "confirm"|"decline"|"none"}[], status: "draft"|"PENDING"|"APPROVED"|"REJECTED"|"PAUSED"|"DISABLED", metaTemplateId?, rejectedReason?, lastSyncedAt?, submittedAt?, metaStatusRaw?, qualityScore?: "GREEN"|"YELLOW"|"RED"|"UNKNOWN", qualityUpdatedAt?, categoryChange?: { kind: "impending"|"completed", previousCategory?, newCategory, correctCategory?, effectiveAt?, at }, metaBodyText?, createdAt, updatedAt }`

- `bodyText` uses `{{1}}` for the guest's greeting name (show it as the "اسم الضيف" chip). It is
  the only variable allowed, and the text may not start or end with it (Meta rule). Max 1024 chars,
  max 3 quick-reply buttons of ≤25 chars, distinct texts, at most one confirm and one decline.
- `metaStatusRaw` keeps Meta's raw event (e.g. `FLAGGED`, `IN_APPEAL`, `LOCKED`) even when `status`
  is unchanged. Show `categoryChange` visibly: a category change changes the price.
- `templates.list` query `{}` → `Template[]` (newest edit first)
- `templates.get` query `{ id }` → `Template | null`
- `templates.save` mutation `{ id?, name, metaCategory, purpose, bodyText, exampleName, buttons }` → `Id<"templates">` (admin).
  Only `draft` and `REJECTED` templates can be edited.
- `templates.remove` mutation `{ id }` → `null` (admin; refused if a campaign used it; removes it from the app only, not from Meta)
- `templates.submit` action `{ id }` → `{ status: string }` (admin; creates it at Meta, or edits a REJECTED one)
- `templates.refresh` action `{}` → `{ updated: number, atMeta: number }` (admin; pulls statuses from Meta)

## campaigns

Campaign doc: `{ _id, templateId, templateName, purpose, audience: { kind: "all"|"category"|"notSent"|"noAnswer"|"confirmed"|"declined", category? }, status: "queued"|"running"|"paused"|"done", counts: { total, queued, sending, sent, delivered, read, failed, blocked }, skippedAlreadySent, createdBy, createdAt, startedAt?, finishedAt?, pausedReason?, testMode }`

- `campaigns.list` query `{}` → `Campaign[]` (newest first)
- `campaigns.get` query `{ id }` → `(Campaign & { uncertain: number }) | null` — `uncertain` = recipients stuck in
  `sending` for >2 min ("غير مؤكد").
- `campaigns.recipients` query `{ campaignId, status? }` →
  `Array<{ _id, guestId, name, renderedName, phone, status, uncertain: boolean, waMessageId?, messageId?, errorCode?: string, errorMessage?, sentAt?, deliveredAt?, readAt?, failedAt?, updatedAt }>`
  (`messageId` → use `inbox.messageEvents` for the per-message timeline).
- `campaigns.preview` **query** `{ templateId, audience }` (admin) →
  `{ count, alreadySent, audienceCount, testModeLimited: boolean, testModeNote?: "وضع التجربة: سيُرسل إلى رقم التجربة فقط", samples: {name, phone, body}[], buttons: string[] }`.
  Call it imperatively with `convex.query(api.campaigns.preview, …)` (or `useQuery`). Throws if the
  template is not APPROVED. In test mode, recipients are only guests whose phone equals the test
  recipient (`count` is then 0 or 1; `audienceCount` shows how many real guests the audience has).
- `campaigns.start` mutation `{ templateId, audience }` → `Id<"campaigns">` (admin). The explicit second step.
- `campaigns.pause` / `campaigns.resume` mutation `{ campaignId }` → `null` (admin)
- `campaigns.retryFailed` mutation `{ campaignId }` → `{ requeued: number }` (admin; only `failed` with no waMessageId)
- `campaigns.markUncertainFailed` mutation `{ campaignId }` → `{ marked: number }` (admin)
- `campaigns.testSend` action `{ templateId, sampleName }` → `SendResult` (admin; to the test recipient only)

`SendResult = { status: "sent"|"failed"|"blocked"|"uncertain", messageId?, waMessageId?, errorCode?, errorMessage?, rateLimited? }`
(`blocked` = refused by the send lock, e.g. test mode; `errorMessage` is Arabic for our own refusals,
Meta's text otherwise).

## inbox

- `inbox.conversations` query `{ search? }` →
  `Array<{ _id, phone, guestId?, guestName?, guestIsTest, guestRsvp?, profileName?, lastInboundAt?, lastMessageAt, lastPreview, unreadCount, windowOpen: boolean }>` (latest first, max 500)
- `inbox.conversation` query `{ conversationId }` → the same fields for one conversation (+ raw doc fields) `| null`
- `inbox.messages` query `{ conversationId, limit? }` → last `limit` (default 100, max 300), oldest first:
  `Array<{ _id, direction: "in"|"out", kind: "text"|"template"|"button"|"interactive"|"media"|"other", body, buttons?: string[], buttonPayload?, status: "queued"|"sent"|"delivered"|"read"|"failed"|"blocked"|"received", errorCode?: string, errorMessage?, sentByEmail?: string /* email or "auto-reply" */, sendState?: string, pricingCategory?, billable?, campaignId?, templateId?, createdAt, statusAt? }>`
  (`sendState` = Meta's pacing state on send for paced templates: `accepted`, `held_for_quality_assessment`, `paused`).
- `inbox.messageEvents` query `{ messageId }` → per-message timeline, oldest first:
  `Array<{ _id, status, source: "local"|"api"|"webhook", at /* Meta's time for webhooks */, receivedAt, errorCode?, errorTitle?, errorMessage?, errorDetails?, pricingCategory?, pricingModel?, pricingType?, billable?, conversationOriginType?, sendState? }>`
  `status` values: `queued` / `blocked` / `failed` (local, before calling Meta), `api_accepted` (Meta accepted the
  request; `sendState` may be set), `api_error`, `api_uncertain` (network error, unknown if Meta got it), then
  webhook statuses as Meta sends them: `sent`, `delivered`, `read`, `failed`, `played`, …
- `inbox.markRead` mutation `{ conversationId }` → `null`
- `inbox.sendText` action `{ conversationId, text }` → `SendResult` (any user; refused with an Arabic error when the 24h window is closed)
- `inbox.sendTemplate` action `{ conversationId, templateId }` → `SendResult` (any user; APPROVED template; uses the guest's greeting name)

## settings

- `settings.get` query `{}` →
  ```ts
  {
    testMode: boolean, testRecipientMasked?: string /* "*********123" */, testRecipientConfigured: boolean,
    autoReplyEnabled: boolean, autoReplyConfirmText: string, autoReplyDeclineText: string,
    account: AccountState,
    webhookFailures: number | null, // admins: signed webhook bodies that failed to process and were stored; null for members
  }
  type AccountState = {
    // Polled read-only from Meta every 30 min; null until the first poll. Prefer this for the
    // display-name badge: account webhooks may never reach this app (see below).
    phone: { verifiedName?, nameStatus? /* APPROVED|PENDING_REVIEW|DECLINED|… */, newNameStatus?, qualityRating? /* GREEN|YELLOW|RED|UNKNOWN */, throughputLevel?, checkedAt, error? } | null,
    displayName: { decision: string /* APPROVED|REJECTED|DEFERRED|PENDING… */, requestedName?, rejectionReason?, at } | null,
    quality: { event: string, currentLimit?, maxDailyConversations?, at } | null,
    lastAlert: { summary, severity: "info"|"warning"|"critical", at } | null,
    lastAccountUpdate: { summary, severity, at } | null,
    warningsLast7Days: number,
  }
  ```
  (all `null`/0 until Meta sends the corresponding webhook)
- `settings.webhookFailures` query `{ limit? }` → `Array<{ _id, at, error, bytes, reprocessedAt? }>` newest first (admin)
- `settings.setTestMode` mutation `{ on: boolean, confirmPhrase?: string }` → `{ testMode }` (admin).
  Turning OFF needs `confirmPhrase === "إيقاف وضع التجربة"` exactly. Every change is audited.
- `settings.setAutoReply` mutation `{ enabled, confirmText, declineText }` → `null` (admin)
- `settings.allowedEmails` query `{}` → `Array<{ _id?, email, role, permanent: boolean, addedBy?, addedAt? }>`
  (the permanent `ADMIN_EMAIL` first, `permanent: true`, no `_id`). Max 4 emails in total.
- `settings.addEmail` mutation `{ email, role }` → `null` (admin)
- `settings.removeEmail` mutation `{ email }` → `null` (admin; the permanent admin cannot be removed)
- `settings.setRole` mutation `{ email, role }` → `null` (admin; the permanent admin cannot be demoted)
- `settings.auditLog` query `{ limit? }` → `Array<{ _id, at, actorEmail, action, detail }>` newest first (admin; default 100, max 500)
- `settings.accountEvents` query `{ limit?, onlyWarnings? }` → newest first (admin):
  `Array<{ _id, at, receivedAt, field, summary /* Arabic */, severity: "info"|"warning"|"critical", handled: boolean, raw: string /* JSON */ }>`
  Fields: `phone_number_name_update`, `phone_number_quality_update`, `account_update`, `account_alerts`,
  `business_capability_update`, the four template fields (as history), `poll:phone_number` (a change seen by
  the 30-min poll), and any other field (`handled: false`).
  Caveat: Meta delivers template and account-level webhooks only to the Meta app's default callback,
  never to a per-WABA override, so on the shared app most of these may never arrive. Template statuses
  are also polled (cron, while any is PENDING) and the phone status is polled every 30 min.

## sheet

- `sheet.status` query `{}` → `{ configured, mirrorEnabled, mirrorDirty, mirrorScheduledFor?, lastMirrorAt?, lastMirrorError?, lastMirrorChangedCells?, importedAt?, guestCount }`
- `sheet.importGuests` action `{ replace: boolean }` → `{ created, replaced, skippedRows: number[], skipped: {row, reason}[] }` (admin).
  `reason`: `noName | badPhone | badCategory | duplicatePhone | bothConfirmedAndDeclined | testNumber`. Refused (Arabic
  error) when non-test guests exist and `replace` is false.
- `sheet.syncNow` action `{}` → `{ changedCells, rows, written }` (admin; refused unless the mirror is enabled)
- `sheet.dryRun` action `{}` → `{ changedCells, rows, written: false }` (admin; read-only)
- `sheet.setMirrorEnabled` mutation `{ on }` → `null` (admin; turning on schedules a run ~10 s later)

## Dev data (seeded, all made up)

45 guests (phones `9665000000NN`) across the 8 categories with mixed RSVP/sent states, one `isTest`
guest (the real test number), templates `hayyak_invitation` / `hayyak_rsvp` / `hayyak_reminder` (draft,
never submitted) and `demo_rsvp_approved` (fake APPROVED, quality YELLOW, impending category change),
2 campaigns (one `done`, one `paused` with queued/sending/failed/blocked recipients), conversations with
Arabic messages (open and closed windows, one non-guest number, a blocked outbound), message timelines,
and a few account events. Test mode is ON; mirror is OFF.

## Starting data on a new deployment

`npx convex run bootstrap:run` (idempotent, production-safe): creates the settings row if missing (test mode
ON; an existing row is never touched), the drafts `hayyak_invitation` / `hayyak_rsvp` / `hayyak_reminder` (each
only if no template has that purpose), `hayyak_test_rsvp` (purpose `custom`, MARKETING, buttons تأكيد الحضور /
اعتذار; only if absent), and the `isTest` guest "ضيف تجريبي" with the phone from `WHATSAPP_TEST_RECIPIENT`
(only if no guest has that phone). All drafts are MARKETING (see `convex/lib/drafts.ts` for why).

## Running public functions from the CLI as a signed-in user (PowerShell)

The access check reads the Convex Auth session whose id is the identity's `subject`. With the deploy
key, mint a session for an allowed email through the auth component, then pass `--identity`. Nothing in
the app skips `requireUser`/`requireAdmin`: the allowlist and role are checked as for a browser user.

```powershell
$email = 'someone@example.com'   # must be ADMIN_EMAIL or on the allowlist (add --prod to every command for production)
$userId = (npx convex run users:ensureForCli (@{ email = $email } | ConvertTo-Json -Compress)) | ConvertFrom-Json
$signIn = @{ claims = @{ method = 'cli'; profile = @{} }; componentPath = 'cli'; userId = $userId; accessTokenTtlSeconds = 60; refreshInactivityTimeoutSeconds = 86400; sessionMaxLifetimeSeconds = 86400 } | ConvertTo-Json -Compress -Depth 5
$tokens = (npx convex run --component auth public:_internal_dangerous_signIn $signIn | Out-String) | ConvertFrom-Json
$payload = $tokens.accessToken.Split('.')[1].Replace('-', '+').Replace('_', '/'); $payload += '=' * ((4 - $payload.Length % 4) % 4)
$sessionId = ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($payload)) | ConvertFrom-Json).sub
$identity = @{ subject = $sessionId; issuer = 'cli'; tokenIdentifier = "cli|$sessionId" } | ConvertTo-Json -Compress

npx convex run me:get --identity $identity
npx convex run templates:submit (@{ id = '<templateId>' } | ConvertTo-Json -Compress) --identity $identity

# when done:
npx convex run --component auth public:revokeSessions (@{ sessionIds = @($sessionId) } | ConvertTo-Json -Compress)
```

(The session lasts 24 h unless revoked. The access token and refresh token in `$tokens` are not needed; don't print them.)

## Not public (for the lead / CLI)

`npx convex run …`: `bootstrap:run`, `users:ensureForCli {"email"}`, `whatsapp/webhook:reprocessFailure {"id"}`, `seed:run`, `seed:clearDev {"scope":"guests"|"all"}` (dev only, guarded),
`sheet:verifyMirror` (read-only), `sheet:mirrorOnceInternal`, `sheet:importGuestsInternal {"replace":false}`,
`templates:refreshFromMeta` (read-only GET), `whatsapp/graph:accountInfo` and `whatsapp/graph:pollPhone`
(read-only GET), `devWebhook:simulate {"scenario":"all"}` (dev only, guarded; made-up payloads through the real ingest code).
There is deliberately **no** internal function that changes test mode.

Webhook URL: `<VITE_CONVEX_SITE_URL>/whatsapp/webhook` (GET verify + POST events).
