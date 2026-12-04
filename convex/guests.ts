import { v } from "convex/values";
import { internalMutation, mutation, query } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { requireAdmin, requireStaff } from "./lib/access";
import { CATEGORIES, isCategory } from "./lib/categories";
import { listAssignees, ownerAssigner } from "./lib/assignees";
import { userError } from "./lib/errors";
import { normalizeSaudiMobile } from "./lib/phone";
import { sortForSheet } from "./lib/mirror";
import { audit, ensureConversation, markMirrorDirty, recountCampaign } from "./lib/store";
import { guestGreeting, withTitle } from "./lib/greeting";
import { vRsvp } from "./schema";

export type InvitationDelivery = "none" | "sending" | "sent" | "delivered" | "read" | "failed" | "uncertain";

/** Map a message status to the guest list's invitation delivery state. Pure. */
export function deliveryOf(status: Doc<"messages">["status"] | undefined): InvitationDelivery {
  switch (status) {
    case undefined:
    case "blocked":
    case "received":
      return "none";
    case "queued":
    case "dispatching":
      return "sending";
    default:
      return status;
  }
}

async function withConversation(ctx: QueryCtx, g: Doc<"guests">, invitationTemplates: Set<string>) {
  const conv = await ctx.db
    .query("conversations")
    .withIndex("by_phone", (q) => q.eq("phone", g.phone))
    .unique();
  let invitationDelivery: InvitationDelivery = "none";
  if (conv && invitationTemplates.size > 0) {
    const msgs = await ctx.db
      .query("messages")
      .withIndex("by_conversation", (q) => q.eq("conversationId", conv._id))
      .order("desc")
      .take(50);
    const latest = msgs.find((m) => m.direction === "out" && m.templateId && invitationTemplates.has(m.templateId) && m.status !== "blocked");
    invitationDelivery = deliveryOf(latest?.status);
  }
  const owner = g.assigneeId ? await ctx.db.get(g.assigneeId) : null;
  return { ...g, conversationId: conv?._id, invitationDelivery, assigneeName: owner?.name };
}

async function invitationTemplateIds(ctx: QueryCtx) {
  return new Set<string>((await ctx.db.query("templates").collect()).filter((t) => t.purpose === "invitation").map((t) => t._id));
}

function matchesSearch(g: Doc<"guests">, search: string | undefined) {
  const s = (search ?? "").trim();
  if (!s) return true;
  const digits = s.replace(/\D/g, "");
  return (
    g.name.includes(s) ||
    (g.greetingName ?? "").includes(s) ||
    (g.notes ?? "").includes(s) ||
    (digits.length >= 3 && (g.phone.includes(digits) || ("0" + g.phone.slice(3)).includes(digits)))
  );
}

/** Category chip counts for the current search/RSVP filter. Test guests are counted separately. */
export const counts = query({
  args: { search: v.optional(v.string()), rsvp: v.optional(vRsvp) },
  handler: async (ctx, { search, rsvp }) => {
    await requireStaff(ctx);
    const all = (await ctx.db.query("guests").collect()).filter((g) => (!rsvp || g.rsvp === rsvp) && matchesSearch(g, search));
    const real = all.filter((g) => !g.isTest);
    return {
      total: real.length,
      byCategory: CATEGORIES.map((category) => ({ category, count: real.filter((g) => g.category === category).length })),
      byAssignee: (await listAssignees(ctx)).map((a) => ({ assigneeId: a._id, name: a.name, count: real.filter((g) => g.assigneeId === a._id).length })),
      unassigned: real.filter((g) => !g.assigneeId).length,
      testGuests: all.length - real.length,
    };
  },
});

export const list = query({
  args: {
    search: v.optional(v.string()),
    category: v.optional(v.string()),
    rsvp: v.optional(vRsvp),
    assigneeId: v.optional(v.union(v.id("assignees"), v.literal("none"))),
  },
  handler: async (ctx, { search, category, rsvp, assigneeId }) => {
    await requireStaff(ctx);
    let guests = category
      ? await ctx.db
          .query("guests")
          .withIndex("by_category_order", (q) => q.eq("category", category))
          .collect()
      : await ctx.db.query("guests").collect();
    if (rsvp) guests = guests.filter((g) => g.rsvp === rsvp);
    // Owner filters cover real guests only (test guests never have an owner).
    if (assigneeId) guests = guests.filter((g) => !g.isTest && (assigneeId === "none" ? !g.assigneeId : g.assigneeId === assigneeId));
    guests = guests.filter((g) => matchesSearch(g, search));
    // Test guests first (badge), then the sheet order.
    const sorted = [...guests.filter((g) => g.isTest), ...sortForSheet(guests.filter((g) => !g.isTest))];
    const inv = await invitationTemplateIds(ctx);
    return await Promise.all(sorted.map((g) => withConversation(ctx, g, inv)));
  },
});

export const get = query({
  args: { id: v.id("guests") },
  handler: async (ctx, { id }) => {
    await requireStaff(ctx);
    const g = await ctx.db.get(id);
    return g ? await withConversation(ctx, g, await invitationTemplateIds(ctx)) : null;
  },
});

const vGuestInput = {
  name: v.string(),
  phone: v.string(),
  category: v.string(),
  greetingName: v.optional(v.string()),
  notes: v.optional(v.string()),
  rsvp: v.optional(vRsvp),
  /** Owner; null = none. On update, omit to keep the current owner. */
  assigneeId: v.optional(v.union(v.id("assignees"), v.null())),
};

async function checkAssignee(ctx: MutationCtx, id: Id<"assignees"> | null | undefined) {
  if (id && !(await ctx.db.get(id))) throw userError("المسؤول غير موجود");
}

function clean(input: { name: string; phone: string; category: string; greetingName?: string; notes?: string }) {
  const name = input.name.trim();
  if (!name) throw userError("اكتب اسم الضيف");
  if (name.length > 120) throw userError("الاسم طويل جداً");
  const phone = normalizeSaudiMobile(input.phone);
  if (!phone) throw userError("رقم الجوال غير صالح؛ اكتبه بصيغة 05XXXXXXXX");
  if (!isCategory(input.category)) throw userError("اختر فئة من القائمة");
  const greetingName = input.greetingName?.trim() || undefined;
  const notes = input.notes?.trim() || undefined;
  if (notes && notes.length > 1000) throw userError("الملاحظات طويلة جداً");
  return { name, phone, category: input.category, greetingName, notes };
}

async function assertPhoneFree(ctx: MutationCtx, phone: string, except?: Id<"guests">) {
  const other = await ctx.db
    .query("guests")
    .withIndex("by_phone", (q) => q.eq("phone", phone))
    .first();
  if (other && other._id !== except) throw userError(`هذا الرقم مسجّل للضيف: ${other.name}`);
}

async function nextOrder(ctx: MutationCtx, category: string) {
  const last = await ctx.db
    .query("guests")
    .withIndex("by_category_order", (q) => q.eq("category", category))
    .order("desc")
    .first();
  return (last?.order ?? 0) + 1;
}

/** Link an existing conversation for this number to the guest. */
export const GUEST_CHANGED = "تغيّر رقم الضيف أو حُذف بعد المعاينة";

/** Cancel this guest's queued campaign rows (their phone/greeting were reviewed before the change). */
export async function blockQueuedRows(ctx: MutationCtx, guestId: Id<"guests">) {
  const rows = await ctx.db
    .query("campaignRecipients")
    .withIndex("by_guest", (q) => q.eq("guestId", guestId))
    .collect();
  const now = Date.now();
  const campaigns = new Set<Id<"campaigns">>();
  for (const r of rows) {
    if (r.status !== "queued") continue;
    await ctx.db.patch(r._id, { status: "blocked", errorCode: "guest_changed", errorMessage: GUEST_CHANGED, failedAt: now, updatedAt: now });
    campaigns.add(r.campaignId);
  }
  for (const c of campaigns) await recountCampaign(ctx, c);
  return rows.length;
}

/** Detach the conversation of a guest's old number (if it pointed at this guest). */
async function unlinkConversation(ctx: MutationCtx, phone: string, guestId: Id<"guests">) {
  const conv = await ctx.db
    .query("conversations")
    .withIndex("by_phone", (q) => q.eq("phone", phone))
    .unique();
  if (conv && conv.guestId === guestId) await ctx.db.patch(conv._id, { guestId: undefined });
}

async function linkConversation(ctx: MutationCtx, phone: string, guestId: Id<"guests">) {
  const conv = await ctx.db
    .query("conversations")
    .withIndex("by_phone", (q) => q.eq("phone", phone))
    .unique();
  if (conv && conv.guestId !== guestId) await ctx.db.patch(conv._id, { guestId });
}

export const create = mutation({
  args: vGuestInput,
  handler: async (ctx, input) => {
    const me = await requireStaff(ctx);
    const c = clean(input);
    await assertPhoneFree(ctx, c.phone);
    await checkAssignee(ctx, input.assigneeId);
    const now = Date.now();
    const rsvp = input.rsvp ?? "none";
    const id = await ctx.db.insert("guests", {
      ...c,
      rsvp,
      rsvpAt: rsvp !== "none" ? now : undefined,
      rsvpSource: rsvp !== "none" ? "manual" : undefined,
      order: await nextOrder(ctx, c.category),
      isTest: false,
      // A real guest always has an owner: the standing rule when none is given.
      assigneeId: input.assigneeId ?? (await (await ownerAssigner(ctx)).next(c.category)),
      source: "manual",
      createdAt: now,
      updatedAt: now,
    });
    await linkConversation(ctx, c.phone, id);
    await audit(ctx, me.email, "guest.create", c.name);
    await markMirrorDirty(ctx);
    return id;
  },
});

export const update = mutation({
  args: { id: v.id("guests"), ...vGuestInput },
  handler: async (ctx, { id, ...input }) => {
    const me = await requireStaff(ctx);
    const g = await ctx.db.get(id);
    if (!g) throw userError("الضيف غير موجود");
    const c = clean(input);
    if (c.phone !== g.phone) await assertPhoneFree(ctx, c.phone, id);
    const now = Date.now();
    const patch: Partial<Doc<"guests">> = { ...c, updatedAt: now };
    // Explicitly clear optional text fields that were emptied.
    patch.greetingName = c.greetingName;
    patch.notes = c.notes;
    if (c.category !== g.category) patch.order = await nextOrder(ctx, c.category);
    if (input.rsvp && input.rsvp !== g.rsvp) {
      patch.rsvp = input.rsvp;
      patch.rsvpAt = now;
      patch.rsvpSource = "manual";
    }
    if (input.assigneeId === null && !g.isTest) throw userError("لا بد من مسؤول لكل ضيف");
    if (input.assigneeId !== undefined && (input.assigneeId ?? undefined) !== g.assigneeId) {
      await checkAssignee(ctx, input.assigneeId);
      patch.assigneeId = input.assigneeId ?? undefined;
      const owner = input.assigneeId ? await ctx.db.get(input.assigneeId) : null;
      await audit(ctx, me.email, "guest.assign", `${c.name} ← ${owner?.name ?? "بلا مسؤول"}`);
    }
    await ctx.db.patch(id, patch);
    if (c.phone !== g.phone) {
      // Same transaction: the old number's conversation no longer belongs to this guest, and
      // queued sends reviewed with the old number are cancelled.
      await unlinkConversation(ctx, g.phone, id);
      await linkConversation(ctx, c.phone, id);
      await blockQueuedRows(ctx, id);
    }
    await audit(ctx, me.email, "guest.update", c.name);
    if (!g.isTest) await markMirrorDirty(ctx);
    return null;
  },
});

export const setRsvp = mutation({
  args: { id: v.id("guests"), rsvp: vRsvp },
  handler: async (ctx, { id, rsvp }) => {
    const me = await requireStaff(ctx);
    const g = await ctx.db.get(id);
    if (!g) throw userError("الضيف غير موجود");
    if (g.rsvp === rsvp) return null;
    await ctx.db.patch(id, { rsvp, rsvpAt: Date.now(), rsvpSource: "manual", updatedAt: Date.now() });
    await audit(ctx, me.email, "guest.rsvp", `${g.name}: ${rsvp}`);
    if (!g.isTest) await markMirrorDirty(ctx);
    return null;
  },
});

export const remove = mutation({
  args: { id: v.id("guests") },
  handler: async (ctx, { id }) => {
    const me = await requireAdmin(ctx);
    const g = await ctx.db.get(id);
    if (!g) throw userError("الضيف غير موجود");
    const conv = await ctx.db
      .query("conversations")
      .withIndex("by_phone", (q) => q.eq("phone", g.phone))
      .unique();
    if (conv?.guestId === id) await ctx.db.patch(conv._id, { guestId: undefined });
    await blockQueuedRows(ctx, id);
    await ctx.db.delete(id);
    await audit(ctx, me.email, "guest.remove", g.name);
    if (!g.isTest) await markMirrorDirty(ctx);
    return null;
  },
});

/**
 * One-off, run from the CLI: every real guest whose name in the message has no title gets الأستاذ in front.
 * Only the "name in the message" changes (sheet column J through the mirror); the name column is untouched.
 */
export const addDefaultTitles = internalMutation({
  args: { dryRun: v.boolean() },
  handler: async (ctx, { dryRun }) => {
    let changed = 0;
    let kept = 0;
    const now = Date.now();
    for (const g of await ctx.db.query("guests").collect()) {
      if (g.isTest) continue;
      const current = g.greetingName?.trim() || g.name;
      const next = withTitle(current);
      if (next === current) {
        kept++;
        continue;
      }
      changed++;
      if (!dryRun) await ctx.db.patch(g._id, { greetingName: next, updatedAt: now });
    }
    if (!dryRun && changed) {
      await markMirrorDirty(ctx);
      await audit(ctx, "system", "guest.titles", `أُضيف «الأستاذ» إلى الاسم في الرسالة لـ ${changed} ضيفاً`);
    }
    return { changed, kept, dryRun };
  },
});

/**
 * The lead's one-off to add guests from the CLI, with the rules of guests.create: a valid Saudi mobile
 * that is not a guest yet, a category from the list, an owner by the standing rule. Nothing is sent.
 * A number that is already a guest is reported and skipped; `dryRun` writes nothing.
 *   npx convex run guests:addInternal '{"dryRun":true,"guests":[{"name":"…","phone":"05XXXXXXXX","category":"…","greetingName":"…"}]}'
 */
export const addInternal = internalMutation({
  args: {
    dryRun: v.boolean(),
    guests: v.array(
      v.object({ name: v.string(), phone: v.string(), category: v.string(), greetingName: v.optional(v.string()), notes: v.optional(v.string()) }),
    ),
  },
  handler: async (ctx, { dryRun, guests }) => {
    const assign = await ownerAssigner(ctx);
    const now = Date.now();
    const seen = new Set<string>();
    const added: { name: string; phone: string; category: string; greeting: string; owner?: string }[] = [];
    const skipped: { name: string; phone: string; reason: string }[] = [];
    for (const input of guests) {
      const c = clean(input);
      const other = await ctx.db
        .query("guests")
        .withIndex("by_phone", (q) => q.eq("phone", c.phone))
        .first();
      if (other || seen.has(c.phone)) {
        skipped.push({ name: c.name, phone: c.phone, reason: other ? `الرقم مسجّل للضيف: ${other.name} (${other.category})` : "الرقم مكرر في هذه القائمة" });
        continue;
      }
      seen.add(c.phone);
      const assigneeId = await assign.next(c.category);
      const owner = assign.owners.find((o) => o._id === assigneeId)?.name;
      added.push({ name: c.name, phone: c.phone, category: c.category, greeting: guestGreeting(c), owner });
      if (dryRun) continue;
      const id = await ctx.db.insert("guests", {
        ...c,
        rsvp: "none",
        order: await nextOrder(ctx, c.category),
        isTest: false,
        assigneeId,
        source: "manual",
        createdAt: now,
        updatedAt: now,
      });
      await linkConversation(ctx, c.phone, id);
      await audit(ctx, "system", "guest.create", c.name);
    }
    if (!dryRun && added.length) await markMirrorDirty(ctx);
    return { dryRun, added, skipped };
  },
});

/**
 * The lead's one-off to correct a guest's name and/or the name used in the message, found by phone.
 *   npx convex run guests:renameInternal '{"phone":"05XXXXXXXX","name":"…","greetingName":"…"}'
 */
export const renameInternal = internalMutation({
  args: { phone: v.string(), name: v.optional(v.string()), greetingName: v.optional(v.string()) },
  handler: async (ctx, { phone: raw, name, greetingName }) => {
    const phone = normalizeSaudiMobile(raw);
    if (!phone) throw userError("رقم غير صحيح");
    const g = await ctx.db
      .query("guests")
      .withIndex("by_phone", (q) => q.eq("phone", phone))
      .unique();
    if (!g) throw userError("الضيف غير موجود");
    const patch: Partial<Doc<"guests">> = { updatedAt: Date.now() };
    if (name?.trim()) patch.name = name.trim();
    if (greetingName?.trim()) patch.greetingName = greetingName.trim();
    await ctx.db.patch(g._id, patch);
    await audit(ctx, "system", "guest.update", `${patch.name ?? g.name} (تصحيح الاسم)`);
    if (!g.isTest) await markMirrorDirty(ctx);
    const now = (await ctx.db.get(g._id))!;
    return { name: now.name, greeting: guestGreeting(now), phone: now.phone, invitationSent: now.invitationSentAt !== undefined };
  },
});

/**
 * Open the chat with a guest, creating an empty conversation when the number has none yet, so an
 * organiser can send one approved template to this guest alone. Nothing is sent here.
 */
export const openConversation = mutation({
  args: { id: v.id("guests") },
  handler: async (ctx, { id }) => {
    await requireStaff(ctx);
    const g = await ctx.db.get(id);
    if (!g) throw userError("الضيف غير موجود");
    const conv = await ensureConversation(ctx, g.phone, { guestId: g._id, at: Date.now(), preview: "" });
    if (!conv.guestId) await ctx.db.patch(conv._id, { guestId: g._id });
    return conv._id;
  },
});

/**
 * The lead's one-off for a wrong number (same rules as guests.update when the phone changes).
 *   npx convex run guests:changePhoneInternal '{"id":"...","phone":"05XXXXXXXX"}'
 */
export const changePhoneInternal = internalMutation({
  args: { id: v.id("guests"), phone: v.string() },
  handler: async (ctx, { id, phone: raw }) => {
    const g = await ctx.db.get(id);
    if (!g) throw userError("الضيف غير موجود");
    const phone = normalizeSaudiMobile(raw);
    if (!phone) throw userError("رقم غير صحيح");
    if (phone === g.phone) return { changed: false };
    await assertPhoneFree(ctx, phone, id);
    await ctx.db.patch(id, { phone, updatedAt: Date.now() });
    await unlinkConversation(ctx, g.phone, id);
    await linkConversation(ctx, phone, id);
    await blockQueuedRows(ctx, id);
    await audit(ctx, "system", "guest.update", `${g.name} (تصحيح رقم الجوال)`);
    if (!g.isTest) await markMirrorDirty(ctx);
    return { changed: true };
  },
});
