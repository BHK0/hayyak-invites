// THE SEND LOCK. This file holds the only code in convex/ that POSTs to
// /{phone-number-id}/messages. Everything that sends (campaign worker, manual
// reply, template to one conversation, test send, auto-reply) calls
// internal.whatsapp.send.send. A vitest test fails if any other file contains
// a fetch to a /messages endpoint.
//
// Every call goes through three database steps:
//   prepare        reads test mode, runs the guard, writes the message row (queued, or blocked/failed
//                  with the reason). The duplicate rule runs once, at the gate below (the only place
//                  it decides anything: it must hold at the moment of the fetch).
//   beginDispatch  ONE atomic mutation immediately before fetch: re-reads test mode, re-runs the
//                  guard on the payload's recipient, checks the message is still queued, the campaign
//                  is running and (campaign sends) the recipient row is still this attempt's claim,
//                  re-runs the duplicate rule, then marks the message `dispatching`. Anything else:
//                  no fetch.
//   record         stores Meta's answer: accepted -> sent; definite 4xx rejection -> failed;
//                  anything unclear (network, timeout, 5xx, 2xx without id) -> uncertain.
import { isInvitationMessage, syncPhoneTicks } from "../lib/ticks";
import { v } from "convex/values";
import { internalAction } from "../_generated/server";
import { internalMutation } from "../functions";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { checkRecipient, GUARD_REASONS, normalizeTestRecipient, testRecipientSet } from "../lib/sendGuard";
import { digitsOnly, maskPhone } from "../lib/phone";
import {
  buildReactionSendPayload,
  buildTemplateSendPayload,
  buildTextSendPayload,
  buttonType,
  isMediaHeader,
  RATE_LIMIT_CODES,
  renderBody,
} from "../lib/templates";
import { adjustCampaignCounts, ensureConversation, markMirrorDirty, preview, reactionPreview, recountCampaign, restorePreview, windowOpen } from "../lib/store";
import { nextStatus, normalizeWebhookStatus } from "../lib/status";
import { sendEligibility, waiverFor } from "../lib/eligibility";
import { isSentPurpose, markAccepted } from "../lib/sentMarks";
import { conversationInScope, grantForEmail } from "../lib/access";
import { assigneeForEmail } from "../lib/assignees";
import { errorArabic } from "../lib/metaErrors";
import { classifySendResponse } from "../lib/sendOutcome";
import {
  contentHash,
  needsAcceptance,
  sendBlockedReason,
  TEMPLATE_CHANGED_REASON,
  TEMPLATE_UNCONFIRMED,
  TEMPLATE_VERIFYING_REASON,
  templateSendable,
  templateStillReviewed,
} from "../lib/templateContent";
import { vRsvp } from "../schema";
import { buildMediaSendPayload, MEDIA_TYPE_LABEL, type OutMediaType } from "../lib/media";

const GRAPH = "https://graph.facebook.com/v25.0";
const MEDIA_MISSING = "الملف المرفق لم يعد موجوداً؛ أرفقه وأرسله من جديد";

const vContent = v.union(
  // `replyTo`: the earlier message of this conversation the text (or file) answers; WhatsApp quotes it.
  v.object({ type: v.literal("text"), text: v.string(), replyTo: v.optional(v.id("messages")) }),
  v.object({ type: v.literal("template"), templateId: v.id("templates"), greetingName: v.string() }),
  // A stored file (chat replies only). Like free text, it needs an open 24-hour window.
  v.object({
    type: v.literal("media"),
    storageId: v.id("_storage"),
    mediaType: v.union(v.literal("image"), v.literal("video"), v.literal("audio"), v.literal("document")),
    mime: v.optional(v.string()),
    size: v.optional(v.number()),
    caption: v.optional(v.string()),
    filename: v.optional(v.string()),
    replyTo: v.optional(v.id("messages")),
  }),
  // An emoji on a message the guest sent (WhatsApp lets a business react only to those); "" takes it off.
  // Like free text, it needs an open 24-hour window.
  v.object({ type: v.literal("reaction"), messageId: v.id("messages"), emoji: v.string() }),
);

const vSendArgs = {
  to: v.string(),
  content: vContent,
  sentByEmail: v.string(), // the user's email, or "auto-reply"
  campaignId: v.optional(v.id("campaigns")),
  recipientId: v.optional(v.id("campaignRecipients")),
  /** The worker's claim on the recipient row (campaign sends). */
  attemptId: v.optional(v.string()),
  /** A single test send (campaigns.testSend). Campaign sends take this from the campaign row. */
  isTestSend: v.optional(v.boolean()),
  /** A manual template send the user confirmed despite a possible duplicate. */
  duplicateConfirmed: v.optional(v.boolean()),
  /** Manual sends: who asked for it and from which conversation (re-authorised at dispatch). */
  actorUserId: v.optional(v.id("users")),
  conversationId: v.optional(v.id("conversations")),
  /** Auto-replies: the answer that triggered it (re-checked before writing and at dispatch). */
  autoReplyFor: v.optional(v.object({ guestId: v.id("guests"), rsvp: vRsvp, rsvpAt: v.optional(v.number()), test: v.optional(v.boolean()) })),
};


/** What a template message shows besides its body: header (text, file or place), footer and button kinds. */
function templateShown(t: Doc<"templates">, greetingName: string, body: string) {
  const out: Pick<Doc<"messages">, "buttonTypes" | "headerText" | "footer" | "media" | "location"> = {};
  if (t.buttons.some((b) => buttonType(b) !== "QUICK_REPLY")) out.buttonTypes = t.buttons.map(buttonType);
  if (t.footer) out.footer = t.footer;
  const h = t.header;
  if (h?.format === "TEXT" && h.text) out.headerText = renderBody(h.text, greetingName);
  if (isMediaHeader(h) && h.storageId) {
    // the body rides as the file's caption, as WhatsApp shows a template with a picture on top
    out.media = { type: h.format === "IMAGE" ? "image" : h.format === "VIDEO" ? "video" : "document", mime: h.mime, size: h.size, filename: h.filename, storageId: h.storageId, caption: body, state: "done" };
  }
  if (h?.format === "LOCATION" && h.location) out.location = h.location;
  return out;
}

export const AUTO_REPLY_OUTDATED = "تغيّر رد الضيف أو رقمه أو أُوقف الرد التلقائي قبل الإرسال؛ لم تُرسل رسالة الشكر";

export const NOT_ALLOWED_NOW = "لم يعد للمرسل صلاحية هذا الإرسال؛ لم تُرسل الرسالة";
export const OUT_OF_SCOPE = "لم يعد هذا الضيف من ضيوفك؛ لم تُرسل الرسالة";
export const PHONE_CHANGED = "تغيّر رقم هذه المحادثة؛ لم تُرسل الرسالة";
export const WINDOW_CLOSED_NOW = "أُغلقت نافذة الـ24 ساعة قبل الإرسال؛ أرسل قالباً معتمداً";

export const GUEST_CHANGED = "تغيّر رقم الضيف أو حُذف بعد المعاينة";
export const REACTION_TARGET = "لا يمكن التفاعل مع هذه الرسالة";

/** The recipient row must still describe the guest: the guest exists and its phone is unchanged. */
async function guestStillMatches(ctx: MutationCtx, r: Doc<"campaignRecipients">) {
  const g = await ctx.db.get(r.guestId);
  return g && g.phone === r.phone ? g : null;
}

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

/** Read test mode from the database. Any error => treated as ON (the guard refuses). */
async function readTestMode(ctx: MutationCtx): Promise<{ raw: unknown; error: boolean; extras: unknown }> {
  try {
    const s = await ctx.db.query("settings").first();
    return { raw: s ? s.testMode : undefined, error: false, extras: s?.extraTestRecipients }; // missing row => ON
  } catch {
    return { raw: true, error: true, extras: undefined };
  }
}

function guardFor(testMode: { raw: unknown; error: boolean; extras: unknown }, recipient: string) {
  if (testMode.error) return { allowed: false as const, reason: GUARD_REASONS.settingsError };
  if (recipient.startsWith("bsuid:")) return { allowed: false as const, reason: GUARD_REASONS.badRecipient };
  return checkRecipient({ testMode: testMode.raw, recipient, testRecipient: process.env.WHATSAPP_TEST_RECIPIENT, extraTestRecipients: testMode.extras });
}

/** Is this recipient row still exactly this attempt's claim? */
function claimHolds(r: Doc<"campaignRecipients"> | null, attemptId: string | undefined, messageId?: Id<"messages">) {
  if (!r || !attemptId) return false;
  if (r.status !== "sending" || r.attemptId !== attemptId) return false;
  return messageId === undefined ? r.messageId === undefined : r.messageId === messageId;
}

type Refusal = { code: string; message: string };

/** Manual sends: the sender's CURRENT access, role and scope for this conversation. */
async function authoriseManual(
  ctx: MutationCtx,
  a: { actorUserId: Id<"users">; kind: "text" | "template"; duplicateConfirmed?: boolean; templatePurpose?: string; conv: Doc<"conversations"> },
): Promise<Refusal | null> {
  const user = await ctx.db.get(a.actorUserId);
  const grant = user ? await grantForEmail(ctx.db, user.email) : null;
  if (!user || !grant) return { code: "sender_not_allowed", message: NOT_ALLOWED_NOW };
  if (a.kind === "template" && grant.role === "inbox") return { code: "sender_not_allowed", message: NOT_ALLOWED_NOW };
  if (a.duplicateConfirmed && a.templatePurpose === "invitation" && grant.role !== "admin") {
    return { code: "sender_not_allowed", message: NOT_ALLOWED_NOW };
  }
  if (grant.role === "inbox") {
    const owner = await assigneeForEmail(ctx, user.email);
    const inScope = owner ? await conversationInScope(ctx, a.conv, { assigneeId: owner._id }) : null;
    if (!inScope) return { code: "out_of_scope", message: OUT_OF_SCOPE };
  }
  return null;
}

/** Auto-replies: the guest, its number and its answer are unchanged, and auto-reply is still on. */
async function autoReplyStillValid(
  ctx: MutationCtx,
  f: { guestId: Id<"guests">; rsvp: Doc<"guests">["rsvp"]; rsvpAt?: number; test?: boolean },
  phone: string,
): Promise<boolean> {
  const g = await ctx.db.get(f.guestId);
  if (!g || g.phone !== phone) return false;
  // A test answer of a real guest lives in testRsvp (it never touches the real answer).
  const [rsvp, rsvpAt] = f.test ? [g.testRsvp, g.testRsvpAt] : [g.rsvp, g.rsvpAt];
  if (rsvp !== f.rsvp || rsvpAt !== f.rsvpAt) return false;
  const s = await ctx.db.query("settings").first();
  return !!s?.autoReplyEnabled;
}

/** Put a claimed row back in the queue, untouched (no attempt, no message). */
async function requeueClaim(ctx: MutationCtx, r: Doc<"campaignRecipients">) {
  await ctx.db.patch(r._id, { status: "queued", attemptId: undefined, attemptAt: undefined, messageId: undefined, updatedAt: Date.now() });
  await recountCampaign(ctx, r.campaignId);
}

/** The template changed (text revision or approval) after review: stop the campaign until an admin accepts it. */
async function pauseForTemplateChange(ctx: MutationCtx, c: Doc<"campaigns">, t: Doc<"templates"> | null) {
  // Acceptance is computed (needsAcceptance); a template that is only being verified needs none.
  const reason = needsAcceptance(c, t) ? TEMPLATE_CHANGED_REASON : TEMPLATE_VERIFYING_REASON;
  if (c.status === "running" || c.status === "queued") await ctx.db.patch(c._id, { status: "paused", pausedReason: reason });
}

export const TEST_SEND_OUTSIDE_TEST_MODE = "رسالة تجربة بعد إيقاف وضع التجربة أو تغيّر رقم التجربة؛ لم تُرسل";
export const TEMPLATE_CHANGED_SINCE_PREPARE = "تغيّر القالب بين التحضير والإرسال؛ لم تُرسل الرسالة";

/** Step 1: authorise, guard, duplicate rule, message row. Nothing is written for a refused caller. */
export const prepare = internalMutation({
  args: vSendArgs,
  handler: async (ctx, args) => {
    const now = Date.now();
    const to = digitsOnly(args.to);
    const convPhone = args.to.startsWith("bsuid:") || !to ? args.to : to;
    const refusedEarly = (code: string, message: string) => ({ ok: false as const, result: { status: "blocked" as const, errorCode: code, errorMessage: message } });

    // Campaign sends: the claim must hold, the campaign must still be running, and the template must
    // still be what the campaign reviewed. Otherwise the row goes back to the queue untouched.
    let recipient: Doc<"campaignRecipients"> | null = null;
    let campaign: Doc<"campaigns"> | null = null;
    let campaignTemplate: Doc<"templates"> | null = null;
    if (args.recipientId) {
      recipient = await ctx.db.get(args.recipientId);
      campaign = args.campaignId ? await ctx.db.get(args.campaignId) : null;
      if (!claimHolds(recipient, args.attemptId) || !campaign || recipient!.campaignId !== campaign._id) {
        return refusedEarly("attempt_mismatch", errorArabic("attempt_mismatch")!);
      }
      if (campaign.status !== "running") {
        await requeueClaim(ctx, recipient!);
        return refusedEarly("campaign_paused", errorArabic("campaign_paused")!);
      }
      const tNow = await ctx.db.get(campaign.templateId);
      campaignTemplate = tNow;
      if (!templateStillReviewed(campaign, tNow)) {
        await pauseForTemplateChange(ctx, campaign, tNow);
        await requeueClaim(ctx, recipient!);
        return refusedEarly("template_changed", needsAcceptance(campaign, tNow) ? TEMPLATE_CHANGED_REASON : TEMPLATE_VERIFYING_REASON);
      }
    }

    // Manual sends: authorise BEFORE writing anything (no message row, no conversation change).
    let conversation = args.conversationId ? await ctx.db.get(args.conversationId) : null;
    if (args.conversationId && (!conversation || conversation.phone !== convPhone)) return refusedEarly("phone_changed", PHONE_CHANGED);
    if (args.actorUserId && conversation) {
      const tplForAuth = args.content.type === "template" ? await ctx.db.get(args.content.templateId) : null;
      const no = await authoriseManual(ctx, {
        actorUserId: args.actorUserId,
        kind: args.content.type === "template" ? "template" : "text",
        duplicateConfirmed: args.duplicateConfirmed,
        templatePurpose: tplForAuth?.purpose,
        conv: conversation,
      });
      if (no) return refusedEarly(no.code, no.message);
    } else if (args.actorUserId) {
      return refusedEarly("sender_not_allowed", NOT_ALLOWED_NOW);
    }
    // Auto-replies: still the same answer, number and setting?
    if (args.autoReplyFor && !(await autoReplyStillValid(ctx, args.autoReplyFor, convPhone))) {
      return refusedEarly("auto_reply_outdated", AUTO_REPLY_OUTDATED);
    }

    const testMode = await readTestMode(ctx);
    const guard = guardFor(testMode, convPhone);
    // Test bookkeeping comes from stored state, never from the caller: the campaign row's testMode,
    // a single test send, or test mode being on right now (then only the test number is reachable).
    const isTest = campaign ? campaign.testMode : !!args.isTestSend || testMode.raw !== false;
    const guestNow = recipient ? await guestStillMatches(ctx, recipient) : null;

    let body = "";
    let buttons: string[] | undefined;
    // a template's header and footer, kept on the message so the chat shows what the guest saw
    let shown: Pick<Doc<"messages">, "buttonTypes" | "headerText" | "footer" | "media" | "location"> = {};
    let templateDoc: Doc<"templates"> | null = null;
    let problem: { code: string; message: string; status: "failed" | "blocked" } | null = null;
    if (args.content.type === "text") {
      body = args.content.text;
      if (!body.trim()) problem = { code: "empty", message: "الرسالة فارغة", status: "failed" };
    } else if (args.content.type === "media") {
      const caption = args.content.mediaType === "audio" ? "" : (args.content.caption?.trim() ?? "");
      const label = MEDIA_TYPE_LABEL[args.content.mediaType];
      body = caption ? `${label} ${caption}` : label;
    } else if (args.content.type === "reaction") {
      body = args.content.emoji;
    } else {
      templateDoc = campaignTemplate?._id === args.content.templateId ? campaignTemplate : await ctx.db.get(args.content.templateId);
      if (!templateDoc) {
        problem = { code: "no_template", message: "القالب غير موجود", status: "failed" };
      } else {
        body = renderBody(templateDoc.bodyText, args.content.greetingName);
        buttons = templateDoc.buttons.length ? templateDoc.buttons.map((b) => b.text) : undefined;
        shown = templateShown(templateDoc, args.content.greetingName, body);
        if (templateDoc.status !== "APPROVED") {
          problem = { code: "template_not_approved", message: "القالب غير معتمد من واتساب بعد", status: "failed" };
        } else if (sendBlockedReason(templateDoc) !== null) {
          problem = { code: "template_unconfirmed", message: TEMPLATE_UNCONFIRMED, status: "blocked" };
        }
      }
    }

    conversation ??= await ensureConversation(ctx, convPhone, { at: now, preview: preview(body) });
    // A reply quotes, and a reaction marks, one earlier message of this same conversation that WhatsApp knows.
    const targetId = args.content.type === "reaction" ? args.content.messageId : args.content.type === "template" ? undefined : args.content.replyTo;
    const targetDoc = targetId ? await ctx.db.get(targetId) : null;
    const target = targetDoc && targetDoc.conversationId === conversation._id && targetDoc.waMessageId && targetDoc.kind !== "reaction" ? targetDoc : null;
    if (args.content.type === "reaction" && (!target || target.direction !== "in")) {
      problem = { code: "reaction_target", message: REACTION_TARGET, status: "failed" };
    }
    if (!problem && args.content.type !== "template" && !windowOpen(conversation.lastInboundAt, now)) {
      problem = { code: "window_closed", message: "نافذة الـ24 ساعة مغلقة؛ أرسل قالباً معتمداً بدلاً من النص", status: "failed" };
    }
    if (!problem && recipient && !guestNow) {
      problem = { code: "guest_changed", message: GUEST_CHANGED, status: "blocked" };
    }
    // The duplicate rule for live sends runs at the gate (beginDispatch), right before the fetch.

    const status = !guard.allowed ? "blocked" : problem ? problem.status : "queued";
    const errorCode = !guard.allowed ? "blocked" : problem?.code;
    const errorMessage = !guard.allowed ? guard.reason : problem?.message;
    const messageId = await ctx.db.insert("messages", {
      conversationId: conversation._id,
      phone: convPhone,
      direction: "out",
      kind: args.content.type,
      body,
      buttons,
      // a reply to a message WhatsApp no longer knows simply goes out without the quote
      contextWaMessageId: target?.waMessageId,
      media:
        args.content.type === "media"
          ? {
              type: args.content.mediaType,
              mime: args.content.mime,
              size: args.content.size,
              filename: args.content.filename,
              caption: args.content.mediaType === "audio" ? undefined : args.content.caption?.trim() || undefined,
              storageId: args.content.storageId,
              state: "done" as const,
            }
          : undefined,
      ...shown,
      status,
      errorCode,
      errorMessage,
      campaignId: args.campaignId,
      recipientId: args.recipientId,
      attemptId: args.attemptId,
      isTest,
      duplicateConfirmed: args.duplicateConfirmed || undefined,
      templatePurpose: templateDoc?.purpose,
      guestId: recipient ? recipient.guestId : ((await ctx.db.query("guests").withIndex("by_phone", (q) => q.eq("phone", convPhone)).unique())?._id ?? undefined),
      actorUserId: args.actorUserId,
      autoReplyFor: args.autoReplyFor,
      templateId: templateDoc?._id,
      preparedContentHash: templateDoc ? contentHash(templateDoc) : undefined,
      greetingName: args.content.type === "template" ? args.content.greetingName : undefined,
      sentByEmail: args.sentByEmail,
      createdAt: now,
      statusAt: now,
    });
    if (args.content.type !== "reaction") {
      await ctx.db.patch(conversation._id, { lastMessageAt: now, lastPreview: preview(body) });
    } else if (status === "queued") {
      // the chat list says "you reacted" as WhatsApp does; taking a reaction off shows the latest message again
      if (body) await ctx.db.patch(conversation._id, { lastMessageAt: now, lastPreview: reactionPreview("out", body, target?.body) });
      else await restorePreview(ctx, conversation._id);
    }
    await addEvent(ctx, messageId, status, "local", { errorCode, errorMessage });
    // A queued message moves the ticks when it is recorded (record syncs); one refused here does now.
    if (status !== "queued") await syncPhoneTicks(ctx, convPhone, { guests: templateDoc?.purpose === "invitation" });

    if (recipient) {
      if (status === "queued") {
        // The resend approval (if any) is NOT claimed here: only an attempt that reaches `dispatching` uses it.
        await ctx.db.patch(recipient._id, { messageId, updatedAt: now });
      } else {
        await ctx.db.patch(recipient._id, {
          status: status === "blocked" ? "blocked" : "failed",
          messageId,
          errorCode,
          errorMessage,
          failedAt: now,
          updatedAt: now,
        });
        await recountCampaign(ctx, recipient.campaignId);
      }
    }
    if (status !== "queued") {
      return { ok: false as const, result: { status: status as "blocked" | "failed", messageId, errorCode, errorMessage } };
    }
    // No payload here: it is built at dispatch from the template as it is then.
    return { ok: true as const, messageId, to };
  },
});

/** Step 2: the atomic gate immediately before fetch. */
export const beginDispatch = internalMutation({
  args: { messageId: v.id("messages"), to: v.string() },
  handler: async (
    ctx,
    { messageId, to },
  ): Promise<{ ok: true; payload: Record<string, unknown> } | { ok: false; code: string; message: string }> => {
    const now = Date.now();
    const msg = await ctx.db.get(messageId);
    if (!msg || msg.direction !== "out") return { ok: false, code: "attempt_mismatch", message: "message not found" };
    if (msg.status !== "queued") return { ok: false, code: "attempt_mismatch", message: `message is ${msg.status}` };

    const recipient = msg.recipientId ? await ctx.db.get(msg.recipientId) : null;
    const campaign = msg.campaignId ? await ctx.db.get(msg.campaignId) : null;

    const refuse = async (
      code: string,
      reason: string,
      recipientTo: "blocked" | "queued" | "untouched",
    ): Promise<{ ok: false; code: string; message: string }> => {
      await ctx.db.patch(messageId, { status: "blocked", errorCode: code, errorMessage: reason, statusAt: now });
      await addEvent(ctx, messageId, "blocked", "local", { errorCode: code, errorMessage: reason });
      await syncPhoneTicks(ctx, msg.phone, { guests: isInvitationMessage(msg) });
      if (recipient && recipientTo !== "untouched" && claimHolds(recipient, msg.attemptId, messageId)) {
        if (recipientTo === "queued") {
          await requeueClaim(ctx, recipient);
        } else {
          await ctx.db.patch(recipient._id, { status: "blocked", errorCode: code, errorMessage: reason, failedAt: now, updatedAt: now });
          await recountCampaign(ctx, recipient.campaignId);
        }
      }
      return { ok: false, code, message: reason };
    };

    // The payload's recipient must be the message's recipient.
    if (digitsOnly(to) !== msg.phone) return await refuse("blocked", GUARD_REASONS.badRecipient, "blocked");
    // Fresh test mode + guard.
    const guard = guardFor(await readTestMode(ctx), msg.phone);
    if (!guard.allowed) return await refuse("blocked", guard.reason, "blocked");

    // Manual sends: re-authorise the sender and the conversation from the database, now.
    const conv = await ctx.db.get(msg.conversationId);
    if (!conv || conv.phone !== msg.phone) return await refuse("phone_changed", PHONE_CHANGED, "blocked");
    if (msg.actorUserId) {
      const no = await authoriseManual(ctx, {
        actorUserId: msg.actorUserId,
        kind: msg.kind === "template" ? "template" : "text",
        duplicateConfirmed: msg.duplicateConfirmed,
        templatePurpose: msg.templatePurpose,
        conv,
      });
      if (no) return await refuse(no.code, no.message, "blocked");
    }
    // Auto-replies: still the same answer, number and setting.
    if (msg.autoReplyFor && !(await autoReplyStillValid(ctx, msg.autoReplyFor, msg.phone))) {
      return await refuse("auto_reply_outdated", AUTO_REPLY_OUTDATED, "blocked");
    }
    // Free text only inside the 24-hour window, at this moment (manual replies and auto-replies).
    if (msg.kind !== "template" && !windowOpen(conv.lastInboundAt, now)) return await refuse("window_closed", WINDOW_CLOSED_NOW, "blocked");
    // A file is sent by a link to our stored copy: it must still be there.
    let mediaLink: string | null = null;
    if (msg.kind === "media") {
      const type = msg.media?.type;
      if (!msg.media?.storageId || (type !== "image" && type !== "video" && type !== "audio" && type !== "document")) {
        return await refuse("media_missing", MEDIA_MISSING, "blocked");
      }
      mediaLink = await ctx.storage.getUrl(msg.media.storageId);
      if (!mediaLink) return await refuse("media_missing", MEDIA_MISSING, "blocked");
    }
    if (msg.kind === "reaction" && !msg.contextWaMessageId) return await refuse("reaction_target", REACTION_TARGET, "blocked");

    const tpl = msg.templateId ? await ctx.db.get(msg.templateId) : null;
    let guest: Doc<"guests"> | null = null;
    if (msg.recipientId) {
      if (!claimHolds(recipient, msg.attemptId, messageId)) return await refuse("attempt_mismatch", errorArabic("attempt_mismatch")!, "untouched");
      if (!campaign || campaign.status !== "running") return await refuse("campaign_paused", errorArabic("campaign_paused")!, "queued");
      if (!templateStillReviewed(campaign, tpl)) {
        await pauseForTemplateChange(ctx, campaign, tpl);
        return await refuse("template_changed", needsAcceptance(campaign, tpl) ? TEMPLATE_CHANGED_REASON : TEMPLATE_VERIFYING_REASON, "queued");
      }
      guest = await guestStillMatches(ctx, recipient!);
      if (!guest) return await refuse("guest_changed", GUEST_CHANGED, "blocked");
    } else {
      guest = await ctx.db
        .query("guests")
        .withIndex("by_phone", (q) => q.eq("phone", msg.phone))
        .unique();
    }
    // Every template send (manual, test, campaign) needs an APPROVED template at this moment.
    if (msg.kind === "template" && (!tpl || tpl.status !== "APPROVED")) {
      return await refuse("template_not_approved", "القالب غير معتمد من واتساب الآن", "blocked");
    }
    if (msg.kind === "template" && !templateSendable(tpl)) return await refuse("template_unconfirmed", TEMPLATE_UNCONFIRMED, "blocked");
    // The template must be exactly what was prepared; the payload is rebuilt from it below.
    if (msg.kind === "template" && (!msg.preparedContentHash || contentHash(tpl!) !== msg.preparedContentHash)) {
      if (msg.recipientId) {
        if (!templateStillReviewed(campaign!, tpl)) await pauseForTemplateChange(ctx, campaign!, tpl);
        return await refuse("template_changed", TEMPLATE_CHANGED_SINCE_PREPARE, "queued");
      }
      return await refuse("template_changed", TEMPLATE_CHANGED_SINCE_PREPARE, "blocked");
    }
    // Test messages (test-mode campaign, single test send, or a send made under test mode) need test mode ON
    // now and a CURRENT test number.
    if (msg.isTest) {
      const tm = await readTestMode(ctx);
      if (tm.error || tm.raw === false || !testRecipientSet(process.env.WHATSAPP_TEST_RECIPIENT, tm.extras).includes(msg.phone)) {
        return await refuse("test_send_outside_test_mode", TEST_SEND_OUTSIDE_TEST_MODE, "blocked");
      }
    }
    if (msg.templateId && tpl && !msg.isTest && !(campaign?.testMode ?? false) && !msg.duplicateConfirmed) {
      const el = await sendEligibility(ctx, {
        phone: msg.phone,
        template: tpl,
        guest,
        stage: "dispatch",
        excludeRecipientId: recipient?._id,
        excludeMessageId: messageId,
        waiveMessageIds: waiverFor(recipient, msg.attemptId),
      });
      if (!el.ok) return await refuse(el.code, errorArabic(el.code)!, "blocked");
    }

    // A template's header file goes by a link to our stored copy too.
    let headerLink: string | undefined;
    if (msg.kind === "template" && isMediaHeader(tpl?.header)) {
      headerLink = tpl.header.storageId ? ((await ctx.storage.getUrl(tpl.header.storageId)) ?? undefined) : undefined;
      if (!headerLink) return await refuse("media_missing", MEDIA_MISSING, "blocked");
    }
    // Stamp the attempt record at dispatch (kept even if the template is deleted later).
    await ctx.db.patch(messageId, {
      status: "dispatching",
      dispatchAt: now,
      statusAt: now,
      templatePurpose: tpl?.purpose ?? msg.templatePurpose,
      guestId: guest?._id ?? msg.guestId,
    });
    // A resend approval is used by the first attempt that actually reaches Meta.
    if (recipient?.resendWaiver?.length && !recipient.resendWaiverAttempt) {
      await ctx.db.patch(recipient._id, { resendWaiverAttempt: msg.attemptId });
    }
    await addEvent(ctx, messageId, "dispatching", "local");
    // No tick sync here: record (or, if the worker dies, the stale-claim sweep) settles this message and syncs.
    // Build the payload NOW, from the template as it is in this transaction (body parameter, ordered buttons
    // and their confirmed actions). Nothing prepared earlier is trusted for it.
    const payload =
      msg.kind === "template"
        ? buildTemplateSendPayload(tpl!, msg.phone, msg.greetingName ?? "", headerLink)
        : msg.kind === "media"
          ? buildMediaSendPayload(
              msg.phone,
              { type: msg.media!.type as OutMediaType, link: mediaLink!, caption: msg.media!.caption, filename: msg.media!.filename },
              msg.contextWaMessageId,
            )
          : msg.kind === "reaction"
            ? buildReactionSendPayload(msg.phone, msg.contextWaMessageId!, msg.body)
            : buildTextSendPayload(msg.phone, msg.body, msg.contextWaMessageId);
    return { ok: true, payload };
  },
});

/** Step 3: store Meta's answer. */
export const record = internalMutation({
  args: {
    messageId: v.id("messages"),
    isTestSend: v.optional(v.boolean()),
    outcome: v.union(v.literal("accepted"), v.literal("rejected"), v.literal("uncertain")),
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
      const status = a.outcome === "rejected" ? "failed" : "uncertain";
      await ctx.db.patch(a.messageId, { status, errorCode: a.errorCode, errorMessage: a.errorMessage, statusAt: now });
      await addEvent(ctx, a.messageId, a.outcome === "rejected" ? "api_error" : "api_uncertain", "api", {
        errorCode: a.errorCode,
        errorMessage: a.errorMessage,
      });
    }

    // The recipient row follows only if it is still this attempt's claim.
    const r = msg.recipientId ? await ctx.db.get(msg.recipientId) : null;
    const recipientStatusBefore = r?.status;
    // The row as this mutation leaves it (followed here, not read again).
    let row = r;
    // A resend approval covered exactly this attempt: it is used up now, whatever the outcome.
    if (r && r.resendWaiverAttempt && r.resendWaiverAttempt === msg.attemptId) {
      await ctx.db.patch(r._id, { resendWaiver: undefined, resendWaiverAttempt: undefined });
    }
    if (r && claimHolds(r, msg.attemptId, msg._id)) {
      const patch: Partial<Doc<"campaignRecipients">> =
        a.outcome === "accepted"
          ? { status: "sent", waMessageId: a.waMessageId, sentAt: now, errorCode: undefined, errorMessage: undefined, updatedAt: now }
          : a.outcome === "rejected"
            ? { status: "failed", errorCode: a.errorCode, errorMessage: a.errorMessage, failedAt: now, updatedAt: now }
            : { status: "uncertain", errorCode: a.errorCode, errorMessage: a.errorMessage, updatedAt: now };
      await ctx.db.patch(r._id, patch);
      row = { ...r, ...patch };
    }

    // Invitation accepted => mark the guest. Never for test sends (stored on the message from the
    // campaign row / test send / test mode at prepare time). Campaign sends use the row's guestId.
    if (a.outcome === "accepted" && !msg.isTest && !a.isTestSend && msg.templateId) {
      // The purpose as stamped at dispatch (the template itself is not read again).
      const purpose = msg.templatePurpose ?? (await ctx.db.get(msg.templateId))?.purpose;
      if (purpose === "invitation" || isSentPurpose(purpose)) {
        const guest = r
          ? await ctx.db.get(r.guestId)
          : await ctx.db
              .query("guests")
              .withIndex("by_phone", (q) => q.eq("phone", msg.phone))
              .unique();
        if (isSentPurpose(purpose)) {
          // The two later message types have their own marks (sheet columns of their own).
          if (guest && (await markAccepted(ctx, guest, purpose, now)) && !guest.isTest) await markMirrorDirty(ctx);
        } else if (guest && guest.invitationSentAt === undefined) {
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
        if (row) {
          const rr = row;
          const rs = nextStatus(rr.status, incoming);
          if (rs) {
            const patch = { status: rs, updatedAt: now, errorCode: e.errorCode ?? rr.errorCode, errorMessage: e.errorMessage ?? rr.errorMessage };
            await ctx.db.patch(rr._id, patch);
            row = { ...rr, ...patch };
          }
        }
      }
    }

    await syncPhoneTicks(ctx, msg.phone, { guests: isInvitationMessage(msg) });
    // The campaign's counts move with this one row (re-reading every row per send was the cost).
    if (r && recipientStatusBefore && row) {
      await adjustCampaignCounts(ctx, r.campaignId, recipientStatusBefore, row.status);
    } else if (msg.campaignId) {
      await recountCampaign(ctx, msg.campaignId);
    }
  },
});

/** The single sender. */
export const send = internalAction({
  args: vSendArgs,
  returns: vSendResult,
  handler: async (ctx, args): Promise<SendResult> => {
    const prepared = await ctx.runMutation(internal.whatsapp.send.prepare, args);
    if (!prepared.ok) return prepared.result;
    const { messageId, to } = prepared;

    const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
    const token = process.env.WHATSAPP_ACCESS_TOKEN;
    // Cheap local re-check (the authoritative one is beginDispatch).
    if (!normalizeTestRecipient(process.env.WHATSAPP_TEST_RECIPIENT)) {
      const gate = await ctx.runMutation(internal.whatsapp.send.beginDispatch, { messageId, to: "" });
      return { status: "blocked", messageId, errorCode: gate.ok ? "blocked" : gate.code, errorMessage: GUARD_REASONS.noTestRecipient };
    }
    if (!phoneNumberId || !token) {
      await ctx.runMutation(internal.whatsapp.send.record, { messageId, isTestSend: args.isTestSend, outcome: "rejected", errorCode: "config", errorMessage: errorArabic("config") });
      return { status: "failed", messageId, errorCode: "config", errorMessage: errorArabic("config") };
    }

    // The atomic gate. No fetch unless it says yes.
    const gate = await ctx.runMutation(internal.whatsapp.send.beginDispatch, { messageId, to });
    if (!gate.ok) return { status: "blocked", messageId, errorCode: gate.code, errorMessage: gate.message };
    const payload = gate.payload;
    if ((payload as { to?: unknown }).to !== to) {
      // Cannot happen (the gate checked the number); fail closed without calling Meta.
      await ctx.runMutation(internal.whatsapp.send.record, { messageId, isTestSend: args.isTestSend, outcome: "rejected", errorCode: "blocked", errorMessage: GUARD_REASONS.badRecipient });
      return { status: "blocked", messageId, errorCode: "blocked", errorMessage: GUARD_REASONS.badRecipient };
    }

    let outcome;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 20_000);
      const res = await fetch(`${GRAPH}/${phoneNumberId}/messages`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      // The timeout also covers reading the body: a stalled body is "uncertain", never "failed".
      let json: unknown = null;
      let bodyRead = true;
      try {
        json = JSON.parse(await res.text());
      } catch {
        bodyRead = false;
      }
      clearTimeout(timer);
      outcome = classifySendResponse({ threw: false, httpStatus: res.status, json: bodyRead ? json : null });
    } catch {
      outcome = classifySendResponse({ threw: true });
    }

    if (outcome.outcome === "accepted") {
      await ctx.runMutation(internal.whatsapp.send.record, { messageId, isTestSend: args.isTestSend, outcome: "accepted", waMessageId: outcome.waMessageId, sendState: outcome.sendState });
      return { status: "sent", messageId, waMessageId: outcome.waMessageId };
    }
    await ctx.runMutation(internal.whatsapp.send.record, { messageId, isTestSend: args.isTestSend, outcome: outcome.outcome, errorCode: outcome.code, errorMessage: outcome.message });
    console.warn(`send: ${outcome.outcome} ${outcome.code} to ${maskPhone(to)}`);
    return {
      status: outcome.outcome === "rejected" ? "failed" : "uncertain",
      messageId,
      errorCode: outcome.code,
      errorMessage: outcome.message,
      rateLimited: outcome.outcome === "rejected" && RATE_LIMIT_CODES.has(outcome.code),
    };
  },
});
