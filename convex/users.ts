// Convex Auth user callbacks for Google. Sign-in is refused unless Google
// verified the email and the email is on the allowlist (ADMIN_EMAIL or allowedEmails).
import { v } from "convex/values";
import { vGoogleProfile } from "@convex-dev/auth/methods/google/server";
import { internalMutation } from "./_generated/server";
import { normalizeEmail, roleForEmail } from "./lib/access";
import { userError } from "./lib/errors";
import type { MutationCtx } from "./_generated/server";

const vMethod = v.object({ name: v.literal("google"), profile: vGoogleProfile });

async function checkAllowed(
  ctx: MutationCtx,
  profile: { email?: string; emailVerified: boolean },
): Promise<string> {
  if (!profile.email || !profile.emailVerified) {
    throw userError("لم يؤكّد Google هذا البريد، لا يمكن تسجيل الدخول");
  }
  const email = normalizeEmail(profile.email);
  const role = await roleForEmail(ctx.db, email);
  if (!role) throw userError("هذا البريد غير مسموح له باستخدام التطبيق");
  return email;
}

export const createUserGoogle = internalMutation({
  args: { method: vMethod },
  returns: v.id("users"),
  handler: async (ctx, { method }) => {
    const email = await checkAllowed(ctx, method.profile);
    const existing = await ctx.db
      .query("users")
      .withIndex("by_email", (q) => q.eq("email", email))
      .unique();
    if (existing) return existing._id;
    return await ctx.db.insert("users", {
      email,
      name: method.profile.name,
      image: method.profile.picture,
      createdAt: Date.now(),
    });
  },
});

export const onSignInGoogle = internalMutation({
  args: { method: vMethod, userId: v.id("users") },
  returns: v.null(),
  handler: async (ctx, { method, userId }) => {
    const email = await checkAllowed(ctx, method.profile);
    const user = await ctx.db.get(userId);
    if (!user || user.email !== email) {
      throw userError("تعذّر ربط الحساب بهذا البريد");
    }
    await ctx.db.patch(userId, {
      name: method.profile.name ?? user.name,
      image: method.profile.picture ?? user.image,
      lastSignInAt: Date.now(),
    });
    return null;
  },
});

/**
 * CLI support (see API.md, "Running public functions from the CLI"): make sure a users row exists
 * for an email that is ON the allowlist right now, and return its id. Grants nothing by itself:
 * every public function still runs requireStaff/requireAdmin against the allowlist.
 *   npx convex run users:ensureForCli '{"email":"..."}'
 */
export const ensureForCli = internalMutation({
  args: { email: v.string() },
  returns: v.id("users"),
  handler: async (ctx, { email }) => {
    const e = normalizeEmail(email);
    if (!(await roleForEmail(ctx.db, e))) throw new Error("refused: this email is not on the allowlist");
    const existing = await ctx.db
      .query("users")
      .withIndex("by_email", (q) => q.eq("email", e))
      .unique();
    if (existing) return existing._id;
    return await ctx.db.insert("users", { email: e, createdAt: Date.now() });
  },
});
