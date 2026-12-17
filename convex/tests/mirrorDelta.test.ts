// @vitest-environment edge-runtime
// The sheet mirror's delta runs (lib/mirror.ts planDelta, sheet.ts deltaMirror) against an in-memory
// Google Sheet: after every run the sheet must be exactly what a full run would leave, and an ordinary
// change must not read every guest. fetch is mocked; the service-account key is made up here.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { buildMirrorRows, cellsSignature, planDelta, rowSignature, writtenFrom, rowsWithGuests, type MirrorGuest } from "../lib/mirror";
import { ADMIN, newT, settingsRow, setEnv, signIn, type T } from "./harness.helper";

type Cell = string | number | boolean | null;
const COLS = "ABCDEFGHIJKLM";

/** A tiny Sheets API: one tab, values only. Row 2 holds the array formulas in A, H and K. */
function fakeSheet() {
  const grid = new Map<number, Cell[]>();
  grid.set(2, ["=ARRAYFORMULA(1)", "الاسم", "", "", "", "", "", "=ARRAYFORMULA(2)", "", "", "=ARRAYFORMULA(3)", "", ""]);
  const at = (r: number) => {
    if (!grid.has(r)) grid.set(r, Array(13).fill(null));
    return grid.get(r)!;
  };
  const parse = (range: string) => {
    const m = /!([A-M])(\d+):([A-M])(\d*)$/.exec(decodeURIComponent(range))!;
    return { c0: COLS.indexOf(m[1]), r0: Number(m[2]), c1: COLS.indexOf(m[3]), r1: m[4] ? Number(m[4]) : Infinity };
  };
  const read = (range: string) => {
    const { c0, r0, c1, r1 } = parse(range);
    const last = Math.min(r1, Math.max(0, ...[...grid.keys()].filter((r) => grid.get(r)!.slice(c0, c1 + 1).some((x) => x !== null && x !== ""))));
    const out: Cell[][] = [];
    for (let r = r0; r <= last; r++) {
      const row = (grid.get(r) ?? []).slice(c0, c1 + 1).map((x) => (x === undefined ? null : x));
      while (row.length && (row[row.length - 1] === null || row[row.length - 1] === "")) row.pop();
      out.push(row);
    }
    return out;
  };
  const write = (range: string, values: Cell[][]) => {
    const { c0, r0 } = parse(range);
    values.forEach((row, i) => row.forEach((v, j) => (at(r0 + i)[c0 + j] = v)));
  };
  const clear = (range: string) => {
    const { c0, r0, c1, r1 } = parse(range);
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) if (grid.has(r)) grid.get(r)![c] = null;
  };
  let writes = 0;
  const fetchFn = vi.fn(async (url: unknown, init?: { method?: string; body?: string }) => {
    const u = String(url);
    const json = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
    if (u.includes("oauth2")) return json({ access_token: "fake", expires_in: 3600 });
    if (u.includes("/values:batchUpdate")) {
      writes++;
      for (const d of JSON.parse(init!.body!).data as { range: string; values: Cell[][] }[]) write(d.range, d.values);
      return json({});
    }
    if (u.includes("/values:batchClear")) {
      for (const r of JSON.parse(init!.body!).ranges as string[]) clear(r);
      return json({});
    }
    if (u.includes("/values/")) {
      const range = u.split("/values/")[1].split("?")[0];
      return json({ values: read(range) });
    }
    if (u.includes("fields=sheets.properties")) return json({ sheets: [{ properties: { title: "المدعوون", sheetId: 1, gridProperties: { rowCount: 1000, columnCount: 13 } } }] });
    if (u.endsWith(":batchUpdate")) return json({ replies: [] });
    throw new Error(`unexpected fetch ${u}`);
  });
  vi.stubGlobal("fetch", fetchFn);
  return {
    /** B..M of the data rows, as the mirror reads them. */
    data: () => read("'x'!B3:M"),
    set: (row: number, col: string, v: Cell) => (at(row)[COLS.indexOf(col)] = v),
    swap: (a: number, b: number) => {
      const x = [...at(a)];
      grid.set(a, [...at(b)]);
      grid.set(b, x);
    },
    writes: () => writes,
  };
}

async function fakeKey(): Promise<string> {
  const pair = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 1024, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const der = new Uint8Array((await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer);
  let s = "";
  for (const b of der) s += String.fromCharCode(b);
  const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(s)}\n-----END PRIVATE KEY-----\n`;
  return btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify({ client_email: "mirror@example.invalid", private_key: pem }))));
}

let KEY = "";
beforeEach(async () => {
  KEY ||= await fakeKey();
  setEnv({ GOOGLE_SERVICE_ACCOUNT_KEY_B64: KEY, SHEET_ID: "made-up-sheet" });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  delete (globalThis as { __dbReadMeter?: unknown }).__dbReadMeter;
});

/** The sheet a full run would leave, from the database as it is now. */
async function expected(t: T) {
  const guests = (await t.run(async (ctx) => ctx.db.query("guests").collect())) as unknown as MirrorGuest[];
  return buildMirrorRows(guests).map(rowSignature);
}
const shown = (sheet: ReturnType<typeof fakeSheet>) => sheet.data().map((r) => cellsSignature(r));

/** Run the scheduled mirror once; returns how many guest rows its mutations read. */
async function run(t: T) {
  let guestsRead = 0;
  (globalThis as { __dbReadMeter?: unknown }).__dbReadMeter = (table: string) => {
    if (table === "guests") guestsRead++;
  };
  const r = await t.action(internal.sheet.runMirror, {});
  delete (globalThis as { __dbReadMeter?: unknown }).__dbReadMeter;
  await backdate(t);
  return { ...(r as object), guestsRead };
}

async function setup() {
  const t = newT();
  await settingsRow(t, false, { mirrorEnabled: true });
  const { as: admin } = await signIn(t, ADMIN);
  const sheet = fakeSheet();
  const ids: Id<"guests">[] = [];
  const cats = ["المدعوين الرئيسيين", "المدعوين العامين", "المستقبل"];
  for (let n = 1; n <= 9; n++) {
    ids.push(await admin.mutation(api.guests.create, { name: `ضيف ${n}`, phone: `05000000${String(n).padStart(2, "0")}`, category: cats[n % 3], notes: n === 4 ? "ملاحظة" : undefined }));
  }
  await backdate(t);
  return { t, admin, sheet, ids };
}

/** Make every change so far older than the mirror's safety margin (real time passes slowly in a test). */
async function backdate(t: T) {
  await t.run(async (ctx) => {
    for (const g of await ctx.db.query("guests").collect()) await ctx.db.patch(g._id, { syncAt: (g.syncAt ?? 0) - 60_000 });
    for (const x of await ctx.db.query("syncTombstones").collect()) await ctx.db.patch(x._id, { syncAt: x.syncAt - 60_000 });
    const m = await ctx.db.query("mirrorState").first();
    if (m?.cursor !== undefined) await ctx.db.patch(m._id, { cursor: m.cursor - 60_000 });
  });
}

describe("sheet mirror: delta runs", () => {
  it("first run is full; an answer is then copied by reading only that guest; the sheet always equals a full run", async () => {
    const { t, admin, sheet, ids } = await setup();
    const first = await run(t);
    expect(first.guestsRead).toBeGreaterThanOrEqual(9);
    expect(shown(sheet)).toEqual(await expected(t));

    await admin.mutation(api.guests.setRsvp, { id: ids[2], rsvp: "confirmed" });
    const second = await run(t);
    expect(shown(sheet)).toEqual(await expected(t));
    // only the changed guest(s) (and those within the safety margin), not all nine
    expect(second.guestsRead).toBeLessThan(9);
    expect(second).toMatchObject({ changedCells: 1 });

    // nothing changed: nothing written
    const writes = sheet.writes();
    await run(t);
    expect(sheet.writes()).toBe(writes);
    expect(shown(sheet)).toEqual(await expected(t));
  });

  it("a cell edited by hand is put back; a hand tick of a later message type is taken over", async () => {
    const { t, sheet, ids } = await setup();
    await run(t);
    const rows = sheet.data();
    const row = (phone: string) => 3 + rows.findIndex((r) => r[7] === phone);
    sheet.set(row("0500000005"), "B", "اسم كتبه أحد بيده");
    sheet.set(row("0500000007"), "D", true); // «تم إرسال التأكيد» ticked by hand
    const r = await run(t);
    expect(r.guestsRead).toBeLessThan(9);
    expect(shown(sheet)).toEqual(await expected(t));
    expect(sheet.data()[row("0500000005") - 3][0]).toBe("ضيف 5");
    const g7 = await t.run(async (ctx) => ctx.db.get(ids[6]));
    expect(g7).toMatchObject({ rsvpSentManually: true });
    expect(g7!.rsvpSentAt).toBeDefined();
  });

  it("anything that moves rows is a full run: a new guest, a removed guest, a new category, a sheet sorted by hand", async () => {
    const { t, admin, sheet, ids } = await setup();
    await run(t);

    await admin.mutation(api.guests.create, { name: "ضيف جديد", phone: "0500000077", category: "المدعوين الرئيسيين" });
    expect((await run(t)).guestsRead).toBeGreaterThanOrEqual(10);
    expect(shown(sheet)).toEqual(await expected(t));

    const g = (await t.run(async (ctx) => ctx.db.get(ids[4])))!;
    await admin.mutation(api.guests.update, { id: ids[4], name: g.name, phone: "05" + g.phone.slice(4), category: "الروائع" });
    expect((await run(t)).guestsRead).toBeGreaterThanOrEqual(10);
    expect(shown(sheet)).toEqual(await expected(t));

    await admin.mutation(api.guests.remove, { id: ids[0] });
    expect((await run(t)).guestsRead).toBeGreaterThanOrEqual(9);
    expect(shown(sheet)).toEqual(await expected(t));

    sheet.swap(3, 4);
    expect(shown(sheet)).not.toEqual(await expected(t));
    await run(t);
    expect(shown(sheet)).toEqual(await expected(t));
  });

  it("a failed run makes the next one full", async () => {
    const { t, admin, sheet, ids } = await setup();
    await run(t);
    await t.mutation(internal.sheet.finishMirror, { error: "boom" });
    await admin.mutation(api.guests.setRsvp, { id: ids[1], rsvp: "declined" });
    expect((await run(t)).guestsRead).toBeGreaterThanOrEqual(9);
    expect(shown(sheet)).toEqual(await expected(t));
  });
});

describe("planDelta (pure)", () => {
  const g = (n: number, extra: Partial<MirrorGuest> = {}): MirrorGuest => ({ name: `g${n}`, phone: `96650000000${n}`, category: "المستقبل", rsvp: "none", order: n, isTest: false, ...extra });
  const sheetOf = (gs: MirrorGuest[]) => buildMirrorRows(gs).map((r) => [r.B, r.C, r.D, r.E, r.F, r.G, null, r.I, r.J, null, r.L, r.M] as Cell[]);

  it("a changed value is a delta; a changed place, a new number or a different row count is full", () => {
    const gs = [g(1), g(2), g(3)];
    const written = writtenFrom(rowsWithGuests(gs));
    const current = sheetOf(gs);
    expect("full" in planDelta(current, written, [g(2, { rsvp: "confirmed" })])).toBe(false);
    expect(planDelta(current, written, [g(2, { order: 9 })])).toEqual({ full: "guest moved" });
    expect(planDelta(current, written, [g(4)])).toEqual({ full: "new guest or number" });
    expect(planDelta(current.slice(0, 2), written, [])).toEqual({ full: "row count" });
    expect(planDelta([current[1], current[0], current[2]], written, [])).toEqual({ full: "rows moved" });
  });

  it("a row whose cells differ from what was written is reported as edited", () => {
    const gs = [g(1), g(2)];
    const written = writtenFrom(rowsWithGuests(gs));
    const current = sheetOf(gs);
    current[1][0] = "changed by hand";
    const plan = planDelta(current, written, []);
    expect("full" in plan ? null : plan.edited).toEqual([gs[1].phone]);
  });
});
