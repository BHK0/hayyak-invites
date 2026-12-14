import { describe, expect, it } from "vitest";
import { blocks, buildMirrorRows, categoriesAreBlocks, COL, diffCells, lastUsedRow, planTicks, withTickPlan, type MirrorGuest } from "../lib/mirror";
import { parseImportRows } from "../lib/sheetImport";
import { CATEGORIES } from "../lib/categories";
import { normalizeSaudiMobile, toLocalForm, maskPhone, digitsOnly } from "../lib/phone";
import { matchesAudience } from "../lib/audience";

const base = { rsvp: "none" as const, isTest: false };
const guests: MirrorGuest[] = [
  { ...base, name: "ب", phone: "966500000002", category: CATEGORIES[1], order: 2, reminderSentAt: 9 },
  { ...base, name: "أ", phone: "966500000001", category: CATEGORIES[0], order: 1, rsvp: "confirmed", invitationSentAt: 1, rsvpSentAt: 5 },
  { ...base, name: "ج", phone: "966500000003", category: CATEGORIES[1], order: 1, rsvp: "declined", greetingName: "أبو ج", notes: "ن" },
  { ...base, name: "تجربة", phone: "966500000042", category: CATEGORIES[0], order: 0, isTest: true },
];
/** A sheet row B..M as the API returns it, with the formula columns H and K filled by the sheet. */
const asSheet = (r: ReturnType<typeof buildMirrorRows>[number], h = "=formula-col-H", k = "=formula-col-K") =>
  [r.B, r.C, r.D, r.E, r.F, r.G, h, r.I, r.J, k, r.L, r.M] as (string | number | boolean | null)[];

describe("mirror rows", () => {
  const rows = buildMirrorRows(guests);
  it("excludes test guests and orders by fixed category then order", () => {
    expect(rows.map((r) => r.B)).toEqual(["أ", "ج", "ب"]);
    expect(categoriesAreBlocks(rows.map((r) => r.J))).toBe(true);
  });
  it("writes 05 phones, booleans and optional text; each message type has its own sent tick", () => {
    expect(rows[0]).toEqual({ B: "أ", C: true, D: true, E: false, F: true, G: false, I: "0500000001", J: CATEGORIES[0], L: "", M: "" });
    expect(rows[1]).toMatchObject({ C: false, D: false, E: false, F: false, G: true, L: "أبو ج", M: "ن" });
    expect(rows[2]).toMatchObject({ C: false, D: false, E: true });
  });
  it("the blocks written are B:G, I:J and L:M, never the formula columns", () => {
    const b = blocks(rows);
    expect(b.BG[0]).toEqual(["أ", true, true, false, true, false]);
    expect(b.IJ[0]).toEqual(["0500000001", CATEGORIES[0]]);
    expect(b.LM[1]).toEqual(["أبو ج", "ن"]);
  });
  it("diff is zero when the sheet already matches (second run changes nothing)", () => {
    expect(diffCells(rows.map((r) => asSheet(r)), rows)).toBe(0);
  });
  it("ignores columns H and K, counts changed cells, leftovers and numeric phones", () => {
    const sheet = rows.map((r) => asSheet(r, "x", "y"));
    sheet[0][0] = "غير";
    sheet[1][COL.I] = 500000003; // a number, not text
    sheet.push(["زائد", false, false, false, false, false, "", "0500000099", CATEGORIES[2], "", "", ""]);
    expect(diffCells(sheet, rows)).toBe(1 + 1 + 3); // name, phone-as-number, leftover row (B, I, J)
    expect(lastUsedRow(sheet)).toBe(3);
  });
  it("detects broken category blocks", () => {
    expect(categoriesAreBlocks([CATEGORIES[0], CATEGORIES[1], CATEGORIES[0]])).toBe(false);
    expect(categoriesAreBlocks([CATEGORIES[2], CATEGORIES[1]])).toBe(false);
    expect(categoriesAreBlocks([])).toBe(true);
  });
});

describe("ticks changed by hand in the two later sent columns", () => {
  const g = (n: number, extra: Partial<MirrorGuest> = {}): MirrorGuest => ({ ...base, name: `ض${n}`, phone: `96650000000${n}`, category: CATEGORIES[0], order: n, ...extra });
  const row = (n: number, rsvp: boolean, reminder: boolean) => [`ض${n}`, true, rsvp, reminder, false, false, "", `050000000${n}`, CATEGORIES[0], "", "", ""];

  it("a tick the sheet has and the app does not is a message sent by hand", () => {
    const plan = planTicks([row(1, true, false), row(2, false, true)], [g(1), g(2)]);
    expect(plan).toEqual({ adopt: [{ phone: "966500000001", purpose: "rsvp" }, { phone: "966500000002", purpose: "reminder" }], release: [] });
    const after = buildMirrorRows(withTickPlan([g(1), g(2)], plan));
    expect(after.map((r) => [r.D, r.E])).toEqual([[true, false], [false, true]]);
  });
  it("the app's own tick, withdrawn after WhatsApp reported a failure, is removed and not read as a hand tick", () => {
    const failed = g(1, { rsvpSheetUntick: true });
    const plan = planTicks([row(1, true, false)], [failed]);
    expect(plan).toEqual({ adopt: [], release: [] });
    expect(buildMirrorRows(withTickPlan([failed], plan))[0].D).toBe(false);
  });
  it("a hand tick removed in the sheet is released; the app's own tick is put back", () => {
    const byHand = g(1, { rsvpSentAt: 5, rsvpSentManually: true });
    const byApp = g(2, { rsvpSentAt: 5 });
    const plan = planTicks([row(1, false, false), row(2, false, false)], [byHand, byApp]);
    expect(plan).toEqual({ adopt: [], release: [{ phone: "966500000001", purpose: "rsvp" }] });
    expect(buildMirrorRows(withTickPlan([byHand, byApp], plan)).map((r) => r.D)).toEqual([false, true]);
  });
  it("matches by phone whatever the row order, reads a numeric phone, and ignores rows that are not guests and test guests", () => {
    const sheet = [row(9, true, true), row(2, true, false), ["ض1", true, false, true, false, false, "", 500000001, CATEGORIES[0], "", "", ""]];
    const plan = planTicks(sheet, [g(1), g(2), g(3), g(4, { isTest: true })]);
    expect(plan.adopt).toEqual([{ phone: "966500000001", purpose: "reminder" }, { phone: "966500000002", purpose: "rsvp" }]);
    expect(plan.release).toEqual([]);
  });
  it("never reads the invitation column or the answers as ticks of the later types", () => {
    const sheet = [["ض1", true, false, false, true, true, "", "0500000001", CATEGORIES[0], "", "", ""]];
    expect(planTicks(sheet, [g(1)])).toEqual({ adopt: [], release: [] });
  });
});

describe("sheet import parsing", () => {
  it("parses rows from row 3 and reports skipped rows by number only", () => {
    const rows = [
      ["أ", true, true, false, true, false, "", "0500000001", CATEGORIES[0], "", "أبو أ", "ملاحظة"],
      ["", "", "", "", "", "", "", "", "", "", "", ""], // blank, not reported
      ["ب", false, false, true, false, true, "", 500000002, CATEGORIES[1], "", "", ""], // numeric phone accepted
      ["ج", false, false, false, false, false, "", "12345", CATEGORIES[1], "", "", ""], // bad phone
      ["د", false, false, false, false, false, "", "0500000004", "فئة أخرى", "", "", ""], // bad category
      ["هـ", false, false, false, false, false, "", "0500000001", CATEGORIES[0], "", "", ""], // duplicate
      ["و", false, false, false, true, true, "", "0500000006", CATEGORIES[0], "", "", ""], // both
      ["", false, false, false, false, false, "", "0500000007", CATEGORIES[0], "", "", ""], // no name
    ];
    const r = parseImportRows(rows);
    expect(r.guests.map((g) => [g.row, g.name, g.phone, g.rsvp, g.invitationSent, g.rsvpSent, g.reminderSent])).toEqual([
      [3, "أ", "966500000001", "confirmed", true, true, false],
      [5, "ب", "966500000002", "declined", false, false, true],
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
    // only those who have not answered yet
    const waiting = { ...two, excludeDeclined: true, onlyNoAnswer: true };
    expect(matchesAudience(g, waiting)).toBe(true);
    expect(matchesAudience({ ...g, rsvp: "confirmed" }, waiting)).toBe(false);
    expect(matchesAudience({ ...g, rsvp: "declined" }, waiting)).toBe(false);
    expect(matchesAudience({ ...g, category: CATEGORIES[1] }, waiting)).toBe(false);
    // an empty choice matches nobody
    expect(matchesAudience(g, { kind: "category", categories: [] })).toBe(false);
  });
});
