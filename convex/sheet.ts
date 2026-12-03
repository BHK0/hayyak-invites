// Google Sheet import and mirror. Columns A, F and I hold array formulas and are
// never written or cleared: every write targets B:E, G:H or J:K only.
import { v } from "convex/values";
import { action, internalAction, internalMutation, internalQuery, mutation, query } from "./_generated/server";
import { internal } from "./_generated/api";
import type { ActionCtx } from "./_generated/server";
import { requireAdmin, requireStaff } from "./lib/access";
import { userError } from "./lib/errors";
import { a1, appendRows, clearRanges, readValues, sheetsConfigured, tabProperties, writeValuesRaw } from "./lib/google";
import { blocks, buildMirrorRows, categoriesAreBlocks, diffCells, FIRST_DATA_ROW, lastUsedRow, SHEET_TAB, type MirrorRow } from "./lib/mirror";
import { parseImportRows } from "./lib/sheetImport";
import { ownerAssigner } from "./lib/assignees";
import { blockQueuedRows } from "./guests";
import type { Doc } from "./_generated/dataModel";
import { audit, defaultSettings, ensureSettings, markMirrorDirty, readSettings } from "./lib/store";

function sheetId(): string {
  const id = process.env.SHEET_ID;
  if (!id) throw userError("معرّف الجدول غير مضبوط في الخادم");
  return id;
}

export const status = query({
  args: {},
  handler: async (ctx) => {
    await requireStaff(ctx);
    const s = (await readSettings(ctx)) ?? defaultSettings();
    const guests = await ctx.db
      .query("guests")
      .withIndex("by_isTest", (q) => q.eq("isTest", false))
      .collect();
    return {
      configured: sheetsConfigured(),
      mirrorEnabled: s.mirrorEnabled,
      mirrorDirty: s.mirrorDirty,
      mirrorScheduledFor: s.mirrorScheduledFor,
      lastMirrorAt: s.lastMirrorAt,
      lastMirrorError: s.lastMirrorError,
      lastMirrorChangedCells: s.lastMirrorChangedCells,
      importedAt: s.importedAt,
      guestCount: guests.length,
    };
  },
});

export const setMirrorEnabled = mutation({
  args: { on: v.boolean() },
  handler: async (ctx, { on }) => {
    const me = await requireAdmin(ctx);
    const s = await ensureSettings(ctx);
    await ctx.db.patch(s._id, { mirrorEnabled: on, mirrorScheduledFor: on ? s.mirrorScheduledFor : undefined });
    await audit(ctx, me.email, on ? "mirror.on" : "mirror.off", on ? "تفعيل مزامنة الجدول" : "إيقاف مزامنة الجدول");
    if (on) await markMirrorDirty(ctx);
    return null;
  },
});

// ---------------- mirror ----------------

/** Snapshot the guests for a mirror run. A real run also clears the dirty flag first, so edits made during the run re-mark it. */
export const beginMirror = internalMutation({
  args: { dryRun: v.boolean() },
  handler: async (ctx, { dryRun }) => {
    const s = await ensureSettings(ctx);
    if (!dryRun) await ctx.db.patch(s._id, { mirrorDirty: false, mirrorScheduledFor: undefined });
    const guests = await ctx.db
      .query("guests")
      .withIndex("by_isTest", (q) => q.eq("isTest", false))
      .collect();
    return {
      enabled: s.mirrorEnabled,
      guests: guests.map((g) => ({
        name: g.name,
        phone: g.phone,
        category: g.category,
        greetingName: g.greetingName,
        notes: g.notes,
        rsvp: g.rsvp,
        invitationSentAt: g.invitationSentAt,
        order: g.order,
        isTest: g.isTest,
      })),
    };
  },
});

export const finishMirror = internalMutation({
  args: { error: v.optional(v.string()), changedCells: v.optional(v.number()) },
  handler: async (ctx, { error, changedCells }) => {
    const s = await ensureSettings(ctx);
    if (error) {
      await ctx.db.patch(s._id, { lastMirrorError: error, mirrorDirty: true });
    } else {
      await ctx.db.patch(s._id, { lastMirrorAt: Date.now(), lastMirrorError: undefined, lastMirrorChangedCells: changedCells });
    }
  },
});

type MirrorOutcome = { changedCells: number; rows: number; written: boolean };

async function mirrorCore(ctx: ActionCtx, opts: { dryRun: boolean; requireEnabled: boolean }): Promise<MirrorOutcome & { skipped?: string }> {
  const snap = await ctx.runMutation(internal.sheet.beginMirror, { dryRun: opts.dryRun });
  if (opts.requireEnabled && !snap.enabled) return { changedCells: 0, rows: 0, written: false, skipped: "disabled" };
  const id = sheetId();
  const desired: MirrorRow[] = buildMirrorRows(snap.guests);
  const current = await readValues(id, a1(SHEET_TAB, `B${FIRST_DATA_ROW}:K`));
  const changedCells = diffCells(current, desired);
  if (opts.dryRun || changedCells === 0) {
    return { changedCells, rows: desired.length, written: false };
  }
  const n = desired.length;
  const lastNeededRow = FIRST_DATA_ROW + Math.max(n, 1) - 1;
  const props = await tabProperties(id, SHEET_TAB);
  if (props.rowCount < lastNeededRow) await appendRows(id, props.sheetId, lastNeededRow - props.rowCount);
  if (n > 0) {
    const b = blocks(desired);
    const end = FIRST_DATA_ROW + n - 1;
    await writeValuesRaw(id, [
      { range: a1(SHEET_TAB, `B${FIRST_DATA_ROW}:E${end}`), values: b.BE },
      { range: a1(SHEET_TAB, `G${FIRST_DATA_ROW}:H${end}`), values: b.GH },
      { range: a1(SHEET_TAB, `J${FIRST_DATA_ROW}:K${end}`), values: b.JK },
    ]);
  }
  // Clear leftovers below, in our columns only.
  const lastUsed = lastUsedRow(current); // 0-based within data
  if (lastUsed >= n) {
    const from = FIRST_DATA_ROW + n;
    const to = FIRST_DATA_ROW + lastUsed;
    await clearRanges(id, [a1(SHEET_TAB, `B${from}:E${to}`), a1(SHEET_TAB, `G${from}:H${to}`), a1(SHEET_TAB, `J${from}:K${to}`)]);
  }
  return { changedCells, rows: n, written: true };
}

function errText(e: unknown): string {
  return (e instanceof Error ? e.message : "خطأ غير معروف").slice(0, 300);
}

/** Scheduled (debounced) run. Only when the mirror is enabled. */
export const runMirror = internalAction({
  args: {},
  handler: async (ctx) => {
    try {
      const r = await mirrorCore(ctx, { dryRun: false, requireEnabled: true });
      if (!r.skipped) await ctx.runMutation(internal.sheet.finishMirror, { changedCells: r.changedCells });
      return r;
    } catch (e) {
      await ctx.runMutation(internal.sheet.finishMirror, { error: errText(e) });
      return { error: errText(e) };
    }
  },
});

export const syncNow = action({
  args: {},
  handler: async (ctx): Promise<MirrorOutcome> => {
    await requireAdmin(ctx);
    const st = await ctx.runQuery(internal.sheet.mirrorEnabledInternal, {});
    if (!st) throw userError("فعّل مزامنة الجدول أولاً");
    try {
      const r = await mirrorCore(ctx, { dryRun: false, requireEnabled: true });
      await ctx.runMutation(internal.sheet.finishMirror, { changedCells: r.changedCells });
      return { changedCells: r.changedCells, rows: r.rows, written: r.written };
    } catch (e) {
      await ctx.runMutation(internal.sheet.finishMirror, { error: errText(e) });
      throw userError(`تعذّرت مزامنة الجدول: ${errText(e)}`);
    }
  },
});

export const dryRun = action({
  args: {},
  handler: async (ctx): Promise<MirrorOutcome> => {
    await requireAdmin(ctx);
    try {
      const r = await mirrorCore(ctx, { dryRun: true, requireEnabled: false });
      return { changedCells: r.changedCells, rows: r.rows, written: false };
    } catch (e) {
      throw userError(`تعذّرت قراءة الجدول: ${errText(e)}`);
    }
  },
});

export const mirrorEnabledInternal = internalQuery({
  args: {},
  handler: async (ctx) => (await readSettings(ctx))?.mirrorEnabled ?? false,
});

/**
 * Dev/lead check, read-only: reads the sheet and compares it with the database
 * (cells, category blocks, phone text, formulas in A2/F2/I2). Run: npx convex run sheet:verifyMirror
 */
export const verifyMirror = internalAction({
  args: {},
  handler: async (ctx) => {
    const snap = await ctx.runMutation(internal.sheet.beginMirror, { dryRun: true });
    const id = sheetId();
    const desired = buildMirrorRows(snap.guests);
    const current = await readValues(id, a1(SHEET_TAB, `B${FIRST_DATA_ROW}:K`));
    const formulas = await readValues(id, a1(SHEET_TAB, "A2:K2"), "FORMULA");
    const row2 = formulas[0] ?? [];
    const isFormula = (x: unknown) => typeof x === "string" && x.startsWith("=");
    const categories = current.slice(0, desired.length).map((r) => String(r[6] ?? ""));
    const gIsText = current.slice(0, desired.length).every((r) => typeof r[5] === "string" && /^05\d{8}$/.test(String(r[5])));
    const booleansAreReal = current.slice(0, desired.length).every((r) => [r[1], r[2], r[3]].every((x) => typeof x === "boolean"));
    const computed = await readValues(id, a1(SHEET_TAB, `A${FIRST_DATA_ROW}:I${FIRST_DATA_ROW + Math.max(desired.length, 1) - 1}`), "FORMATTED_VALUE");
    const formulaColumnsFilled =
      desired.length === 0 || computed.slice(0, desired.length).every((r) => String(r[0] ?? "") !== "" && String(r[5] ?? "") !== "" && String(r[8] ?? "") !== "");
    const props = await tabProperties(id, SHEET_TAB);
    return {
      desiredRows: desired.length,
      sheetRowsWithData: lastUsedRow(current) + 1,
      differingCells: diffCells(current, desired),
      categoriesAreBlocks: categoriesAreBlocks(categories),
      phonesAreText05: gIsText,
      booleansAreReal,
      formulaColumnsFilled,
      gridRowCount: props.rowCount,
      formulaA2: isFormula(row2[0]),
      formulaF2: isFormula(row2[5]),
      formulaI2: isFormula(row2[8]),
    };
  },
});

/** Dev/lead helper: run a real mirror now even when the switch is off (writes only B:E, G:H, J:K). */
export const mirrorOnceInternal = internalAction({
  args: {},
  handler: async (ctx) => {
    const r = await mirrorCore(ctx, { dryRun: false, requireEnabled: false });
    await ctx.runMutation(internal.sheet.finishMirror, { changedCells: r.changedCells });
    return r;
  },
});

// ---------------- import ----------------

export const applyImport = internalMutation({
  args: {
    replace: v.boolean(),
    actorEmail: v.string(),
    guests: v.array(
      v.object({
        row: v.number(),
        name: v.string(),
        phone: v.string(),
        category: v.string(),
        greetingName: v.optional(v.string()),
        notes: v.optional(v.string()),
        invitationSent: v.boolean(),
        rsvp: v.union(v.literal("none"), v.literal("confirmed"), v.literal("declined")),
        order: v.number(),
      }),
    ),
  },
  handler: async (ctx, { replace, actorEmail, guests }) => {
    const existing = await ctx.db
      .query("guests")
      .withIndex("by_isTest", (q) => q.eq("isTest", false))
      .collect();
    if (existing.length > 0 && !replace) {
      throw userError(`يوجد ${existing.length} ضيفاً في التطبيق؛ اختر الاستبدال للاستيراد من جديد`);
    }
    const testPhones = new Set(
      (await ctx.db.query("guests").withIndex("by_isTest", (q) => q.eq("isTest", true)).collect()).map((g) => g.phone),
    );
    const now = Date.now();
    const byPhone = new Map(existing.map((g) => [g.phone, g]));
    const sheetPhones = new Set(guests.map((g) => g.phone));
    let created = 0;
    let updated = 0;
    let removed = 0;
    const skippedRows: number[] = [];

    // 1. Same phone => the same guest: update in place (keeps _id, owner, conversation links, send history).
    //    A matched guest without an owner gets one by the standing rule (a failure rolls the import back).
    const assign = await ownerAssigner(ctx);
    const toCreate: typeof guests = [];
    for (const g of guests) {
      if (testPhones.has(g.phone)) {
        skippedRows.push(g.row);
        continue;
      }
      const old = byPhone.get(g.phone);
      if (!old) {
        toCreate.push(g);
        continue;
      }
      const patch: Partial<Doc<"guests">> = {
        name: g.name,
        category: g.category,
        greetingName: g.greetingName,
        notes: g.notes,
        order: g.order,
        updatedAt: now,
      };
      // RSVP rules as for a fresh import, but only when the sheet says something different.
      if (g.rsvp !== old.rsvp) {
        patch.rsvp = g.rsvp;
        patch.rsvpAt = g.rsvp !== "none" ? now : undefined;
        patch.rsvpSource = g.rsvp !== "none" ? "import" : undefined;
      }
      if (g.invitationSent && old.invitationSentAt === undefined) patch.invitationSentAt = now; // never cleared by an import
      if (!old.assigneeId) patch.assigneeId = await assign.next(g.category);
      await ctx.db.patch(old._id, patch);
      updated++;
    }

    // 2. Guests no longer in the sheet (a changed number counts as removed + new): queued sends blocked, link removed.
    for (const old of existing) {
      if (sheetPhones.has(old.phone)) continue;
      await blockQueuedRows(ctx, old._id);
      const conv = await ctx.db
        .query("conversations")
        .withIndex("by_phone", (q) => q.eq("phone", old.phone))
        .unique();
      if (conv?.guestId === old._id) await ctx.db.patch(conv._id, { guestId: undefined });
      await ctx.db.delete(old._id);
      removed++;
    }

    // 3. New guests, in sheet order, each with an owner by the standing rule.
    for (const g of toCreate) {
      const id = await ctx.db.insert("guests", {
        name: g.name,
        phone: g.phone,
        category: g.category,
        greetingName: g.greetingName,
        notes: g.notes,
        rsvp: g.rsvp,
        rsvpAt: g.rsvp !== "none" ? now : undefined,
        rsvpSource: g.rsvp !== "none" ? "import" : undefined,
        invitationSentAt: g.invitationSent ? now : undefined,
        order: g.order,
        isTest: false,
        assigneeId: await assign.next(g.category),
        source: "import",
        createdAt: now,
        updatedAt: now,
      });
      const conv = await ctx.db
        .query("conversations")
        .withIndex("by_phone", (q) => q.eq("phone", g.phone))
        .unique();
      if (conv) await ctx.db.patch(conv._id, { guestId: id });
      created++;
    }
    const st = await ensureSettings(ctx);
    await ctx.db.patch(st._id, { importedAt: now });
    await audit(ctx, actorEmail, "sheet.import", `${created} جديد، ${updated} محدّث، ${removed} محذوف، تخطّي ${skippedRows.length}`);
    return { created, updated, removed, replaced: updated + removed, skippedRows };
  },
});

type ImportResult = {
  created: number;
  updated: number;
  removed: number;
  replaced: number;
  skippedRows: number[];
  skipped: { row: number; reason: string }[];
};

async function importCore(ctx: ActionCtx, replace: boolean, actorEmail: string): Promise<ImportResult> {
  const rows = await readValues(sheetId(), a1(SHEET_TAB, `B${FIRST_DATA_ROW}:K`));
  const parsed = parseImportRows(rows);
  const r = await ctx.runMutation(internal.sheet.applyImport, { replace, actorEmail, guests: parsed.guests });
  const skipped = [...parsed.skipped, ...r.skippedRows.map((row: number) => ({ row, reason: "testNumber" }))].sort((a, b) => a.row - b.row);
  return { created: r.created, updated: r.updated, removed: r.removed, replaced: r.replaced, skippedRows: skipped.map((s) => s.row), skipped };
}

export const importGuests = action({
  args: { replace: v.boolean() },
  handler: async (ctx, { replace }): Promise<ImportResult> => {
    const me = await requireAdmin(ctx);
    try {
      return await importCore(ctx, replace, me.email);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "";
      // ConvexError from applyImport keeps its Arabic text.
      if ((e as { data?: unknown }).data) throw e;
      throw userError(`تعذّر الاستيراد من الجدول: ${msg.slice(0, 200)}`);
    }
  },
});

/** Same import, runnable by the lead: npx convex run sheet:importGuestsInternal '{"replace":false}' */
export const importGuestsInternal = internalAction({
  args: { replace: v.boolean() },
  handler: async (ctx, { replace }): Promise<ImportResult> => importCore(ctx, replace, "cli"),
});

export const dirtyAndEnabled = internalQuery({
  args: {},
  handler: async (ctx) => {
    const s = await readSettings(ctx);
    return !!s && s.mirrorEnabled && s.mirrorDirty && !(s.mirrorScheduledFor && s.mirrorScheduledFor > Date.now());
  },
});

export const mirrorIfDirty = internalAction({
  args: {},
  handler: async (ctx) => {
    if (!(await ctx.runQuery(internal.sheet.dirtyAndEnabled, {}))) return null;
    await ctx.runAction(internal.sheet.runMirror, {});
    return null;
  },
});

// ---------------- sheet -> app: invitations sent by hand ----------------

export const MANUAL_SEND_NOTE = "أُرسلت الدعوة يدويًا";

export const guestsForCompare = internalQuery({
  args: {},
  handler: async (ctx) => {
    const gs = await ctx.db.query("guests").withIndex("by_isTest", (q) => q.eq("isTest", false)).collect();
    return gs.map((g) => ({ phone: g.phone, sent: g.invitationSentAt !== undefined, rsvp: g.rsvp, name: g.name, greetingName: g.greetingName ?? "", notes: g.notes ?? "", category: g.category }));
  },
});

export const markSentManually = internalMutation({
  args: { phones: v.array(v.string()) },
  handler: async (ctx, { phones }) => {
    const now = Date.now();
    let marked = 0;
    for (const phone of phones) {
      const g = await ctx.db.query("guests").withIndex("by_phone", (q) => q.eq("phone", phone)).unique();
      if (!g || g.isTest || g.invitationSentAt !== undefined) continue;
      const notes = g.notes?.includes(MANUAL_SEND_NOTE) ? g.notes : g.notes?.trim() ? `${g.notes.trim()} · ${MANUAL_SEND_NOTE}` : MANUAL_SEND_NOTE;
      await ctx.db.patch(g._id, { invitationSentAt: now, invitationSentManually: true, notes, updatedAt: now });
      marked++;
    }
    if (marked) {
      await markMirrorDirty(ctx);
      await audit(ctx, "system", "guest.manualSend", `سُجّل إرسال الدعوة يدويًا لـ ${marked} ضيفاً (من الجدول)`);
    }
    return marked;
  },
});

/**
 * Compare the sheet with the app (counts only), and with apply=true take over the «تم الإرسال» ticks the
 * sheet has and the app does not: those guests are marked as sent by hand, with a note. Nothing else is taken
 * from the sheet, and a tick is never removed.
 *   npx convex run sheet:adoptManualSends '{"apply":false}'
 */
export const adoptManualSends = internalAction({
  args: { apply: v.boolean() },
  handler: async (ctx, { apply }) => {
    const rows = await readValues(sheetId(), a1(SHEET_TAB, `B${FIRST_DATA_ROW}:K`));
    const parsed = parseImportRows(rows);
    const db: { phone: string; sent: boolean; rsvp: string; name: string; greetingName: string; notes: string; category: string }[] = await ctx.runQuery(internal.sheet.guestsForCompare, {});
    const byPhone = new Map(db.map((g) => [g.phone, g]));
    const diff = { sheetRows: parsed.guests.length, appGuests: db.length, skippedRows: parsed.skipped.length, onlyInSheet: 0, onlyInApp: 0, sentInSheetOnly: 0, sentInAppOnly: 0, rsvp: 0, name: 0, greetingName: 0, notes: 0, category: 0 };
    const toMark: string[] = [];
    const seen = new Set<string>();
    for (const s of parsed.guests) {
      seen.add(s.phone);
      const g = byPhone.get(s.phone);
      if (!g) {
        diff.onlyInSheet++;
        continue;
      }
      if (s.invitationSent && !g.sent) {
        diff.sentInSheetOnly++;
        toMark.push(s.phone);
      }
      if (!s.invitationSent && g.sent) diff.sentInAppOnly++;
      if (s.rsvp !== g.rsvp) diff.rsvp++;
      if (s.name !== g.name) diff.name++;
      if ((s.greetingName ?? "") !== g.greetingName) diff.greetingName++;
      if ((s.notes ?? "") !== g.notes) diff.notes++;
      if (s.category !== g.category) diff.category++;
    }
    for (const g of db) if (!seen.has(g.phone)) diff.onlyInApp++;
    const marked: number = apply && toMark.length ? await ctx.runMutation(internal.sheet.markSentManually, { phones: toMark }) : 0;
    return { ...diff, apply, marked };
  },
});
