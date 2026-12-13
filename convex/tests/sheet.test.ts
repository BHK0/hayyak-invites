import { describe, expect, it } from "vitest";
import { buildMirrorRows, categoriesAreBlocks, diffCells, lastUsedRow, type MirrorGuest } from "../lib/mirror";
import { parseImportRows } from "../lib/sheetImport";
import { CATEGORIES } from "../lib/categories";
import { normalizeSaudiMobile, toLocalForm, maskPhone, digitsOnly } from "../lib/phone";
import { matchesAudience } from "../lib/audience";

const base = { rsvp: "none" as const, isTest: false };
const guests: MirrorGuest[] = [
  { ...base, name: "ب", phone: "966500000002", category: CATEGORIES[1], order: 2 },
  { ...base, name: "أ", phone: "966500000001", category: CATEGORIES[0], order: 1, rsvp: "confirmed", invitationSentAt: 1 },
  { ...base, name: "ج", phone: "966500000003", category: CATEGORIES[1], order: 1, rsvp: "declined", greetingName: "أبو ج", notes: "ن" },
  { ...base, name: "تجربة", phone: "966500000042", category: CATEGORIES[0], order: 0, isTest: true },
];

describe("mirror rows", () => {
  const rows = buildMirrorRows(guests);
  it("excludes test guests and orders by fixed category then order", () => {
    expect(rows.map((r) => r.B)).toEqual(["أ", "ج", "ب"]);
    expect(categoriesAreBlocks(rows.map((r) => r.H))).toBe(true);
  });
  it("writes 05 phones, booleans and optional text", () => {
    expect(rows[0]).toEqual({ B: "أ", C: true, D: true, E: false, G: "0500000001", H: CATEGORIES[0], J: "", K: "" });
    expect(rows[1]).toMatchObject({ C: false, D: false, E: true, J: "أبو ج", K: "ن" });
  });
  it("diff is zero when the sheet already matches (second run changes nothing)", () => {
    const sheet = rows.map((r) => [r.B, r.C, r.D, r.E, "=formula-col-F", r.G, r.H, "=formula-col-I", r.J, r.K]);
    expect(diffCells(sheet, rows)).toBe(0);
  });
  it("ignores columns F and I, counts changed cells, leftovers and numeric phones", () => {
    const sheet: (string | number | boolean | null)[][] = rows.map((r) => [r.B, r.C, r.D, r.E, "x", r.G, r.H, "y", r.J, r.K]);
    sheet[0][0] = "غير";
    sheet[1][5] = 500000003; // a number, not text
    sheet.push(["زائد", false, false, false, "", "0500000099", CATEGORIES[2], "", "", ""]);
    expect(diffCells(sheet, rows)).toBe(1 + 1 + 3); // name, phone-as-number, leftover row (B, G, H)
    expect(lastUsedRow(sheet)).toBe(3);
  });
  it("detects broken category blocks", () => {
    expect(categoriesAreBlocks([CATEGORIES[0], CATEGORIES[1], CATEGORIES[0]])).toBe(false);
    expect(categoriesAreBlocks([CATEGORIES[2], CATEGORIES[1]])).toBe(false);
    expect(categoriesAreBlocks([])).toBe(true);
  });
});

describe("sheet import parsing", () => {
  it("parses rows from row 3 and reports skipped rows by number only", () => {
    const rows = [
      ["أ", true, true, false, "", "0500000001", CATEGORIES[0], "", "أبو أ", "ملاحظة"],
      ["", "", "", "", "", "", "", "", "", ""], // blank, not reported
      ["ب", false, false, true, "", 500000002, CATEGORIES[1], "", "", ""], // numeric phone accepted
      ["ج", false, false, false, "", "12345", CATEGORIES[1], "", "", ""], // bad phone
      ["د", false, false, false, "", "0500000004", "فئة أخرى", "", "", ""], // bad category
      ["هـ", false, false, false, "", "0500000001", CATEGORIES[0], "", "", ""], // duplicate
      ["و", false, true, true, "", "0500000006", CATEGORIES[0], "", "", ""], // both
      ["", false, false, false, "", "0500000007", CATEGORIES[0], "", "", ""], // no name
    ];
    const r = parseImportRows(rows);
    expect(r.guests.map((g) => [g.row, g.name, g.phone, g.rsvp, g.invitationSent])).toEqual([
      [3, "أ", "966500000001", "confirmed", true],
      [5, "ب", "966500000002", "declined", false],
    ]);
    expect(r.guests[0]).toMatchObject({ greetingName: "أبو أ", notes: "ملاحظة", order: 3 });
    expect(r.skipped).toEqual([
      { row: 6, reason: "badPhone" },
      { row: 7, reason: "badCategory" },
      { row: 8, reason: "duplicatePhone" },
      { row: 9, reason: "bothConfirmedAndDeclined" },
      { row: 10, reason: "noName" },
    ]);
  });
});

describe("phones", () => {
  it("normalises Saudi mobiles", () => {
    for (const x of ["0500000001", "500000001", "966500000001", "+966 50 000 0001", "00966500000001", "٠٥٠٠٠٠٠٠٠١"]) {
      expect(normalizeSaudiMobile(x)).toBe("966500000001");
    }
    for (const x of ["", "0400000001", "05000", "abc", undefined]) expect(normalizeSaudiMobile(x)).toBeNull();
  });
  it("formats and masks", () => {
    expect(toLocalForm("966500000001")).toBe("0500000001");
    expect(maskPhone("966500000001")).toBe("*********001");
    expect(digitsOnly("+966 (50) 000-0001")).toBe("966500000001");
  });
});

describe("audience", () => {
  const g = { category: CATEGORIES[0], rsvp: "none" as const, invitationSentAt: undefined, isTest: false };
  it("matches each kind", () => {
    expect(matchesAudience(g, { kind: "all" })).toBe(true);
    expect(matchesAudience(g, { kind: "category", category: CATEGORIES[0] })).toBe(true);
    expect(matchesAudience(g, { kind: "category", category: CATEGORIES[1] })).toBe(false);
    expect(matchesAudience(g, { kind: "notSent" })).toBe(true);
    expect(matchesAudience({ ...g, invitationSentAt: 1 }, { kind: "notSent" })).toBe(false);
    expect(matchesAudience(g, { kind: "noAnswer" })).toBe(true);
    expect(matchesAudience({ ...g, rsvp: "confirmed" }, { kind: "confirmed" })).toBe(true);
    expect(matchesAudience({ ...g, rsvp: "declined" }, { kind: "declined" })).toBe(true);
  });
  it("several categories at once, with or without the guests who declined", () => {
    const two = { kind: "category" as const, categories: [CATEGORIES[0], CATEGORIES[2]] };
    expect(matchesAudience(g, two)).toBe(true);
    expect(matchesAudience({ ...g, category: CATEGORIES[2] }, two)).toBe(true);
    expect(matchesAudience({ ...g, category: CATEGORIES[1] }, two)).toBe(false);
    // declined guests stay in unless asked out
    expect(matchesAudience({ ...g, rsvp: "declined" }, two)).toBe(true);
    expect(matchesAudience({ ...g, rsvp: "declined" }, { ...two, excludeDeclined: true })).toBe(false);
    expect(matchesAudience({ ...g, rsvp: "confirmed" }, { ...two, excludeDeclined: true })).toBe(true);
    expect(matchesAudience(g, { ...two, excludeDeclined: true })).toBe(true);
    // an empty choice matches nobody
    expect(matchesAudience(g, { kind: "category", categories: [] })).toBe(false);
  });
});
