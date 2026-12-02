// Pure sheet mirror logic. Tab "المدعوون": row 1 counters, row 2 headers, data from row 3.
// We own B:E, G:H, J:K only. A, F and I hold array formulas and are never written or cleared.
import { categoryIndex } from "./categories";
import { toLocalForm } from "./phone";

export const SHEET_TAB = "المدعوون";
export const FIRST_DATA_ROW = 3;

export type MirrorGuest = {
  name: string;
  phone: string;
  category: string;
  greetingName?: string;
  notes?: string;
  rsvp: "none" | "confirmed" | "declined";
  invitationSentAt?: number;
  order: number;
  isTest: boolean;
};

/** One sheet row, columns B..K without A/F/I. */
export type MirrorRow = {
  B: string; // الاسم
  C: boolean; // تم الإرسال
  D: boolean; // أكّد الحضور
  E: boolean; // اعتذر
  G: string; // رقم الجوال 05XXXXXXXX
  H: string; // الفئة
  J: string; // الاسم في الرسالة
  K: string; // ملاحظات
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
    D: g.rsvp === "confirmed",
    E: g.rsvp === "declined",
    G: toLocalForm(g.phone),
    H: g.category,
    J: g.greetingName ?? "",
    K: g.notes ?? "",
  }));
}

export function blocks(rows: MirrorRow[]) {
  return {
    BE: rows.map((r) => [r.B, r.C, r.D, r.E]),
    GH: rows.map((r) => [r.G, r.H]),
    JK: rows.map((r) => [r.J, r.K]),
  };
}

type Cell = string | number | boolean | null | undefined;

/** Normalise a cell read with valueRenderOption=UNFORMATTED_VALUE for comparison. */
function norm(v: Cell, kind: "text" | "bool"): string {
  if (kind === "bool") return v === true || v === "TRUE" || v === "true" ? "1" : "";
  if (v === null || v === undefined) return "";
  return String(v);
}

const LAYOUT: { col: keyof MirrorRow; idx: number; kind: "text" | "bool" }[] = [
  // idx = position inside a B:K row array (B=0 ... K=9)
  { col: "B", idx: 0, kind: "text" },
  { col: "C", idx: 1, kind: "bool" },
  { col: "D", idx: 2, kind: "bool" },
  { col: "E", idx: 3, kind: "bool" },
  { col: "G", idx: 5, kind: "text" },
  { col: "H", idx: 6, kind: "text" },
  { col: "J", idx: 8, kind: "text" },
  { col: "K", idx: 9, kind: "text" },
];

/**
 * Count the cells in our columns that differ between what the sheet has now
 * (rows of B..K from row 3) and what the mirror would write. Rows below the
 * desired ones count as changes when they hold anything in our columns
 * (they would be cleared). Phone G compares as text, so a number 501234567 in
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
      const target = want ? norm(want[col] as Cell, kind) : kind === "bool" ? "" : "";
      if (kind === "text" && col === "G" && typeof row[idx] === "number" && want) {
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
