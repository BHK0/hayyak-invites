// @vitest-environment edge-runtime
// Behavioural tests: inbox-only accounts scoped by guest owner (round 5), the initial split, and
// the mine/assignee filters. All data made up.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { ACCEPTED, ADMIN, MEMBER, approvedTemplate, guest, mockFetch, newT, settingsRow, setEnv, signIn, type T } from "./harness.helper";
import { NOT_FOUND } from "../inbox";
import { NOT_FOR_INBOX } from "../lib/access";
import { CATEGORIES } from "../lib/categories";
import { INITIAL_ASSIGNEES } from "../lib/assignees";
import { filterChats, filterGuests } from "../lib/listFilters";

const INBOX = "inbox@example.invalid";
const CAT_A = "المدعوين الرئيسيين";
const CAT_B = "المستقبل";

beforeEach(() => {
  vi.useFakeTimers();
  setEnv();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function owners(t: T) {
  await t.mutation(internal.bootstrap.run, {});
  return await t.run(async (ctx) => (await ctx.db.query("assignees").withIndex("by_order").collect()).map((a) => a._id));
}

/** Owner 1 is linked to the inbox account. g1 (cat A) and g3 (cat B) belong to owner 1; g2 to owner 2. */
async function world(t: T) {
  await settingsRow(t, false);
  const [o1, o2, o3, o4] = await owners(t);
  const { as: admin } = await signIn(t, ADMIN);
  await admin.mutation(api.settings.addEmail, { email: INBOX, role: "inbox" });
  const { as: inbox } = await signIn(t, INBOX);
  await admin.mutation(api.settings.setAssigneeEmail, { assigneeId: o1, email: INBOX });
  const g1 = await guest(t, 1, { category: CAT_A, assigneeId: o1 });
  const g2 = await guest(t, 2, { category: CAT_A, assigneeId: o2 });
  const g3 = await guest(t, 3, { category: CAT_B, assigneeId: o1 });
  const now = Date.now();
  const ids = await t.run(async (ctx) => {
    const mk = async (phone: string, guestId?: Id<"guests">) => {
      const c = await ctx.db.insert("conversations", { phone, guestId, lastInboundAt: now, lastMessageAt: now, lastPreview: "مرحبا", unreadCount: 1 });
      const m = await ctx.db.insert("messages", { conversationId: c, phone, direction: "in", kind: "text", body: "مرحبا", status: "received", createdAt: now });
      return { c, m };
    };
    return { g1: await mk("966500000001", g1), g2: await mk("966500000002", g2), g3: await mk("966500000003", g3), stranger: await mk("966500000099") };
  });
  return { admin, inbox, owners: { o1, o2, o3, o4 }, guests: { g1, g2, g3 }, ids };
}

describe("one live inbox query (overview) and the light unread badge", () => {
  it("overview gives what conversations and filters give; the app's filtering gives what the server's does", async () => {
    const t = newT();
    const w = await world(t);
    await t.run(async (ctx) => ctx.db.patch(w.ids.g2.c, { unreadCount: 0 }));
    for (const who of [w.admin, w.inbox]) {
      const o = await who.query(api.inbox.overview, {});
      expect(o.conversations).toEqual(await who.query(api.inbox.conversations, {}));
      const f = await who.query(api.inbox.filters, {});
      expect({ chips: o.chips, testMode: o.testMode, testModeSettling: o.testModeSettling }).toEqual(f);
      const cases = [
        { search: undefined, filter: { kind: "unread" as const } },
        { search: undefined, filter: { kind: "category" as const, category: CAT_B } },
        { search: undefined, filter: { kind: "mine" as const } },
        { search: undefined, filter: { kind: "assignee" as const, assigneeId: w.owners.o2 } },
        { search: "0500000003", filter: undefined },
        { search: "مرحبا", filter: { kind: "all" as const } },
        { search: "لا يوجد", filter: undefined },
      ];
      for (const c of cases) {
        expect(filterChats(o.conversations, c.search, c.filter, o.mine)).toEqual(await who.query(api.inbox.conversations, c));
      }
      // the badge: unread chats in the caller's scope only
      expect(await who.query(api.inbox.unread, {})).toBe(f.chips.find((x) => x.kind === "unread")!.count);
    }
    expect(await w.admin.query(api.inbox.unread, {})).toBe(3); // g1, g3, the stranger (g2 was read)
    expect(await w.inbox.query(api.inbox.unread, {})).toBe(2); // g1, g3
  });

  it("the app's guest filtering gives what guests.list gives", async () => {
    const t = newT();
    const w = await world(t);
    await t.run(async (ctx) => ctx.db.patch(w.guests.g2, { rsvp: "confirmed", notes: "صديق العائلة" }));
    const all = await w.admin.query(api.guests.list, {});
    const cases = [
      { category: CAT_A },
      { rsvp: "confirmed" as const },
      { assigneeId: w.owners.o1 },
      { assigneeId: "none" as const },
      { search: "العائلة" },
      { search: "0500000002" },
      { search: "ضيف", category: CAT_B },
    ];
    for (const c of cases) expect(filterGuests(all, c)).toEqual(await w.admin.query(api.guests.list, c));
  });
});

describe("owners and the inbox role", () => {
  it("each conversation in the list carries its latest message's direction and state (for the ticks)", async () => {
    const t = newT();
    const w = await world(t);
    const now = Date.now();
    await t.run(async (ctx) => {
      await ctx.db.insert("messages", {
        conversationId: w.ids.g1.c,
        phone: "966500000001",
        direction: "out",
        kind: "text",
        body: "أهلًا",
        status: "delivered",
        createdAt: now + 1000,
      });
    });
    const rows = await w.admin.query(api.inbox.conversations, {});
    const by = (id: Id<"conversations">) => rows.find((r) => r._id === id)!;
    expect(by(w.ids.g1.c)).toMatchObject({ lastDirection: "out", lastStatus: "delivered" });
    expect(by(w.ids.g2.c)).toMatchObject({ lastDirection: "in", lastStatus: "received" });
    // the inbox-only account gets the same fields, and only for its own conversations
    const mine = await w.inbox.query(api.inbox.conversations, {});
    expect(mine.map((r) => r._id).sort()).toEqual([w.ids.g1.c, w.ids.g3.c].sort());
    expect(mine.find((r) => r._id === w.ids.g1.c)).toMatchObject({ lastDirection: "out", lastStatus: "delivered" });
  });

  it("bootstrap creates the four owners once, in order", async () => {
    const t = newT();
    await t.mutation(internal.bootstrap.run, {});
    expect((await t.mutation(internal.bootstrap.run, {})).assigneesCreated).toBe(0);
    const names = await t.run(async (ctx) => (await ctx.db.query("assignees").withIndex("by_order").collect()).map((a) => a.name));
    expect(names).toEqual([...INITIAL_ASSIGNEES]);
  });

  it("me.get reports the linked owner; with no owner the inbox account sees nothing", async () => {
    const t = newT();
    const { admin, inbox, owners: o } = await world(t);
    expect(await inbox.query(api.me.get, {})).toEqual({ status: "signedIn", email: INBOX, role: "inbox", assignee: { id: o.o1, name: INITIAL_ASSIGNEES[0] } });
    await admin.mutation(api.settings.setAssigneeEmail, { assigneeId: o.o1, email: null });
    expect(await inbox.query(api.me.get, {})).toMatchObject({ role: "inbox", assignee: null });
    expect(await inbox.query(api.inbox.conversations, {})).toEqual([]);
    expect((await inbox.query(api.inbox.filters, {})).chips).toEqual([
      { kind: "all", count: 0 },
      { kind: "unread", count: 0 },
    ]);
  });

  it("sees only its own guests across categories; chips are all, unread and categories", async () => {
    const t = newT();
    const { inbox, ids } = await world(t);
    const list = await inbox.query(api.inbox.conversations, {});
    expect(list.map((c) => c._id).sort()).toEqual([ids.g1.c, ids.g3.c].sort());
    expect(list.every((c) => c.assigneeName === INITIAL_ASSIGNEES[0])).toBe(true);
    expect((await inbox.query(api.inbox.filters, {})).chips).toEqual([
      { kind: "all", count: 2 },
      { kind: "unread", count: 2 },
      { kind: "category", category: CAT_A, count: 1 },
      { kind: "category", category: CAT_B, count: 1 },
    ]);
  });

  it("another owner's conversation (or a non-guest number) by id behaves like a missing id", async () => {
    const t = newT();
    const { inbox, ids } = await world(t);
    for (const other of [ids.g2, ids.stranger]) {
      expect(await inbox.query(api.inbox.conversation, { conversationId: other.c })).toBeNull();
      expect(await inbox.query(api.inbox.messages, { conversationId: other.c })).toEqual([]);
      expect(await inbox.query(api.inbox.messageEvents, { messageId: other.m })).toEqual([]);
      await inbox.mutation(api.inbox.markRead, { conversationId: other.c });
      await expect(inbox.action(api.inbox.sendText, { conversationId: other.c, text: "مرحبا" })).rejects.toThrow(NOT_FOUND);
    }
    expect(await t.run(async (ctx) => (await ctx.db.get(ids.g2.c))!.unreadCount)).toBe(1);
    const calls = mockFetch([ACCEPTED("wamid.R1")]);
    expect((await inbox.action(api.inbox.sendText, { conversationId: ids.g1.c, text: "أهلاً" })).status).toBe("accepted");
    expect(calls).toHaveLength(1);
  });

  it("cannot send a template nor call staff or admin functions", async () => {
    const t = newT();
    const { inbox, ids, guests } = await world(t);
    const tpl = await approvedTemplate(t);
    await expect(inbox.action(api.inbox.sendTemplate, { conversationId: ids.g1.c, templateId: tpl })).rejects.toThrow(NOT_FOR_INBOX);
    const refused: (() => Promise<unknown>)[] = [
      () => inbox.query(api.guests.list, {}),
      () => inbox.query(api.guests.counts, {}),
      () => inbox.query(api.templates.list, {}),
      () => inbox.query(api.campaigns.list, {}),
      () => inbox.query(api.settings.get, {}),
      () => inbox.query(api.settings.assignees, {}),
      () => inbox.query(api.settings.allowedEmails, {}),
      () => inbox.query(api.sheet.status, {}),
      () => inbox.query(api.dashboard.get, {}),
      () => inbox.mutation(api.guests.setRsvp, { id: guests.g1, rsvp: "confirmed" }),
      () => inbox.mutation(api.settings.setTestMode, { on: true }),
    ];
    for (const call of refused) await expect(call()).rejects.toThrow(NOT_FOR_INBOX);
  });

  it("scope follows changes immediately: guest reassigned, owner email moved", async () => {
    const t = newT();
    const { admin, inbox, owners: o, guests, ids } = await world(t);
    await admin.mutation(api.guests.update, { id: guests.g1, name: "ضيف 1", phone: "0500000001", category: CAT_A, assigneeId: o.o2 });
    expect((await inbox.query(api.inbox.conversations, {})).map((c) => c._id)).toEqual([ids.g3.c]);
    expect(await inbox.query(api.inbox.conversation, { conversationId: ids.g1.c })).toBeNull();
    // the inbox email now follows owner 2 instead
    await admin.mutation(api.settings.setAssigneeEmail, { assigneeId: o.o1, email: null });
    await admin.mutation(api.settings.setAssigneeEmail, { assigneeId: o.o2, email: INBOX });
    expect((await inbox.query(api.inbox.conversations, {})).map((c) => c._id).sort()).toEqual([ids.g1.c, ids.g2.c].sort());
  });

  it("owner emails: allowlist only, one owner per email; role changes no longer take categories", async () => {
    const t = newT();
    const { admin, owners: o } = await world(t);
    await expect(admin.mutation(api.settings.setAssigneeEmail, { assigneeId: o.o3, email: "stranger@example.invalid" })).rejects.toThrow("قائمة المسموح");
    await admin.mutation(api.settings.setAssigneeEmail, { assigneeId: o.o3, email: ADMIN }); // ADMIN_EMAIL is allowed
    const list = await admin.query(api.settings.assignees, {});
    // The app counts each owner's guests from its synced guest list.
    const rows = (await admin.query(api.sync.guests, {})).rows;
    const guestCount = (id: string) => rows.filter((g) => !g.isTest && g.assigneeId === id).length;
    expect(list.map((a) => [a.name, a.email ?? null, guestCount(a._id)])).toEqual([
      [INITIAL_ASSIGNEES[0], INBOX, 2],
      [INITIAL_ASSIGNEES[1], null, 1],
      [INITIAL_ASSIGNEES[2], ADMIN, 0],
      [INITIAL_ASSIGNEES[3], null, 0],
    ]);
    await admin.mutation(api.settings.renameAssignee, { assigneeId: o.o4, name: "اسم جديد" });
    expect((await admin.query(api.settings.allowedEmails, {})).find((r) => r.email === INBOX)!.assigneeName).toBe(INITIAL_ASSIGNEES[0]);
  });
});

describe("mine and assignee chips for staff", () => {
  it("admin linked to an owner gets 'mine', categories, then the other owners; a member gets no owner chips", async () => {
    const t = newT();
    const { admin, owners: o, ids } = await world(t);
    await admin.mutation(api.settings.setAssigneeEmail, { assigneeId: o.o2, email: ADMIN });
    const chips = (await admin.query(api.inbox.filters, {})).chips;
    expect(chips.map((c) => [c.kind, c.category ?? c.name ?? null, c.count])).toEqual([
      ["all", null, 4],
      ["unread", null, 4],
      ["mine", INITIAL_ASSIGNEES[1], 1],
      ["category", CAT_A, 2],
      ["category", CAT_B, 1],
      ["assignee", INITIAL_ASSIGNEES[0], 2],
      ["assignee", INITIAL_ASSIGNEES[2], 0],
      ["assignee", INITIAL_ASSIGNEES[3], 0],
    ]);
    expect((await admin.query(api.inbox.conversations, { filter: { kind: "mine" } })).map((c) => c._id)).toEqual([ids.g2.c]);
    expect((await admin.query(api.inbox.conversations, { filter: { kind: "assignee", assigneeId: o.o1 } })).map((c) => c._id).sort()).toEqual([ids.g1.c, ids.g3.c].sort());

    await admin.mutation(api.settings.addEmail, { email: MEMBER, role: "member" });
    const { as: member } = await signIn(t, MEMBER);
    expect((await member.query(api.inbox.filters, {})).chips.map((c) => c.kind)).toEqual(["all", "unread", "category", "category"]);
  });

  it("guests.list filters by owner and names it; counts and dashboard are per owner", async () => {
    const t = newT();
    const { admin, owners: o } = await world(t);
    await guest(t, 4, { category: CAT_B }); // no owner
    expect((await admin.query(api.guests.list, { assigneeId: o.o1 })).map((g) => [g.phone, g.assigneeName])).toEqual([
      ["966500000001", INITIAL_ASSIGNEES[0]],
      ["966500000003", INITIAL_ASSIGNEES[0]],
    ]);
    expect((await admin.query(api.guests.list, { assigneeId: "none" })).map((g) => g.phone)).toEqual(["966500000004"]);
    const counts = await admin.query(api.guests.counts, {});
    expect(counts.byAssignee.map((a) => a.count)).toEqual([2, 1, 0, 0]);
    expect(counts.unassigned).toBe(1);
    const d = await admin.query(api.dashboard.get, {});
    expect(d.byAssignee.map((a) => a.total)).toEqual([2, 1, 0, 0]);
    expect(d.unassigned.total).toBe(1);
  });
});

describe("initial split", () => {
  async function many(t: T, category: string, n: number, start: number) {
    await t.run(async (ctx) => {
      for (let i = 0; i < n; i++) {
        const k = start + i;
        await ctx.db.insert("guests", {
          name: `ضيف ${k}`,
          phone: `9665${String(10000000 + k).padStart(8, "0")}`,
          category,
          rsvp: "none",
          order: n - i, // reverse insertion vs sheet order, to prove ordering by `order`
          isTest: false,
          createdAt: 1,
          updatedAt: 1,
        });
      }
    });
  }

  it("70 / 70 / rest by sheet order, fixed categories to owners 3 and 4; dry run writes nothing; idempotent", async () => {
    const t = newT();
    const [o1, o2, o3, o4] = await owners(t);
    await many(t, CATEGORIES[0], 75, 0); // المدعوين الرئيسيين
    await many(t, CATEGORIES[1], 72, 100); // المدعوين العامين
    let k = 200;
    for (const c of CATEGORIES.slice(2)) await many(t, c, 2, (k += 10));
    await guest(t, 42, { isTest: true });

    const dry = await t.mutation(internal.assignments.applyInitialSplit, { dryRun: true });
    expect(dry).toMatchObject({ dryRun: true, changed: 159, perOwner: { "1": 70, "2": 70, "3": 5 + 6, "4": 2 + 6 } });
    expect(await t.run(async (ctx) => (await ctx.db.query("guests").collect()).filter((g) => g.assigneeId).length)).toBe(0);

    const real = await t.mutation(internal.assignments.applyInitialSplit, {});
    expect(real.changed).toBe(159);
    expect(real.perCategory[0]).toEqual({ category: CATEGORIES[0], perOwner: { "1": 70, "3": 5 } });
    expect(real.perCategory[1]).toEqual({ category: CATEGORIES[1], perOwner: { "2": 70, "4": 2 } });
    expect(real.perCategory.map((c) => c.category)).toEqual([...CATEGORIES]);
    const rows = await t.run(async (ctx) => ctx.db.query("guests").collect());
    const firstMain = rows.filter((g) => g.category === CATEGORIES[0] && !g.isTest).sort((a, b) => a.order - b.order);
    expect(firstMain.slice(0, 70).every((g) => g.assigneeId === o1)).toBe(true);
    expect(firstMain.slice(70).every((g) => g.assigneeId === o3)).toBe(true);
    expect(rows.filter((g) => g.category === "الكورت").every((g) => g.assigneeId === o3)).toBe(true);
    expect(rows.filter((g) => g.category === "سلطانة").every((g) => g.assigneeId === o4)).toBe(true);
    expect(rows.find((g) => g.isTest)!.assigneeId).toBeUndefined();
    expect(o2).toBeDefined();

    expect((await t.mutation(internal.assignments.applyInitialSplit, {})).changed).toBe(0); // idempotent
  });

  it("keeps existing owners unless overwrite is set", async () => {
    const t = newT();
    const [o1, , , o4] = await owners(t);
    const g = await guest(t, 1, { category: CATEGORIES[0], assigneeId: o4 });
    expect(await t.mutation(internal.assignments.applyInitialSplit, {})).toMatchObject({ changed: 0, keptExisting: 1 });
    expect((await t.run(async (ctx) => ctx.db.get(g)))!.assigneeId).toBe(o4);
    expect(await t.mutation(internal.assignments.applyInitialSplit, { overwrite: true })).toMatchObject({ changed: 1 });
    expect((await t.run(async (ctx) => ctx.db.get(g)))!.assigneeId).toBe(o1);
  });
});
