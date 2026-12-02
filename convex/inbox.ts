import { v } from "convex/values";
import { action, internalQuery, mutation, query } from "./_generated/server";
import { internal } from "./_generated/api";
import { requireUser } from "./lib/access";
import { userError } from "./lib/errors";
import { windowOpen } from "./lib/store";
import { errorArabic } from "./lib/metaErrors";
import { namesFor } from "./lib/people";
import type { SendResult } from "./whatsapp/send";

export const conversations = query({
  args: { search: v.optional(v.string()) },
  handler: async (ctx, { search }) => {
    await requireUser(ctx);
    const now = Date.now();
    const rows = await ctx.db.query("conversations").withIndex("by_lastMessageAt").order("desc").take(500);
    const out = await Promise.all(
      rows.map(async (c) => {
        const g = c.guestId ? await ctx.db.get(c.guestId) : null;
        return {
          _id: c._id,
          phone: c.phone,
          guestId: g?._id,
          guestName: g?.name,
          guestIsTest: g?.isTest ?? false,
          guestRsvp: g?.rsvp,
          profileName: c.profileName,
          lastInboundAt: c.lastInboundAt,
          lastMessageAt: c.lastMessageAt,
          lastPreview: c.lastPreview,
          unreadCount: c.unreadCount,
          windowOpen: windowOpen(c.lastInboundAt, now),
        };
      }),
    );
    const s = (search ?? "").trim();
    if (!s) return out;
    const digits = s.replace(/\D/g, "");
    return out.filter(
      (c) =>
        (c.guestName ?? "").includes(s) ||
        (c.profileName ?? "").includes(s) ||
        c.lastPreview.includes(s) ||
        (digits.length >= 3 && (c.phone.includes(digits) || ("0" + c.phone.slice(3)).includes(digits))),
    );
  },
});

export const conversation = query({
  args: { conversationId: v.id("conversations") },
  handler: async (ctx, { conversationId }) => {
    await requireUser(ctx);
    const c = await ctx.db.get(conversationId);
    if (!c) return null;
    const g = c.guestId ? await ctx.db.get(c.guestId) : null;
    return { ...c, guestName: g?.name, guestIsTest: g?.isTest ?? false, guestRsvp: g?.rsvp, windowOpen: windowOpen(c.lastInboundAt, Date.now()) };
  },
});

/** The last `limit` messages (default 100, max 300), oldest first. */
export const messages = query({
  args: { conversationId: v.id("conversations"), limit: v.optional(v.number()) },
  handler: async (ctx, { conversationId, limit }) => {
    await requireUser(ctx);
    const n = Math.min(Math.max(limit ?? 100, 1), 300);
    const rows = await ctx.db
      .query("messages")
      .withIndex("by_conversation", (q) => q.eq("conversationId", conversationId))
      .order("desc")
      .take(n);
    const names = await namesFor(ctx, rows.map((m) => (m.direction === "out" ? m.sentByEmail : undefined)));
    return rows.reverse().map((m) => ({
      _id: m._id,
      direction: m.direction,
      kind: m.kind,
      body: m.body,
      buttons: m.buttons,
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
    await requireUser(ctx);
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
    await requireUser(ctx);
    const c = await ctx.db.get(conversationId);
    if (c && c.unreadCount !== 0) await ctx.db.patch(conversationId, { unreadCount: 0 });
    return null;
  },
});

export const conversationForSend = internalQuery({
  args: { conversationId: v.id("conversations") },
  handler: async (ctx, { conversationId }) => {
    const c = await ctx.db.get(conversationId);
    if (!c) return null;
    // Greet by the guest's name only if that guest's CURRENT phone is this conversation's phone.
    const g = c.guestId ? await ctx.db.get(c.guestId) : null;
    const guest = g && g.phone === c.phone ? g : null;
    return {
      phone: c.phone,
      windowOpen: windowOpen(c.lastInboundAt, Date.now()),
      greetingName: guest ? guest.greetingName?.trim() || guest.name : c.profileName?.trim() || undefined,
    };
  },
});

export const sendText = action({
  args: { conversationId: v.id("conversations"), text: v.string() },
  handler: async (ctx, { conversationId, text }): Promise<SendResult> => {
    const me = await requireUser(ctx);
    const body = text.trim();
    if (!body) throw userError("الرسالة فارغة");
    if (body.length > 4096) throw userError("الرسالة أطول من 4096 حرفاً");
    const c = await ctx.runQuery(internal.inbox.conversationForSend, { conversationId });
    if (!c) throw userError("المحادثة غير موجودة");
    if (!c.windowOpen) throw userError("مرّت 24 ساعة على آخر رسالة من هذا الرقم؛ لا يمكن إرسال نص حر، أرسل قالباً معتمداً");
    return await ctx.runAction(internal.whatsapp.send.send, {
      to: c.phone,
      content: { type: "text", text: body },
      sentByEmail: me.email,
    });
  },
});

export const sendTemplate = action({
  args: { conversationId: v.id("conversations"), templateId: v.id("templates") },
  handler: async (ctx, { conversationId, templateId }): Promise<SendResult> => {
    const me = await requireUser(ctx);
    const c = await ctx.runQuery(internal.inbox.conversationForSend, { conversationId });
    if (!c) throw userError("المحادثة غير موجودة");
    const t = await ctx.runQuery(internal.templates.getInternal, { id: templateId });
    if (!t) throw userError("القالب غير موجود");
    if (t.status !== "APPROVED") throw userError("لا يمكن الإرسال إلا بقالب معتمد من واتساب");
    return await ctx.runAction(internal.whatsapp.send.send, {
      to: c.phone,
      content: { type: "template", templateId, greetingName: c.greetingName?.trim() || "ضيفنا الكريم" },
      sentByEmail: me.email,
    });
  },
});
