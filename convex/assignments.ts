// The initial split of guests between the four owners. Internal: the lead runs it once.
//   npx convex run assignments:applyInitialSplit '{"dryRun":true}'
//   npx convex run assignments:applyInitialSplit '{}'                 (fills guests without an owner)
//   npx convex run assignments:applyInitialSplit '{"overwrite":true}' (replaces every non-test guest's owner)
// Deterministic (sheet order: fixed category order, then `order`) and idempotent. Non-test guests only.
import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { CATEGORIES } from "./lib/categories";
import { sortForSheet } from "./lib/mirror";
import { ensureAssignees, firstOwnerOf, listAssignees, standingOwner } from "./lib/assignees";
import { ConvexError } from "convex/values";

export const applyInitialSplit = internalMutation({
  args: { dryRun: v.optional(v.boolean()), overwrite: v.optional(v.boolean()) },
  handler: async (ctx, args) => await splitCore(ctx, args),
});

export async function splitCore(ctx: MutationCtx, { dryRun, overwrite }: { dryRun?: boolean; overwrite?: boolean }) {
  {
    await ensureAssignees(ctx); // same idempotent helper bootstrap uses
    const owners = await listAssignees(ctx);
    const byNumber = owners.slice(0, 4);
    const guests = sortForSheet((await ctx.db.query("guests").collect()).filter((g) => !g.isTest));
    // The standing rule, in sheet order, counting the first owner's guests as they are reached.
    const held = new Map<string, number>();
    const perOwner = Object.fromEntries(byNumber.map((a, i) => [`${i + 1}`, 0])) as Record<string, number>;
    const perCategory: Record<string, Record<string, number>> = {};
    let changed = 0;
    let keptExisting = 0;
    let noRule = 0;
    const count = (category: string, n: number) => {
      perOwner[`${n}`]++;
      perCategory[category] ??= {};
      perCategory[category][`${n}`] = (perCategory[category][`${n}`] ?? 0) + 1;
      if (n === firstOwnerOf(category)) held.set(category, (held.get(category) ?? 0) + 1);
    };
    for (const g of guests as Doc<"guests">[]) {
      const existing = g.assigneeId ? byNumber.findIndex((a) => a._id === g.assigneeId) + 1 : 0;
      if (existing && !overwrite) {
        keptExisting++;
        count(g.category, existing);
        continue;
      }
      const n = standingOwner(g.category, held.get(g.category) ?? 0);
      if (!n) {
        noRule++;
        continue;
      }
      count(g.category, n);
      const target = byNumber[n - 1]._id;
      if (g.assigneeId === target) continue;
      if (!dryRun) await ctx.db.patch(g._id, { assigneeId: target });
      changed++;
    }
    // Every real guest must end with an owner: refuse the whole write if the rule has no answer for some.
    if (noRule > 0 && !dryRun) throw new ConvexError(`لا توجد قاعدة مسؤول لـ ${noRule} ضيف (فئة غير معروفة)؛ لم يُطبّق التوزيع`);
    if (!dryRun && changed > 0) {
      await ctx.db.insert("auditLog", { at: Date.now(), actorEmail: "cli", action: "assignments.split", detail: `${changed} ضيف` });
    }
    // Numbers only (no guest data), categories in the fixed order. (Convex field names must be ASCII,
    // so categories are values, not keys.)
    const orderedCategories = CATEGORIES.filter((c) => perCategory[c]).map((c) => ({ category: c, perOwner: perCategory[c] }));
    return { dryRun: !!dryRun, overwrite: !!overwrite, changed, keptExisting, noRule, perOwner, perCategory: orderedCategories };
  }
}
