# Backend API (for the frontend)

The current signatures are in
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

## WhatsApp Business messaging

- Subscribe the WhatsApp Business Account webhook to `user_preferences` as well as `messages`.
  Verified marketing stop and resume events apply in provider timestamp order. Error 131050
  records a stop too. Restrictions follow signed BSUID links, including when a hidden sender
  later provides their phone. The final dispatch check covers manual sends and retries.
- The marketing route uses `/marketing_messages` with the template TTL policy. Other messages
  use `/messages`. API acceptance produces `accepted` or `held`. Both prevent duplicates.
  A delivery webhook moves the message and campaign recipient to `sent`, `delivered`,
  `read` or `failed`. Only a confirmed send or a manual tick marks a guest as invited.
- Guest `inviteDetails` supplies `date`, `time`, `table`, `partySize` and a private URL suffix
  `linkCode`. Missing fields exclude the recipient. The reviewed personalization is checked
  again at dispatch. Template names may be shared across Arabic and English variants.
- Admins can edit eligible approved or paused templates, use image carousel cards and set
  delivery TTLs. `templates.importFromManager` imports compatible templates and reports
  the number skipped, including unsupported formats and remote media without local files.
  Review the imported variable and button mappings before use.
- `templates.publishRsvp({ confirmed: true })` publishes the bundled Arabic RSVP Flow on
  explicit admin confirmation, reusing a published copy. A matching outbound Flow token
  ties submitted answers to the correct guest. The latest valid response updates attendance
  and the guest's `flowAnswers`. Test sends stay separate.
- `campaigns.preview` and `campaigns.start` accept optional `scheduledAt` and `expiresAt`
  in epoch milliseconds. Use `invitedNoAnswer` for a scheduled reminder. The worker skips
  people who answered after review. The cutoff stops queued sends. A provider delivery
  deadline is a separate template setting.
- `whatsapp.graph.preflight` refreshes health, portfolio capacity and marketing onboarding.
  `whatsapp.graph.templateReport({ templateId, days })` reads 7, 30 or 90 days by product
  across all campaigns for the template. Read and click metrics expire after 7 days.
  Peer benchmarks require access to the linked ad. When unavailable, a separately labeled
  read-rate comparison uses two complete three-day periods if both have sufficient data.

## Synced copies: only what changed (`sync.*`)

- Every write to `guests`, `conversations` and `campaignRecipients` stamps `syncAt` (mutations are built from
  `convex/functions.ts`, never straight from `_generated/server`; a test enforces it). A delete leaves a row in
  `syncTombstones` (purged after 8 days by a daily cron).
- `sync.guests({ since? })` (staff), `sync.inbox({ since? })` (any inbox access, in scope) and
  `sync.recipients({ campaignId, since? })` (staff) answer `{ full, rows, gone, cursor, key? }`: no `since` (or one
  older than 6 days) = the whole list; otherwise only the rows changed since then, and the ids to drop. Ask next
  with `since = cursor` (it stays 5 s behind, so a write that started earlier is never missed). `key` (inbox) names
  what the caller may see; when it changes, start over.
- `sync.meta({})` (any inbox access): `{ role, mine, owners, testNumbers, testMode, testModeSettling }`, joined with
  the rows in the app (owner names, test-number badge, chips).
- The web app keeps these copies (`src/backend/syncFeed.ts`; the guest list and inbox also in localStorage, cleared
  on sign-out) and computes the guest list, its chips, the dashboard and the inbox chips from them with the pure
  functions in `convex/lib/listFilters.ts` and `convex/lib/listViews.ts`. `guests.list`, `guests.counts`,
  `dashboard.get`, `inbox.overview` and `campaigns.recipients` stay (same answers) but the app no longer uses them.
- Stored ticks carry the message ids they come from; a status update moves them from that one message
  (`syncTicksForStatus`), reading the number's history only when they cannot prove the answer.

## Reading only what matters (sends, sheet, lists)

- **Duplicate rule** (`lib/eligibility.ts`): reads only the attempts that can matter, through indexes — for an invitation the
  number's (and the guest's) invitation messages and invitation recipient rows, otherwise this template's. Every template
  message carries `templatePurpose` (send.ts writes it). Recipient rows now copy their campaign's `templateId`, `purpose` and
  test flag (`testCampaign`) at start; older rows are resolved through the campaign until
  `campaigns.copyCampaignOntoRows` (internal, one page per call, repeat with the returned cursor) has copied them.
  The rule runs once per send, at the gate (`beginDispatch`); `prepare` no longer runs it as well.
- **Stored ticks**: the chat line is decided by the newest message alone (unless it is a reaction); the invitation tick by
  the number's invitation messages only (`newest` = the newest invitation). A template's purpose change no longer
  recomputes ticks (each message keeps the purpose it was sent with).
- **Sheet mirror**: its bookkeeping moved from `settings` to `mirrorState` (so the settings row no longer changes on each
  run); `mirrorRows` keeps what each run wrote (per row: phone, row hash, place-in-sort hash). A run then reads only the
  guests changed since the last one plus the rows edited by hand, and writes only rows that differ. A new or removed
  guest, a changed category/order/name, a sheet sorted by hand, a failed run, `syncNow`, `dryRun` and `verifyMirror` are
  full runs (as every run used to be). `sheet.status` no longer returns `guestCount` (the app counts its synced guests).
- **`settings.get`** → `account` holds only `phone` (all the app shows); the full account state is **`settings.account({})`**.
  The unprocessed webhook-failure count reads only unprocessed rows (index).
- **`settings.assignees`** no longer returns `guestCount`; the app counts each owner's guests from its synced guest list.
- **`sync.recipients`** rows no longer carry `name` (it read the guest per row and re-ran on every guest change); the app
  joins the guest's current name from its synced guests, falling back to `renderedName`.
- **`campaigns.list`** no longer reads the counts rows (they change with every send and receipt); **`campaigns.counts({})`**
  returns `{ campaignId, counts }[]` and the app joins them.
- Webhooks read our display number only for the account changes checked against it, and write a message's pricing once.
- Sign-in: the access token lives one hour (the library default was one minute, so every open tab refreshed its session
  every minute). Permissions are still checked against the allowlist on every call.
- `convex/tests/readBudget.test.ts` measures what each step of a send reads and fails if it grows back.

## Campaign counts and failures split (cheaper while sending)

- `campaigns.get` no longer carries the failed-row analysis: `retryableFailed`, `notRetryable`, `failedClosedNoResend` and
  `failedDuplicateBlocked` moved to the new query **`campaigns.failures({ id })`** (same shapes; `null` for an unknown
  campaign). `campaigns.get` and `campaigns.list` still return `counts` (including `accepted` and `held`, `uncertain` always a number);
  `get` keeps `queued` / `uncertain`.
- Live counts are stored in `campaignCounts` (one row per campaign), so a send's status updates never rewrite the campaign
  row. `campaigns.moveCountsOut` (internal, safe to re-run) gives every older campaign its row.
- The phone-number poll is stored in its own `metaPhone` row (no longer on `settings`); `settings.get` → `account.phone` is
  unchanged.
- The web app reads the big lists (dashboard, guests, inbox, campaigns, owners, sheet status) with a coalescing live query:
  instant when quiet, about one refresh per few seconds while the data keeps changing.

## Replies, reactions and the answer by hand (chat)

- `inbox.sendChat({ conversationId, chat, replyTo? })` accepts the discriminated union in [lib/chat.ts](./lib/chat.ts).
  Locations, contacts, up to three reply buttons, a ten-choice list, HTTPS buttons, location and phone requests
  and published WhatsApp Flows use the same 24-hour window, role checks, test mode and send lock as text.
  A chat choice carries an id scoped to its outgoing message. It does not record a template RSVP.
  For a Flow, use its published id and optional starting screen. The server supplies the message id as `flow_token`.
- For a native voice note use `inbox.sendMedia` with `as: "voice"` and mono Ogg Opus. For WebP use `as: "sticker"`
  (100 KB static or 500 KB animated). Neither takes a caption. Ordinary audio attachments remain audio.
- `whatsapp.send.shareActivity({ messageId, typing })` marks an inbound message and its predecessors read on WhatsApp.
  With `typing: true` it also signals typing for up to 25 seconds. Both options start off. Each signed-in user
  controls them in the chat menu for this browser. `inbox.markRead` alone still only clears the app badge.
- `whatsapp.send.setBlocked({ conversationId, block })` is admin-only. Blocking requires a message from the contact
  in the last 24 hours. A successful per-contact response updates `blockedAt` and the audit log. Unblock before deleting.
- `inbox.sendText({ conversationId, text, replyTo?, previewUrl? })` and `inbox.sendMedia({ …, replyTo? })`: `replyTo` is the id of an earlier
  message of the same conversation; WhatsApp shows it quoted to the guest. A message WhatsApp does not know (no id from
  Meta), or one of another conversation, is ignored: the text still goes out, without the quote.
- `inbox.react({ messageId, emoji })` (any allowed role, in scope): one emoji on a message **the guest sent** (WhatsApp lets a
  business react only to those); `emoji: ""` takes ours off. Needs the open 24-hour window and goes through the send lock
  like a text reply. Returns the usual send result.
- `inbox.setGuestRsvp({ conversationId, rsvp })` (any allowed role, in scope): records the guest's answer by hand
  (`rsvpSource: "manual"`), audited as `guest.rsvp`. Refused for a number that is not a guest.
- `inbox.messages` rows add `quoted?: { _id, direction, kind, body, mediaType?, filename?, thumbUrl? }` (the message a reply
  answers, or the template a pressed button belongs to), `reactions?: { theirs?, ours? }`, `forwarded?: boolean` and
  `onWhatsApp: boolean` (it can be answered; a guest's message can also be reacted to).
- Reactions are stored as message rows of kind `"reaction"` (`body` = the emoji, `""` = taken off; `contextWaMessageId` = the
  message it is on). `inbox.messages` never lists them. An inbound reaction adds no unread count; the chat-list line says
  who reacted to what, and `lastDirection`/`lastStatus` are then absent.

## Round 9 changes (safety review 6) — READ FIRST

Status: **implemented and deployed to dev.** Design rule: when unsure, block and ask.

**Templates**
- `templates.list` / `templates.get` rows add `sendBlocked: { reason: "buttons_changed" | "buttons_unreadable" | "verifying" | "content_ack" | null }`.
  Any non-null reason means the template cannot be sent now (campaign, manual or test):
  - `buttons_changed` — Meta's button labels differ: the admin must confirm each label's action (`acknowledgeContentChange` with `buttons`).
  - `buttons_unreadable` — Meta's components could not be read: press "تحديث"; once readable, the admin confirms the buttons as above.
  - `verifying` — a Meta update arrived and is being checked (clears by itself within about a minute if nothing changed).
  - `content_ack` — Meta's text changed: the admin acknowledges it (`acknowledgeContentChange({ templateId, revision })`).
- `buttonsPending.reason` gains `"verify"`.

**Campaigns**
- `campaigns.get` `pendingTemplate` adds `reviewed: { bodyText, buttons } | null` (the version previously reviewed; `null` for
  campaigns older than this version) so you can show before/after.
- A campaign paused only because its template is being verified (`sendBlocked.reason === "verifying"`) does NOT need acceptance:
  `pausedReason` says "القالب قيد التحقق من واتساب…"; `campaigns.resume` is refused while verifying and allowed once it clears.
- Turning test mode OFF pauses every running test-mode campaign (they cannot be resumed afterwards; start a new send).
- `templateChangePending` is computed (a stored flag is no longer written).

**New refusal codes**: `template_changed` now also covers "the template changed between preparing and sending" for manual and
test sends; `test_send_outside_test_mode` (a test message after test mode was switched off or the test number changed).

## Round 8 changes (safety review 5)

Status: **implemented and deployed to dev.** (Dev's seeded paused campaign predates review data, so it shows the
acceptance screen — useful for building it.)

**Accepting a template change (campaign screen)**
- `campaigns.get` adds, while `templateChangePending`, `pendingTemplate: { revision, approvalRevision, contentHash, status,
  bodyText, buttons: { text, action }[], cause: ("content" | "buttons" | "approval")[] }` (else `null`). Show exactly this.
- `campaigns.acceptTemplateChange({ campaignId, revision, approvalRevision, contentHash })` — pass the three values from the
  `pendingTemplate` you showed. Refused ("تغيّر القالب مرة أخرى؛ راجعه من جديد") if anything changed since, if the campaign is not
  paused awaiting acceptance, if the template is not APPROVED, or if its buttons still need confirming (below).
- A campaign created before this version has no stored review data: it needs this acceptance before it can resume
  (`templateChangePending` becomes true and `pendingTemplate.cause` lists all three).

**Template buttons confirmed by an admin**
- Template rows add `approvalRevision: number` and `buttonsPending: { labels: string[] | null, reason: "changed" | "unreadable" } | null`.
  While `buttonsPending` is set, EVERY send with that template is refused (`template_unconfirmed`).
- `templates.acknowledgeContentChange({ templateId, revision, buttons?: { text, action }[] })` (admin) — CHANGED signature
  (was `{ id }`). `revision` = the template's current `contentRevision`. When `buttonsPending.reason === "changed"`, `buttons`
  is REQUIRED: texts exactly equal `buttonsPending.labels` in order, each with an explicit action (confirm / decline / none).
  When `reason === "unreadable"` it cannot be acknowledged: ask the admin to press "تحديث" (templates.refresh) first.
  Note: Meta's components webhook does not list quick-reply buttons, so after it the template waits for a refresh (scheduled
  automatically) before it can be sent again.

**Campaigns**
- `campaigns.get` `notRetryable` adds `pendingInOtherCampaign` (another campaign has it queued or in progress); the sum with
  `retryableFailed` still equals the failed count.
- A campaign created in TEST mode can be resumed/retried only while test mode is on and its rows are still for the current
  test number ("حملة التجربة تُستأنف فقط في وضع التجربة وإلى رقم التجربة الحالي؛ ابدأ إرسالاً جديداً").

## Round 7 changes (safety review 4)

Status: **implemented and deployed to dev.**

**Campaigns**
- A campaign stores the template content it was reviewed with. If the template's text revision or approval status changes
  while it runs, sending stops before the next message: the campaign becomes `paused` with
  `pausedReason: "تغيّر نص القالب أو حالته بعد المراجعة؛ راجع القالب ثم اقبل التغيير أو أنشئ إرسالًا جديدًا"` and
  `templateChangePending: true`; the affected row goes back to `queued` (not failed, not blocked).
- NEW `campaigns.acceptTemplateChange({ campaignId })` (admin) → `null`: records the template's CURRENT content as reviewed for
  this campaign (refused while the template is not APPROVED). Until then `campaigns.resume` throws
  "تغيّر القالب بعد المراجعة؛ راجعه واقبل التغيير أولاً". Show the new text and a "قبول التغيير" button when `templateChangePending`.
- `campaigns.get` adds `notRetryable: { closedNoResend, sentInOtherCampaign, mayHaveArrived, guestChanged, deliveryFailedAfterAccept }`
  (counts; their sum + `retryableFailed` = failed count). `failedClosedNoResend` / `failedDuplicateBlocked` kept.

**New refusal codes** (message/recipient `blocked`, with `errorArabic`): `auto_reply_outdated` (the guest changed their answer,
number, or was removed, or auto-reply was switched off before the thank-you went out), `template_not_approved` (now also checked
at dispatch for manual and test sends).

**Audit text** for turning test mode on now reads "… أُذن بإرسالها قبل التفعيل وقد تكون في الطريق".

## Round 6 changes (safety review 3)

Status: **implemented and deployed to dev.**

**Changed shapes**
- `inbox.filters({})` now returns an OBJECT: `{ chips: Chip[], testMode: boolean, testModeSettling: number }` (`Chip` as before).
  Inbox-only accounts cannot call `settings.get`, so use this for their test-mode banner.
- `inbox.sendTemplate` duplicate refusal: the ConvexError `data` is now an object
  `{ message: string /* Arabic */, code: "duplicate", reason: "sent" | "pending" | "uncertain" | "other_invitation" }`
  (`errorText()` already reads `data.message`). Show a confirm dialog worded by `reason`, then call again with
  `confirmDuplicate: true`. For an INVITATION template only an admin may confirm (members get an Arabic error).
- `campaigns.get` adds `failedClosedNoResend` (closed as "do not resend") and `failedDuplicateBlocked` (definite failures that
  retry would skip because the number was or may have been reached) next to `retryableFailed`.

**New / changed functions**
- NEW `settings.updateAssignee({ assigneeId, name?: string, email?: string | null })` (admin) → `null`: rename and link in one
  save. `settings.setAssigneeEmail` now MOVES an email that is linked to another owner (unlinks it there) instead of refusing.
- `guests.create`: a real guest without `assigneeId` gets an owner by the standing rule (never unowned).
  `guests.update` refuses `assigneeId: null` for a real guest ("لا بد من مسؤول لكل ضيف"). `unassigned` counts stay (normally 0).
- `templates.remove` refuses a template that was ever sent for real ("أُرسل هذا القالب من قبل؛ لا يمكن حذفه").
- `campaigns.resolveUncertain({ as: "resend" })` on a live campaign while test mode is on throws the same error as resume/retry.
- `sheet.importGuests({ replace: true })` now updates guests in place by phone (keeps owner, RSVP, conversation links),
  removes guests no longer in the sheet (their queued rows are blocked), and gives new guests an owner. Result adds
  `updated`, `removed` (numbers).

**New refusal codes on messages/recipients (status `blocked`, `errorArabic` provided)**
`sender_not_allowed` (the sender lost access or role before dispatch), `out_of_scope` (the guest is no longer the sender's),
`window_closed` (the 24 h window closed before dispatch), `phone_changed` (the conversation's number changed).

**Templates**: rows add `contentRevision: number` and `contentObservedAt?: number` (informational).

**Wording**: `testModeSettling` counts sends authorised before test mode was turned on that **may still be in transit**
(say "قد تكون في الطريق"), not "handed over".

## Round 5 changes (guest owners replace inbox categories)

Status: signatures final; being implemented now. This REPLACES the category scoping of round 4.

**Owners (`assignees`)**
- Four owners ("إبراهيم الدبيان", "عبدالعزيز الأحمد", "إبراهيم المقبل", "أبو نورة المحيميد"), each optionally linked to one
  allowed email. Guests have optional `assigneeId`.
- NEW `settings.assignees({})` (admin) → `Array<{ _id, name, order, email?: string, guestCount: number }>` (fixed order).
- NEW `settings.setAssigneeEmail({ assigneeId, email: string | null })` (admin) → `null`. The email must be `ADMIN_EMAIL` or an
  active allowlist row; one owner per email (Arabic error otherwise). `null` unlinks.
- NEW `settings.renameAssignee({ assigneeId, name })` (admin) → `null`.

**Roles**
- `role: "admin" | "member" | "inbox"` unchanged, but the inbox role has NO categories any more:
  `settings.addEmail({ email, role })`, `settings.setRole({ email, role })`; `settings.setCategories` is REMOVED;
  `settings.allowedEmails` rows drop `categories` and add `assigneeName?: string` (the owner linked to that email).
- An inbox account sees only conversations of guests whose `assigneeId` is the owner linked to its email (any category).
  With no owner linked it sees nothing. Same 7 inbox functions + `me.get`; out-of-scope ids behave like missing ids;
  non-guest numbers invisible; no templates. Changes apply immediately (guest reassigned, owner email changed).
- `me.get` → `{ status: "signedIn", email, role, assignee: { id, name } | null }` (all roles; for the inbox role a `null`
  assignee means "no guests assigned to you yet — ask the admin to link your email to an owner").

**Guests**
- `guests.create` / `guests.update` accept `assigneeId?: Id<"assignees"> | null` (`null` = no owner; omit = unchanged on update).
- `guests.list({ search?, category?, rsvp?, assigneeId?: Id<"assignees"> | "none" })`; rows add `assigneeId?`, `assigneeName?`.
- `guests.counts` adds `byAssignee: { assigneeId, name, count }[]` and `unassigned: number` (non-test guests).

**Dashboard**
- `dashboard.get` adds `byAssignee: Array<{ assigneeId, name, total, sent, invitationAccepted, invitationDelivered, confirmed, declined, noAnswer }>`
  (fixed owner order) and `unassigned: CountSet`.

**Inbox**
- Filter kinds: `{ kind: "all" } | { kind: "unread" } | { kind: "mine" } | { kind: "category", category } | { kind: "assignee", assigneeId }`.
- `inbox.filters` order: all, unread, then `mine` (staff whose email is linked to an owner; label "ضيوفي"), then categories
  with conversations, then (admin only) each OTHER owner as `{ kind: "assignee", assigneeId, name, count }`. Inbox-role users
  get all, unread and categories only (already limited to their guests).
- Conversation rows add `assigneeId?`, `assigneeName?`.

**CLI**: `npx convex run assignments:applyInitialSplit '{"dryRun":true}'` (then without `dryRun`; `overwrite: true` to replace
existing owners) — returns counts per owner and per category.

## Round 4 changes (safety review 2 + inbox-only accounts)

Status: **implemented and deployed to dev.** Dev has a made-up inbox account `inbox.dev@example.invalid`
(categories: المدعوين الرئيسيين، المدعوين العامين) for the CLI identity method below.

**Roles and access**
- Role `"inbox"` added: `role: "admin" | "member" | "inbox"`. An inbox account has `categories: string[]` (≥1 of the fixed
  categories) and may call ONLY: `me.get`, `inbox.filters`, `inbox.conversations`, `inbox.conversation`, `inbox.messages`,
  `inbox.messageEvents`, `inbox.markRead`, `inbox.sendText`. Everything else throws "هذه الصفحة غير متاحة لحسابك".
  It sees only conversations linked to a guest whose current category is in its list (non-guest numbers are invisible);
  an id outside its scope behaves exactly like an id that does not exist (`null` / `[]` / "المحادثة غير موجودة").
- `me.get` → `{ status: "signedIn", email, role: "admin" | "member" | "inbox", categories?: string[] }` (categories only for inbox).
- `settings.allowedEmails` rows add `categories?: string[]` and `active: boolean`. Access is granted to `ADMIN_EMAIL` plus the
  three OLDEST other rows; any further row has `active: false` and is treated as not allowed (show it greyed with a note).
- `settings.addEmail({ email, role, categories? })`, `settings.setRole({ email, role, categories? })` — `categories` required
  (non-empty) when `role === "inbox"`, ignored otherwise. NEW `settings.setCategories({ email, categories })` (admin) → `null`.

**Inbox**
- `inbox.conversations({ search?, filter? })` with `filter: { kind: "all" } | { kind: "unread" } | { kind: "category", category: string }`.
  Rows add `guestCategory?: string`.
- NEW `inbox.filters({})` → `Array<{ kind: "all" | "unread" | "category", category?: string, count: number }>`: all, unread, then each
  category with ≥1 conversation, in the fixed order, already limited to the caller's scope. Labels are yours ("الكل", "غير مقروءة", category name).
- `inbox.sendTemplate({ conversationId, templateId, confirmDuplicate?: boolean })` (staff only). If this template — or, for an
  invitation template, any invitation — was already sent or may have been sent to that number, it throws
  "أُرسل هذا القالب لهذا الرقم من قبل أو ربما أُرسل…" unless `confirmDuplicate: true` (ask the user to confirm, then call again).

**Campaigns**
- `campaigns.get` adds `retryableFailed: number` (definite failures that `retryFailed` would re-queue) and `queued: number`.
- `campaigns.retryFailed` and `campaigns.resolveUncertain(resend)` only re-queue rows: a paused campaign stays paused and a
  finished one becomes `paused` ("أُعيدت N رسالة إلى الطابور؛ اضغط استئناف للإرسال"). Only `campaigns.resume` starts sending.
  `retryFailed` returns `{ requeued, skippedDuplicates }` (the real numbers).
- `campaigns.resume` and `campaigns.retryFailed` on a non-test campaign while test mode is ON throw
  "وضع التجربة مفعّل؛ أوقفه أولاً لاستئناف حملة حقيقية".
- The preview token now also covers each recipient's phone and greeting name: editing either forces a fresh preview.
- New recipient error code `guest_changed` ("تغيّر رقم الضيف أو حُذف بعد المعاينة"): the guest's phone changed or it was deleted
  after the preview; nothing was sent (status `blocked`).

**Test mode**
- `settings.setTestMode({ on: true })` returns `{ testMode, pausedCampaigns, cancelledMessages, inFlight }`.
- `settings.get` adds `testModeSettling: number` — non-test messages already handed to WhatsApp (`dispatching`) when test mode
  was turned on, falling to 0 within ≤10 min. While > 0 show "جارٍ التفعيل: N رسالة أُذن بإرسالها قبل التفعيل وقد تكون في الطريق".

**Templates**
- If Meta reports a different approved body (webhook, refresh or cron), the app ADOPTS Meta's text as `bodyText` (so previews
  and stored messages always show what is actually sent), keeps the old text in `bodyHistory: { bodyText, replacedAt, source }[]`,
  and sets `contentChangedAt`. Rows add `contentChangePending: boolean` (true until acknowledged). Show a notice.
- NEW `templates.acknowledgeContentChange({ id })` (admin) → `null`.

**Dashboard**
- `dashboard.get` totals/byCategory add `invitationAccepted` (legacy name for a confirmed send or manual invitation tick) and
  `invitationDelivered` (the latest invitation reached the phone: delivered or read). Prefer these two names in the UI.

## Round 3 changes (safety review) — READ FIRST

Status: **implemented and deployed to dev**; the detailed sections below are updated to match.

**Statuses**
- Recipient status adds `"uncertain"` (we cannot know whether Meta got the request: network error,
  timeout, 5xx, or a 2xx without a message id). Show it as "غير مؤكد". It is never re-sent automatically.
- Message status adds `"uncertain"` and `"dispatching"` (handed to Meta right now; show like "جارٍ الإرسال").
- `sending` on a recipient = claimed by the worker for this one send. If a row stays `sending` for more than
  15 min a cron turns it into `uncertain` (the worker cannot still hold it by then).
- Test mode ON is enforced at the last moment before every request to Meta. The only thing turning test
  mode on cannot stop is a request already handed to Meta (message status `dispatching` at that instant).
  `settings.setTestMode({on:true})` returns `{ testMode: true, pausedCampaigns, cancelledMessages }`;
  the UI can say "أُوقفت N حملة وأُلغيت M رسالة؛ الرسائل التي سُلّمت لواتساب قبل لحظة التفعيل لا يمكن إيقافها".

**Campaigns**
- `campaigns.preview` → adds `previewToken: string`, `skippedInvitedAlready: number` (purpose `invitation`
  only: guests whose invitation was already sent by any template), and `alreadySent` now means "this
  template was sent, may have been sent (uncertain), or is queued/sending to that phone in another
  non-test campaign".
- `campaigns.start({ templateId, audience, previewToken })` — `previewToken` is REQUIRED. If test mode,
  the template, or the recipient list changed since the preview, it throws
  "تغيّرت البيانات منذ المعاينة؛ اعرض المعاينة من جديد ثم أرسل" — re-run preview and show it again.
- `campaigns.retryFailed({ campaignId })` → `{ requeued, skippedDuplicates }`: only definite failures (Meta rejected the
  request) with no Meta message id; never `uncertain`.
- REMOVED `campaigns.markUncertainFailed`. NEW `campaigns.resolveUncertain` (admin) mutation:
  `{ recipientId?: Id<"campaignRecipients">, campaignId?: Id<"campaigns">, as: "failed_no_resend" | "resend", confirmPhrase?: string }`
  → `{ resolved: number, skippedDuplicates: number }`. Exactly one of `recipientId` / `campaignId`.
  `as: "resend"` requires `confirmPhrase === "إعادة الإرسال"` (show a second confirmation: the guest may
  receive the message twice). Resend still refuses a phone that this template has reached through
  another recipient row.
- `campaigns.get` → `uncertain` is now the count of `uncertain` recipients (no more age heuristic);
  `counts` gains `uncertain`.
- `campaigns.recipients` rows: `uncertain: boolean` removed (use `status === "uncertain"`); adds
  `errorArabic?: string`, `attemptAt?: number`.

**Guests**
- `guests.list` rows add `invitationDelivery: "none" | "sending" | "sent" | "delivered" | "read" | "failed" | "uncertain"`
  (latest invitation-purpose message to the guest's phone; `sending` = queued/dispatching).
- NEW `guests.counts({ search?, rsvp? })` query → `{ total: number, byCategory: { category, count }[], testGuests: number }`.
  `total`/`byCategory` exclude test guests; use it for the category chips. (`guests.list` still returns
  test guests first, flagged `isTest`.)

**Messages / inbox**
- `inbox.messages` rows add `sentByName?: string` (user's display name; `"رد تلقائي"` for auto-reply;
  `"فريق التطبيق"` when unknown — never an email) and `errorArabic?: string`.
- `inbox.messageEvents` rows add `errorArabic?: string`, `repeats?: number`.
- `inbox.sendTemplate` greets with the guest's greeting name only when the guest's current phone equals
  the conversation's phone; otherwise the WhatsApp profile name, else "ضيفنا الكريم".

**Templates**
- Template docs gain `title?: string` (Arabic display name; show it as the main label, `name` as a small
  detail). `templates.save` accepts optional `title`.
- `templates.list` / `templates.get` rows add `effectiveCategory: "MARKETING" | "UTILITY" | string`
  (what Meta bills now), `pendingCategory?: string` + `pendingCategoryAt?: number` (an announced
  change), `previousCategory?: string` (after a completed change).

**Settings**
- `settings.auditLog` rows add `text: string` — a ready-to-show Arabic sentence.
- `settings.addEmail` / `removeEmail` / `setRole` refuse (Arabic error) when `ADMIN_EMAIL` is not
  configured, when the change would remove or demote the caller's own admin access, or would leave no admin.
  `removeEmail` also signs that person out everywhere (their sessions are revoked).
- New installs start with auto-reply ON (default texts). Existing settings rows are not changed.

**Errors**
- `errorArabic` everywhere it appears is a short plain Arabic explanation (with the next step when useful)
  derived from Meta's error code or our own refusal code; show it instead of the raw code; keep the raw
  `errorCode`/`errorMessage` in a details line.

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
- `templates.save` mutation `{ id?, name, title?, metaCategory, purpose, bodyText, exampleName, buttons }` → `Id<"templates">` (admin).
  Only `draft` and `REJECTED` templates can be edited.
- `templates.remove` mutation `{ id }` → `null` (admin; refused if a campaign used it; removes it from the app only, not from Meta)
- `templates.submit` action `{ id }` → `{ status: string }` (admin; creates it at Meta, or edits a REJECTED one)
- `templates.refresh` action `{}` → `{ updated: number, atMeta: number }` (admin; pulls statuses from Meta)

## campaigns

Campaign doc: `{ _id, templateId, templateName, purpose, audience: { kind: "all"|"category"|"notSent"|"noAnswer"|"confirmed"|"declined"|"failed"|"test", categories?: string[] /* kind "category": one or more; older campaigns have `category` */, excludeDeclined?: boolean /* kind "category": leave out guests who declined */, onlyNoAnswer?: boolean /* kind "category": only guests who have not answered */, campaignId? }, status: "queued"|"running"|"paused"|"done", counts: { total, queued, sending, sent, delivered, read, failed, blocked }, skippedAlreadySent, createdBy, createdAt, startedAt?, finishedAt?, pausedReason?, testMode }`

- `campaigns.list` query `{}` → `Campaign[]` (newest first)
- `campaigns.get` query `{ id }` → `(Campaign & { uncertain: number }) | null` — `uncertain` = recipients with status `uncertain`.
- `campaigns.recipients` query `{ campaignId, status? }` →
  `Array<{ _id, guestId, name, renderedName, phone, status /* incl. "uncertain" */, waMessageId?, messageId?, errorCode?: string, errorMessage?, errorArabic?, noResend?, attemptAt?, sentAt?, deliveredAt?, readAt?, failedAt?, updatedAt }>`
  (`messageId` → use `inbox.messageEvents` for the per-message timeline).
- `campaigns.preview` **query** `{ templateId, audience }` (admin) →
  `{ count, alreadySent, audienceCount, testModeLimited: boolean, testModeNote?: "وضع التجربة: سيُرسل إلى رقم التجربة فقط", samples: {name, phone, body}[], buttons: string[] }`.
  Call it imperatively with `convex.query(api.campaigns.preview, …)` (or `useQuery`). Throws if the
  template is not APPROVED. In test mode, recipients are only guests whose phone equals the test
  recipient (`count` is then 0 or 1; `audienceCount` shows how many real guests the audience has).
- `campaigns.start` mutation `{ templateId, audience, previewToken }` → `Id<"campaigns">` (admin). The explicit second step; refused with an Arabic "refresh the preview" error if anything changed since the preview.
- `campaigns.pause` / `campaigns.resume` mutation `{ campaignId }` → `null` (admin)
- `campaigns.retryFailed` mutation `{ campaignId }` → `{ requeued, skippedDuplicates }` (admin; only definite failures with no waMessageId and not closed as no-resend)
- `campaigns.resolveUncertain` mutation `{ recipientId? | campaignId?, as: "failed_no_resend" | "resend", confirmPhrase? }` → `{ resolved, skippedDuplicates }` (admin; `resend` needs `confirmPhrase: "إعادة الإرسال"`)
- `campaigns.testSend` action `{ templateId, sampleName }` → `SendResult` (admin; to the test recipient only)

`SendResult = { status: "sent"|"failed"|"blocked"|"uncertain" /* uncertain: unknown if Meta got it; never retried automatically */, messageId?, waMessageId?, errorCode?, errorMessage?, rateLimited? }`
(`blocked` = refused by the send lock, e.g. test mode; `errorMessage` is Arabic for our own refusals,
Meta's text otherwise).

## inbox

- `inbox.conversations` query `{ search? }` →
  `Array<{ _id, phone, guestId?, guestName?, guestIsTest, guestRsvp?, profileName?, lastInboundAt?, lastMessageAt, lastPreview, unreadCount, windowOpen: boolean }>` (latest first, max 500)
- `inbox.conversation` query `{ conversationId }` → the same fields for one conversation (+ raw doc fields) `| null`
- `inbox.messages` query `{ conversationId, limit? }` → last `limit` (default 100, max 300), oldest first:
  `Array<{ _id, direction: "in"|"out", kind: "text"|"template"|"button"|"interactive"|"media"|"other", body, buttons?: string[], buttonPayload?, status: "queued"|"dispatching"|"accepted"|"held"|"sent"|"delivered"|"read"|"failed"|"blocked"|"received"|"uncertain", errorCode?: string, errorMessage?, errorArabic?, sentByEmail?: string, sentByName?: string /* show this, never the email */, sendState?: string, pricingCategory?, billable?, campaignId?, templateId?, createdAt, statusAt? }>`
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
  (the permanent `ADMIN_EMAIL` first, `permanent: true`, no `_id`). Max 12 emails in total (raised from 4 on 2026-12-03).
- `settings.addEmail` mutation `{ email, role }` → `null` (admin)
- `settings.removeEmail` mutation `{ email }` → `{ revokedSessions: number }` (admin; also signs that person out everywhere; refuses removing yourself or the permanent admin)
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

`npx convex run …`: `maintenance:clearTestInvitations {"dryRun":true}` (clears `invitationSentAt` only where every accepted
invitation to that phone was a test send; run without `dryRun` to apply; reports `cleared/keptReal/keptNoMessages`), `bootstrap:run`, `users:ensureForCli {"email"}`, `whatsapp/webhook:reprocessFailure {"id"}`, `seed:run`, `seed:clearDev {"scope":"guests"|"all"}` (dev only, guarded),
`sheet:verifyMirror` (read-only), `sheet:mirrorOnceInternal`, `sheet:importGuestsInternal {"replace":false}`,
`templates:refreshFromMeta` (read-only GET), `whatsapp/graph:accountInfo` and `whatsapp/graph:pollPhone`
(read-only GET), `devWebhook:simulate {"scenario":"all"}` (dev only, guarded; made-up payloads through the real ingest code).
There is deliberately **no** internal function that changes test mode.

Webhook URL: `<VITE_CONVEX_SITE_URL>/whatsapp/webhook` (GET verify + POST events).

## Sheet columns and the three "sent" ticks

Tab «المدعوون», data from row 3: A م · B الاسم · C تم الإرسال (invitation) · D تم إرسال التأكيد (templates of
purpose `rsvp`) · E تم إرسال التذكير (purpose `reminder`) · F أكّد الحضور · G اعتذر · H واتساب · I رقم الجوال ·
J الفئة · K الحالة · L الاسم في الرسالة · M ملاحظات. A, H and K are array formulas; the app writes B:G, I:J, L:M.

- C keeps its earlier rules (`guests.invitationSentAt`, `lib/invitationMark.ts`).
- D and E (`guests.rsvpSentAt` / `reminderSentAt`, `lib/sentMarks.ts`) are ticked when a WhatsApp webhook confirms a sent
  message of that type and unticked when WhatsApp later reports it failed and nothing else of the type
  reached the guest. A box ticked by hand in the sheet is taken over at the next mirror run as "sent by
  hand" (`…SentManually`) and is then only removed by unticking it in the sheet.
- The mirror, the import and `sheet:adoptManualSends` refuse to run unless the tab has this column order.
- `npx convex run sheet:addSentColumnsInternal '{"apply":false}'` rehearses the one-time insertion of D:E
  on a temporary copy of the tab; `{"apply":true}` does it. `sheet:layoutInternal` describes the tab.
