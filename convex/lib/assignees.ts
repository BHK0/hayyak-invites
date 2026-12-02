// Guest owners. The four names are the organisers' own (given by the user), not guest data.
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { ConvexError } from "convex/values";

export const INITIAL_ASSIGNEES = ["إبراهيم الدبيان", "عبدالعزيز الأحمد", "إبراهيم المقبل", "أبو نورة المحيميد"] as const;

/** Create the four owners, in order, only when the table is empty. Returns how many were created. */
export async function ensureAssignees(ctx: MutationCtx): Promise<number> {
  if ((await ctx.db.query("assignees").first()) !== null) return 0;
  for (const [i, name] of INITIAL_ASSIGNEES.entries()) await ctx.db.insert("assignees", { name, order: i + 1 });
  return INITIAL_ASSIGNEES.length;
}

export async function listAssignees(ctx: QueryCtx): Promise<Doc<"assignees">[]> {
  return await ctx.db.query("assignees").withIndex("by_order").collect();
}

export async function assigneeForEmail(ctx: QueryCtx, email: string): Promise<Doc<"assignees"> | null> {
  if (!email) return null;
  return await ctx.db
    .query("assignees")
    .withIndex("by_email", (q) => q.eq("email", email.toLowerCase()))
    .first();
}

export async function assigneeNames(ctx: QueryCtx): Promise<Map<Id<"assignees">, string>> {
  return new Map((await listAssignees(ctx)).map((a) => [a._id, a.name]));
}

/** The category's "first" owner number (1 for the main list, 2 for the general list), else null. */
export function firstOwnerOf(category: string): 1 | 2 | null {
  if (category === "المدعوين الرئيسيين") return 1;
  if (category === "المدعوين العامين") return 2;
  return null;
}

/**
 * THE standing owner rule (used by the initial split, the sheet import and guests.create):
 *   المدعوين الرئيسيين  owner 1 until owner 1 holds 70 of this category, then owner 3
 *   المدعوين العامين    owner 2 until owner 2 holds 70 of this category, then owner 4
 *   المستقبل، الكورت، طموح → owner 3      الروائع، العصف، سلطانة → owner 4
 * `firstOwnerHeld` = how many guests of this category the first owner (1 or 2) currently holds. Pure.
 */
export function standingOwner(category: string, firstOwnerHeld: number): 1 | 2 | 3 | 4 | null {
  switch (category) {
    case "المدعوين الرئيسيين":
      return firstOwnerHeld < 70 ? 1 : 3;
    case "المدعوين العامين":
      return firstOwnerHeld < 70 ? 2 : 4;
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

export const NO_OWNER_RULE = "لا توجد قاعدة مسؤول لهذه الفئة؛ لم يُحفظ الضيف";

/**
 * Running state of the rule while assigning several guests in one transaction. Creates the four
 * owners first if they do not exist yet (same idempotent helper bootstrap uses), so a real guest
 * is never written without an owner.
 */
export async function ownerAssigner(ctx: MutationCtx) {
  await ensureAssignees(ctx);
  const owners = await listAssignees(ctx);
  const held = new Map<string, number>();
  const heldFor = async (category: string) => {
    if (!held.has(category)) {
      const first = firstOwnerOf(category);
      const firstId = first ? owners[first - 1]?._id : undefined;
      const n = firstId
        ? (await ctx.db.query("guests").withIndex("by_assignee", (q) => q.eq("assigneeId", firstId)).collect()).filter(
            (g) => !g.isTest && g.category === category,
          ).length
        : 0;
      held.set(category, n);
    }
    return held.get(category)!;
  };
  return {
    owners,
    /** Owner for one more guest of this category (and count it). Throws when there is none. */
    async next(category: string): Promise<Id<"assignees">> {
      const n = owners.length >= 4 ? standingOwner(category, await heldFor(category)) : null;
      if (!n) throw new ConvexError(NO_OWNER_RULE);
      if (n === firstOwnerOf(category)) held.set(category, (held.get(category) ?? 0) + 1);
      return owners[n - 1]._id;
    },
  };
}
