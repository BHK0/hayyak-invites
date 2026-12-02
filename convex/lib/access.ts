// The single place that decides who may call what.
// Every public query, mutation and action starts with requireUser(ctx) or requireAdmin(ctx).
// The allowlist is read on every call, so removing an email cuts access on the next call.
import { getAuthUserId } from "@convex-dev/auth/server";
import type { GenericDatabaseReader } from "convex/server";
import type { DataModel, Id } from "../_generated/dataModel";
import type { ActionCtx, MutationCtx, QueryCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import { userError } from "./errors";

export type Role = "admin" | "member";
export type Access = { email: string; role: Role; userId: Id<"users"> };
export type AccessState =
  | { status: "signedIn"; email: string; role: Role; userId: Id<"users"> }
  | { status: "notAllowed"; email?: string }
  | { status: "signedOut" };

export const MAX_ALLOWED_EMAILS = 4;

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function adminEmail(): string | null {
  const raw = process.env.ADMIN_EMAIL;
  if (!raw || !raw.trim()) return null;
  return normalizeEmail(raw);
}

/** The role an email has right now, or null when it is not on the allowlist. */
export async function roleForEmail(
  db: GenericDatabaseReader<DataModel>,
  email: string,
): Promise<Role | null> {
  const e = normalizeEmail(email);
  if (!e) return null;
  if (e === adminEmail()) return "admin";
  const row = await db
    .query("allowedEmails")
    .withIndex("by_email", (q) => q.eq("email", e))
    .unique();
  return row ? row.role : null;
}

/** Resolve the caller (queries and mutations). */
export async function accessState(ctx: QueryCtx | MutationCtx): Promise<AccessState> {
  const userId = await getAuthUserId(ctx);
  if (userId === null) return { status: "signedOut" };
  const user = await ctx.db.get(userId);
  if (!user) return { status: "signedOut" };
  const role = await roleForEmail(ctx.db, user.email);
  if (!role) return { status: "notAllowed", email: user.email };
  return { status: "signedIn", email: user.email, role, userId };
}

type AnyCtx = QueryCtx | MutationCtx | ActionCtx;

async function resolve(ctx: AnyCtx): Promise<AccessState> {
  if ("db" in ctx) return await accessState(ctx);
  // Actions have no db: ask an internal query (auth is forwarded to it).
  return await ctx.runQuery(internal.me.accessForAction, {});
}

export async function requireUser(ctx: AnyCtx): Promise<Access> {
  const s = await resolve(ctx);
  if (s.status === "signedOut") throw userError("يجب تسجيل الدخول أولاً");
  if (s.status === "notAllowed") throw userError("هذا البريد غير مسموح له باستخدام التطبيق");
  return { email: s.email, role: s.role, userId: s.userId };
}

export async function requireAdmin(ctx: AnyCtx): Promise<Access> {
  const a = await requireUser(ctx);
  if (a.role !== "admin") throw userError("هذه العملية للمشرف فقط");
  return a;
}
