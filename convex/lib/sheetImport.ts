// Pure parsing of sheet rows (B..M, read from row 3 with UNFORMATTED_VALUE) into guests.
import { isCategory } from "./categories";
import { normalizeSaudiMobile } from "./phone";
import { COL, FIRST_DATA_ROW } from "./mirror";

type Cell = string | number | boolean | null | undefined;

export type ImportedGuest = {
  row: number;
  name: string;
  phone: string;
  category: string;
  greetingName?: string;
  notes?: string;
  invitationSent: boolean;
  /** the two later message types: «تم إرسال التأكيد» and «تم إرسال التذكير» */
  rsvpSent: boolean;
  reminderSent: boolean;
  rsvp: "none" | "confirmed" | "declined";
  order: number;
};

export type SkippedRow = {
  row: number;
  reason: "noName" | "badPhone" | "badCategory" | "duplicatePhone" | "bothConfirmedAndDeclined";
};

function text(v: Cell): string {
  if (v === null || v === undefined) return "";
  return String(v).trim();
}
function bool(v: Cell): boolean {
  return v === true || v === "TRUE" || v === "true";
}

/** rows[i] holds columns B..M of sheet row FIRST_DATA_ROW + i. */
export function parseImportRows(rows: Cell[][]): { guests: ImportedGuest[]; skipped: SkippedRow[] } {
  const guests: ImportedGuest[] = [];
  const skipped: SkippedRow[] = [];
  const seen = new Set<string>();
  rows.forEach((r, i) => {
    const row = FIRST_DATA_ROW + i;
    const name = text(r[COL.B]);
    const rawPhone = r[COL.I];
    const category = text(r[COL.J]);
    const empty = !name && !text(rawPhone) && !category;
    if (empty) return; // blank row: not reported
    if (!name) return void skipped.push({ row, reason: "noName" });
    const phone = normalizeSaudiMobile(typeof rawPhone === "number" ? String(rawPhone) : text(rawPhone));
    if (!phone) return void skipped.push({ row, reason: "badPhone" });
    if (!isCategory(category)) return void skipped.push({ row, reason: "badCategory" });
    if (seen.has(phone)) return void skipped.push({ row, reason: "duplicatePhone" });
    const confirmed = bool(r[COL.F]);
    const declined = bool(r[COL.G]);
    if (confirmed && declined) return void skipped.push({ row, reason: "bothConfirmedAndDeclined" });
    seen.add(phone);
    guests.push({
      row,
      name,
      phone,
      category,
      greetingName: text(r[COL.L]) || undefined,
      notes: text(r[COL.M]) || undefined,
      invitationSent: bool(r[COL.C]),
      rsvpSent: bool(r[COL.D]),
      reminderSent: bool(r[COL.E]),
      rsvp: confirmed ? "confirmed" : declined ? "declined" : "none",
      order: row,
    });
  });
  return { guests, skipped };
}
