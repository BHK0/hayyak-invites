import { syncPhoneTicks } from "./lib/ticks";
import { v } from "convex/values";
import { query } from "./_generated/server";
import { mutation } from "./functions";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { components } from "./_generated/api";
import { adminEmail, effectiveRows, MAX_ALLOWED_EMAILS, normalizeEmail, requireAdmin, requireStaff, type Access, type Role } from "./lib/access";
import { listAssignees } from "./lib/assignees";
import { auditSentence } from "./lib/auditText";
import { namesFor } from "./lib/people";
import { userError } from "./lib/errors";
import { maskPhone, normalizeSaudiMobile, toLocalForm } from "./lib/phone";
import { isTestModeOn, MAX_TEST_RECIPIENTS, normalizeTestRecipient, testRecipientSet } from "./lib/sendGuard";
import { CATEGORIES } from "./lib/categories";
import { audit, defaultSettings, ensureSettings, readMetaPhone, readSettings, recountCampaign } from "./lib/store";
import { vRole } from "./schema";

/** The exact phrase an admin must type to turn test mode OFF. */
export const TEST_MODE_OFF_PHRASE = "إيقاف وضع التجربة";

/** The latest event of a field by PROVIDER time (Meta's entry.time), not by arrival order. */
async function latestEvent(ctx: QueryCtx, field: string) {
  return await ctx.db
    .query("accountEvents")
    .withIndex("by_field_at", (q) => q.eq("field", field))
    .order("desc")
    .first();
}

/** Action timeout: a dispatch older than this has been settled by record or by the sweep. */
export const SETTLE_CAP_MS = 10 * 60 * 1000;

/** Non-test messages handed to WhatsApp (dispatching) within the action timeout. */
export async function inFlightLive(ctx: QueryCtx): Promise<number> {
  const test = testRecipientSet(process.env.WHATSAPP_TEST_RECIPIENT, (await ctx.db.query("settings").first())?.extraTestRecipients);
  const since = Date.now() - SETTLE_CAP_MS;
  const rows = await ctx.db
    .query("messages")
    .withIndex("by_status", (q) => q.eq("status", "dispatching"))
    .collect();
  return rows.filter((m) => !m.isTest && !test.includes(m.phone) && (m.dispatchAt ?? m.createdAt) > since).length;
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
    phone: await readMetaPhone(ctx, settings),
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
    const me = await requireStaff(ctx);
    const s = (await readSettings(ctx)) ?? defaultSettings();
    const test = process.env.WHATSAPP_TEST_RECIPIENT;
    return {
      testMode: isTestModeOn(s.testMode),
      testRecipientMasked: test ? maskPhone(test) : undefined,
      testRecipientConfigured: !!test,
      /** Test numbers added in the app (local form), with the guest each one belongs to. */
      extraTestRecipients: await extraTestRows(ctx, s.extraTestRecipients),
      maxTestRecipients: MAX_TEST_RECIPIENTS,
      autoReplyEnabled: s.autoReplyEnabled,
      autoReplyConfirmText: s.autoReplyConfirmText,
      autoReplyDeclineText: s.autoReplyDeclineText,
      // Only the polled phone state: the app shows nothing else of the account here, and the rest
      // (settings.account) reads a week of account events.
      account: { phone: await readMetaPhone(ctx, s as Doc<"settings">) },
      /** Live messages already handed to WhatsApp while test mode is on (falls to 0 within 10 min). */
      testModeSettling: isTestModeOn(s.testMode) ? await inFlightLive(ctx) : 0,
      /** Signed webhook bodies that failed to process and were stored (admins only; null for members). */
      webhookFailures:
        me.role === "admin"
          ? (
              await ctx.db
                .query("webhookFailures")
                .withIndex("by_reprocessedAt", (q) => q.eq("reprocessedAt", undefined))
                .take(1000)
            ).length
          : null,
    };
  },
});

/** The account's state from the latest account webhooks and the phone poll. */
export const account = query({
  args: {},
  handler: async (ctx) => {
    await requireStaff(ctx);
    return await accountState(ctx);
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

export const TEST_MODE_ON_REASON = "أُوقفت لأن وضع التجربة شُغّل";

/** Pause running campaigns and cancel queued outbound messages not addressed to the test number. */
async function stopLiveSends(ctx: MutationCtx) {
  const now = Date.now();
  let pausedCampaigns = 0;
  for (const c of await ctx.db.query("campaigns").collect()) {
    if (c.status === "running" || c.status === "queued") {
      await ctx.db.patch(c._id, { status: "paused", pausedReason: TEST_MODE_ON_REASON });
      pausedCampaigns++;
    }
  }
  const test = testRecipientSet(process.env.WHATSAPP_TEST_RECIPIENT, (await ctx.db.query("settings").first())?.extraTestRecipients);
  let cancelledMessages = 0;
  const queued = await ctx.db
    .query("messages")
    .withIndex("by_status", (q) => q.eq("status", "queued"))
    .collect();
  for (const m of queued) {
    if (m.direction !== "out" || test.includes(m.phone)) continue;
    await ctx.db.patch(m._id, { status: "blocked", errorCode: "test_mode_on", errorMessage: TEST_MODE_ON_REASON, statusAt: now });
    await syncPhoneTicks(ctx, m.phone);
    await ctx.db.insert("messageEvents", {
      messageId: m._id,
      status: "blocked",
      source: "local",
      at: now,
      receivedAt: now,
      matched: true,
      errorCode: "test_mode_on",
      errorMessage: TEST_MODE_ON_REASON,
    });
    if (m.recipientId) {
      const r = await ctx.db.get(m.recipientId);
      // Never dispatched: the recipient goes back to the queue of its (now paused) campaign.
      if (r && r.status === "sending" && r.messageId === m._id) {
        await ctx.db.patch(r._id, { status: "queued", attemptId: undefined, attemptAt: undefined, messageId: undefined, updatedAt: now });
      }
    }
    cancelledMessages++;
  }
  // Rows a worker claimed but has not prepared yet (no message): back to their paused campaign's queue.
  const claimed = await ctx.db
    .query("campaignRecipients")
    .withIndex("by_status_attemptAt", (q) => q.eq("status", "sending"))
    .collect();
  const touched = new Set<string>();
  for (const r of claimed) {
    if (r.messageId) continue;
    await ctx.db.patch(r._id, { status: "queued", attemptId: undefined, attemptAt: undefined, updatedAt: now });
    touched.add(r.campaignId);
  }
  for (const id of touched) await recountCampaign(ctx, id as Id<"campaigns">);
  return { pausedCampaigns, cancelledMessages };
}

export const setTestMode = mutation({
  args: { on: v.boolean(), confirmPhrase: v.optional(v.string()) },
  handler: async (ctx, { on, confirmPhrase }) => {
    const me = await requireAdmin(ctx);
    const s = await ensureSettings(ctx);
    if (on) {
      await ctx.db.patch(s._id, { testMode: true });
      // In the same transaction: nothing prepared under live mode may dispatch afterwards.
      const r = await stopLiveSends(ctx);
      const inFlight = await inFlightLive(ctx);
      await audit(ctx, me.email, "testMode.on", `أُوقفت ${r.pausedCampaigns} حملة وأُلغيت ${r.cancelledMessages} رسالة؛ ${inFlight} أُذن بإرسالها قبل التفعيل وقد تكون في الطريق`);
      return { testMode: true, ...r, inFlight };
    }
    if (confirmPhrase !== TEST_MODE_OFF_PHRASE) {
      throw userError(`لإيقاف وضع التجربة اكتب العبارة بالضبط: ${TEST_MODE_OFF_PHRASE}`);
    }
    await ctx.db.patch(s._id, { testMode: false });
    // Same mutation: running test campaigns stop for good (they can never be resumed outside test mode).
    for (const c of await ctx.db.query("campaigns").collect()) {
      if (c.testMode && (c.status === "running" || c.status === "queued")) {
        await ctx.db.patch(c._id, { status: "paused", pausedReason: "أُوقفت حملة التجربة لأن وضع التجربة أُطفئ؛ ابدأ إرسالاً جديداً" });
      }
    }
    await audit(ctx, me.email, "testMode.off", "إيقاف وضع التجربة: الإرسال للضيوف الحقيقيين صار ممكناً");
    return { testMode: false };
  },
});

/** The added test numbers that count right now, each with the guest row it sends to. */
async function extraTestRows(ctx: QueryCtx, extras: unknown) {
  const set = testRecipientSet(process.env.WHATSAPP_TEST_RECIPIENT, extras).slice(1);
  const out: { phone: string; local: string; guestName?: string; realGuest: boolean }[] = [];
  for (const phone of set) {
    const g = await ctx.db
      .query("guests")
      .withIndex("by_phone", (q) => q.eq("phone", phone))
      .unique();
    out.push({ phone, local: toLocalForm(phone), guestName: g?.name, realGuest: !!g && !g.isTest });
  }
  return out;
}

export const TEST_NUMBER_NOTE = "رقم تجربة — لا يظهر في الجدول ولا في العدّادات";

/**
 * A test campaign sends to GUEST rows: a number that is not a guest gets a test guest (never mirrored or counted).
 * Returns the guest row that was already there, if any.
 */
async function ensureTestGuest(ctx: MutationCtx, phone: string, rawName: string | undefined, position: number) {
  const existing = await ctx.db
    .query("guests")
    .withIndex("by_phone", (q) => q.eq("phone", phone))
    .unique();
  if (existing) return existing;
  const now = Date.now();
  const name = rawName?.trim().slice(0, 80) || `ضيف تجربة ${position}`;
  const guestId = await ctx.db.insert("guests", {
    name,
    phone,
    category: CATEGORIES[0],
    greetingName: name,
    notes: TEST_NUMBER_NOTE,
    rsvp: "none",
    order: 0,
    isTest: true,
    source: "manual",
    createdAt: now,
    updatedAt: now,
  });
  const conv = await ctx.db
    .query("conversations")
    .withIndex("by_phone", (q) => q.eq("phone", phone))
    .unique();
  if (conv && !conv.guestId) await ctx.db.patch(conv._id, { guestId });
  return null;
}

/** A number stops being a test number: its test guest goes (unless old campaigns point at it); a real guest loses only the test answer. */
async function dropTestGuest(ctx: MutationCtx, phone: string) {
  const g = await ctx.db
    .query("guests")
    .withIndex("by_phone", (q) => q.eq("phone", phone))
    .unique();
  if (g?.isTest) {
    const inCampaign = await ctx.db
      .query("campaignRecipients")
      .withIndex("by_guest", (q) => q.eq("guestId", g._id))
      .first();
    // Rows of old test campaigns point at the guest: keep the row then (it stays hidden from totals).
    if (!inCampaign) {
      const conv = await ctx.db
        .query("conversations")
        .withIndex("by_phone", (q) => q.eq("phone", phone))
        .unique();
      if (conv?.guestId === g._id) await ctx.db.patch(conv._id, { guestId: undefined });
      await ctx.db.delete(g._id);
    }
  } else if (g && (g.testRsvp !== undefined || g.testRsvpAt !== undefined)) {
    await ctx.db.patch(g._id, { testRsvp: undefined, testRsvpAt: undefined });
  }
}

/** Admin: add a number that may receive messages while test mode is on (5 in total with the permanent one). */
export const addTestRecipient = mutation({
  args: { phone: v.string(), name: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const me = await requireAdmin(ctx);
    const primary = normalizeTestRecipient(process.env.WHATSAPP_TEST_RECIPIENT);
    if (!primary) throw userError("رقم التجربة الدائم غير مضبوط في الخادم");
    const phone = normalizeSaudiMobile(a.phone);
    if (!phone) throw userError("اكتب رقم جوال سعودي صحيحاً، مثل 05XXXXXXXX");
    const s = await ensureSettings(ctx);
    // Keep only valid, distinct stored numbers (the same filter the send lock applies).
    const extras = testRecipientSet(primary, s.extraTestRecipients).slice(1);
    if (phone === primary || extras.includes(phone)) throw userError("هذا الرقم من أرقام التجربة بالفعل");
    if (1 + extras.length >= MAX_TEST_RECIPIENTS) throw userError(`الحد الأقصى ${MAX_TEST_RECIPIENTS} أرقام تجربة`);
    await ctx.db.patch(s._id, { extraTestRecipients: [...extras, phone] });
    const existing = await ensureTestGuest(ctx, phone, a.name, extras.length + 2);
    await audit(ctx, me.email, "testRecipient.add", `${maskPhone(phone)}${existing && !existing.isTest ? " (ضيف في القائمة)" : ""}`);
    return { realGuest: !!existing && !existing.isTest };
  },
});

/** Admin: remove an added test number. Its test guest row (if we made one) goes with it. */
export const removeTestRecipient = mutation({
  args: { phone: v.string() },
  handler: async (ctx, a) => {
    const me = await requireAdmin(ctx);
    const phone = normalizeSaudiMobile(a.phone);
    const s = await ensureSettings(ctx);
    const stored = Array.isArray(s.extraTestRecipients) ? s.extraTestRecipients : [];
    if (!phone || !stored.includes(phone)) throw userError("هذا الرقم ليس من أرقام التجربة المضافة");
    await ctx.db.patch(s._id, { extraTestRecipients: stored.filter((p) => p !== phone) });
    // Nothing queued for this number may dispatch afterwards: the gate refuses it.
    await dropTestGuest(ctx, phone);
    await audit(ctx, me.email, "testRecipient.remove", maskPhone(phone));
    return null;
  },
});

/** Admin: change an added test number and/or the name its messages use. The name of a real guest is edited in the guest list. */
export const updateTestRecipient = mutation({
  args: { phone: v.string(), newPhone: v.optional(v.string()), name: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const me = await requireAdmin(ctx);
    const primary = normalizeTestRecipient(process.env.WHATSAPP_TEST_RECIPIENT);
    if (!primary) throw userError("رقم التجربة الدائم غير مضبوط في الخادم");
    const old = normalizeSaudiMobile(a.phone);
    const s = await ensureSettings(ctx);
    const extras = testRecipientSet(primary, s.extraTestRecipients).slice(1);
    const at = old ? extras.indexOf(old) : -1;
    if (!old || at < 0) throw userError("هذا الرقم ليس من أرقام التجربة المضافة");
    const phone = a.newPhone === undefined ? old : normalizeSaudiMobile(a.newPhone);
    if (!phone) throw userError("اكتب رقم جوال سعودي صحيحاً، مثل 05XXXXXXXX");
    const name = a.name?.trim().slice(0, 80) || undefined;
    if (phone !== old) {
      if (phone === primary || extras.includes(phone)) throw userError("هذا الرقم من أرقام التجربة بالفعل");
      const before = await ctx.db
        .query("guests")
        .withIndex("by_phone", (q) => q.eq("phone", old))
        .unique();
      await ctx.db.patch(s._id, { extraTestRecipients: extras.map((p, i) => (i === at ? phone : p)) });
      await dropTestGuest(ctx, old);
      // The name follows the number unless a new one was typed.
      await ensureTestGuest(ctx, phone, name ?? (before?.isTest ? before.name : undefined), at + 2);
    }
    const g = await ctx.db
      .query("guests")
      .withIndex("by_phone", (q) => q.eq("phone", phone))
      .unique();
    if (g?.isTest && name && (g.name !== name || g.greetingName !== name)) {
      await ctx.db.patch(g._id, { name, greetingName: name, updatedAt: Date.now() });
    }
    await audit(ctx, me.email, "testRecipient.update", phone === old ? maskPhone(phone) : `${maskPhone(old)} ← ${maskPhone(phone)}`);
    return { realGuest: !!g && !g.isTest };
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
    await requireStaff(ctx);
    const admin = adminEmail();
    const rows = await ctx.db.query("allowedEmails").collect();
    const active = new Set(effectiveRows(rows, admin).map((r) => r._id));
    const ownerByEmail = new Map((await listAssignees(ctx)).filter((a) => a.email).map((a) => [a.email!, a.name]));
    const list: {
      _id?: string;
      email: string;
      role: Role;
      assigneeName?: string;
      permanent: boolean;
      active: boolean;
      addedBy?: string;
      addedAt?: number;
    }[] = [];
    if (admin) list.push({ email: admin, role: "admin", assigneeName: ownerByEmail.get(admin), permanent: true, active: true });
    for (const r of [...rows].sort((a, b) => a.addedAt - b.addedAt)) {
      if (r.email === admin) continue;
      list.push({
        _id: r._id,
        email: r.email,
        role: r.role,
        assigneeName: ownerByEmail.get(r.email),
        permanent: false,
        active: active.has(r._id),
        addedBy: r.addedBy,
        addedAt: r.addedAt,
      });
    }
    return list;
  },
});

/** Rules shared by every allowlist change. */
function assertAllowlistChange(me: Access, target: string, after: Role | "removed") {
  const admin = adminEmail();
  if (!admin) throw userError("لا يمكن تعديل قائمة المسموح لهم قبل ضبط بريد المشرف الدائم في الخادم");
  if (target === admin) throw userError("لا يمكن تغيير المشرف الدائم");
  if (target === normalizeEmail(me.email) && after !== "admin") {
    throw userError("لا يمكنك إزالة صلاحية المشرف عن نفسك");
  }
  // ADMIN_EMAIL is always an admin, so a configured deployment never reaches zero admins.
}

const ROLE_AR: Record<Role, string> = { admin: "مشرف", member: "عضو", inbox: "صندوق الرسائل" };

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
    assertAllowlistChange(me, e, role);
    const admin = adminEmail()!;
    const rows = await ctx.db.query("allowedEmails").collect();
    if (rows.some((r) => r.email === e)) throw userError("البريد موجود في القائمة");
    const total = 1 + rows.filter((r) => r.email !== admin).length; // ADMIN_EMAIL always counts
    if (total >= MAX_ALLOWED_EMAILS) throw userError(`الحد الأقصى ${MAX_ALLOWED_EMAILS} عناوين بريد`);
    await ctx.db.insert("allowedEmails", { email: e, role, addedBy: me.email, addedAt: Date.now() });
    await audit(ctx, me.email, "allowedEmails.add", `${e} (${ROLE_AR[role]})`);
    return null;
  },
});

export const removeEmail = mutation({
  args: { email: v.string() },
  handler: async (ctx, { email }) => {
    const me = await requireAdmin(ctx);
    const e = normalizeEmail(email);
    assertAllowlistChange(me, e, "removed");
    const row = await ctx.db
      .query("allowedEmails")
      .withIndex("by_email", (q) => q.eq("email", e))
      .unique();
    if (!row) throw userError("البريد غير موجود في القائمة");
    await ctx.db.delete(row._id);
    // The owner link no longer grants anything; unlink it so a later re-add starts clean.
    for (const a of await listAssignees(ctx)) if (a.email === e) await ctx.db.patch(a._id, { email: undefined });
    const revokedSessions = await revokeSessionsFor(ctx, e);
    await audit(ctx, me.email, "allowedEmails.remove", e);
    return { revokedSessions };
  },
});

export const setRole = mutation({
  args: { email: v.string(), role: vRole },
  handler: async (ctx, { email, role }) => {
    const me = await requireAdmin(ctx);
    const e = normalizeEmail(email);
    assertAllowlistChange(me, e, role);
    const row = await ctx.db
      .query("allowedEmails")
      .withIndex("by_email", (q) => q.eq("email", e))
      .unique();
    if (!row) throw userError("البريد غير موجود في القائمة");
    await ctx.db.patch(row._id, { role, categories: undefined });
    await audit(ctx, me.email, "allowedEmails.role", `${e} → ${ROLE_AR[role]}`);
    return null;
  },
});

// ---------------- owners (assignees) ----------------

export const assignees = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    // Each owner's guest count is worked out in the app, from its synced copy of the guest list
    // (reading every guest here re-ran this query on every guest change).
    const owners = await listAssignees(ctx);
    return owners.map((a) => ({ _id: a._id, name: a.name, order: a.order, email: a.email }));
  },
});

/** Link (or unlink) an owner's email. An email linked to another owner MOVES here (one owner per email). */
async function linkAssigneeEmail(ctx: MutationCtx, me: Access, owner: Doc<"assignees">, email: string | null) {
  if (email === null) {
    if (owner.email) {
      await ctx.db.patch(owner._id, { email: undefined });
      await audit(ctx, me.email, "assignee.email", `${owner.name}: بلا بريد`);
    }
    return;
  }
  const e = checkEmail(email);
  const admin = adminEmail();
  const rows = await ctx.db.query("allowedEmails").collect();
  const allowed = e === admin || effectiveRows(rows, admin).some((r) => r.email === e);
  if (!allowed) throw userError("البريد ليس ضمن قائمة المسموح لهم الفعّالة");
  if (owner.email === e) return;
  for (const other of await listAssignees(ctx)) {
    if (other._id !== owner._id && other.email === e) {
      await ctx.db.patch(other._id, { email: undefined });
      await audit(ctx, me.email, "assignee.email", `${other.name}: نُقل البريد ${e} إلى ${owner.name}`);
    }
  }
  await ctx.db.patch(owner._id, { email: e });
  await audit(ctx, me.email, "assignee.email", `${owner.name} ← ${e}`);
}

function checkOwnerName(name: string) {
  const n = name.trim();
  if (!n || n.length > 60) throw userError("اكتب اسماً صالحاً");
  return n;
}

export const setAssigneeEmail = mutation({
  args: { assigneeId: v.id("assignees"), email: v.union(v.string(), v.null()) },
  handler: async (ctx, { assigneeId, email }) => {
    const me = await requireAdmin(ctx);
    const owner = await ctx.db.get(assigneeId);
    if (!owner) throw userError("المسؤول غير موجود");
    await linkAssigneeEmail(ctx, me, owner, email);
    return null;
  },
});

export const renameAssignee = mutation({
  args: { assigneeId: v.id("assignees"), name: v.string() },
  handler: async (ctx, { assigneeId, name }) => {
    const me = await requireAdmin(ctx);
    const owner = await ctx.db.get(assigneeId);
    if (!owner) throw userError("المسؤول غير موجود");
    const n = checkOwnerName(name);
    await ctx.db.patch(assigneeId, { name: n });
    await audit(ctx, me.email, "assignee.rename", `${owner.name} ← ${n}`);
    return null;
  },
});

/** Rename and (un)link in ONE mutation, so the editor saves once. Omitted fields stay as they are. */
export const updateAssignee = mutation({
  args: { assigneeId: v.id("assignees"), name: v.optional(v.string()), email: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, { assigneeId, name, email }) => {
    const me = await requireAdmin(ctx);
    const owner = await ctx.db.get(assigneeId);
    if (!owner) throw userError("المسؤول غير موجود");
    if (name !== undefined) {
      const n = checkOwnerName(name);
      if (n !== owner.name) {
        await ctx.db.patch(assigneeId, { name: n });
        await audit(ctx, me.email, "assignee.rename", `${owner.name} ← ${n}`);
      }
    }
    if (email !== undefined) await linkAssigneeEmail(ctx, me, (await ctx.db.get(assigneeId))!, email);
    return null;
  },
});

/** Sign the person out everywhere (their Convex Auth sessions are revoked). */
async function revokeSessionsFor(ctx: MutationCtx, email: string): Promise<number> {
  const user = await ctx.db
    .query("users")
    .withIndex("by_email", (q) => q.eq("email", email))
    .unique();
  if (!user) return 0;
  const sessions = await ctx.runQuery(components.auth.public.listSessions, { userId: user._id });
  if (sessions.length === 0) return 0;
  const revoked = await ctx.runMutation(components.auth.public.revokeSessions, {
    sessionIds: sessions.map((x: { sessionId: string }) => x.sessionId),
  });
  return revoked.length;
}

export const auditLog = query({
  args: { limit: v.optional(v.number()) },
  handler: async (ctx, { limit }) => {
    await requireAdmin(ctx);
    const rows = await ctx.db
      .query("auditLog")
      .withIndex("by_at")
      .order("desc")
      .take(Math.min(Math.max(limit ?? 100, 1), 500));
    const names = await namesFor(ctx, rows.map((r) => r.actorEmail));
    return rows.map((r) => ({ ...r, text: auditSentence(r.action, names.get(r.actorEmail) ?? "", r.detail) }));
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
