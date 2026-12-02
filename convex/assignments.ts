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
import { listAssignees } from "./lib/assignees";

/** Owner number (1–4) for the guest at `index` (0-based) within its category. Pure. */
export function ownerFor(category: string, index: number): 1 | 2 | 3 | 4 | null {
  switch (category) {
    case "المدعوين الرئيسيين":
      return index < 70 ? 1 : 3;
    case "المدعوين العامين":
      return index < 70 ? 2 : 4;
    case "المستقبل":
    case "الكورت":
    case "طموح":
      return 3;
    case "الروائع":
    case "العصف":
    case "سلطانة":
      return 4;
    default:
      return null;
  }
}

export const applyInitialSplit = internalMutation({
  args: { dryRun: v.optional(v.boolean()), overwrite: v.optional(v.boolean()) },
  handler: async (ctx, args) => await splitCore(ctx, args),
});

export async function splitCore(ctx: MutationCtx, { dryRun, overwrite }: { dryRun?: boolean; overwrite?: boolean }) {
  {
    const owners = await listAssignees(ctx);
    if (owners.length < 4) throw new Error("split refused: run bootstrap:run first (needs the four owners)");
    const byNumber = owners.slice(0, 4);
    const guests = sortForSheet((await ctx.db.query("guests").collect()).filter((g) => !g.isTest));
    const perCategoryIndex = new Map<string, number>();
    const perOwner = Object.fromEntries(byNumber.map((a, i) => [`${i + 1}`, 0])) as Record<string, number>;
    const perCategory: Record<string, Record<string, number>> = {};
    let changed = 0;
    let keptExisting = 0;
    let noRule = 0;
    for (const g of guests as Doc<"guests">[]) {
      const index = perCategoryIndex.get(g.category) ?? 0;
      perCategoryIndex.set(g.category, index + 1);
      const n = ownerFor(g.category, index);
      if (!n) {
        noRule++;
        continue;
      }
      const target = byNumber[n - 1]._id;
      perOwner[`${n}`]++;
      perCategory[g.category] ??= {};
      perCategory[g.category][`${n}`] = (perCategory[g.category][`${n}`] ?? 0) + 1;
      if (g.assigneeId === target) continue;
      if (g.assigneeId && !overwrite) {
        keptExisting++;
        continue;
      }
      if (!dryRun) await ctx.db.patch(g._id, { assigneeId: target });
      changed++;
    }
    if (!dryRun && changed > 0) {
      await ctx.db.insert("auditLog", { at: Date.now(), actorEmail: "cli", action: "assignments.split", detail: `${changed} ضيف` });
    }
    // Numbers only (no guest data), categories in the fixed order. (Convex field names must be ASCII,
    // so categories are values, not keys.)
    const orderedCategories = CATEGORIES.filter((c) => perCategory[c]).map((c) => ({ category: c, perOwner: perCategory[c] }));
    return { dryRun: !!dryRun, overwrite: !!overwrite, changed, keptExisting, noRule, perOwner, perCategory: orderedCategories };
  }
}
