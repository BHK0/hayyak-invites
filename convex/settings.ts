import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import type { QueryCtx } from "./_generated/server";
import { adminEmail, MAX_ALLOWED_EMAILS, normalizeEmail, requireAdmin, requireUser } from "./lib/access";
import { userError } from "./lib/errors";
import { maskPhone } from "./lib/phone";
import { isTestModeOn } from "./lib/sendGuard";
import { audit, defaultSettings, ensureSettings, readSettings } from "./lib/store";
import { vRole } from "./schema";

/** The exact phrase an admin must type to turn test mode OFF. */
export const TEST_MODE_OFF_PHRASE = "إيقاف وضع التجربة";

async function latestEvent(ctx: QueryCtx, field: string) {
  return await ctx.db
    .query("accountEvents")
    .withIndex("by_field", (q) => q.eq("field", field))
    .order("desc")
    .first();
}

function parseRaw(raw: string | undefined): Record<string, any> { // eslint-disable-line @typescript-eslint/no-explicit-any
  if (!raw) return {};
  try {
    return JSON.parse(raw) ?? {};
  } catch {
    return {};
  }
}

/** Account-level state derived from the latest account webhooks (null when none arrived yet). */
export async function accountState(ctx: QueryCtx) {
  const name = await latestEvent(ctx, "phone_number_name_update");
  const quality = await latestEvent(ctx, "phone_number_quality_update");
  const capability = await latestEvent(ctx, "business_capability_update");
  const alert = await latestEvent(ctx, "account_alerts");
  const update = await latestEvent(ctx, "account_update");
  const since = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const recent = await ctx.db
    .query("accountEvents")
    .withIndex("by_receivedAt", (q) => q.gt("receivedAt", since))
    .collect();
  const n = parseRaw(name?.raw);
  const q = parseRaw(quality?.raw);
  const c = parseRaw(capability?.raw);
  const settings = await ctx.db.query("settings").first();
  return {
    /** Polled from Meta every 30 min (read-only); null until the first poll. */
    phone: settings?.metaPhone ?? null,
    displayName: name
      ? {
          decision: String(n.decision ?? ""),
          requestedName: n.requested_verified_name as string | undefined,
          rejectionReason: n.rejection_reason as string | undefined,
          at: name.at,
        }
      : null,
    quality: quality
      ? {
          event: String(q.event ?? ""),
          currentLimit: (q.current_limit ?? undefined) as string | undefined,
          maxDailyConversations: (q.max_daily_conversations_per_business ?? c.max_daily_conversations_per_business ?? undefined) as
            | string
            | number
            | undefined,
          at: quality.at,
        }
      : null,
    lastAlert: alert ? { summary: alert.summary, severity: alert.severity, at: alert.at } : null,
    lastAccountUpdate: update ? { summary: update.summary, severity: update.severity, at: update.at } : null,
    warningsLast7Days: recent.filter((e) => e.severity !== "info").length,
  };
}

export const get = query({
  args: {},
  handler: async (ctx) => {
    const me = await requireUser(ctx);
    const s = (await readSettings(ctx)) ?? defaultSettings();
    const test = process.env.WHATSAPP_TEST_RECIPIENT;
    return {
      testMode: isTestModeOn(s.testMode),
      testRecipientMasked: test ? maskPhone(test) : undefined,
      testRecipientConfigured: !!test,
      autoReplyEnabled: s.autoReplyEnabled,
      autoReplyConfirmText: s.autoReplyConfirmText,
      autoReplyDeclineText: s.autoReplyDeclineText,
      account: await accountState(ctx),
      /** Signed webhook bodies that failed to process and were stored (admins only; null for members). */
      webhookFailures:
        me.role === "admin"
          ? (await ctx.db.query("webhookFailures").collect()).filter((f) => f.reprocessedAt === undefined).length
          : null,
    };
  },
});

export const webhookFailures = query({
  args: { limit: v.optional(v.number()) },
  handler: async (ctx, { limit }) => {
    await requireAdmin(ctx);
    const rows = await ctx.db
      .query("webhookFailures")
      .withIndex("by_at")
      .order("desc")
      .take(Math.min(Math.max(limit ?? 50, 1), 200));
    return rows.map((r) => ({ _id: r._id, at: r.at, error: r.error, bytes: r.body.length, reprocessedAt: r.reprocessedAt }));
  },
});

export const setTestMode = mutation({
  args: { on: v.boolean(), confirmPhrase: v.optional(v.string()) },
  handler: async (ctx, { on, confirmPhrase }) => {
    const me = await requireAdmin(ctx);
    const s = await ensureSettings(ctx);
    if (on) {
      await ctx.db.patch(s._id, { testMode: true });
      await audit(ctx, me.email, "testMode.on", "تشغيل وضع التجربة");
      return { testMode: true };
    }
    if (confirmPhrase !== TEST_MODE_OFF_PHRASE) {
      throw userError(`لإيقاف وضع التجربة اكتب العبارة بالضبط: ${TEST_MODE_OFF_PHRASE}`);
    }
    await ctx.db.patch(s._id, { testMode: false });
    await audit(ctx, me.email, "testMode.off", "إيقاف وضع التجربة: الإرسال للضيوف الحقيقيين صار ممكناً");
    return { testMode: false };
  },
});

export const setAutoReply = mutation({
  args: { enabled: v.boolean(), confirmText: v.string(), declineText: v.string() },
  handler: async (ctx, a) => {
    const me = await requireAdmin(ctx);
    if (a.enabled && (!a.confirmText.trim() || !a.declineText.trim())) {
      throw userError("اكتب نص الشكر للتأكيد وللاعتذار قبل تفعيل الرد التلقائي");
    }
    if (a.confirmText.length > 1000 || a.declineText.length > 1000) throw userError("النص طويل جداً");
    const s = await ensureSettings(ctx);
    await ctx.db.patch(s._id, {
      autoReplyEnabled: a.enabled,
      autoReplyConfirmText: a.confirmText.trim(),
      autoReplyDeclineText: a.declineText.trim(),
    });
    await audit(ctx, me.email, "autoReply.set", a.enabled ? "تفعيل الرد التلقائي وتحديث النصوص" : "إيقاف الرد التلقائي");
    return null;
  },
});

export const allowedEmails = query({
  args: {},
  handler: async (ctx) => {
    await requireUser(ctx);
    const admin = adminEmail();
    const rows = await ctx.db.query("allowedEmails").collect();
    const list: {
      _id?: string;
      email: string;
      role: "admin" | "member";
      permanent: boolean;
      addedBy?: string;
      addedAt?: number;
    }[] = [];
    if (admin) list.push({ email: admin, role: "admin", permanent: true });
    for (const r of rows) {
      if (r.email === admin) continue;
      list.push({ _id: r._id, email: r.email, role: r.role, permanent: false, addedBy: r.addedBy, addedAt: r.addedAt });
    }
    return list;
  },
});

function checkEmail(email: string): string {
  const e = normalizeEmail(email);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw userError("البريد الإلكتروني غير صالح");
  return e;
}

export const addEmail = mutation({
  args: { email: v.string(), role: vRole },
  handler: async (ctx, { email, role }) => {
    const me = await requireAdmin(ctx);
    const e = checkEmail(email);
    const admin = adminEmail();
    if (e === admin) throw userError("هذا البريد هو المشرف الدائم");
    const rows = await ctx.db.query("allowedEmails").collect();
    if (rows.some((r) => r.email === e)) throw userError("البريد موجود في القائمة");
    const total = (admin ? 1 : 0) + rows.filter((r) => r.email !== admin).length;
    if (total >= MAX_ALLOWED_EMAILS) throw userError(`الحد الأقصى ${MAX_ALLOWED_EMAILS} عناوين بريد`);
    await ctx.db.insert("allowedEmails", { email: e, role, addedBy: me.email, addedAt: Date.now() });
    await audit(ctx, me.email, "allowedEmails.add", `${e} (${role === "admin" ? "مشرف" : "عضو"})`);
    return null;
  },
});

export const removeEmail = mutation({
  args: { email: v.string() },
  handler: async (ctx, { email }) => {
    const me = await requireAdmin(ctx);
    const e = normalizeEmail(email);
    if (e === adminEmail()) throw userError("لا يمكن إزالة المشرف الدائم");
    const row = await ctx.db
      .query("allowedEmails")
      .withIndex("by_email", (q) => q.eq("email", e))
      .unique();
    if (!row) throw userError("البريد غير موجود في القائمة");
    await ctx.db.delete(row._id);
    await audit(ctx, me.email, "allowedEmails.remove", e);
    return null;
  },
});

export const setRole = mutation({
  args: { email: v.string(), role: vRole },
  handler: async (ctx, { email, role }) => {
    const me = await requireAdmin(ctx);
    const e = normalizeEmail(email);
    if (e === adminEmail()) throw userError("لا يمكن تغيير دور المشرف الدائم");
    const row = await ctx.db
      .query("allowedEmails")
      .withIndex("by_email", (q) => q.eq("email", e))
      .unique();
    if (!row) throw userError("البريد غير موجود في القائمة");
    await ctx.db.patch(row._id, { role });
    await audit(ctx, me.email, "allowedEmails.role", `${e} → ${role === "admin" ? "مشرف" : "عضو"}`);
    return null;
  },
});

export const auditLog = query({
  args: { limit: v.optional(v.number()) },
  handler: async (ctx, { limit }) => {
    await requireAdmin(ctx);
    return await ctx.db
      .query("auditLog")
      .withIndex("by_at")
      .order("desc")
      .take(Math.min(Math.max(limit ?? 100, 1), 500));
  },
});

export const accountEvents = query({
  args: { limit: v.optional(v.number()), onlyWarnings: v.optional(v.boolean()) },
  handler: async (ctx, { limit, onlyWarnings }) => {
    await requireAdmin(ctx);
    const n = Math.min(Math.max(limit ?? 100, 1), 500);
    const rows = await ctx.db.query("accountEvents").withIndex("by_receivedAt").order("desc").take(onlyWarnings ? 500 : n);
    return (onlyWarnings ? rows.filter((r) => r.severity !== "info") : rows).slice(0, n);
  },
});
