// Guest owners. The four names are the organisers' own (given by the user), not guest data.
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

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
