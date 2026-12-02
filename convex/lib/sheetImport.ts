// Pure parsing of sheet rows (B..K, read from row 3 with UNFORMATTED_VALUE) into guests.
import { isCategory } from "./categories";
import { normalizeSaudiMobile } from "./phone";
import { FIRST_DATA_ROW } from "./mirror";

type Cell = string | number | boolean | null | undefined;

export type ImportedGuest = {
  row: number;
  name: string;
  phone: string;
  category: string;
  greetingName?: string;
  notes?: string;
  invitationSent: boolean;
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

/** rows[i] holds columns B..K of sheet row FIRST_DATA_ROW + i. */
export function parseImportRows(rows: Cell[][]): { guests: ImportedGuest[]; skipped: SkippedRow[] } {
  const guests: ImportedGuest[] = [];
  const skipped: SkippedRow[] = [];
  const seen = new Set<string>();
  rows.forEach((r, i) => {
    const row = FIRST_DATA_ROW + i;
    const name = text(r[0]);
    const rawPhone = r[5];
    const category = text(r[6]);
    const empty = !name && !text(rawPhone) && !category;
    if (empty) return; // blank row: not reported
    if (!name) return void skipped.push({ row, reason: "noName" });
    const phone = normalizeSaudiMobile(typeof rawPhone === "number" ? String(rawPhone) : text(rawPhone));
    if (!phone) return void skipped.push({ row, reason: "badPhone" });
    if (!isCategory(category)) return void skipped.push({ row, reason: "badCategory" });
    if (seen.has(phone)) return void skipped.push({ row, reason: "duplicatePhone" });
    const confirmed = bool(r[2]);
    const declined = bool(r[3]);
    if (confirmed && declined) return void skipped.push({ row, reason: "bothConfirmedAndDeclined" });
    seen.add(phone);
    guests.push({
      row,
      name,
      phone,
      category,
      greetingName: text(r[8]) || undefined,
      notes: text(r[9]) || undefined,
      invitationSent: bool(r[1]),
      rsvp: confirmed ? "confirmed" : declined ? "declined" : "none",
      order: row,
    });
  });
  return { guests, skipped };
}
