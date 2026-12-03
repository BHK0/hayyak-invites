// The single place that decides who may call what. Every public query, mutation and action starts
// with exactly one of:
//   requireAdmin(ctx)        admin only
//   requireStaff(ctx)        admin or member
//   requireInboxAccess(ctx)  any allowed role; returns the inbox scope ("all", or the inbox role's categories)
// The allowlist and the owner links are read on every call, so changes take effect on the next call.
import { getAuthUserId } from "@convex-dev/auth/server";
import type { GenericDatabaseReader } from "convex/server";
import type { DataModel, Doc, Id } from "../_generated/dataModel";
import type { ActionCtx, MutationCtx, QueryCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import { userError } from "./errors";
import { assigneeForEmail } from "./assignees";

export type Role = "admin" | "member" | "inbox";
export type AssigneeRef = { id: Id<"assignees">; name: string } | null;
export type Access = { email: string; role: Role; userId: Id<"users">; assignee: AssigneeRef };
export type AccessState =
  | { status: "signedIn"; email: string; role: Role; userId: Id<"users">; assignee: AssigneeRef }
  | { status: "notAllowed"; email?: string }
  | { status: "signedOut" };
/** "all" for staff; an inbox account sees one owner's guests, or nothing when no owner is linked. */
export type InboxScope = "all" | "none" | { assigneeId: Id<"assignees"> };

/** ADMIN_EMAIL plus at most this many other rows (the oldest ones) have access. */
export const MAX_ALLOWED_EMAILS = 12;
export const MAX_OTHER_EMAILS = MAX_ALLOWED_EMAILS - 1;

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function adminEmail(): string | null {
  const raw = process.env.ADMIN_EMAIL;
  if (!raw || !raw.trim()) return null;
  return normalizeEmail(raw);
}

/**
 * The rows that grant access right now: the oldest MAX_OTHER_EMAILS rows other than ADMIN_EMAIL.
 * Pure, for tests. Rows beyond the cap are listed but grant nothing.
 */
export function effectiveRows<R extends { email: string; addedAt: number; _creationTime?: number }>(rows: R[], admin: string | null): R[] {
  return rows
    .filter((r) => r.email !== admin)
    .sort((a, b) => a.addedAt - b.addedAt || (a._creationTime ?? 0) - (b._creationTime ?? 0))
    .slice(0, MAX_OTHER_EMAILS);
}

/** Role an email has right now, or null when it is not allowed. */
export async function grantForEmail(db: GenericDatabaseReader<DataModel>, email: string): Promise<{ role: Role } | null> {
  const e = normalizeEmail(email);
  if (!e) return null;
  const admin = adminEmail();
  if (e === admin) return { role: "admin" };
  const rows = await db.query("allowedEmails").collect();
  const row = effectiveRows(rows, admin).find((r) => r.email === e);
  return row ? { role: row.role } : null;
}

/** Back-compat helper used by sign-in callbacks. */
export async function roleForEmail(db: GenericDatabaseReader<DataModel>, email: string): Promise<Role | null> {
  return (await grantForEmail(db, email))?.role ?? null;
}

/** Resolve the caller (queries and mutations). */
export async function accessState(ctx: QueryCtx | MutationCtx): Promise<AccessState> {
  const userId = await getAuthUserId(ctx);
  if (userId === null) return { status: "signedOut" };
  const user = await ctx.db.get(userId);
  if (!user) return { status: "signedOut" };
  const grant = await grantForEmail(ctx.db, user.email);
  if (!grant) return { status: "notAllowed", email: user.email };
  const a = await assigneeForEmail(ctx, user.email);
  return { status: "signedIn", email: user.email, role: grant.role, userId, assignee: a ? { id: a._id, name: a.name } : null };
}

type AnyCtx = QueryCtx | MutationCtx | ActionCtx;

async function resolve(ctx: AnyCtx): Promise<AccessState> {
  if ("db" in ctx) return await accessState(ctx);
  // Actions have no db: ask an internal query (auth is forwarded to it).
  return await ctx.runQuery(internal.me.accessForAction, {});
}

async function signedIn(ctx: AnyCtx): Promise<Access> {
  const s = await resolve(ctx);
  if (s.status === "signedOut") throw userError("يجب تسجيل الدخول أولاً");
  if (s.status === "notAllowed") throw userError("هذا البريد غير مسموح له باستخدام التطبيق");
  return { email: s.email, role: s.role, userId: s.userId, assignee: s.assignee };
}

export const NOT_FOR_INBOX = "هذه الصفحة غير متاحة لحسابك";

/** Admin or member. */
export async function requireStaff(ctx: AnyCtx): Promise<Access> {
  const a = await signedIn(ctx);
  if (a.role !== "admin" && a.role !== "member") throw userError(NOT_FOR_INBOX);
  return a;
}

export async function requireAdmin(ctx: AnyCtx): Promise<Access> {
  const a = await signedIn(ctx);
  if (a.role === "inbox") throw userError(NOT_FOR_INBOX);
  if (a.role !== "admin") throw userError("هذه العملية للمشرف فقط");
  return a;
}

/** Any allowed role; the scope limits which conversations it may see. */
export async function requireInboxAccess(ctx: AnyCtx): Promise<Access & { scope: InboxScope }> {
  const a = await signedIn(ctx);
  const scope: InboxScope = a.role !== "inbox" ? "all" : a.assignee ? { assigneeId: a.assignee.id } : "none";
  return { ...a, scope };
}

/** Is this conversation inside the scope? Inbox scope: linked guest, same phone, guest owned by the caller's owner. */
export async function conversationInScope(
  ctx: QueryCtx | MutationCtx,
  conv: Doc<"conversations"> | null,
  scope: InboxScope,
): Promise<{ conv: Doc<"conversations">; guest: Doc<"guests"> | null } | null> {
  if (!conv) return null;
  const guest = conv.guestId ? await ctx.db.get(conv.guestId) : null;
  if (scope === "all") return { conv, guest };
  if (scope === "none") return null;
  if (!guest || guest.phone !== conv.phone || guest.assigneeId !== scope.assigneeId) return null;
  return { conv, guest };
}
