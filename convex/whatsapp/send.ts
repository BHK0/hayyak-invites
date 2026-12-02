// THE SEND LOCK. This file holds the only code in convex/ that POSTs to
// /{phone-number-id}/messages. Everything that sends (campaign worker, manual
// reply, template to one conversation, test send, auto-reply) calls
// internal.whatsapp.send.send. A vitest test fails if any other file contains
// a fetch to a /messages endpoint.
//
// Every call: `prepare` reads test mode from the database itself (never from an
// argument), runs the pure guard (lib/sendGuard.ts), writes the message row
// (queued, or blocked with the reason) and only then may the action call fetch.
import { v } from "convex/values";
import { internalAction, internalMutation } from "../_generated/server";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { checkRecipient, GUARD_REASONS, isTestModeOn } from "../lib/sendGuard";
import { digitsOnly, maskPhone } from "../lib/phone";
import { buildTemplateSendPayload, buildTextSendPayload, renderBody, RATE_LIMIT_CODES } from "../lib/templates";
import { ensureConversation, markMirrorDirty, preview, recountCampaign, windowOpen } from "../lib/store";
import { nextStatus, normalizeWebhookStatus } from "../lib/status";

const GRAPH = "https://graph.facebook.com/v25.0";

const vContent = v.union(
  v.object({ type: v.literal("text"), text: v.string() }),
  v.object({ type: v.literal("template"), templateId: v.id("templates"), greetingName: v.string() }),
);

const vSendArgs = {
  to: v.string(),
  content: vContent,
  sentByEmail: v.string(), // the user's email, or "auto-reply"
  campaignId: v.optional(v.id("campaigns")),
  recipientId: v.optional(v.id("campaignRecipients")),
  /** A test send never marks a guest's invitation as sent. */
  isTestSend: v.optional(v.boolean()),
};

export const vSendResult = v.object({
  status: v.union(v.literal("sent"), v.literal("failed"), v.literal("blocked"), v.literal("uncertain")),
  messageId: v.optional(v.id("messages")),
  waMessageId: v.optional(v.string()),
  errorCode: v.optional(v.string()),
  errorMessage: v.optional(v.string()),
  rateLimited: v.optional(v.boolean()),
});
export type SendResult = typeof vSendResult.type;

async function addEvent(
  ctx: MutationCtx,
  messageId: Id<"messages">,
  status: string,
  source: "local" | "api",
  extra: Partial<Doc<"messageEvents">> = {},
) {
  const now = Date.now();
  await ctx.db.insert("messageEvents", { messageId, status, source, at: now, receivedAt: now, matched: true, ...extra });
}

/** Step 1 (mutation): read test mode, run the guard, write the message row. */
export const prepare = internalMutation({
  args: vSendArgs,
  handler: async (ctx, args) => {
    const now = Date.now();
    const to = digitsOnly(args.to);

    // Read test mode from the database. Any error => refuse.
    let testModeRaw: unknown = true;
    let settingsError = false;
    try {
      const s = await ctx.db.query("settings").first();
      testModeRaw = s ? s.testMode : undefined; // missing row => test mode ON
    } catch {
      settingsError = true;
    }
    let guard = settingsError
      ? ({ allowed: false, reason: GUARD_REASONS.settingsError } as const)
      : checkRecipient({ testMode: testModeRaw, recipient: to, testRecipient: process.env.WHATSAPP_TEST_RECIPIENT });
    if (args.to.startsWith("bsuid:")) guard = { allowed: false, reason: GUARD_REASONS.badRecipient };

    // What would be sent.
    let body = "";
    let buttons: string[] | undefined;
    let templateDoc: Doc<"templates"> | null = null;
    let problem: { code: string; message: string } | null = null;
    if (args.content.type === "text") {
      body = args.content.text;
      if (!body.trim()) problem = { code: "empty", message: "الرسالة فارغة" };
    } else {
      templateDoc = await ctx.db.get(args.content.templateId);
      if (!templateDoc) {
        problem = { code: "no_template", message: "القالب غير موجود" };
      } else {
        body = renderBody(templateDoc.bodyText, args.content.greetingName);
        buttons = templateDoc.buttons.length ? templateDoc.buttons.map((b) => b.text) : undefined;
        if (templateDoc.status !== "APPROVED") {
          problem = { code: "template_not_approved", message: "القالب غير معتمد من واتساب بعد" };
        }
      }
    }

    const convPhone = args.to.startsWith("bsuid:") || !to ? args.to : to;
    const conversation = await ensureConversation(ctx, convPhone, { at: now, preview: preview(body) });
    if (!problem && args.content.type === "text" && !windowOpen(conversation.lastInboundAt, now)) {
      problem = { code: "window_closed", message: "نافذة الـ24 ساعة مغلقة؛ أرسل قالباً معتمداً بدلاً من النص" };
    }

    const status = !guard.allowed ? "blocked" : problem ? "failed" : "queued";
    const messageId = await ctx.db.insert("messages", {
      conversationId: conversation._id,
      phone: convPhone,
      direction: "out",
      kind: args.content.type === "text" ? "text" : "template",
      body,
      buttons,
      status,
      errorCode: !guard.allowed ? "blocked" : problem?.code,
      errorMessage: !guard.allowed ? guard.reason : problem?.message,
      campaignId: args.campaignId,
      recipientId: args.recipientId,
      templateId: templateDoc?._id,
      sentByEmail: args.sentByEmail,
      createdAt: now,
      statusAt: now,
    });
    await ctx.db.patch(conversation._id, { lastMessageAt: now, lastPreview: preview(body) });
    await addEvent(ctx, messageId, status, "local", {
      errorCode: !guard.allowed ? "blocked" : problem?.code,
      errorMessage: !guard.allowed ? guard.reason : problem?.message,
    });

    if (status !== "queued") {
      if (args.recipientId) {
        await ctx.db.patch(args.recipientId, {
          status: status === "blocked" ? "blocked" : "failed",
          messageId,
          errorCode: !guard.allowed ? "blocked" : problem?.code,
          errorMessage: !guard.allowed ? guard.reason : problem?.message,
          failedAt: now,
          updatedAt: now,
        });
        if (args.campaignId) await recountCampaign(ctx, args.campaignId);
      }
      return {
        ok: false as const,
        result: {
          status: status === "blocked" ? ("blocked" as const) : ("failed" as const),
          messageId,
          errorCode: !guard.allowed ? "blocked" : problem?.code,
          errorMessage: !guard.allowed ? guard.reason : problem?.message,
        },
      };
    }

    const payload =
      args.content.type === "text"
        ? buildTextSendPayload(to, body)
        : buildTemplateSendPayload(templateDoc!, to, args.content.greetingName);
    return { ok: true as const, messageId, to, payload, testModeOn: isTestModeOn(testModeRaw) };
  },
});

/** Step 3 (mutation): record what Meta answered. */
export const record = internalMutation({
  args: {
    messageId: v.id("messages"),
    recipientId: v.optional(v.id("campaignRecipients")),
    campaignId: v.optional(v.id("campaigns")),
    isTestSend: v.optional(v.boolean()),
    outcome: v.union(v.literal("accepted"), v.literal("error"), v.literal("uncertain")),
    waMessageId: v.optional(v.string()),
    sendState: v.optional(v.string()),
    errorCode: v.optional(v.string()),
    errorMessage: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    const now = Date.now();
    const msg = await ctx.db.get(a.messageId);
    if (!msg) return;
    if (a.outcome === "accepted") {
      await ctx.db.patch(a.messageId, {
        status: "sent",
        waMessageId: a.waMessageId,
        sendState: a.sendState,
        errorCode: undefined,
        errorMessage: undefined,
        statusAt: now,
      });
      await addEvent(ctx, a.messageId, "api_accepted", "api", { waMessageId: a.waMessageId, sendState: a.sendState });
    } else {
      await ctx.db.patch(a.messageId, {
        status: "failed",
        errorCode: a.errorCode,
        errorMessage: a.errorMessage,
        statusAt: now,
      });
      await addEvent(ctx, a.messageId, a.outcome === "uncertain" ? "api_uncertain" : "api_error", "api", {
        errorCode: a.errorCode,
        errorMessage: a.errorMessage,
      });
    }

    if (a.recipientId) {
      const r = await ctx.db.get(a.recipientId);
      if (r) {
        if (a.outcome === "accepted") {
          await ctx.db.patch(r._id, {
            status: "sent",
            waMessageId: a.waMessageId,
            messageId: a.messageId,
            sentAt: now,
            errorCode: undefined,
            errorMessage: undefined,
            updatedAt: now,
          });
        } else if (a.outcome === "error") {
          await ctx.db.patch(r._id, {
            status: "failed",
            messageId: a.messageId,
            errorCode: a.errorCode,
            errorMessage: a.errorMessage,
            failedAt: now,
            updatedAt: now,
          });
        } else {
          // Unknown whether Meta got it: leave it in "sending" (shown as uncertain), never auto re-send.
          await ctx.db.patch(r._id, { messageId: a.messageId, errorCode: a.errorCode, errorMessage: a.errorMessage, updatedAt: now });
        }
      }
    }

    // Invitation sent => mark the guest (not for test sends).
    if (a.outcome === "accepted" && !a.isTestSend && msg.templateId) {
      const t = await ctx.db.get(msg.templateId);
      if (t?.purpose === "invitation") {
        const guest = await ctx.db
          .query("guests")
          .withIndex("by_phone", (q) => q.eq("phone", msg.phone))
          .unique();
        if (guest && guest.invitationSentAt === undefined) {
          await ctx.db.patch(guest._id, { invitationSentAt: now, updatedAt: now });
          if (!guest.isTest) await markMirrorDirty(ctx);
        }
      }
    }

    // Status webhooks that raced ahead of this result: attach and apply them now.
    if (a.outcome === "accepted" && a.waMessageId) {
      const early = await ctx.db
        .query("messageEvents")
        .withIndex("by_waMessageId", (q) => q.eq("waMessageId", a.waMessageId))
        .collect();
      for (const e of early.filter((x) => !x.matched)) {
        await ctx.db.patch(e._id, { matched: true, messageId: a.messageId });
        const incoming = normalizeWebhookStatus(e.status);
        if (!incoming) continue;
        const m = (await ctx.db.get(a.messageId))!;
        const ns = nextStatus(m.status, incoming);
        if (ns) await ctx.db.patch(a.messageId, { status: ns, statusAt: e.at, errorCode: e.errorCode ?? m.errorCode, errorMessage: e.errorMessage ?? m.errorMessage });
        if (a.recipientId) {
          const r = (await ctx.db.get(a.recipientId))!;
          const rs = nextStatus(r.status, incoming);
          if (rs) await ctx.db.patch(r._id, { status: rs, updatedAt: now, errorCode: e.errorCode ?? r.errorCode, errorMessage: e.errorMessage ?? r.errorMessage });
        }
      }
    }

    if (a.campaignId) await recountCampaign(ctx, a.campaignId);
  },
});

/** The single sender. */
export const send = internalAction({
  args: vSendArgs,
  returns: vSendResult,
  handler: async (ctx, args): Promise<SendResult> => {
    const prepared = await ctx.runMutation(internal.whatsapp.send.prepare, args);
    if (!prepared.ok) return prepared.result;

    const { messageId, to, payload } = prepared;
    // Second, independent check right before the network call (defense in depth).
    const again = checkRecipient({
      testMode: prepared.testModeOn ? true : false,
      recipient: to,
      testRecipient: process.env.WHATSAPP_TEST_RECIPIENT,
    });
    if (!again.allowed || (payload as { to?: unknown }).to !== to) {
      const errorMessage = again.allowed ? GUARD_REASONS.badRecipient : again.reason;
      await ctx.runMutation(internal.whatsapp.send.record, {
        messageId, recipientId: args.recipientId, campaignId: args.campaignId, outcome: "error", errorCode: "blocked", errorMessage,
      });
      return { status: "blocked", messageId, errorCode: "blocked", errorMessage };
    }
    const common = { messageId, recipientId: args.recipientId, campaignId: args.campaignId, isTestSend: args.isTestSend };
    const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
    const token = process.env.WHATSAPP_ACCESS_TOKEN;
    if (!phoneNumberId || !token) {
      const errorMessage = "إعدادات واتساب ناقصة في الخادم";
      await ctx.runMutation(internal.whatsapp.send.record, { ...common, outcome: "error", errorCode: "config", errorMessage });
      return { status: "failed", messageId, errorCode: "config", errorMessage };
    }

    let res: Response;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 20_000);
      res = await fetch(`${GRAPH}/${phoneNumberId}/messages`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      clearTimeout(timer);
    } catch {
      // We cannot know whether Meta received it.
      const errorMessage = "انقطع الاتصال بواتساب؛ لا نعرف إن وصلت الرسالة";
      await ctx.runMutation(internal.whatsapp.send.record, { ...common, outcome: "uncertain", errorCode: "network", errorMessage });
      console.warn(`send: network error to ${maskPhone(to)}`);
      return { status: "uncertain", messageId, errorCode: "network", errorMessage };
    }

    let json: any = null; // eslint-disable-line @typescript-eslint/no-explicit-any
    try {
      json = await res.json();
    } catch {
      json = null;
    }
    const waMessageId: string | undefined = json?.messages?.[0]?.id;
    if (res.ok && waMessageId) {
      const sendState: string | undefined = json?.messages?.[0]?.message_status;
      await ctx.runMutation(internal.whatsapp.send.record, { ...common, outcome: "accepted", waMessageId, sendState });
      return { status: "sent", messageId, waMessageId };
    }
    const err = json?.error ?? {};
    const errorCode = err.code !== undefined ? String(err.code) : `http_${res.status}`;
    const errorMessage = String(err.error_user_msg ?? err.error_data?.details ?? err.message ?? `HTTP ${res.status}`).slice(0, 500);
    await ctx.runMutation(internal.whatsapp.send.record, { ...common, outcome: "error", errorCode, errorMessage });
    console.warn(`send: Meta error ${errorCode} to ${maskPhone(to)}`);
    return { status: "failed", messageId, errorCode, errorMessage, rateLimited: RATE_LIMIT_CODES.has(errorCode) };
  },
});
