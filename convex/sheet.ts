// Google Sheet import and mirror. Columns A, H and K hold array formulas and are
// never written or cleared: every write targets B:G, I:J or L:M only (layout: lib/mirror.ts).
import { v } from "convex/values";
import { action, internalAction, internalQuery, query } from "./_generated/server";
import { internalMutation, mutation } from "./functions";
import { internal } from "./_generated/api";
import type { ActionCtx } from "./_generated/server";
import { requireAdmin, requireStaff } from "./lib/access";
import { userError } from "./lib/errors";
import { a1, appendRows, batchUpdate, clearRanges, gridData, readValues, sheetsConfigured, tabProperties, writeValuesRaw } from "./lib/google";
import {
  blocks,
  buildMirrorRows,
  categoriesAreBlocks,
  COL,
  decodeWritten,
  diffCells,
  encodeWritten,
  FIRST_DATA_ROW,
  LAST_COLUMN,
  lastUsedRow,
  planDelta,
  planTicks,
  positionHash,
  rowHash,
  rowSignature,
  rowsWithGuests,
  SHEET_TAB,
  withTickPlan,
  writtenFrom,
  type MirrorGuest,
  type MirrorRow,
} from "./lib/mirror";
import { MARK, refreshSentMarks, SENT_PURPOSES } from "./lib/sentMarks";
import { parseImportRows } from "./lib/sheetImport";
import { ownerAssigner } from "./lib/assignees";
import { blockQueuedRows } from "./guests";
import type { Doc } from "./_generated/dataModel";
import { audit, defaultSettings, ensureMirrorState, ensureSettings, markMirrorDirty, readMirrorState, readSettings } from "./lib/store";

function sheetId(): string {
  const id = process.env.SHEET_ID;
  if (!id) throw userError("معرّف الجدول غير مضبوط في الخادم");
  return id;
}

/** Every range of guest rows we read: B..M from the first data row. */
const DATA_RANGE = `B${FIRST_DATA_ROW}:${LAST_COLUMN}`;

export const LAYOUT_MISMATCH = "أعمدة الجدول لا تطابق الترتيب المتوقع (عمودا «تم إرسال التأكيد» و«تم إرسال التذكير» بعد «تم الإرسال»)؛ لم يُقرأ ولم يُكتب شيء";

/**
 * Which arrangement of columns a tab has, told from where row 2 holds its array formulas (so a renamed
 * header changes nothing): "new" = A, H, K (with the two later "sent" columns), "old" = A, F, I.
 */
async function tabLayout(id: string, tab: string = SHEET_TAB): Promise<"new" | "old" | "unknown"> {
  const row2 = (await readValues(id, a1(tab, "A2:M2"), "FORMULA"))[0] ?? [];
  const f = (i: number) => typeof row2[i] === "string" && (row2[i] as string).startsWith("=");
  if (f(0) && f(7) && f(10) && !f(5) && !f(8)) return "new";
  if (f(0) && f(5) && f(8) && !f(7) && !f(10)) return "old";
  return "unknown";
}

/** Nothing is read into the app or written to the sheet unless the columns are where the code expects them. */
async function requireLayout(id: string) {
  if ((await tabLayout(id)) !== "new") throw new Error(LAYOUT_MISMATCH);
}

export const status = query({
  args: {},
  handler: async (ctx) => {
    await requireStaff(ctx);
    const s = (await readSettings(ctx)) ?? defaultSettings();
    // The bookkeeping lives in mirrorState (legacy values on the settings row until the first run).
    const m = await readMirrorState(ctx);
    return {
      configured: sheetsConfigured(),
      mirrorEnabled: s.mirrorEnabled,
      mirrorDirty: m ? m.dirty : (s.mirrorDirty ?? false),
      mirrorScheduledFor: m ? m.scheduledFor : s.mirrorScheduledFor,
      lastMirrorAt: m ? m.lastAt : s.lastMirrorAt,
      lastMirrorError: m ? m.lastError : s.lastMirrorError,
      lastMirrorChangedCells: m ? m.lastChangedCells : s.lastMirrorChangedCells,
      importedAt: s.importedAt,
    };
  },
});

export const setMirrorEnabled = mutation({
  args: { on: v.boolean() },
  handler: async (ctx, { on }) => {
    const me = await requireAdmin(ctx);
    const s = await ensureSettings(ctx);
    await ctx.db.patch(s._id, { mirrorEnabled: on });
    if (!on) {
      const m = await ensureMirrorState(ctx);
      if (m.scheduledFor !== undefined) await ctx.db.patch(m._id, { scheduledFor: undefined });
    }
    await audit(ctx, me.email, on ? "mirror.on" : "mirror.off", on ? "تفعيل مزامنة الجدول" : "إيقاف مزامنة الجدول");
    if (on) await markMirrorDirty(ctx);
    return null;
  },
});

// ---------------- mirror ----------------

function mirrorGuest(g: Doc<"guests">) {
  return {
    id: g._id,
    name: g.name,
    phone: g.phone,
    category: g.category,
    greetingName: g.greetingName,
    notes: g.notes,
    rsvp: g.rsvp,
    invitationSentAt: g.invitationSentAt,
    rsvpSentAt: g.rsvpSentAt,
    rsvpSentManually: g.rsvpSentManually,
    rsvpSheetUntick: g.rsvpSheetUntick,
    reminderSentAt: g.reminderSentAt,
    reminderSentManually: g.reminderSentManually,
    reminderSheetUntick: g.reminderSheetUntick,
    order: g.order,
    isTest: g.isTest,
  };
}
type SnapGuest = ReturnType<typeof mirrorGuest>;

/** Changes this close to a run's start may still be committing: the next run looks at them again. */
const MIRROR_MARGIN_MS = 10_000;
/** A delta run needs every deletion since its cursor (tombstones are kept 8 days). */
const MIRROR_MAX_DELTA_MS = 6 * 24 * 60 * 60 * 1000;

/**
 * Snapshot for a mirror run. A real run also clears the dirty flag first, so edits made during the run
 * re-mark it. A delta snapshot holds only the guests changed since the last run and what that run wrote;
 * a full one holds every guest.
 */
export const beginMirror = internalMutation({
  args: { dryRun: v.boolean(), full: v.optional(v.boolean()) },
  handler: async (ctx, { dryRun, full }) => {
    const s = await ensureSettings(ctx);
    const m = dryRun ? await readMirrorState(ctx) : await ensureMirrorState(ctx);
    if (!dryRun && m) await ctx.db.patch(m._id, { dirty: false, scheduledFor: undefined });
    const now = Date.now();
    const cursor = now - MIRROR_MARGIN_MS;
    const since = m?.cursor;
    const written = since !== undefined && !full ? await ctx.db.query("mirrorRows").first() : null;
    const deleted =
      since !== undefined &&
      (await ctx.db
        .query("syncTombstones")
        .withIndex("by_table_syncAt", (q) => q.eq("table", "guests").gt("syncAt", since))
        .first()) !== null;
    if (written && since !== undefined && now - since < MIRROR_MAX_DELTA_MS && !deleted) {
      const changed = await ctx.db
        .query("guests")
        .withIndex("by_syncAt", (q) => q.gt("syncAt", since))
        .collect();
      return { enabled: s.mirrorEnabled, mode: "delta" as const, guests: changed.filter((g) => !g.isTest).map(mirrorGuest), written: written.rows, cursor };
    }
    const guests = await ctx.db
      .query("guests")
      .withIndex("by_isTest", (q) => q.eq("isTest", false))
      .collect();
    return { enabled: s.mirrorEnabled, mode: "full" as const, guests: guests.map(mirrorGuest), written: "", cursor };
  },
});

/** The guests of these numbers (non-test), for a delta run's rows edited by hand. */
export const guestsByPhones = internalQuery({
  args: { phones: v.array(v.string()) },
  handler: async (ctx, { phones }) => {
    const out: SnapGuest[] = [];
    for (const phone of phones) {
      const g = await ctx.db
        .query("guests")
        .withIndex("by_phone", (q) => q.eq("phone", phone))
        .unique();
      if (g && !g.isTest) out.push(mirrorGuest(g));
    }
    return out;
  },
});

export const finishMirror = internalMutation({
  args: {
    error: v.optional(v.string()),
    changedCells: v.optional(v.number()),
    /** What this run left in the sheet, and the cursor it read up to (a dry or failed run stores nothing). */
    written: v.optional(v.string()),
    cursor: v.optional(v.number()),
  },
  handler: async (ctx, { error, changedCells, written, cursor }) => {
    const m = await ensureMirrorState(ctx);
    if (error) {
      // What the sheet holds now is unknown: the next run is a full one.
      await ctx.db.patch(m._id, { lastError: error, dirty: true, cursor: undefined });
      return;
    }
    await ctx.db.patch(m._id, { lastAt: Date.now(), lastError: undefined, lastChangedCells: changedCells, ...(cursor !== undefined && written !== undefined ? { cursor } : {}) });
    if (written === undefined) return;
    const row = await ctx.db.query("mirrorRows").first();
    if (!row) await ctx.db.insert("mirrorRows", { rows: written });
    else if (row.rows !== written) await ctx.db.patch(row._id, { rows: written });
  },
});

type MirrorOutcome = { changedCells: number; rows: number; written: boolean };
type MirrorResult = MirrorOutcome & { skipped?: string; state?: { written: string; cursor: number } };
type Snap = { enabled: boolean; mode: "delta" | "full"; guests: SnapGuest[]; written: string; cursor: number };
type Cell = string | number | boolean | null | undefined;

/**
 * A delta run: look again only at the guests changed since the last run and the rows edited by hand
 * since, and write only the rows that differ. Null when it has to be a full run (lib/mirror.ts planDelta).
 */
async function deltaMirror(ctx: ActionCtx, id: string, current: Cell[][], snap: Snap, dryRun: boolean): Promise<MirrorResult | null> {
  const written = decodeWritten(snap.written);
  const plan = planDelta(current, written, snap.guests);
  if ("full" in plan) return null;
  const known = new Map(snap.guests.map((g) => [g.phone, g]));
  const missing = plan.edited.filter((p) => !known.has(p));
  if (missing.length > 0) for (const g of await ctx.runQuery(internal.sheet.guestsByPhones, { phones: missing })) known.set(g.phone, g);
  // A row edited by hand whose guest is gone (or is now a test guest): a full run sorts it out.
  if (plan.edited.some((p) => !known.has(p))) return null;
  const rowsOf = (gs: SnapGuest[]) => gs.map((g) => current[plan.rowOf.get(g.phone)!] ?? []);
  let guests = [...known.values()];
  const ticks = planTicks(rowsOf(guests), guests);
  guests = withTickPlan(guests, ticks);
  if (!dryRun && ticks.adopt.length + ticks.release.length > 0) {
    await ctx.runMutation(internal.sheet.applySheetTicks, ticks);
    guests = await ctx.runQuery(internal.sheet.guestsByPhones, { phones: guests.map((g) => g.phone) });
    if (guests.length !== known.size) return null;
  }
  const byPhone = new Map(written.map((w, i) => [w.phone, i]));
  const ranges: Parameters<typeof writeValuesRaw>[1] = [];
  let changedCells = 0;
  for (const g of guests) {
    // planDelta checked that the guest keeps its place: only the row's cells can change.
    if (positionHash(g) !== written[byPhone.get(g.phone)!].pos) return null;
    const i = plan.rowOf.get(g.phone)!;
    const row = buildMirrorRows([g])[0];
    const diff = diffCells([current[i] ?? []], [row]);
    written[byPhone.get(g.phone)!] = { ...written[byPhone.get(g.phone)!], row: rowHash(rowSignature(row)) };
    if (diff === 0) continue;
    changedCells += diff;
    const r = FIRST_DATA_ROW + i;
    const b = blocks([row]);
    ranges.push(
      { range: a1(SHEET_TAB, `B${r}:G${r}`), values: b.BG },
      { range: a1(SHEET_TAB, `I${r}:J${r}`), values: b.IJ },
      { range: a1(SHEET_TAB, `L${r}:M${r}`), values: b.LM },
    );
  }
  if (dryRun) return { changedCells, rows: written.length, written: false };
  if (ranges.length > 0) await writeValuesRaw(id, ranges);
  const withdrawn = guests.filter((g) => g.rsvpSheetUntick || g.reminderSheetUntick).map((g) => g.id);
  if (withdrawn.length > 0) await ctx.runMutation(internal.sheet.clearSheetUnticks, { ids: withdrawn });
  return { changedCells, rows: written.length, written: changedCells > 0, state: { written: encodeWritten(written), cursor: snap.cursor } };
}

async function mirrorCore(ctx: ActionCtx, opts: { dryRun: boolean; requireEnabled: boolean; full?: boolean }): Promise<MirrorResult> {
  let snap: Snap = await ctx.runMutation(internal.sheet.beginMirror, { dryRun: opts.dryRun, full: opts.full });
  if (opts.requireEnabled && !snap.enabled) return { changedCells: 0, rows: 0, written: false, skipped: "disabled" };
  const id = sheetId();
  await requireLayout(id);
  const current = await readValues(id, a1(SHEET_TAB, DATA_RANGE));
  if (snap.mode === "delta") {
    const r = await deltaMirror(ctx, id, current, snap, opts.dryRun);
    if (r) return r;
    snap = await ctx.runMutation(internal.sheet.beginMirror, { dryRun: true, full: true });
  }
  // The two later "sent" columns can be ticked by hand: those ticks are taken over before anything is written.
  const plan = planTicks(current, snap.guests);
  let guests: MirrorGuest[] = withTickPlan(snap.guests, plan);
  let cursor = snap.cursor;
  if (!opts.dryRun && plan.adopt.length + plan.release.length > 0) {
    await ctx.runMutation(internal.sheet.applySheetTicks, plan);
    const again = await ctx.runMutation(internal.sheet.beginMirror, { dryRun: true, full: true });
    guests = again.guests;
    cursor = again.cursor;
  }
  const sorted = rowsWithGuests(guests);
  const desired: MirrorRow[] = sorted.map((x) => x.row);
  const changedCells = diffCells(current, desired);
  const n = desired.length;
  if (opts.dryRun) return { changedCells, rows: n, written: false };
  if (changedCells > 0) {
    const lastNeededRow = FIRST_DATA_ROW + Math.max(n, 1) - 1;
    const props = await tabProperties(id, SHEET_TAB);
    if (props.rowCount < lastNeededRow) await appendRows(id, props.sheetId, lastNeededRow - props.rowCount);
    if (n > 0) {
      const b = blocks(desired);
      const end = FIRST_DATA_ROW + n - 1;
      await writeValuesRaw(id, [
        { range: a1(SHEET_TAB, `B${FIRST_DATA_ROW}:G${end}`), values: b.BG },
        { range: a1(SHEET_TAB, `I${FIRST_DATA_ROW}:J${end}`), values: b.IJ },
        { range: a1(SHEET_TAB, `L${FIRST_DATA_ROW}:M${end}`), values: b.LM },
      ]);
    }
    // Clear leftovers below, in our columns only.
    const lastUsed = lastUsedRow(current); // 0-based within data
    if (lastUsed >= n) {
      const from = FIRST_DATA_ROW + n;
      const to = FIRST_DATA_ROW + lastUsed;
      await clearRanges(id, [a1(SHEET_TAB, `B${from}:G${to}`), a1(SHEET_TAB, `I${from}:J${to}`), a1(SHEET_TAB, `L${from}:M${to}`)]);
    }
  }
  // The ticks the app withdrew (a message WhatsApp reported as failed) are out of the sheet now.
  const withdrawn = snap.guests.filter((g) => g.rsvpSheetUntick || g.reminderSheetUntick).map((g) => g.id);
  if (withdrawn.length > 0) await ctx.runMutation(internal.sheet.clearSheetUnticks, { ids: withdrawn });
  return { changedCells, rows: n, written: changedCells > 0, state: { written: encodeWritten(writtenFrom(sorted)), cursor } };
}

const vTick = v.object({ phone: v.string(), purpose: v.union(v.literal("rsvp"), v.literal("reminder")) });
const TICK_NAME = { rsvp: "رسالة التأكيد", reminder: "رسالة التذكير" } as const;

/** Take over the ticks a person changed in the sheet's two later "sent" columns (lib/mirror.ts planTicks). */
export const applySheetTicks = internalMutation({
  args: { adopt: v.array(vTick), release: v.array(vTick) },
  handler: async (ctx, { adopt, release }) => {
    const now = Date.now();
    const byPhone = (phone: string) => ctx.db.query("guests").withIndex("by_phone", (q) => q.eq("phone", phone)).unique();
    const adopted = { rsvp: 0, reminder: 0 };
    const released = { rsvp: 0, reminder: 0 };
    for (const { phone, purpose } of adopt) {
      const g = await byPhone(phone);
      const f = MARK[purpose];
      if (!g || g.isTest || g[f.at] !== undefined || g[f.untick]) continue;
      await ctx.db.patch(g._id, { [f.at]: now, [f.manual]: true, updatedAt: now });
      adopted[purpose]++;
    }
    for (const { phone, purpose } of release) {
      const g = await byPhone(phone);
      const f = MARK[purpose];
      if (!g || !g[f.manual]) continue;
      await ctx.db.patch(g._id, { [f.at]: undefined, [f.manual]: undefined, updatedAt: now });
      // A message of the app's own that reached the guest keeps the mark (and the tick comes back).
      const fresh = await ctx.db.get(g._id);
      if (fresh) await refreshSentMarks(ctx, fresh, now);
      released[purpose]++;
    }
    for (const p of SENT_PURPOSES) {
      if (adopted[p]) await audit(ctx, "system", "guest.manualSend", `سُجّل إرسال ${TICK_NAME[p]} يدويًا لـ ${adopted[p]} ضيفاً (من الجدول)`);
      if (released[p]) await audit(ctx, "system", "guest.manualSend", `أُزيلت علامة إرسال ${TICK_NAME[p]} يدويًا عن ${released[p]} ضيفاً (من الجدول)`);
    }
    return { adopted, released };
  },
});

export const clearSheetUnticks = internalMutation({
  args: { ids: v.array(v.id("guests")) },
  handler: async (ctx, { ids }) => {
    for (const id of ids) {
      const g = await ctx.db.get(id);
      if (g && (g.rsvpSheetUntick || g.reminderSheetUntick)) await ctx.db.patch(id, { rsvpSheetUntick: undefined, reminderSheetUntick: undefined });
    }
    return null;
  },
});

function errText(e: unknown): string {
  return (e instanceof Error ? e.message : "خطأ غير معروف").slice(0, 300);
}

/** Scheduled (debounced) run. Only when the mirror is enabled. */
export const runMirror = internalAction({
  args: {},
  handler: async (ctx) => {
    try {
      const r = await mirrorCore(ctx, { dryRun: false, requireEnabled: true });
      if (!r.skipped) await ctx.runMutation(internal.sheet.finishMirror, { changedCells: r.changedCells, ...r.state });
      return { changedCells: r.changedCells, rows: r.rows, written: r.written, skipped: r.skipped };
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
      // Asked for by hand: a full run (it also takes over hand ticks anywhere in the sheet).
      const r = await mirrorCore(ctx, { dryRun: false, requireEnabled: true, full: true });
      await ctx.runMutation(internal.sheet.finishMirror, { changedCells: r.changedCells, ...r.state });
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
      const r = await mirrorCore(ctx, { dryRun: true, requireEnabled: false, full: true });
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
 * (cells, category blocks, phone text, formulas in A2/H2/K2). Run: npx convex run sheet:verifyMirror
 */
export const verifyMirror = internalAction({
  args: {},
  handler: async (ctx) => {
    const id = sheetId();
    const layout = await tabLayout(id);
    if (layout !== "new") return { layout };
    const snap = await ctx.runMutation(internal.sheet.beginMirror, { dryRun: true, full: true });
    const current = await readValues(id, a1(SHEET_TAB, DATA_RANGE));
    const plan = planTicks(current, snap.guests);
    const desired = buildMirrorRows(withTickPlan(snap.guests, plan));
    const formulas = await readValues(id, a1(SHEET_TAB, `A2:${LAST_COLUMN}2`), "FORMULA");
    const row2 = formulas[0] ?? [];
    const isFormula = (x: unknown) => typeof x === "string" && x.startsWith("=");
    const rows = current.slice(0, desired.length);
    const categories = rows.map((r) => String(r[COL.J] ?? ""));
    const phonesAreText05 = rows.every((r) => typeof r[COL.I] === "string" && /^05\d{8}$/.test(String(r[COL.I])));
    const booleansAreReal = rows.every((r) => [r[COL.C], r[COL.D], r[COL.E], r[COL.F], r[COL.G]].every((x) => typeof x === "boolean"));
    // A..K as shown: the three formula columns (A = 0, H = 7, K = 10) must have filled every guest row.
    const computed = await readValues(id, a1(SHEET_TAB, `A${FIRST_DATA_ROW}:K${FIRST_DATA_ROW + Math.max(desired.length, 1) - 1}`), "FORMATTED_VALUE");
    const formulaColumnsFilled =
      desired.length === 0 || computed.slice(0, desired.length).every((r) => String(r[0] ?? "") !== "" && String(r[7] ?? "") !== "" && String(r[10] ?? "") !== "");
    const props = await tabProperties(id, SHEET_TAB);
    return {
      layout,
      desiredRows: desired.length,
      sheetRowsWithData: lastUsedRow(current) + 1,
      differingCells: diffCells(current, desired),
      ticksToAdopt: plan.adopt.length,
      ticksToRelease: plan.release.length,
      categoriesAreBlocks: categoriesAreBlocks(categories),
      phonesAreText05,
      booleansAreReal,
      formulaColumnsFilled,
      gridRowCount: props.rowCount,
      gridColumnCount: props.columnCount,
      formulaA2: isFormula(row2[0]),
      formulaH2: isFormula(row2[7]),
      formulaK2: isFormula(row2[10]),
    };
  },
});

/** Dev/lead helper: run a real mirror now even when the switch is off (writes only B:G, I:J, L:M). */
export const mirrorOnceInternal = internalAction({
  args: {},
  handler: async (ctx) => {
    const r = await mirrorCore(ctx, { dryRun: false, requireEnabled: false, full: true });
    await ctx.runMutation(internal.sheet.finishMirror, { changedCells: r.changedCells, ...r.state });
    return { changedCells: r.changedCells, rows: r.rows, written: r.written };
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
        rsvpSent: v.optional(v.boolean()),
        reminderSent: v.optional(v.boolean()),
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
      // The two later message types: a tick the sheet has and the app does not was made by hand.
      if (g.rsvpSent && old.rsvpSentAt === undefined && !old.rsvpSheetUntick) Object.assign(patch, { rsvpSentAt: now, rsvpSentManually: true });
      if (g.reminderSent && old.reminderSentAt === undefined && !old.reminderSheetUntick) Object.assign(patch, { reminderSentAt: now, reminderSentManually: true });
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
        ...(g.rsvpSent ? { rsvpSentAt: now, rsvpSentManually: true } : {}),
        ...(g.reminderSent ? { reminderSentAt: now, reminderSentManually: true } : {}),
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
  await requireLayout(sheetId());
  const rows = await readValues(sheetId(), a1(SHEET_TAB, DATA_RANGE));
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
    const m = await readMirrorState(ctx);
    const dirty = m ? m.dirty : !!s?.mirrorDirty;
    const scheduledFor = m ? m.scheduledFor : s?.mirrorScheduledFor;
    return !!s && s.mirrorEnabled && dirty && !(scheduledFor && scheduledFor > Date.now());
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
    await requireLayout(sheetId());
    const rows = await readValues(sheetId(), a1(SHEET_TAB, DATA_RANGE));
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

// ---------------- layout ----------------

/** Read-only: a tab's rows 1-2 in full, and of the first guest rows only the kind of each cell (never a name or a number). */
async function describeTab(id: string, tab: string) {
  const json = await gridData(id, a1(tab, "A1:Z4"));
  const sheet = (json.sheets ?? []).find((s: any) => s.properties?.title === tab); // eslint-disable-line @typescript-eslint/no-explicit-any
  const data = sheet?.data?.[0] ?? {};
  const rows = (data.rowData ?? []).map((r: any, i: number) => // eslint-disable-line @typescript-eslint/no-explicit-any
    (r.values ?? []).map((c: any) => { // eslint-disable-line @typescript-eslint/no-explicit-any
      const v = c.userEnteredValue ?? {};
      const kind = v.formulaValue !== undefined ? "formula" : v.boolValue !== undefined ? "bool" : v.numberValue !== undefined ? "number" : v.stringValue !== undefined ? "text" : "";
      return {
        kind,
        value: i < 2 || kind === "formula" ? (v.formulaValue ?? v.stringValue ?? v.numberValue ?? v.boolValue) : undefined,
        shown: i < 2 ? c.formattedValue : undefined,
        validation: c.dataValidation?.condition?.type,
        format: c.userEnteredFormat,
      };
    }),
  );
  return {
    properties: sheet?.properties,
    merges: sheet?.merges,
    protectedRanges: sheet?.protectedRanges,
    conditionalFormats: sheet?.conditionalFormats,
    basicFilter: sheet?.basicFilter,
    columns: data.columnMetadata,
    rows,
  };
}

/** Dev/lead check, read-only. Run: npx convex run sheet:layoutInternal */
export const layoutInternal = internalAction({
  args: {},
  handler: async () => ({ layout: await tabLayout(sheetId()), ...(await describeTab(sheetId(), SHEET_TAB)) }),
});

export const SENT_HEADERS = { rsvp: "تم إرسال التأكيد", reminder: "تم إرسال التذكير" } as const;

/**
 * The one-time change from the old column order to the new one: two tick columns right after
 * «تم الإرسال» (C), which itself is not touched. Inserting inside the grid lets Google move every
 * formula, filter, protection and colour rule along; only the new columns' own header, counter,
 * tick boxes and width are set here.
 */
function sentColumnRequests(tabId: number, rowCount: number): unknown[] {
  const columns = { sheetId: tabId, startColumnIndex: 3, endColumnIndex: 5 }; // D:E
  const counter = (col: string) => ({ userEnteredValue: { formulaValue: `=COUNTIFS(B3:B,"<>",${col}3:${col},TRUE)` } });
  const header = (text: string) => ({ userEnteredValue: { stringValue: text } });
  return [
    { insertDimension: { range: { sheetId: tabId, dimension: "COLUMNS", startIndex: 3, endIndex: 5 }, inheritFromBefore: true } },
    {
      updateCells: {
        range: { ...columns, startRowIndex: 0, endRowIndex: 2 },
        rows: [{ values: [counter("D"), counter("E")] }, { values: [header(SENT_HEADERS.rsvp), header(SENT_HEADERS.reminder)] }],
        fields: "userEnteredValue",
      },
    },
    { setDataValidation: { range: { ...columns, startRowIndex: FIRST_DATA_ROW - 1, endRowIndex: rowCount }, rule: { condition: { type: "BOOLEAN" }, strict: true } } },
    { updateDimensionProperties: { range: { sheetId: tabId, dimension: "COLUMNS", startIndex: 3, endIndex: 5 }, properties: { pixelSize: 96 }, fields: "pixelSize" } },
  ];
}

/** Real FALSE values in the new tick boxes of every guest row, so a filter on "not ticked" finds them all. */
async function fillNewTicks(id: string, tab: string): Promise<number> {
  const names = await readValues(id, a1(tab, `B${FIRST_DATA_ROW}:B`));
  if (names.length === 0) return 0;
  await writeValuesRaw(id, [{ range: a1(tab, `D${FIRST_DATA_ROW}:E${FIRST_DATA_ROW + names.length - 1}`), values: names.map(() => [false, false]) }]);
  return names.length;
}

/**
 * Add the two later "sent" columns to the sheet. With apply=false the change is rehearsed on a
 * temporary copy of the tab (made, changed, described, deleted) and the real tab is not touched.
 *   npx convex run sheet:addSentColumnsInternal '{"apply":false}'
 */
export const addSentColumnsInternal = internalAction({
  args: { apply: v.boolean() },
  handler: async (_ctx, { apply }) => {
    const id = sheetId();
    const before = await tabLayout(id);
    if (before === "new") return { layout: before, changed: false };
    if (before !== "old") throw new Error("sheet: the tab has neither the old nor the new column order; nothing was changed");
    const props = await tabProperties(id, SHEET_TAB);
    if (apply) {
      await batchUpdate(id, sentColumnRequests(props.sheetId, props.rowCount));
      const rows = await fillNewTicks(id, SHEET_TAB);
      return { layout: await tabLayout(id), changed: true, rows, after: await describeTab(id, SHEET_TAB) };
    }
    const copyName = `${SHEET_TAB} (تجربة الأعمدة)`;
    const replies = await batchUpdate(id, [{ duplicateSheet: { sourceSheetId: props.sheetId, newSheetName: copyName } }]);
    const copyId: number = replies[0]?.duplicateSheet?.properties?.sheetId;
    try {
      await batchUpdate(id, sentColumnRequests(copyId, props.rowCount));
      const rows = await fillNewTicks(id, copyName);
      return { layout: before, changed: false, rehearsal: { layout: await tabLayout(id, copyName), rows, after: await describeTab(id, copyName) } };
    } finally {
      await batchUpdate(id, [{ deleteSheet: { sheetId: copyId } }]);
    }
  },
});
