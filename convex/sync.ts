// What changed since the app last looked. The web app keeps its own copy of the guest list, the chat
// list and a campaign's recipients, loads each once, and then subscribes only to the rows changed since
// its cursor (rows are stamped with syncAt by functions.ts; deletions leave a tombstone). A busy send
// then re-reads a handful of rows per update instead of every guest and every chat.
//
// Each answer: { full, rows, gone, cursor, key? }. `full` = replace the copy with `rows`; otherwise
// upsert `rows` and drop the ids in `gone`. Ask next with since = cursor. A cursor older than
// MAX_AGE_MS (or none) gets a full answer. `key` (inbox) names what the caller may see: when it differs
// from the copy's, the app starts over with a full load.
import { v } from "convex/values";
import { query, type QueryCtx } from "./_generated/server";
import { internalMutation } from "./functions";
import type { Doc, Id } from "./_generated/dataModel";
import { conversationInScope, requireInboxAccess, requireStaff, type InboxScope } from "./lib/access";
import { listAssignees } from "./lib/assignees";
import { errorArabic } from "./lib/metaErrors";
import { isTestModeOn, testRecipientSet } from "./lib/sendGuard";
import { conversationTick, guestInviteTick, invitationTemplateIds } from "./lib/ticks";
import { guestByPhone } from "./lib/store";
import { inFlightLive } from "./settings";

/** A write starts before its commit by less than this: the cursor stays this far behind "now". */
export const SYNC_MARGIN_MS = 10_000;
/** Tombstones are kept 8 days; an older cursor gets a full answer. */
export const MAX_AGE_MS = 6 * 24 * 60 * 60 * 1000;
const TOMBSTONE_KEEP_MS = 8 * 24 * 60 * 60 * 1000;

const vSince = v.optional(v.number());

function fullNeeded(since: number | undefined, now: number): since is undefined {
  return since === undefined || since < now - MAX_AGE_MS;
}

async function tombstones(ctx: QueryCtx, table: string, since: number) {
  return await ctx.db
    .query("syncTombstones")
    .withIndex("by_table_syncAt", (q) => q.eq("table", table).gt("syncAt", since))
    .collect();
}

async function changedGuests(ctx: QueryCtx, since: number) {
  return await ctx.db
    .query("guests")
    .withIndex("by_syncAt", (q) => q.gt("syncAt", since))
    .collect();
}

async function changedConversations(ctx: QueryCtx, since: number) {
  return await ctx.db
    .query("conversations")
    .withIndex("by_syncAt", (q) => q.gt("syncAt", since))
    .collect();
}

// ---------------- guests (staff) ----------------

/** One guest as the guest list, its chips and the dashboard need it. */
async function guestRow(ctx: QueryCtx, g: Doc<"guests">, invitation: () => Promise<Set<string>>) {
  const conv = await ctx.db
    .query("conversations")
    .withIndex("by_phone", (q) => q.eq("phone", g.phone))
    .unique();
  const tick = await guestInviteTick(ctx, g, invitation);
  const { inviteTick: _tick, syncAt: _syncAt, ...guest } = g;
  void _tick;
  void _syncAt;
  return {
    ...guest,
    conversationId: conv?._id,
    invitationDelivery: conv ? tick.delivery : ("none" as const),
    liveDelivered: tick.liveDelivered,
  };
}
export type GuestRow = Awaited<ReturnType<typeof guestRow>>;

export const guests = query({
  args: { since: vSince },
  handler: async (ctx, { since }) => {
    await requireStaff(ctx);
    const now = Date.now();
    const cursor = now - SYNC_MARGIN_MS;
    let inv: Promise<Set<string>> | undefined;
    const invitation = () => (inv ??= invitationTemplateIds(ctx));
    if (fullNeeded(since, now)) {
      const all = await ctx.db.query("guests").collect();
      return { full: true, rows: await Promise.all(all.map((g) => guestRow(ctx, g, invitation))), gone: [] as string[], cursor };
    }
    const byId = new Map<Id<"guests">, Doc<"guests">>();
    for (const g of await changedGuests(ctx, since)) byId.set(g._id, g);
    // A chat that appeared (or went) changes its guest's row (conversationId, delivery).
    const phones = new Set<string>();
    for (const c of await changedConversations(ctx, since)) if (c._creationTime > since - SYNC_MARGIN_MS) phones.add(c.phone);
    for (const t of await tombstones(ctx, "conversations", since)) if (t.phone) phones.add(t.phone);
    for (const phone of phones) {
      const g = await guestByPhone(ctx, phone);
      if (g && !byId.has(g._id)) byId.set(g._id, g);
    }
    const gone = (await tombstones(ctx, "guests", since)).map((t) => t.docId).filter((id) => !byId.has(id as Id<"guests">));
    return { full: false, rows: await Promise.all([...byId.values()].map((g) => guestRow(ctx, g, invitation))), gone, cursor: Math.max(since, cursor) };
  },
});

// ---------------- inbox (any inbox access, in scope) ----------------

/** One chat-list row. Names of owners, test numbers and the 24-hour window are joined in the app (sync.meta). */
async function inboxRow(ctx: QueryCtx, c: Doc<"conversations">, guest: Doc<"guests"> | null) {
  // Only a guest whose current phone is this number is shown as the conversation's guest.
  const g = guest && guest.phone === c.phone ? guest : null;
  const tick = await conversationTick(ctx, c);
  return {
    _id: c._id,
    phone: c.phone,
    guestId: g?._id,
    guestName: g?.name,
    guestCategory: g?.category,
    assigneeId: g?.assigneeId,
    guestIsTest: g?.isTest ?? false,
    guestRsvp: g?.rsvp,
    profileName: c.profileName,
    lastInboundAt: c.lastInboundAt,
    lastMessageAt: c.lastMessageAt,
    lastPreview: c.lastPreview,
    unreadCount: c.unreadCount,
    lastDirection: tick.direction,
    lastStatus: tick.status,
  };
}
export type InboxRow = Awaited<ReturnType<typeof inboxRow>>;

function scopeKey(scope: InboxScope) {
  return typeof scope === "string" ? scope : `owner:${scope.assigneeId}`;
}

export const inbox = query({
  args: { since: vSince },
  handler: async (ctx, { since }) => {
    const me = await requireInboxAccess(ctx);
    const now = Date.now();
    const cursor = now - SYNC_MARGIN_MS;
    const key = scopeKey(me.scope);
    const rows: InboxRow[] = [];
    // Nothing to see: one (empty) full answer, then empty deltas (a full answer each time would make the app re-ask forever).
    if (me.scope === "none") return { full: since === undefined, rows, gone: [] as string[], cursor: Math.max(since ?? 0, cursor), key };
    if (fullNeeded(since, now)) {
      for (const c of await ctx.db.query("conversations").withIndex("by_lastMessageAt").order("desc").take(3000)) {
        const s = await conversationInScope(ctx, c, me.scope);
        if (s) rows.push(await inboxRow(ctx, c, s.guest));
      }
      return { full: true, rows, gone: [] as string[], cursor, key };
    }
    const byId = new Map<Id<"conversations">, Doc<"conversations">>();
    for (const c of await changedConversations(ctx, since)) byId.set(c._id, c);
    // A guest's change (name, answer, owner, number) changes the rows of its chats.
    for (const g of await changedGuests(ctx, since)) {
      const linked = await ctx.db
        .query("conversations")
        .withIndex("by_guest", (q) => q.eq("guestId", g._id))
        .collect();
      const byPhone = await ctx.db
        .query("conversations")
        .withIndex("by_phone", (q) => q.eq("phone", g.phone))
        .unique();
      for (const c of [...linked, ...(byPhone ? [byPhone] : [])]) if (!byId.has(c._id)) byId.set(c._id, c);
    }
    const gone = (await tombstones(ctx, "conversations", since)).map((t) => t.docId).filter((id) => !byId.has(id as Id<"conversations">));
    for (const c of byId.values()) {
      const s = await conversationInScope(ctx, c, me.scope);
      if (s) rows.push(await inboxRow(ctx, c, s.guest));
      else gone.push(c._id); // left the caller's scope
    }
    return { full: false, rows, gone, cursor: Math.max(since, cursor), key };
  },
});

/** Small and live: what the synced rows are joined with in the app (owners, test numbers, test mode, the caller). */
export const meta = query({
  args: {},
  handler: async (ctx) => {
    const me = await requireInboxAccess(ctx);
    const settings = await ctx.db.query("settings").first();
    const testMode = isTestModeOn(settings?.testMode);
    return {
      role: me.role,
      mine: me.assignee ? { id: me.assignee.id as string, name: me.assignee.name } : null,
      owners: (await listAssignees(ctx)).map((a) => ({ _id: a._id as string, name: a.name })),
      testNumbers: testRecipientSet(process.env.WHATSAPP_TEST_RECIPIENT, settings?.extraTestRecipients),
      testMode,
      testModeSettling: testMode ? await inFlightLive(ctx) : 0,
    };
  },
});

// ---------------- one campaign's recipients (staff) ----------------

async function recipientRow(ctx: QueryCtx, r: Doc<"campaignRecipients">) {
  const g = await ctx.db.get(r.guestId);
  return {
    _id: r._id,
    _creationTime: r._creationTime,
    guestId: r.guestId,
    name: g?.name ?? r.renderedName,
    renderedName: r.renderedName,
    phone: r.phone,
    status: r.status,
    waMessageId: r.waMessageId,
    messageId: r.messageId,
    errorCode: r.errorCode,
    errorMessage: r.errorMessage,
    errorArabic: r.errorCode || r.errorMessage ? errorArabic(r.errorCode, r.errorMessage) : undefined,
    noResend: r.noResend,
    attemptAt: r.attemptAt,
    sentAt: r.sentAt,
    deliveredAt: r.deliveredAt,
    readAt: r.readAt,
    failedAt: r.failedAt,
    updatedAt: r.updatedAt,
  };
}
export type RecipientRow = Awaited<ReturnType<typeof recipientRow>>;

export const recipients = query({
  args: { campaignId: v.id("campaigns"), since: vSince },
  handler: async (ctx, { campaignId, since }) => {
    await requireStaff(ctx);
    const now = Date.now();
    const cursor = now - SYNC_MARGIN_MS;
    if (fullNeeded(since, now)) {
      const all = await ctx.db
        .query("campaignRecipients")
        .withIndex("by_campaign_status", (q) => q.eq("campaignId", campaignId))
        .collect();
      return { full: true, rows: await Promise.all(all.map((r) => recipientRow(ctx, r))), gone: [] as string[], cursor };
    }
    const changed = await ctx.db
      .query("campaignRecipients")
      .withIndex("by_campaign_syncAt", (q) => q.eq("campaignId", campaignId).gt("syncAt", since))
      .collect();
    // A renamed guest renames its row.
    for (const g of await changedGuests(ctx, since)) {
      const r = await ctx.db
        .query("campaignRecipients")
        .withIndex("by_campaign_guest", (q) => q.eq("campaignId", campaignId).eq("guestId", g._id))
        .first();
      if (r && !changed.some((x) => x._id === r._id)) changed.push(r);
    }
    const gone = (
      await ctx.db
        .query("syncTombstones")
        .withIndex("by_campaign_syncAt", (q) => q.eq("campaignId", campaignId).gt("syncAt", since))
        .collect()
    ).map((t) => t.docId);
    return { full: false, rows: await Promise.all(changed.map((r) => recipientRow(ctx, r))), gone, cursor: Math.max(since, cursor) };
  },
});

/** Cron: tombstones older than any cursor that still gets a delta. */
export const purgeTombstones = internalMutation({
  args: {},
  handler: async (ctx) => {
    const cutoff = Date.now() - TOMBSTONE_KEEP_MS;
    let n = 0;
    for (const table of ["guests", "conversations", "campaignRecipients"]) {
      const old = await ctx.db
        .query("syncTombstones")
        .withIndex("by_table_syncAt", (q) => q.eq("table", table).lt("syncAt", cutoff))
        .take(500);
      for (const t of old) {
        await ctx.db.delete(t._id);
        n++;
      }
    }
    return { purged: n };
  },
});
