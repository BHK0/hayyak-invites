import { v } from "convex/values";
import { action, internalAction, internalMutation, internalQuery, mutation, query } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { requireAdmin, requireUser } from "./lib/access";
import { matchesAudience } from "./lib/audience";
import { isCategory } from "./lib/categories";
import { userError } from "./lib/errors";
import { digitsOnly } from "./lib/phone";
import { isTestModeOn } from "./lib/sendGuard";
import { audit, recountCampaign } from "./lib/store";
import { renderBody } from "./lib/templates";
import { vAudience, vRecipientStatus } from "./schema";
import type { SendResult } from "./whatsapp/send";

const BATCH = 10;
const UNCERTAIN_AFTER_MS = 2 * 60 * 1000;
export const TEST_MODE_NOTE = "وضع التجربة: سيُرسل إلى رقم التجربة فقط";

function greeting(g: Doc<"guests">) {
  return g.greetingName?.trim() || g.name;
}

/** Statuses of an earlier recipient row that count as "already sent". */
function countsAsSent(r: Doc<"campaignRecipients">) {
  if (r.status === "blocked") return false;
  if (r.status === "failed" && !r.waMessageId) return false;
  return true;
}

async function selectRecipients(ctx: QueryCtx, template: Doc<"templates">, audience: Doc<"campaigns">["audience"]) {
  if (audience.kind === "category" && (!audience.category || !isCategory(audience.category))) {
    throw userError("اختر الفئة");
  }
  const settings = await ctx.db.query("settings").first();
  const testMode = isTestModeOn(settings?.testMode);
  const all = await ctx.db.query("guests").collect();
  const audienceGuests = all.filter((g) => !g.isTest && matchesAudience(g, audience));
  let candidates: Doc<"guests">[];
  if (testMode) {
    const test = digitsOnly(process.env.WHATSAPP_TEST_RECIPIENT);
    candidates = test ? all.filter((g) => g.phone === test) : [];
  } else {
    candidates = audienceGuests;
  }
  const eligible: Doc<"guests">[] = [];
  const alreadySent: Doc<"guests">[] = [];
  const campaignCache = new Map<Id<"campaigns">, Doc<"campaigns"> | null>();
  for (const g of candidates) {
    // By phone, not guest id: a guest re-created by a sheet import keeps its history.
    const rows = await ctx.db
      .query("campaignRecipients")
      .withIndex("by_phone", (q) => q.eq("phone", g.phone))
      .collect();
    let sent = false;
    for (const r of rows) {
      if (!campaignCache.has(r.campaignId)) campaignCache.set(r.campaignId, await ctx.db.get(r.campaignId));
      const c = campaignCache.get(r.campaignId);
      if (c && c.templateId === template._id && !c.testMode && countsAsSent(r)) {
        sent = true;
        break;
      }
    }
    (sent ? alreadySent : eligible).push(g);
  }
  return { testMode, eligible, alreadySent, audienceCount: audienceGuests.length };
}

async function loadTemplate(ctx: QueryCtx, templateId: Id<"templates">) {
  const t = await ctx.db.get(templateId);
  if (!t) throw userError("القالب غير موجود");
  if (t.status !== "APPROVED") throw userError("لا يمكن الإرسال إلا بقالب معتمد من واتساب");
  return t;
}

export const list = query({
  args: {},
  handler: async (ctx) => {
    await requireUser(ctx);
    return await ctx.db.query("campaigns").withIndex("by_createdAt").order("desc").collect();
  },
});

export const get = query({
  args: { id: v.id("campaigns") },
  handler: async (ctx, { id }) => {
    await requireUser(ctx);
    const c = await ctx.db.get(id);
    if (!c) return null;
    const now = Date.now();
    const sending = await ctx.db
      .query("campaignRecipients")
      .withIndex("by_campaign_status", (q) => q.eq("campaignId", id).eq("status", "sending"))
      .collect();
    const uncertain = sending.filter((r) => now - (r.claimedAt ?? r.updatedAt) > UNCERTAIN_AFTER_MS).length;
    return { ...c, uncertain };
  },
});

export const recipients = query({
  args: { campaignId: v.id("campaigns"), status: v.optional(vRecipientStatus) },
  handler: async (ctx, { campaignId, status }) => {
    await requireUser(ctx);
    const rows = status
      ? await ctx.db
          .query("campaignRecipients")
          .withIndex("by_campaign_status", (q) => q.eq("campaignId", campaignId).eq("status", status))
          .collect()
      : await ctx.db
          .query("campaignRecipients")
          .withIndex("by_campaign_status", (q) => q.eq("campaignId", campaignId))
          .collect();
    const now = Date.now();
    return await Promise.all(
      rows.map(async (r) => {
        const g = await ctx.db.get(r.guestId);
        return {
          _id: r._id,
          guestId: r.guestId,
          name: g?.name ?? r.renderedName,
          renderedName: r.renderedName,
          phone: r.phone,
          status: r.status,
          uncertain: r.status === "sending" && now - (r.claimedAt ?? r.updatedAt) > UNCERTAIN_AFTER_MS,
          waMessageId: r.waMessageId,
          messageId: r.messageId,
          errorCode: r.errorCode,
          errorMessage: r.errorMessage,
          sentAt: r.sentAt,
          deliveredAt: r.deliveredAt,
          readAt: r.readAt,
          failedAt: r.failedAt,
          updatedAt: r.updatedAt,
        };
      }),
    );
  },
});

/** Step 1 of sending: what would happen. Read-only. */
export const preview = query({
  args: { templateId: v.id("templates"), audience: vAudience },
  handler: async (ctx, { templateId, audience }) => {
    await requireAdmin(ctx);
    const t = await loadTemplate(ctx, templateId);
    const sel = await selectRecipients(ctx, t, audience);
    return {
      count: sel.eligible.length,
      alreadySent: sel.alreadySent.length,
      audienceCount: sel.audienceCount,
      testModeLimited: sel.testMode,
      testModeNote: sel.testMode ? TEST_MODE_NOTE : undefined,
      samples: sel.eligible.slice(0, 3).map((g) => ({
        name: g.name,
        phone: g.phone,
        body: renderBody(t.bodyText, greeting(g)),
      })),
      buttons: t.buttons.map((b) => b.text),
    };
  },
});

/** Step 2 of sending: create the campaign and its recipients, start the worker. */
export const start = mutation({
  args: { templateId: v.id("templates"), audience: vAudience },
  handler: async (ctx, { templateId, audience }) => {
    const me = await requireAdmin(ctx);
    const t = await loadTemplate(ctx, templateId);
    const sel = await selectRecipients(ctx, t, audience);
    if (sel.eligible.length === 0) {
      throw userError(sel.testMode ? "لا يوجد ضيف برقم التجربة؛ أضف ضيف التجربة أولاً" : "لا يوجد مستلمون لهذا الاختيار");
    }
    const now = Date.now();
    const campaignId = await ctx.db.insert("campaigns", {
      templateId,
      templateName: t.name,
      purpose: t.purpose,
      audience,
      status: "running",
      counts: { total: 0, queued: 0, sending: 0, sent: 0, delivered: 0, read: 0, failed: 0, blocked: 0 },
      skippedAlreadySent: sel.alreadySent.length,
      createdBy: me.email,
      createdAt: now,
      startedAt: now,
      testMode: sel.testMode,
    });
    for (const g of sel.eligible) {
      // (campaign, guest) is unique: checked through the index before every insert.
      const dup = await ctx.db
        .query("campaignRecipients")
        .withIndex("by_campaign_guest", (q) => q.eq("campaignId", campaignId).eq("guestId", g._id))
        .first();
      if (dup) continue;
      await ctx.db.insert("campaignRecipients", {
        campaignId,
        guestId: g._id,
        phone: g.phone,
        renderedName: greeting(g),
        status: "queued",
        queuedAt: now,
        updatedAt: now,
      });
    }
    await recountCampaign(ctx, campaignId);
    await audit(
      ctx,
      me.email,
      "campaign.start",
      `${t.name}: ${sel.eligible.length} مستلم${sel.testMode ? " (وضع التجربة)" : ""}، تخطّي ${sel.alreadySent.length} أُرسل لهم سابقاً`,
    );
    await ctx.scheduler.runAfter(0, internal.campaigns.work, { campaignId });
    return campaignId;
  },
});

async function getCampaignOrThrow(ctx: QueryCtx, id: Id<"campaigns">) {
  const c = await ctx.db.get(id);
  if (!c) throw userError("الحملة غير موجودة");
  return c;
}

export const pause = mutation({
  args: { campaignId: v.id("campaigns") },
  handler: async (ctx, { campaignId }) => {
    const me = await requireAdmin(ctx);
    const c = await getCampaignOrThrow(ctx, campaignId);
    if (c.status !== "running" && c.status !== "queued") throw userError("الحملة ليست قيد الإرسال");
    await ctx.db.patch(campaignId, { status: "paused", pausedReason: "أوقفها المشرف" });
    await audit(ctx, me.email, "campaign.pause", c.templateName);
    return null;
  },
});

export const resume = mutation({
  args: { campaignId: v.id("campaigns") },
  handler: async (ctx, { campaignId }) => {
    const me = await requireAdmin(ctx);
    const c = await getCampaignOrThrow(ctx, campaignId);
    if (c.status !== "paused") throw userError("الحملة ليست متوقفة");
    await ctx.db.patch(campaignId, { status: "running", pausedReason: undefined });
    await audit(ctx, me.email, "campaign.resume", c.templateName);
    await ctx.scheduler.runAfter(0, internal.campaigns.work, { campaignId });
    return null;
  },
});

export const retryFailed = mutation({
  args: { campaignId: v.id("campaigns") },
  handler: async (ctx, { campaignId }) => {
    const me = await requireAdmin(ctx);
    const c = await getCampaignOrThrow(ctx, campaignId);
    const failed = await ctx.db
      .query("campaignRecipients")
      .withIndex("by_campaign_status", (q) => q.eq("campaignId", campaignId).eq("status", "failed"))
      .collect();
    const now = Date.now();
    let requeued = 0;
    for (const r of failed) {
      if (r.waMessageId) continue; // Meta accepted it once: never re-send.
      await ctx.db.patch(r._id, { status: "queued", errorCode: undefined, errorMessage: undefined, queuedAt: now, updatedAt: now });
      requeued++;
    }
    if (requeued > 0) {
      await ctx.db.patch(campaignId, { status: "running", pausedReason: undefined, finishedAt: undefined });
      await ctx.scheduler.runAfter(0, internal.campaigns.work, { campaignId });
    }
    await recountCampaign(ctx, campaignId);
    await audit(ctx, me.email, "campaign.retryFailed", `${c.templateName}: ${requeued}`);
    return { requeued };
  },
});

export const markUncertainFailed = mutation({
  args: { campaignId: v.id("campaigns") },
  handler: async (ctx, { campaignId }) => {
    const me = await requireAdmin(ctx);
    const c = await getCampaignOrThrow(ctx, campaignId);
    const now = Date.now();
    const sending = await ctx.db
      .query("campaignRecipients")
      .withIndex("by_campaign_status", (q) => q.eq("campaignId", campaignId).eq("status", "sending"))
      .collect();
    let marked = 0;
    for (const r of sending) {
      if (now - (r.claimedAt ?? r.updatedAt) <= UNCERTAIN_AFTER_MS) continue; // may still be in flight
      await ctx.db.patch(r._id, {
        status: "failed",
        errorCode: "uncertain",
        errorMessage: "غير مؤكد: علّمه المشرف فاشلاً",
        failedAt: now,
        updatedAt: now,
      });
      marked++;
    }
    await recountCampaign(ctx, campaignId);
    await maybeFinish(ctx, campaignId);
    await audit(ctx, me.email, "campaign.markUncertainFailed", `${c.templateName}: ${marked}`);
    return { marked };
  },
});

/** Admin: send a template to the test recipient only (never marks a guest). */
export const testSend = action({
  args: { templateId: v.id("templates"), sampleName: v.string() },
  handler: async (ctx, { templateId, sampleName }): Promise<SendResult> => {
    const me = await requireAdmin(ctx);
    const to = process.env.WHATSAPP_TEST_RECIPIENT;
    if (!to) throw userError("رقم التجربة غير مضبوط في الخادم");
    const name = sampleName.trim() || "ضيف تجربة";
    return await ctx.runAction(internal.whatsapp.send.send, {
      to,
      content: { type: "template", templateId, greetingName: name },
      sentByEmail: me.email,
      isTestSend: true,
    });
  },
});

// ---------------- worker ----------------

async function maybeFinish(ctx: Parameters<typeof recountCampaign>[0], campaignId: Id<"campaigns">) {
  const c = await ctx.db.get(campaignId);
  if (!c) return;
  const counts = await recountCampaign(ctx, campaignId);
  if (counts.queued === 0 && counts.sending === 0 && c.status !== "done" && c.status !== "paused") {
    await ctx.db.patch(campaignId, { status: "done", finishedAt: Date.now() });
  }
}

export const claimBatch = internalMutation({
  args: { campaignId: v.id("campaigns"), size: v.number() },
  handler: async (ctx, { campaignId, size }) => {
    const c = await ctx.db.get(campaignId);
    if (!c || c.status !== "running") return null;
    const rows = await ctx.db
      .query("campaignRecipients")
      .withIndex("by_campaign_status", (q) => q.eq("campaignId", campaignId).eq("status", "queued"))
      .take(size);
    const now = Date.now();
    for (const r of rows) await ctx.db.patch(r._id, { status: "sending", claimedAt: now, updatedAt: now });
    if (rows.length) await recountCampaign(ctx, campaignId);
    return {
      templateId: c.templateId,
      createdBy: c.createdBy,
      items: rows.map((r) => ({ recipientId: r._id, phone: r.phone, greetingName: r.renderedName })),
    };
  },
});

export const isRunning = internalQuery({
  args: { campaignId: v.id("campaigns") },
  handler: async (ctx, { campaignId }) => (await ctx.db.get(campaignId))?.status === "running",
});

/** Put claimed-but-never-attempted recipients back to queued. */
export const unclaim = internalMutation({
  args: { campaignId: v.id("campaigns"), recipientIds: v.array(v.id("campaignRecipients")) },
  handler: async (ctx, { campaignId, recipientIds }) => {
    const now = Date.now();
    for (const id of recipientIds) {
      const r = await ctx.db.get(id);
      if (r && r.status === "sending" && !r.messageId) {
        await ctx.db.patch(id, { status: "queued", claimedAt: undefined, updatedAt: now });
      }
    }
    await recountCampaign(ctx, campaignId);
  },
});

export const pauseForRateLimit = internalMutation({
  args: { campaignId: v.id("campaigns"), code: v.string() },
  handler: async (ctx, { campaignId, code }) => {
    await ctx.db.patch(campaignId, {
      status: "paused",
      pausedReason: `توقّفت الحملة تلقائياً: واتساب طلب الإبطاء (حد الإرسال ${code}). استأنفها بعد بضع دقائق.`,
    });
    await audit(ctx, "system", "campaign.rateLimited", code);
  },
});

export const afterBatch = internalMutation({
  args: { campaignId: v.id("campaigns") },
  handler: async (ctx, { campaignId }) => {
    const c = await ctx.db.get(campaignId);
    if (!c) return;
    const queued = await ctx.db
      .query("campaignRecipients")
      .withIndex("by_campaign_status", (q) => q.eq("campaignId", campaignId).eq("status", "queued"))
      .first();
    if (queued && c.status === "running") {
      await ctx.scheduler.runAfter(1000, internal.campaigns.work, { campaignId });
      return;
    }
    await maybeFinish(ctx, campaignId);
  },
});

export const work = internalAction({
  args: { campaignId: v.id("campaigns") },
  handler: async (ctx, { campaignId }) => {
    const batch = await ctx.runMutation(internal.campaigns.claimBatch, { campaignId, size: BATCH });
    if (!batch) return null;
    const items = batch.items;
    for (let i = 0; i < items.length; i++) {
      if (i > 0 && !(await ctx.runQuery(internal.campaigns.isRunning, { campaignId }))) {
        await ctx.runMutation(internal.campaigns.unclaim, { campaignId, recipientIds: items.slice(i).map((x) => x.recipientId) });
        break;
      }
      const it = items[i];
      const res: SendResult = await ctx.runAction(internal.whatsapp.send.send, {
        to: it.phone,
        content: { type: "template", templateId: batch.templateId, greetingName: it.greetingName },
        sentByEmail: batch.createdBy,
        campaignId,
        recipientId: it.recipientId,
      });
      if (res.rateLimited) {
        await ctx.runMutation(internal.campaigns.pauseForRateLimit, { campaignId, code: res.errorCode ?? "rate" });
        await ctx.runMutation(internal.campaigns.unclaim, { campaignId, recipientIds: items.slice(i + 1).map((x) => x.recipientId) });
        break;
      }
    }
    await ctx.runMutation(internal.campaigns.afterBatch, { campaignId });
    return null;
  },
});
