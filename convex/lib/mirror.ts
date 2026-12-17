// Pure sheet mirror logic. Tab "المدعوون": row 1 counters, row 2 headers, data from row 3.
// Columns: A م · B الاسم · C تم الإرسال · D تم إرسال التأكيد · E تم إرسال التذكير · F أكّد الحضور ·
// G اعتذر · H واتساب · I رقم الجوال · J الفئة · K الحالة · L الاسم في الرسالة · M ملاحظات.
// We own B:G, I:J, L:M only. A, H and K hold array formulas and are never written or cleared.
import { categoryIndex } from "./categories";
import { stableHash } from "./hash";
import { normalizeSaudiMobile, toLocalForm } from "./phone";
import { MARK, SENT_PURPOSES, type SentPurpose } from "./sentMarks";

export const SHEET_TAB = "المدعوون";
export const FIRST_DATA_ROW = 3;
/** The last column of the tab; every read of guest rows is B..LAST_COLUMN. */
export const LAST_COLUMN = "M";

export type MirrorGuest = {
  name: string;
  phone: string;
  category: string;
  greetingName?: string;
  notes?: string;
  rsvp: "none" | "confirmed" | "declined";
  invitationSentAt?: number;
  rsvpSentAt?: number;
  rsvpSentManually?: boolean;
  rsvpSheetUntick?: boolean;
  reminderSentAt?: number;
  reminderSentManually?: boolean;
  reminderSheetUntick?: boolean;
  order: number;
  isTest: boolean;
};

/** One sheet row, columns B..M without A/H/K. */
export type MirrorRow = {
  B: string; // الاسم
  C: boolean; // تم الإرسال (الدعوة)
  D: boolean; // تم إرسال التأكيد
  E: boolean; // تم إرسال التذكير
  F: boolean; // أكّد الحضور
  G: boolean; // اعتذر
  I: string; // رقم الجوال 05XXXXXXXX
  J: string; // الفئة
  L: string; // الاسم في الرسالة
  M: string; // ملاحظات
};

export function sortForSheet<T extends { category: string; order: number; name: string }>(guests: T[]): T[] {
  return [...guests].sort(
    (a, b) =>
      categoryIndex(a.category) - categoryIndex(b.category) ||
      a.order - b.order ||
      a.name.localeCompare(b.name, "ar"),
  );
}

export function buildMirrorRows(guests: MirrorGuest[]): MirrorRow[] {
  return sortForSheet(guests.filter((g) => !g.isTest)).map((g) => ({
    B: g.name,
    C: g.invitationSentAt !== undefined,
    D: g.rsvpSentAt !== undefined,
    E: g.reminderSentAt !== undefined,
    F: g.rsvp === "confirmed",
    G: g.rsvp === "declined",
    I: toLocalForm(g.phone),
    J: g.category,
    L: g.greetingName ?? "",
    M: g.notes ?? "",
  }));
}

export function blocks(rows: MirrorRow[]) {
  return {
    BG: rows.map((r) => [r.B, r.C, r.D, r.E, r.F, r.G]),
    IJ: rows.map((r) => [r.I, r.J]),
    LM: rows.map((r) => [r.L, r.M]),
  };
}

type Cell = string | number | boolean | null | undefined;

/** Normalise a cell read with valueRenderOption=UNFORMATTED_VALUE for comparison. */
function norm(v: Cell, kind: "text" | "bool"): string {
  if (kind === "bool") return v === true || v === "TRUE" || v === "true" ? "1" : "";
  if (v === null || v === undefined) return "";
  return String(v);
}

/** idx = position inside a B:M row array (B=0 ... M=11). */
export const COL = { B: 0, C: 1, D: 2, E: 3, F: 4, G: 5, H: 6, I: 7, J: 8, K: 9, L: 10, M: 11 } as const;

const LAYOUT: { col: keyof MirrorRow; idx: number; kind: "text" | "bool" }[] = [
  { col: "B", idx: COL.B, kind: "text" },
  { col: "C", idx: COL.C, kind: "bool" },
  { col: "D", idx: COL.D, kind: "bool" },
  { col: "E", idx: COL.E, kind: "bool" },
  { col: "F", idx: COL.F, kind: "bool" },
  { col: "G", idx: COL.G, kind: "bool" },
  { col: "I", idx: COL.I, kind: "text" },
  { col: "J", idx: COL.J, kind: "text" },
  { col: "L", idx: COL.L, kind: "text" },
  { col: "M", idx: COL.M, kind: "text" },
];

/** Where each later message type has its tick, inside a B:M row array. */
export const SENT_TICK: Record<SentPurpose, number> = { rsvp: COL.D, reminder: COL.E };

export type TickChange = { phone: string; purpose: SentPurpose };
/**
 * The ticks of the two later message types that a person changed in the sheet (guests are matched by
 * phone, so a sorted or filtered sheet reads the same):
 *   adopt    ticked in the sheet, not sent according to the app, and not a tick of the app's own that
 *            it has since withdrawn: the message was sent by hand
 *   release  a tick made by hand that is no longer in the sheet
 */
export function planTicks(current: Cell[][], guests: MirrorGuest[]): { adopt: TickChange[]; release: TickChange[] } {
  const sheet = new Map<string, Record<SentPurpose, boolean>>();
  for (const row of current) {
    const raw = row[COL.I];
    const phone = normalizeSaudiMobile(typeof raw === "number" ? String(raw) : norm(raw, "text"));
    if (!phone) continue;
    const seen = sheet.get(phone) ?? { rsvp: false, reminder: false };
    for (const p of SENT_PURPOSES) seen[p] = seen[p] || norm(row[SENT_TICK[p]], "bool") === "1";
    sheet.set(phone, seen);
  }
  const adopt: TickChange[] = [];
  const release: TickChange[] = [];
  for (const g of guests) {
    const ticks = !g.isTest && sheet.get(g.phone);
    if (!ticks) continue;
    for (const p of SENT_PURPOSES) {
      const f = MARK[p];
      const sent = g[f.at] !== undefined;
      if (ticks[p] && !sent && !g[f.untick]) adopt.push({ phone: g.phone, purpose: p });
      if (!ticks[p] && sent && g[f.manual]) release.push({ phone: g.phone, purpose: p });
    }
  }
  return { adopt, release };
}

/** The guests as they will be once a tick plan is applied (for a dry run, which writes nothing). */
export function withTickPlan<T extends MirrorGuest>(guests: T[], plan: { adopt: TickChange[]; release: TickChange[] }): T[] {
  const key = (c: TickChange) => `${c.phone}:${c.purpose}`;
  const adopt = new Set(plan.adopt.map(key));
  const release = new Set(plan.release.map(key));
  return guests.map((g) => {
    const next = { ...g };
    for (const p of SENT_PURPOSES) {
      if (adopt.has(`${g.phone}:${p}`)) next[MARK[p].at] = 1;
      if (release.has(`${g.phone}:${p}`)) next[MARK[p].at] = undefined;
    }
    return next;
  });
}

/**
 * Count the cells in our columns that differ between what the sheet has now
 * (rows of B..M from row 3) and what the mirror would write. Rows below the
 * desired ones count as changes when they hold anything in our columns
 * (they would be cleared). The phone compares as text, so a number 501234567 in
 * the sheet counts as a change (it would be rewritten as text 0501234567).
 */
export function diffCells(current: Cell[][], desired: MirrorRow[]): number {
  let changed = 0;
  const n = Math.max(current.length, desired.length);
  for (let i = 0; i < n; i++) {
    const row = current[i] ?? [];
    const want = desired[i];
    for (const { col, idx, kind } of LAYOUT) {
      const have = norm(row[idx], kind);
      const target = want ? norm(want[col] as Cell, kind) : "";
      if (kind === "text" && col === "I" && typeof row[idx] === "number" && want) {
        changed++;
        continue;
      }
      if (have !== target) changed++;
    }
  }
  return changed;
}

/** Index of the last row (0-based within data) that has anything in our columns. */
export function lastUsedRow(current: Cell[][]): number {
  for (let i = current.length - 1; i >= 0; i--) {
    const row = current[i] ?? [];
    if (LAYOUT.some(({ idx, kind }) => norm(row[idx], kind) !== "")) return i;
  }
  return -1;
}

/** Check: categories appear as unbroken blocks in the fixed order. */
export function categoriesAreBlocks(categories: string[]): boolean {
  const seen: string[] = [];
  for (const c of categories) {
    if (seen[seen.length - 1] === c) continue;
    if (seen.includes(c)) return false;
    seen.push(c);
  }
  for (let i = 1; i < seen.length; i++) {
    if (categoryIndex(seen[i]) < categoryIndex(seen[i - 1])) return false;
  }
  return true;
}

// ---------------- what the mirror last wrote (delta runs) ----------------
//
// After each run the mirror keeps, per guest row in sheet order, the guest's phone, a hash of the row it
// wrote and a hash of the guest's place in the sort. The next run then reads only the guests changed since
// (plus any row whose cells no longer match the hash: edited by hand) instead of every guest. Anything
// that could move rows (a new or removed guest, a changed category, order or name, a sheet sorted by
// hand) makes it a full run, which is exactly what every run used to be.

export type WrittenRow = { phone: string; row: string; pos: string };

const SEP = "\u0001";
const short = (s: string) => stableHash(s).slice(0, 12);

/** The row as the sheet holds it, in a form that equals rowSignature of the row the mirror would write. Pure. */
export function cellsSignature(cells: Cell[]): string {
  return LAYOUT.map(({ col, idx, kind }) => (col === "I" && typeof cells[idx] === "number" ? "#" : norm(cells[idx], kind))).join(SEP);
}

/** The row the mirror writes, in the same form. Pure. */
export function rowSignature(row: MirrorRow): string {
  return LAYOUT.map(({ col, kind }) => norm(row[col] as Cell, kind)).join(SEP);
}

export const rowHash = (sig: string) => short(sig);

/** A guest's place in the sort (sortForSheet): category, order, name. Pure. */
export function positionHash(g: Pick<MirrorGuest, "category" | "order" | "name">): string {
  return short(`${categoryIndex(g.category)}${SEP}${g.order}${SEP}${g.name}`);
}

/** The non-test guests in sheet order with the row each gets. Pure. */
export function rowsWithGuests<G extends MirrorGuest>(guests: G[]): { guest: G; row: MirrorRow }[] {
  const sorted = sortForSheet(guests.filter((g) => !g.isTest));
  const rows = buildMirrorRows(sorted);
  return sorted.map((guest, i) => ({ guest, row: rows[i] }));
}

export function writtenFrom(rows: { guest: MirrorGuest; row: MirrorRow }[]): WrittenRow[] {
  return rows.map(({ guest, row }) => ({ phone: guest.phone, row: rowHash(rowSignature(row)), pos: positionHash(guest) }));
}

export function encodeWritten(rows: WrittenRow[]): string {
  return rows.map((r) => `${r.phone}:${r.row}:${r.pos}`).join(";");
}

export function decodeWritten(s: string): WrittenRow[] {
  if (!s) return [];
  return s.split(";").map((x) => {
    const [phone, row, pos] = x.split(":");
    return { phone, row, pos };
  });
}

/** The sheet phone of a data row (stored form), or null. Pure. */
export function sheetPhone(cells: Cell[]): string | null {
  const raw = cells[COL.I];
  return normalizeSaudiMobile(typeof raw === "number" ? String(raw) : norm(raw, "text"));
}

export type DeltaPlan =
  | { full: string }
  | {
      /** Sheet row index (0-based in the data) of every guest to look at again. */
      rowOf: Map<string, number>;
      /** Phones whose sheet row no longer matches what the mirror wrote (edited by hand). */
      edited: string[];
    };

/**
 * Can this run be a delta run, and which rows does it look at? `changed` are the non-test guests changed
 * since the last run (their current values). Pure.
 */
export function planDelta(current: Cell[][], written: WrittenRow[], changed: MirrorGuest[]): DeltaPlan {
  const used = lastUsedRow(current) + 1;
  if (used !== written.length) return { full: "row count" };
  const rowOf = new Map<string, number>();
  const edited: string[] = [];
  for (let i = 0; i < written.length; i++) {
    const cells = current[i] ?? [];
    const w = written[i];
    // A row that is not the guest written there (sorted, inserted or removed by hand): full.
    if (sheetPhone(cells) !== w.phone) return { full: "rows moved" };
    rowOf.set(w.phone, i);
    if (rowHash(cellsSignature(cells)) !== w.row) edited.push(w.phone);
  }
  const pos = new Map(written.map((w) => [w.phone, w.pos]));
  for (const g of changed) {
    if (g.isTest) continue;
    const p = pos.get(g.phone);
    if (p === undefined) return { full: "new guest or number" };
    if (p !== positionHash(g)) return { full: "guest moved" };
  }
  return { rowOf, edited };
}
