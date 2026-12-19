// The inbox. Every function here starts with requireInboxAccess (any allowed role) except
// sendTemplate (staff only). The scope is applied to every read and write: an inbox-role account
// sees only conversations linked to a guest whose CURRENT phone is the conversation's phone and whose
// owner (assigneeId) is the owner linked to its email; anything outside the scope behaves exactly like
// an id that does not exist. With no owner linked it sees nothing.
import { v } from "convex/values";
import { action, internalQuery, query } from "./_generated/server";
import { mutation } from "./functions";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { conversationInScope, requireAdmin, requireInboxAccess, requireStaff, type InboxScope } from "./lib/access";
import { assigneeNames, listAssignees } from "./lib/assignees";
import { userError } from "./lib/errors";
import { audit, markMirrorDirty, windowOpen } from "./lib/store";
import { isSingleEmoji } from "./lib/templates";
import { vRsvp } from "./schema";
import { maskPhone } from "./lib/phone";
import { messageCountsAs } from "./lib/eligibility";
import { errorArabic } from "./lib/metaErrors";
import { namesFor } from "./lib/people";
import { sendEligibility } from "./lib/eligibility";
import type { SendResult } from "./whatsapp/send";
import { ConvexError } from "convex/values";
import { isTestModeOn, testRecipientSet } from "./lib/sendGuard";
import { inFlightLive } from "./settings";
import { TEMPLATE_UNCONFIRMED } from "./lib/templateContent";
import { canCaption, classifyUpload, MAX_CAPTION, specialMediaError } from "./lib/media";
import { chatError, vChat } from "./lib/chat";
import { conversationTick, syncPhoneTicks } from "./lib/ticks";
import { filterChats } from "./lib/listFilters";
import { inboxChips as viewChips } from "./lib/listViews";

const vScope = v.union(v.literal("all"), v.literal("none"), v.object({ assigneeId: v.id("assignees") }));
const vFilter = v.union(
  v.object({ kind: v.literal("all") }),
  v.object({ kind: v.literal("unread") }),
  v.object({ kind: v.literal("mine") }),
  v.object({ kind: v.literal("category"), category: v.string() }),
  v.object({ kind: v.literal("assignee"), assigneeId: v.id("assignees") }),
);

export const NOT_FOUND = "المحادثة غير موجودة";
export const DUPLICATE_TEMPLATE = "أُرسل هذا القالب لهذا الرقم من قبل أو ربما أُرسل. أكّد إن أردت الإرسال مرة أخرى.";
export const INVITATION_CONFIRM_ADMIN_ONLY = "تأكيد إعادة إرسال دعوة متاح للمشرف فقط";
export const NEUTRAL_GREETING = "ضيفنا الكريم";

type Row = {
  _id: Id<"conversations">;
  phone: string;
  guestId?: Id<"guests">;
  guestName?: string;
  guestCategory?: string;
  assigneeId?: Id<"assignees">;
  assigneeName?: string;
  guestIsTest: boolean;
  /** This number may receive messages while test mode is on. */
  isTestNumber: boolean;
  guestRsvp?: Doc<"guests">["rsvp"];
  profileName?: string;
  blockedAt?: number;
  lastInboundAt?: number;
  lastMessageAt: number;
  lastPreview: string;
  unreadCount: number;
  windowOpen: boolean;
  /** The conversation row, for its stored tick (not sent to the client). */
  conv: Doc<"conversations">;
};

/** Conversations visible in this scope, latest first. */
async function visibleConversations(ctx: QueryCtx, scope: InboxScope): Promise<Row[]> {
  const now = Date.now();
  if (scope === "none") return [];
  const names = await assigneeNames(ctx);
  const testSet = testRecipientSet(process.env.WHATSAPP_TEST_RECIPIENT, (await ctx.db.query("settings").first())?.extraTestRecipients);
  const rows = await ctx.db.query("conversations").withIndex("by_lastMessageAt").order("desc").take(500);
  const out: Row[] = [];
  for (const c of rows) {
    const s = await conversationInScope(ctx, c, scope);
    if (!s) continue;
    // Only a guest whose current phone is this number is shown as the conversation's guest.
    const g = s.guest && s.guest.phone === c.phone ? s.guest : null;
    out.push({
      _id: c._id,
      phone: c.phone,
      guestId: g?._id,
      guestName: g?.name,
      guestCategory: g?.category,
      assigneeId: g?.assigneeId,
      assigneeName: g?.assigneeId ? names.get(g.assigneeId) : undefined,
      guestIsTest: g?.isTest ?? false,
      isTestNumber: testSet.includes(c.phone),
      guestRsvp: g?.rsvp,
      profileName: c.profileName,
      blockedAt: c.blockedAt,
      lastInboundAt: c.lastInboundAt,
      lastMessageAt: c.lastMessageAt,
      lastPreview: c.lastPreview,
      unreadCount: c.unreadCount,
      windowOpen: windowOpen(c.lastInboundAt, now),
      conv: c,
    });
  }
  return out;
}

/** The chat-list rows with their ticks (stored on the conversation by lib/ticks.ts: no message history is read). */
async function withTicks(ctx: QueryCtx, rows: Row[]) {
  return await Promise.all(
    rows.map(async ({ conv, ...c }) => {
      const tick = await conversationTick(ctx, conv);
      return { ...c, lastDirection: tick.direction, lastStatus: tick.status };
    }),
  );
}

export const conversations = query({
  args: { search: v.optional(v.string()), filter: v.optional(vFilter) },
  handler: async (ctx, { search, filter }) => {
    const me = await requireInboxAccess(ctx);
    const rows = await visibleConversations(ctx, me.scope);
    return await withTicks(ctx, filterChats(rows, search, filter, me.assignee?.id ?? null));
  },
});

/**
 * WhatsApp-style chips: all, unread, [mine — staff linked to an owner], each category with at least one
 * conversation (fixed order), [admin: every OTHER owner]. Inbox accounts get all, unread and categories.
 */
/**
 * The chip row and the test-mode banner of the inbox, from the rows the caller may see.
 */
async function inboxChips(ctx: QueryCtx, me: Awaited<ReturnType<typeof requireInboxAccess>>, rows: Row[]) {
  const owners = me.role === "admin" ? (await listAssignees(ctx)).map((a) => ({ _id: a._id as string, name: a.name })) : [];
  const chips = viewChips(
    rows.map((r) => ({ ...r, assigneeId: r.assigneeId as string | undefined })),
    { role: me.role, mine: me.assignee ? { id: me.assignee.id as string, name: me.assignee.name } : null },
    owners,
  ).map((c) => ({ ...c, assigneeId: c.assigneeId as Id<"assignees"> | undefined }));
  // Inbox-only accounts cannot call settings.get: the test-mode banner data comes with the chips.
  const settings = await ctx.db.query("settings").first();
  const testMode = isTestModeOn(settings?.testMode);
  return { chips, testMode, testModeSettling: testMode ? await inFlightLive(ctx) : 0 };
}

export const filters = query({
  args: {},
  handler: async (ctx) => {
    const me = await requireInboxAccess(ctx);
    return await inboxChips(ctx, me, await visibleConversations(ctx, me.scope));
  },
});

/**
 * Everything the inbox shows, in ONE live query: every visible chat (unfiltered; the app filters and
 * searches them itself with lib/listFilters.ts), the chips and the test-mode banner. One read per change
 * instead of one per open list, chip row and keystroke.
 */
export const overview = query({
  args: {},
  handler: async (ctx) => {
    const me = await requireInboxAccess(ctx);
    const rows = await visibleConversations(ctx, me.scope);
    const [conversations, chips] = await Promise.all([withTicks(ctx, rows), inboxChips(ctx, me, rows)]);
    return { conversations, ...chips, mine: me.assignee?.id ?? null };
  },
});

/**
 * The unread badge of the tab bar (shown on every page). Reads only the chats that have unread messages
 * (index by_unread), never the whole inbox.
 */
export const unread = query({
  args: {},
  handler: async (ctx) => {
    const me = await requireInboxAccess(ctx);
    const rows = await ctx.db
      .query("conversations")
      .withIndex("by_unread", (q) => q.gt("unreadCount", 0))
      .collect();
    let n = 0;
    for (const c of rows) if (await conversationInScope(ctx, c, me.scope)) n++;
    return n;
  },
});

export const conversation = query({
  args: { conversationId: v.id("conversations") },
  handler: async (ctx, { conversationId }) => {
    const me = await requireInboxAccess(ctx);
    const s = await conversationInScope(ctx, await ctx.db.get(conversationId), me.scope);
    if (!s) return null;
    const c = s.conv;
    const g = s.guest && s.guest.phone === c.phone ? s.guest : null;
    const owner = g?.assigneeId ? await ctx.db.get(g.assigneeId) : null;
    return {
      ...c,
      guestId: g?._id,
      guestName: g?.name,
      guestCategory: g?.category,
      assigneeId: g?.assigneeId,
      assigneeName: owner?.name,
      guestIsTest: g?.isTest ?? false,
      guestRsvp: g?.rsvp,
      windowOpen: windowOpen(c.lastInboundAt, Date.now()),
    };
  },
});

/** The last `limit` messages (default 100, max 300), oldest first. */
export const messages = query({
  args: { conversationId: v.id("conversations"), limit: v.optional(v.number()) },
  handler: async (ctx, { conversationId, limit }) => {
    const me = await requireInboxAccess(ctx);
    if (!(await conversationInScope(ctx, await ctx.db.get(conversationId), me.scope))) return [];
    const n = Math.min(Math.max(limit ?? 100, 1), 300);
    const all = await ctx.db
      .query("messages")
      .withIndex("by_conversation", (q) => q.eq("conversationId", conversationId))
      .order("desc")
      .take(n);
    // Emoji reactions are rows of their own (newest first here). Each message shows the latest one from the
    // guest and the latest of ours that went out; an empty emoji means it was taken off.
    const rows = all.filter((m) => m.kind !== "reaction");
    const reactions = new Map<string, { theirs?: string; ours?: string }>();
    for (const r of all) {
      if (r.kind !== "reaction" || !r.contextWaMessageId) continue;
      if (r.direction === "out" && (r.status === "failed" || r.status === "blocked")) continue;
      const on = reactions.get(r.contextWaMessageId) ?? {};
      const who = r.direction === "in" ? "theirs" : "ours";
      if (on[who] === undefined) on[who] = r.body;
      reactions.set(r.contextWaMessageId, on);
    }
    const names = await namesFor(ctx, rows.map((m) => (m.direction === "out" ? m.sentByEmail : undefined)));
    const urls = new Map<string, string | null>();
    for (const m of rows) {
      if (m.media?.storageId && m.media.state === "done") urls.set(m._id, await ctx.storage.getUrl(m.media.storageId));
    }
    // The message a reply quotes (or a pressed button belongs to): among these rows, else looked up, and
    // only ever from this same conversation.
    const byWaId = new Map(rows.filter((m) => m.waMessageId).map((m) => [m.waMessageId!, m]));
    const quotedOf = async (m: Doc<"messages">) => {
      if (!m.contextWaMessageId) return undefined;
      let q: Doc<"messages"> | null | undefined = byWaId.get(m.contextWaMessageId);
      if (!q) {
        q = await ctx.db
          .query("messages")
          .withIndex("by_waMessageId", (x) => x.eq("waMessageId", m.contextWaMessageId))
          .first();
        if (q && (q.conversationId !== conversationId || q.kind === "reaction")) q = null;
      }
      if (!q) return undefined;
      const picture = q.media?.storageId && q.media.state === "done" && (q.media.type === "image" || q.media.type === "sticker");
      const thumbUrl = picture ? (urls.has(q._id) ? urls.get(q._id) : await ctx.storage.getUrl(q.media!.storageId!)) : undefined;
      return {
        _id: q._id,
        direction: q.direction,
        kind: q.kind,
        body: q.media ? (q.media.caption ?? "") : q.body,
        mediaType: q.media?.type,
        filename: q.media?.filename,
        thumbUrl: thumbUrl ?? undefined,
      };
    };
    const quoted = new Map<string, Awaited<ReturnType<typeof quotedOf>>>();
    for (const m of rows) if (m.contextWaMessageId) quoted.set(m._id, await quotedOf(m));
    const marks = (m: Doc<"messages">) => {
      const r = m.waMessageId ? reactions.get(m.waMessageId) : undefined;
      return r && (r.theirs || r.ours) ? { theirs: r.theirs || undefined, ours: r.ours || undefined } : undefined;
    };
    return rows.reverse().map((m) => ({
      _id: m._id,
      direction: m.direction,
      kind: m.kind,
      body: m.body,
      quoted: quoted.get(m._id),
      reactions: marks(m),
      forwarded: m.forwarded,
      // WhatsApp knows this message, so it can be answered (and, when the guest sent it, reacted to)
      onWhatsApp: !!m.waMessageId,
      media: m.media
        ? {
            type: m.media.type,
            mime: m.media.mime,
            filename: m.media.filename,
            caption: m.media.caption,
            size: m.media.size,
            // a stored file whose link is gone counts as failed
            state: m.media.state === "done" && !urls.get(m._id) ? ("failed" as const) : m.media.state,
            url: urls.get(m._id) ?? undefined,
            canRetry: m.direction === "in" && !!m.media.waMediaId && m.media.state === "failed",
          }
        : undefined,
      location: m.location,
      contacts: m.contacts,
      buttons: m.buttons,
      listLabel: m.chat?.kind === "list" ? m.chat.label : undefined,
      linkUrl: m.chat?.kind === "url" ? m.chat.url : undefined,
      buttonTypes: m.buttonTypes,
      headerText: m.headerText,
      footer: m.footer,
      buttonPayload: m.buttonPayload,
      status: m.status,
      errorCode: m.errorCode,
      errorMessage: m.errorMessage,
      sentByEmail: m.sentByEmail,
      sentByName: m.direction === "out" ? names.get(m.sentByEmail ?? "") ?? "فريق التطبيق" : undefined,
      errorArabic: m.errorCode || m.errorMessage ? errorArabic(m.errorCode, m.errorMessage) : undefined,
      sendState: m.sendState,
      pricingCategory: m.pricingCategory,
      billable: m.billable,
      campaignId: m.campaignId,
      templateId: m.templateId,
      createdAt: m.createdAt,
      statusAt: m.statusAt,
    }));
  },
});

/** Per-message timeline: queued/blocked, accepted by Meta, sent, delivered, read, failed (with reason)... */
export const messageEvents = query({
  args: { messageId: v.id("messages") },
  handler: async (ctx, { messageId }) => {
    const me = await requireInboxAccess(ctx);
    const msg = await ctx.db.get(messageId);
    if (!msg || !(await conversationInScope(ctx, await ctx.db.get(msg.conversationId), me.scope))) return [];
    const rows = await ctx.db
      .query("messageEvents")
      .withIndex("by_message", (q) => q.eq("messageId", messageId))
      .collect();
    return rows.map((e) => ({
      _id: e._id,
      status: e.status,
      source: e.source,
      at: e.at,
      receivedAt: e.receivedAt,
      errorCode: e.errorCode,
      errorTitle: e.errorTitle,
      errorMessage: e.errorMessage,
      errorDetails: e.errorDetails,
      errorArabic: e.errorCode || e.errorMessage ? errorArabic(e.errorCode, e.errorMessage) : undefined,
      repeats: e.repeats,
      pricingCategory: e.pricingCategory,
      pricingModel: e.pricingModel,
      pricingType: e.pricingType,
      billable: e.billable,
      conversationOriginType: e.conversationOriginType,
      sendState: e.sendState,
    }));
  },
});

export const markRead = mutation({
  args: { conversationId: v.id("conversations") },
  handler: async (ctx, { conversationId }) => {
    const me = await requireInboxAccess(ctx);
    const s = await conversationInScope(ctx, await ctx.db.get(conversationId), me.scope);
    if (s && s.conv.unreadCount !== 0) await ctx.db.patch(conversationId, { unreadCount: 0 });
    return null;
  },
});

// ---------------- deleting (admin only) ----------------

export const KEEP_REAL_SEND = "في هذه المحادثة رسالة قالب أُرسلت لضيف حقيقي؛ تبقى محفوظة حتى لا يُرسل له القالب مرتين";
export const KEEP_IN_FLIGHT = "في هذه المحادثة رسالة قيد الإرسال الآن؛ انتظر قليلاً ثم احذف";
export const DELETE_ALL_PHRASE = "حذف كل الرسائل";

/**
 * May this conversation be deleted? Never while a message is on its way, and never when it holds a
 * NON-TEST template attempt that counts for the duplicate rule (that record is what stops a second send).
 */
async function deletable(ctx: QueryCtx, conversationId: Id<"conversations">) {
  const c = await ctx.db.get(conversationId);
  if (c?.blockedAt || (c?.blockPendingAt && c.blockPendingAt > Date.now() - 60_000)) {
    return { ok: false as const, reason: "ألغِ حظر جهة الاتصال قبل حذف المحادثة", msgs: [] };
  }
  const msgs = await ctx.db
    .query("messages")
    .withIndex("by_conversation", (q) => q.eq("conversationId", conversationId))
    .collect();
  const campaigns = new Map<Id<"campaigns">, boolean>();
  for (const m of msgs) {
    if (m.direction !== "out") continue;
    if (m.status === "queued" || m.status === "dispatching") return { ok: false as const, reason: KEEP_IN_FLIGHT, msgs };
    if (!m.templateId || m.isTest) continue;
    if (m.campaignId) {
      if (!campaigns.has(m.campaignId)) campaigns.set(m.campaignId, (await ctx.db.get(m.campaignId))?.testMode === true);
      if (campaigns.get(m.campaignId)) continue; // older test rows without the flag
    }
    if (messageCountsAs(m) !== "none") return { ok: false as const, reason: KEEP_REAL_SEND, msgs };
  }
  return { ok: true as const, msgs };
}

/** Delete one conversation with its messages and their status history. Returns how many rows went. */
async function removeConversation(ctx: MutationCtx, conv: Doc<"conversations">, msgs: Doc<"messages">[]) {
  let n = 1;
  for (const m of msgs) {
    const events = await ctx.db
      .query("messageEvents")
      .withIndex("by_message", (q) => q.eq("messageId", m._id))
      .collect();
    for (const e of events) await ctx.db.delete(e._id);
    // A campaign row keeps its own status and Meta id; only the pointer to the deleted message goes.
    if (m.recipientId) {
      const r = await ctx.db.get(m.recipientId);
      if (r && r.messageId === m._id) await ctx.db.patch(r._id, { messageId: undefined });
    }
    // The attached file goes with its message (a template's header file belongs to the template).
    if (m.media?.storageId && m.kind !== "template") await ctx.storage.delete(m.media.storageId).catch(() => {});
    await ctx.db.delete(m._id);
    n += 1 + events.length;
  }
  await ctx.db.delete(conv._id);
  // The guest on this number no longer has these messages.
  await syncPhoneTicks(ctx, conv.phone);
  return n;
}

/** Admin: delete one conversation (swipe in the list). */
export const deleteConversation = mutation({
  args: { conversationId: v.id("conversations") },
  handler: async (ctx, { conversationId }) => {
    const me = await requireAdmin(ctx);
    const conv = await ctx.db.get(conversationId);
    if (!conv) throw userError(NOT_FOUND);
    const d = await deletable(ctx, conversationId);
    if (!d.ok) throw userError(d.reason);
    const rows = await removeConversation(ctx, conv, d.msgs);
    await audit(ctx, me.email, "conversation.delete", `${maskPhone(conv.phone)}: ${d.msgs.length} رسالة`);
    return { messages: d.msgs.length, rows };
  },
});

/** What "start fresh" would remove and keep. Admin only. */
export const deleteAllPreview = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    let conversations = 0;
    let messages = 0;
    let kept = 0;
    for (const c of await ctx.db.query("conversations").collect()) {
      const d = await deletable(ctx, c._id);
      if (d.ok) {
        conversations++;
        messages += d.msgs.length;
      } else kept++;
    }
    const testCampaigns = (await ctx.db.query("campaigns").collect()).filter((c) => c.testMode).length;
    return { conversations, messages, kept, testCampaigns };
  },
});

/**
 * Admin: start fresh. Removes every conversation that may be deleted (see `deletable`), every TEST
 * campaign with its rows, and every test answer. Real campaigns, real sends and the guest list stay.
 * Works in small batches: call again while `more` is true.
 */
export const deleteAll = mutation({
  args: { confirmPhrase: v.string() },
  handler: async (ctx, { confirmPhrase }) => {
    const me = await requireAdmin(ctx);
    if (confirmPhrase !== DELETE_ALL_PHRASE) throw userError(`للتأكيد اكتب العبارة بالضبط: ${DELETE_ALL_PHRASE}`);
    const BUDGET = 1500; // rows per call, far below the transaction limits
    let rows = 0;
    let conversations = 0;
    let kept = 0;
    let more = false;
    for (const c of await ctx.db.query("conversations").collect()) {
      if (rows >= BUDGET) {
        more = true;
        break;
      }
      const d = await deletable(ctx, c._id);
      if (!d.ok) {
        kept++;
        continue;
      }
      rows += await removeConversation(ctx, c, d.msgs);
      conversations++;
    }
    let campaigns = 0;
    if (!more) {
      for (const c of await ctx.db.query("campaigns").collect()) {
        if (!c.testMode || c.status === "running" || c.status === "queued") continue;
        const recipients = await ctx.db
          .query("campaignRecipients")
          .withIndex("by_campaign_status", (q) => q.eq("campaignId", c._id))
          .collect();
        if (recipients.some((r) => r.status === "sending")) continue;
        if (rows + recipients.length + 1 > BUDGET && rows > 0) {
          more = true;
          break;
        }
        for (const r of recipients) await ctx.db.delete(r._id);
        await ctx.db.delete(c._id);
        rows += recipients.length + 1;
        campaigns++;
      }
    }
    if (!more) {
      // Test answers and thank-you cooldowns: nothing done while testing carries over.
      for (const g of await ctx.db.query("guests").collect()) {
        const patch: Partial<Doc<"guests">> = {};
        if (g.testRsvp !== undefined || g.testRsvpAt !== undefined) Object.assign(patch, { testRsvp: undefined, testRsvpAt: undefined });
        if (g.isTest && (g.rsvp !== "none" || g.rsvpAt !== undefined)) Object.assign(patch, { rsvp: "none", rsvpAt: undefined, rsvpSource: undefined });
        if (g.isTest || g.testRsvpAt !== undefined) {
          if (g.autoReplyConfirmedAt !== undefined) patch.autoReplyConfirmedAt = undefined;
          if (g.autoReplyDeclinedAt !== undefined) patch.autoReplyDeclinedAt = undefined;
        }
        if (Object.keys(patch).length) await ctx.db.patch(g._id, patch);
      }
      // Status events that never matched a message.
      const orphans = await ctx.db
        .query("messageEvents")
        .withIndex("by_matched", (q) => q.eq("matched", false))
        .take(BUDGET);
      for (const e of orphans) await ctx.db.delete(e._id);
      if (orphans.length === BUDGET) more = true;
    }
    await audit(ctx, me.email, "conversation.deleteAll", `${conversations} محادثة، ${campaigns} حملة تجربة${kept ? `؛ بقيت ${kept}` : ""}`);
    return { conversations, campaigns, kept, more };
  },
});

export const conversationForSend = internalQuery({
  args: { conversationId: v.id("conversations"), scope: vScope },
  handler: async (ctx, { conversationId, scope }) => {
    const s = await conversationInScope(ctx, await ctx.db.get(conversationId), scope);
    if (!s) return null;
    const c = s.conv;
    // Greet by the guest's name only if that guest's CURRENT phone is this conversation's phone.
    const guest = s.guest && s.guest.phone === c.phone ? s.guest : null;
    return {
      phone: c.phone,
      windowOpen: windowOpen(c.lastInboundAt, Date.now()),
      // A number that is not a guest is greeted neutrally, never by its WhatsApp profile name.
      greetingName: guest ? guest.greetingName?.trim() || guest.name : undefined,
    };
  },
});

/** Plan-stage duplicate check for a manual template send (test mode: exempt, only the test number is reachable). */
export const templateSendCheck = internalQuery({
  args: { phone: v.string(), templateId: v.id("templates") },
  handler: async (ctx, { phone, templateId }) => {
    const template = await ctx.db.get(templateId);
    if (!template) return { ok: false as const, code: "no_template" };
    const settings = await ctx.db.query("settings").first();
    if (settings?.testMode !== false) return { ok: true as const };
    const guest = await ctx.db
      .query("guests")
      .withIndex("by_phone", (q) => q.eq("phone", phone))
      .unique();
    const el = await sendEligibility(ctx, { phone, template, guest, stage: "plan" });
    return el.ok ? { ok: true as const } : { ok: false as const, code: el.code, reason: el.reason };
  },
});

/** The message an emoji goes on: one the guest sent, that WhatsApp knows, inside the caller's scope. */
export const messageForReaction = internalQuery({
  args: { messageId: v.id("messages"), scope: vScope },
  handler: async (ctx, { messageId, scope }) => {
    const m = await ctx.db.get(messageId);
    if (!m) return null;
    const s = await conversationInScope(ctx, await ctx.db.get(m.conversationId), scope);
    if (!s) return null;
    return {
      conversationId: s.conv._id,
      phone: s.conv.phone,
      windowOpen: windowOpen(s.conv.lastInboundAt, Date.now()),
      reactable: m.direction === "in" && !!m.waMessageId && m.kind !== "reaction",
    };
  },
});

export const NOT_REACTABLE = "واتساب يسمح بالتفاعل مع رسائل الضيف فقط";

/** Put an emoji on a guest's message, as in WhatsApp; an empty emoji takes ours off. Same rules as a text reply. */
export const react = action({
  args: { messageId: v.id("messages"), emoji: v.string() },
  handler: async (ctx, { messageId, emoji }): Promise<SendResult> => {
    const me = await requireInboxAccess(ctx);
    const e = emoji.trim();
    if (e && !isSingleEmoji(e)) throw userError("اختر رمزًا تعبيريًا واحدًا");
    const m = await ctx.runQuery(internal.inbox.messageForReaction, { messageId, scope: me.scope });
    if (!m) throw userError(NOT_FOUND);
    if (!m.reactable) throw userError(NOT_REACTABLE);
    if (!m.windowOpen) throw userError("مرّت 24 ساعة على آخر رسالة من هذا الرقم؛ لا يمكن التفاعل الآن");
    return await ctx.runAction(internal.whatsapp.send.send, {
      to: m.phone,
      content: { type: "reaction", messageId, emoji: e },
      sentByEmail: me.email,
      actorUserId: me.userId,
      conversationId: m.conversationId,
    });
  },
});

/**
 * Record the guest's answer by hand from the chat (they said it in words, by voice or in person).
 * For anyone who may reply in this conversation; the guest is the one whose current number this is.
 */
export const setGuestRsvp = mutation({
  args: { conversationId: v.id("conversations"), rsvp: vRsvp },
  handler: async (ctx, { conversationId, rsvp }) => {
    const me = await requireInboxAccess(ctx);
    const s = await conversationInScope(ctx, await ctx.db.get(conversationId), me.scope);
    if (!s) throw userError(NOT_FOUND);
    const g = s.guest && s.guest.phone === s.conv.phone ? s.guest : null;
    if (!g) throw userError("هذا الرقم ليس في قائمة الضيوف");
    if (g.rsvp === rsvp) return null;
    const now = Date.now();
    await ctx.db.patch(g._id, { rsvp, rsvpAt: now, rsvpSource: "manual", updatedAt: now });
    await audit(ctx, me.email, "guest.rsvp", `${g.name}: ${rsvp}`);
    if (!g.isTest) await markMirrorDirty(ctx);
    return null;
  },
});

export const sendText = action({
  args: { conversationId: v.id("conversations"), text: v.string(), replyTo: v.optional(v.id("messages")), previewUrl: v.optional(v.boolean()) },
  handler: async (ctx, { conversationId, text, replyTo, previewUrl }): Promise<SendResult> => {
    const me = await requireInboxAccess(ctx);
    const body = text.trim();
    if (!body) throw userError("الرسالة فارغة");
    if (body.length > 4096) throw userError("الرسالة أطول من 4096 حرفاً");
    const c = await ctx.runQuery(internal.inbox.conversationForSend, { conversationId, scope: me.scope });
    if (!c) throw userError(NOT_FOUND);
    if (!c.windowOpen) throw userError("مرّت 24 ساعة على آخر رسالة من هذا الرقم؛ لا يمكن إرسال نص حر، أرسل قالباً معتمداً");
    return await ctx.runAction(internal.whatsapp.send.send, {
      to: c.phone,
      content: { type: "text", text: body, replyTo, previewUrl },
      sentByEmail: me.email,
      actorUserId: me.userId,
      conversationId,
    });
  },
});

export const sendChat = action({
  args: { conversationId: v.id("conversations"), chat: vChat, replyTo: v.optional(v.id("messages")) },
  handler: async (ctx, { conversationId, chat, replyTo }): Promise<SendResult> => {
    const me = await requireInboxAccess(ctx);
    const c = await ctx.runQuery(internal.inbox.conversationForSend, { conversationId, scope: me.scope });
    if (!c) throw userError(NOT_FOUND);
    if (!c.windowOpen) throw userError("مرّت 24 ساعة على آخر رسالة من هذا الرقم؛ أرسل قالبًا معتمدًا");
    const invalid = chatError(chat);
    if (invalid) throw userError(invalid);
    return await ctx.runAction(internal.whatsapp.send.send, {
      to: c.phone,
      content: { type: "interactive", chat, replyTo },
      sentByEmail: me.email,
      actorUserId: me.userId,
      conversationId,
    });
  },
});

/** Where the chat uploads a file before sending it (anyone who may reply). */
export const generateUploadUrl = mutation({
  args: {},
  handler: async (ctx) => {
    await requireInboxAccess(ctx);
    return await ctx.storage.generateUploadUrl();
  },
});

export const uploadInfo = internalQuery({
  args: { storageId: v.id("_storage") },
  handler: async (ctx, { storageId }) => {
    const f = await ctx.db.system.get(storageId);
    return f ? { size: f.size, contentType: f.contentType } : null;
  },
});

/** The lead's one-off to open stored files from the CLI: npx convex run inbox:storageUrlsInternal '{"storageIds":["…"]}' */
export const storageUrlsInternal = internalQuery({
  args: { storageIds: v.array(v.id("_storage")) },
  handler: async (ctx, { storageIds }) => {
    const out: Record<string, string | null> = {};
    for (const id of storageIds) out[id] = await ctx.storage.getUrl(id);
    return out;
  },
});

/** Reply with a file (picture, video, sound or document). Same rules as a text reply: open 24-hour window, same send lock. */
export const sendMedia = action({
  args: {
    as: v.optional(v.union(v.literal("voice"), v.literal("sticker"))),
    conversationId: v.id("conversations"),
    storageId: v.id("_storage"),
    caption: v.optional(v.string()),
    filename: v.optional(v.string()),
    replyTo: v.optional(v.id("messages")),
  },
  handler: async (ctx, { conversationId, storageId, caption, filename, replyTo, as }): Promise<SendResult> => {
    const me = await requireInboxAccess(ctx);
    const c = await ctx.runQuery(internal.inbox.conversationForSend, { conversationId, scope: me.scope });
    if (!c) throw userError(NOT_FOUND);
    if (!c.windowOpen) throw userError("مرّت 24 ساعة على آخر رسالة من هذا الرقم؛ لا يمكن إرسال ملف، أرسل قالباً معتمداً");
    const info = await ctx.runQuery(internal.inbox.uploadInfo, { storageId });
    if (!info) throw userError("تعذّر رفع الملف؛ حاول مرة أخرى");
    // A caller-supplied storage id is not proof of upload ownership. In
    // particular, a mismatched voice/sticker flag must never delete the file.
    const kind = classifyUpload(info.contentType, info.size, as);
    if (!kind.ok) throw userError(kind.reason);
    if (as) {
      const file = await ctx.storage.get(storageId);
      if (!file) throw userError("تعذّر تحميل الملف");
      const issue = await specialMediaError(file, as);
      if (issue) throw userError(issue);
    }
    const text = canCaption(kind.type) ? caption?.trim() || undefined : undefined;
    if (text && text.length > MAX_CAPTION) throw userError(`الوصف أطول من ${MAX_CAPTION} حرفاً`);
    const result: SendResult = await ctx.runAction(internal.whatsapp.send.send, {
      to: c.phone,
      content: {
        type: "media",
        storageId,
        mediaType: kind.type,
        mime: info.contentType?.split(";")[0].trim() || undefined,
        size: info.size,
        caption: text,
        filename: filename?.trim().slice(0, 240) || undefined,
        replyTo,
      },
      sentByEmail: me.email,
      actorUserId: me.userId,
      conversationId,
    });
    return result;
  },
});

/** Try again to bring a guest's file from WhatsApp (after a failed copy). */
export const retryMedia = mutation({
  args: { messageId: v.id("messages") },
  handler: async (ctx, { messageId }) => {
    const me = await requireInboxAccess(ctx);
    const m = await ctx.db.get(messageId);
    if (!m || !(await conversationInScope(ctx, await ctx.db.get(m.conversationId), me.scope))) throw userError(NOT_FOUND);
    const ok: boolean = await ctx.runMutation(internal.whatsapp.media.retry, { messageId });
    if (!ok) throw userError("لا يمكن إعادة تحميل هذا المرفق");
    return null;
  },
});

export const sendTemplate = action({
  args: { conversationId: v.id("conversations"), templateId: v.id("templates"), confirmDuplicate: v.optional(v.boolean()) },
  handler: async (ctx, { conversationId, templateId, confirmDuplicate }): Promise<SendResult> => {
    const me = await requireStaff(ctx);
    const c = await ctx.runQuery(internal.inbox.conversationForSend, { conversationId, scope: "all" });
    if (!c) throw userError(NOT_FOUND);
    const t = await ctx.runQuery(internal.templates.getInternal, { id: templateId });
    if (!t) throw userError("القالب غير موجود");
    if (t.status !== "APPROVED") throw userError("لا يمكن الإرسال إلا بقالب معتمد من واتساب");
    if (t.buttonsPending) throw userError(TEMPLATE_UNCONFIRMED);
    const check = await ctx.runQuery(internal.inbox.templateSendCheck, { phone: c.phone, templateId });
    if (!check.ok && !confirmDuplicate) {
      throw new ConvexError({ message: DUPLICATE_TEMPLATE, code: "duplicate", reason: "reason" in check ? (check.reason ?? "sent") : "sent" });
    }
    if (!check.ok && t.purpose === "invitation" && me.role !== "admin") throw userError(INVITATION_CONFIRM_ADMIN_ONLY);
    return await ctx.runAction(internal.whatsapp.send.send, {
      to: c.phone,
      content: { type: "template", templateId, greetingName: c.greetingName?.trim() || (t.language.startsWith("en") ? "Guest" : NEUTRAL_GREETING) },
      sentByEmail: me.email,
      duplicateConfirmed: !check.ok && confirmDuplicate ? true : undefined,
      actorUserId: me.userId,
      conversationId,
    });
  },
});
