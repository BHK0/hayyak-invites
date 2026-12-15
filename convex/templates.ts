import { v } from "convex/values";
import { action, internalAction, internalMutation, internalQuery, mutation, query } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { requireAdmin, requireStaff } from "./lib/access";
import { userError } from "./lib/errors";
import { audit } from "./lib/store";
import { applyRead, applyTemplateStatus, contentAckPending, normalizeBody, readComponents, sendBlockedReason, type ReadComponents } from "./lib/templateContent";
import { buildCreatePayload, mapMetaTemplateStatus, validateTemplate } from "./lib/templates";
import { createOrEditTemplate, GraphError, listMetaTemplates } from "./whatsapp/graph";
import { vMetaCategory, vTemplateButton, vTemplatePurpose } from "./schema";

/** What Meta bills now, plus an announced or completed category change. Pure. */
export function categoryView(t: Pick<Doc<"templates">, "metaCategory" | "categoryChange">) {
  const c = t.categoryChange;
  const pending = c?.kind === "impending" && c.newCategory !== t.metaCategory;
  return {
    effectiveCategory: t.metaCategory as string,
    pendingCategory: pending ? c!.newCategory : undefined,
    pendingCategoryAt: pending ? c!.effectiveAt : undefined,
    previousCategory: c?.kind === "completed" ? c.previousCategory : undefined,
  };
}

/**
 * Admin acknowledges Meta's current content. When Meta's button labels changed, the admin must give the
 * action for each label explicitly (texts = Meta's labels, same order); only then can the template be sent.
 */
export const acknowledgeContentChange = mutation({
  args: { templateId: v.id("templates"), revision: v.number(), buttons: v.optional(v.array(vTemplateButton)) },
  handler: async (ctx, { templateId, revision, buttons }) => {
    const me = await requireAdmin(ctx);
    const t = await ctx.db.get(templateId);
    if (!t) throw userError("القالب غير موجود");
    if ((t.contentRevision ?? 0) !== revision) throw userError("تغيّر القالب مرة أخرى؛ راجعه من جديد");
    const pending = t.buttonsPending;
    if (pending?.reason === "unreadable") throw userError("تعذّرت قراءة أزرار القالب من واتساب؛ اضغط «تحديث» أولاً");
    if (pending?.reason === "verify") throw userError("القالب قيد التحقق من واتساب؛ انتظر قليلاً أو اضغط «تحديث»");
    const now = Date.now();
    if (pending?.reason === "changed") {
      const labels = pending.labels ?? [];
      if (!buttons || buttons.length !== labels.length || buttons.some((b, i) => b.text.trim() !== labels[i])) {
        throw userError("يجب تحديد إجراء لكل زر بنفس نصوص واتساب وترتيبها");
      }
      const actions = buttons.map((b) => b.action).filter((a) => a !== "none");
      if (new Set(actions).size !== actions.length) throw userError("لا يتكرر زر التأكيد أو الاعتذار");
      await ctx.db.patch(templateId, {
        buttons: buttons.map((b, i) => ({ text: labels[i], action: b.action })),
        buttonsPending: null,
        contentRevision: revision + 1, // the confirmed mapping is new reviewed content
        contentRevisionAt: now,
        contentChangeAcknowledgedAt: now,
        updatedAt: now,
      });
    } else {
      await ctx.db.patch(templateId, { contentChangeAcknowledgedAt: now });
    }
    await audit(ctx, me.email, "template.contentAck", t.title ?? t.name);
    return null;
  },
});

/** Extra read-only fields for the UI. */
function withViews(t: Doc<"templates">) {
  return {
    ...t,
    ...categoryView(t),
    contentChangePending: contentAckPending(t),
    // Why an otherwise APPROVED template cannot be sent now (null = nothing blocks it).
    sendBlocked: { reason: sendBlockedReason(t) },
  };
}

export const list = query({
  args: {},
  handler: async (ctx) => {
    await requireStaff(ctx);
    const rows = await ctx.db.query("templates").collect();
    return rows.sort((a, b) => b.updatedAt - a.updatedAt).map(withViews);
  },
});

export const get = query({
  args: { id: v.id("templates") },
  handler: async (ctx, { id }) => {
    await requireStaff(ctx);
    const t = await ctx.db.get(id);
    return t ? withViews(t) : null;
  },
});

const EDITABLE: Doc<"templates">["status"][] = ["draft", "REJECTED"];

export const save = mutation({
  args: {
    id: v.optional(v.id("templates")),
    name: v.string(),
    title: v.optional(v.string()),
    metaCategory: vMetaCategory,
    purpose: vTemplatePurpose,
    bodyText: v.string(),
    exampleName: v.string(),
    buttons: v.array(vTemplateButton),
  },
  handler: async (ctx, a) => {
    const me = await requireAdmin(ctx);
    const t = {
      name: a.name.trim(),
      language: "ar",
      metaCategory: a.metaCategory,
      bodyText: a.bodyText.replace(/\r\n/g, "\n").trim(),
      exampleName: a.exampleName.trim(),
      buttons: a.buttons.map((b) => ({ text: b.text.trim(), action: b.action })),
    };
    const errors = validateTemplate(t);
    if (errors.length) throw userError(errors.join("، "));
    const sameName = await ctx.db
      .query("templates")
      .withIndex("by_name", (q) => q.eq("name", t.name))
      .collect();
    if (sameName.some((x) => x._id !== a.id)) throw userError("يوجد قالب بنفس الاسم");
    const now = Date.now();
    if (a.id) {
      const existing = await ctx.db.get(a.id);
      if (!existing) throw userError("القالب غير موجود");
      if (!EDITABLE.includes(existing.status)) {
        throw userError("لا يمكن تعديل قالب أُرسل إلى واتساب إلا إذا رُفض");
      }
      if (existing.metaTemplateId && existing.name !== t.name) {
        throw userError("لا يمكن تغيير اسم قالب أُرسل إلى واتساب");
      }
      await ctx.db.patch(a.id, { ...t, title: a.title?.trim() || undefined, purpose: a.purpose, updatedAt: now });
      // Which messages count as invitations changed: the stored ticks are recomputed.
      if (existing.purpose !== a.purpose && (existing.purpose === "invitation" || a.purpose === "invitation")) {
        await ctx.scheduler.runAfter(0, internal.ticks.backfill, {});
      }
      await audit(ctx, me.email, "template.save", t.name);
      return a.id;
    }
    const id = await ctx.db.insert("templates", { ...t, title: a.title?.trim() || undefined, purpose: a.purpose, status: "draft", createdAt: now, updatedAt: now });
    await audit(ctx, me.email, "template.create", t.name);
    return id;
  },
});

export const remove = mutation({
  args: { id: v.id("templates") },
  handler: async (ctx, { id }) => {
    const me = await requireAdmin(ctx);
    const t = await ctx.db.get(id);
    if (!t) throw userError("القالب غير موجود");
    const used = (await ctx.db.query("campaigns").collect()).some((c) => c.templateId === id);
    if (used) throw userError("القالب مستخدم في حملة، لا يمكن حذفه");
    // The duplicate rule needs this template's real send history: never delete a template that was sent for real.
    const realSends = (await ctx.db.query("messages").collect()).some(
      (m) => m.templateId === id && m.direction === "out" && !m.isTest && m.status !== "blocked" && !(m.status === "failed" && !m.waMessageId),
    );
    if (realSends) throw userError("أُرسل هذا القالب من قبل؛ لا يمكن حذفه");
    await ctx.db.delete(id);
    if (t.purpose === "invitation") await ctx.scheduler.runAfter(0, internal.ticks.backfill, {});
    // Only removed from the app. A template already at Meta stays there.
    await audit(ctx, me.email, "template.remove", t.name);
    return null;
  },
});

export const getInternal = internalQuery({
  args: { id: v.id("templates") },
  handler: async (ctx, { id }) => await ctx.db.get(id),
});

export const markSubmitted = internalMutation({
  args: {
    id: v.id("templates"),
    actorEmail: v.string(),
    metaTemplateId: v.string(),
    status: v.string(),
    category: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    const t = await ctx.db.get(a.id);
    if (!t) return;
    const now = Date.now();
    const status = mapMetaTemplateStatus(a.status, "PENDING");
    await applyTemplateStatus(ctx, t, status, now, "submit", { metaStatusRaw: a.status, rejectedReason: undefined });
    await ctx.db.patch(a.id, {
      metaTemplateId: a.metaTemplateId,
      submittedAt: now,
      lastSyncedAt: now,
      updatedAt: now,
      metaCategory: a.category === "MARKETING" || a.category === "UTILITY" ? a.category : t.metaCategory,
    });
    if (a.category && a.category !== t.metaCategory) {
      await audit(ctx, "meta", "template.category", `${t.name}: صنّفه واتساب ${a.category} بدلاً من ${t.metaCategory}`);
    }
    await audit(ctx, a.actorEmail, "template.submit", `${t.name} → ${a.status}`);
  },
});

/** Submit a draft (or a rejected template, as an edit) to Meta. Admin only. */
export const submit = action({
  args: { id: v.id("templates") },
  handler: async (ctx, { id }): Promise<{ status: string }> => {
    const me = await requireAdmin(ctx);
    const t = await ctx.runQuery(internal.templates.getInternal, { id });
    if (!t) throw userError("القالب غير موجود");
    if (!EDITABLE.includes(t.status)) throw userError("القالب أُرسل إلى واتساب من قبل");
    const errors = validateTemplate(t);
    if (errors.length) throw userError(errors.join("، "));
    let res: Record<string, unknown>;
    try {
      res = await createOrEditTemplate(buildCreatePayload(t), t.status === "REJECTED" ? t.metaTemplateId : undefined);
    } catch (e) {
      if (e instanceof GraphError) throw userError(`رفض واتساب الطلب: ${e.userMessage ?? e.message} (${e.code})`);
      throw userError("تعذّر الاتصال بواتساب");
    }
    const metaId = String(res.id ?? t.metaTemplateId ?? "");
    const status = String(res.status ?? "PENDING");
    await ctx.runMutation(internal.templates.markSubmitted, {
      id,
      actorEmail: me.email,
      metaTemplateId: metaId,
      status,
      category: res.category ? String(res.category) : undefined,
    });
    return { status };
  },
});

/** The read for an item: the parser result, or (internal/test callers) one built from bodyText + buttonLabels. */
function readFor(
  m: { read?: ReadComponents; bodyText?: string; buttonLabels?: string[] | null },
  t: Doc<"templates">,
): ReadComponents | undefined {
  if (m.read) return m.read;
  if (m.buttonLabels === null) return { ok: false };
  if (m.bodyText === undefined) return undefined;
  return { ok: true, body: normalizeBody(m.bodyText), labels: m.buttonLabels ?? t.buttons.map((b) => b.text) };
}

/** Persist "unreadable" blocks FIRST, in their own transaction, before anything else in a refresh can fail. */
export const blockUnreadable = internalMutation({
  args: { items: v.array(v.object({ id: v.string(), name: v.string(), language: v.string() })), startedAt: v.number() },
  handler: async (ctx, { items, startedAt }) => {
    for (const t of await ctx.db.query("templates").collect()) {
      if (t.status === "draft" && !t.metaTemplateId) continue;
      const m = items.find((i) => (t.metaTemplateId && i.id === t.metaTemplateId) || (i.name === t.name && i.language === t.language));
      if (m) await applyRead(ctx, t, { ok: false }, startedAt);
    }
  },
});

export const applyMetaStatuses = internalMutation({
  args: {
    items: v.array(
      v.object({
        id: v.string(),
        name: v.string(),
        language: v.string(),
        status: v.string(),
        category: v.optional(v.string()),
        rejectedReason: v.optional(v.string()),
        qualityScore: v.optional(v.string()),
        bodyText: v.optional(v.string()),
        /** Ordered quick-reply labels; null = unreadable/unsupported; omitted = not provided. */
        buttonLabels: v.optional(v.union(v.array(v.string()), v.null())),
        /** The single parser's result for this template's components (refreshFromMeta always sends it). */
        read: v.optional(v.union(v.object({ ok: v.literal(true), body: v.string(), labels: v.array(v.string()) }), v.object({ ok: v.literal(false) }))),
      }),
    ),
    /** When the refresh STARTED its Graph request (our clock). Defaults to now (tests, old callers). */
    startedAt: v.optional(v.number()),
  },
  handler: async (ctx, { items, startedAt: started }) => {
    const now = Date.now();
    const startedAt = started ?? now;
    let updated = 0;
    let refetch = false;
    const templates = await ctx.db.query("templates").collect();
    for (const t of templates) {
      if (t.status === "draft" && !t.metaTemplateId) continue; // never submitted from here
      const m =
        items.find((i) => t.metaTemplateId && i.id === t.metaTemplateId) ??
        items.find((i) => i.name === t.name && i.language === t.language);
      if (!m) continue;
      // Status ordering against webhooks (older ignored; same second => more restrictive + re-fetch).
      const mapped = mapMetaTemplateStatus(m.status, t.status);
      const st = await applyTemplateStatus(ctx, t, mapped, startedAt, "refresh", {
        metaStatusRaw: m.status,
        rejectedReason: mapped === "REJECTED" ? (m.rejectedReason && m.rejectedReason !== "NONE" ? m.rejectedReason : t.rejectedReason) : undefined,
      });
      if (st.refetch) refetch = true;
      const patch: Partial<Doc<"templates">> = { metaTemplateId: t.metaTemplateId ?? m.id, lastSyncedAt: now };
      if (m.qualityScore) patch.qualityScore = m.qualityScore;
      if ((m.category === "MARKETING" || m.category === "UTILITY") && m.category !== t.metaCategory) {
        patch.metaCategory = m.category;
        patch.categoryChange = { kind: "completed", previousCategory: t.metaCategory, newCategory: m.category, at: now };
        await audit(ctx, "meta", "template.category", `${t.name}: ${t.metaCategory} ← ${m.category}`);
      }
      await ctx.db.patch(t._id, patch);
      // What Meta has approved is what we show and send.
      // Content: one read per template, applied by the strict rules in lib/templateContent.ts.
      const fresh = (await ctx.db.get(t._id))!;
      const read = readFor(m, fresh);
      if (read) {
        const r = await applyRead(ctx, fresh, read, startedAt);
        if (r.reread) refetch = true;
      }
      updated++;
    }
    if (refetch) await ctx.scheduler.runAfter(30_000, internal.templates.refreshFromMeta, {});
    return updated;
  },
});

/** Pull statuses from Meta (read-only GET). */
export const refreshFromMeta = internalAction({
  args: {},
  handler: async (ctx): Promise<{ updated: number; atMeta: number }> => {
    const startedAt = Date.now(); // recorded BEFORE the Graph request
    const rows = await listMetaTemplates();
    const items = rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      language: String(r.language),
      status: String(r.status),
      category: r.category ? String(r.category) : undefined,
      rejectedReason: r.rejected_reason ? String(r.rejected_reason) : undefined,
      qualityScore: r.quality_score?.score ? String(r.quality_score.score) : undefined,
      read: readComponents(r.components), // the single tolerant parser
    }));
    const unreadable = items.filter((i) => !i.read.ok).map((i) => ({ id: i.id, name: i.name, language: i.language }));
    if (unreadable.length) await ctx.runMutation(internal.templates.blockUnreadable, { items: unreadable, startedAt });
    const updated: number = await ctx.runMutation(internal.templates.applyMetaStatuses, { items, startedAt });
    return { updated, atMeta: items.length };
  },
});

export const refresh = action({
  args: {},
  handler: async (ctx): Promise<{ updated: number; atMeta: number }> => {
    await requireAdmin(ctx);
    try {
      return await ctx.runAction(internal.templates.refreshFromMeta, {});
    } catch (e) {
      if (e instanceof GraphError) throw userError(`تعذّر جلب حالة القوالب: ${e.userMessage ?? e.message}`);
      throw userError("تعذّر جلب حالة القوالب من واتساب");
    }
  },
});

export const hasPending = internalQuery({
  args: {},
  handler: async (ctx) =>
    (await ctx.db
      .query("templates")
      .withIndex("by_status", (q) => q.eq("status", "PENDING"))
      .first()) !== null,
});

/** Cron fallback: refresh while any template is PENDING. */
export const refreshPendingCron = internalAction({
  args: {},
  handler: async (ctx) => {
    const pending = await ctx.runQuery(internal.templates.hasPending, {});
    if (!pending) return null;
    try {
      await ctx.runAction(internal.templates.refreshFromMeta, {});
    } catch (e) {
      console.warn("template refresh failed", e instanceof GraphError ? e.code : "error");
    }
    return null;
  },
});
