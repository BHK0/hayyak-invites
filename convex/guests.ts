import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { requireAdmin, requireUser } from "./lib/access";
import { isCategory } from "./lib/categories";
import { userError } from "./lib/errors";
import { normalizeSaudiMobile } from "./lib/phone";
import { sortForSheet } from "./lib/mirror";
import { audit, markMirrorDirty } from "./lib/store";
import { vRsvp } from "./schema";

async function withConversation(ctx: QueryCtx, g: Doc<"guests">) {
  const conv = await ctx.db
    .query("conversations")
    .withIndex("by_phone", (q) => q.eq("phone", g.phone))
    .unique();
  return { ...g, conversationId: conv?._id };
}

export const list = query({
  args: { search: v.optional(v.string()), category: v.optional(v.string()), rsvp: v.optional(vRsvp) },
  handler: async (ctx, { search, category, rsvp }) => {
    await requireUser(ctx);
    let guests = category
      ? await ctx.db
          .query("guests")
          .withIndex("by_category_order", (q) => q.eq("category", category))
          .collect()
      : await ctx.db.query("guests").collect();
    if (rsvp) guests = guests.filter((g) => g.rsvp === rsvp);
    const s = (search ?? "").trim();
    if (s) {
      const digits = s.replace(/\D/g, "");
      guests = guests.filter(
        (g) =>
          g.name.includes(s) ||
          (g.greetingName ?? "").includes(s) ||
          (g.notes ?? "").includes(s) ||
          (digits.length >= 3 && (g.phone.includes(digits) || ("0" + g.phone.slice(3)).includes(digits))),
      );
    }
    // Test guests first (badge), then the sheet order.
    const sorted = [...guests.filter((g) => g.isTest), ...sortForSheet(guests.filter((g) => !g.isTest))];
    return await Promise.all(sorted.map((g) => withConversation(ctx, g)));
  },
});

export const get = query({
  args: { id: v.id("guests") },
  handler: async (ctx, { id }) => {
    await requireUser(ctx);
    const g = await ctx.db.get(id);
    return g ? await withConversation(ctx, g) : null;
  },
});

const vGuestInput = {
  name: v.string(),
  phone: v.string(),
  category: v.string(),
  greetingName: v.optional(v.string()),
  notes: v.optional(v.string()),
  rsvp: v.optional(vRsvp),
};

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
    const me = await requireUser(ctx);
    const c = clean(input);
    await assertPhoneFree(ctx, c.phone);
    const now = Date.now();
    const rsvp = input.rsvp ?? "none";
    const id = await ctx.db.insert("guests", {
      ...c,
      rsvp,
      rsvpAt: rsvp !== "none" ? now : undefined,
      rsvpSource: rsvp !== "none" ? "manual" : undefined,
      order: await nextOrder(ctx, c.category),
      isTest: false,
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
    const me = await requireUser(ctx);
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
    await ctx.db.patch(id, patch);
    if (c.phone !== g.phone) await linkConversation(ctx, c.phone, id);
    await audit(ctx, me.email, "guest.update", c.name);
    if (!g.isTest) await markMirrorDirty(ctx);
    return null;
  },
});

export const setRsvp = mutation({
  args: { id: v.id("guests"), rsvp: vRsvp },
  handler: async (ctx, { id, rsvp }) => {
    const me = await requireUser(ctx);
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
    await ctx.db.delete(id);
    await audit(ctx, me.email, "guest.remove", g.name);
    if (!g.isTest) await markMirrorDirty(ctx);
    return null;
  },
});
