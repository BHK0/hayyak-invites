// @vitest-environment edge-runtime
// Several test numbers, test answers kept apart from real ones, and admin-only deleting.
// fetch is always mocked; every phone and name is made up.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { ACCEPTED, ADMIN, MEMBER, approvedTemplate, guest, mockFetch, newT, settingsRow, setEnv, signIn, TEST_NUMBER, type T } from "./harness.helper";
import { checkRecipient, MAX_TEST_RECIPIENTS, testRecipientSet } from "../lib/sendGuard";
import { applyWebhook } from "../whatsapp/webhook";
import { DELETE_ALL_PHRASE, KEEP_REAL_SEND } from "../inbox";

beforeEach(() => {
  vi.useFakeTimers();
  setEnv();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const EXTRA = "966500000050";
const REAL = "966500000001";

describe("testRecipientSet / guard with added numbers", () => {
  it("permanent number first, then at most 4 valid distinct added numbers", () => {
    const many = ["966500000051", "966500000051", "0500000052", "966500000053", 7, null, "966500000054", "966500000055", "966500000056"];
    const set = testRecipientSet(TEST_NUMBER, many);
    expect(set).toEqual([TEST_NUMBER, "966500000051", "966500000053", "966500000054", "966500000055"]);
    expect(set).toHaveLength(MAX_TEST_RECIPIENTS);
  });

  it("no permanent number: nothing is a test number and every send is refused", () => {
    expect(testRecipientSet("", [EXTRA])).toEqual([]);
    expect(checkRecipient({ testMode: true, recipient: EXTRA, testRecipient: "", extraTestRecipients: [EXTRA] }).allowed).toBe(false);
  });

  it("test mode on: an added number is allowed, any other number is refused", () => {
    expect(checkRecipient({ testMode: true, recipient: EXTRA, testRecipient: TEST_NUMBER, extraTestRecipients: [EXTRA] }).allowed).toBe(true);
    expect(checkRecipient({ testMode: true, recipient: REAL, testRecipient: TEST_NUMBER, extraTestRecipients: [EXTRA] }).allowed).toBe(false);
    for (const junk of [undefined, null, "966500000050", { 0: EXTRA }, [EXTRA + "1"], ["+966500000050"]]) {
      expect(checkRecipient({ testMode: true, recipient: EXTRA, testRecipient: TEST_NUMBER, extraTestRecipients: junk }).allowed).toBe(false);
    }
  });
});

async function startAll(admin: Awaited<ReturnType<typeof signIn>>["as"], templateId: Id<"templates">) {
  const p = await admin.query(api.campaigns.preview, { templateId, audience: { kind: "all" } });
  return await admin.mutation(api.campaigns.start, { templateId, audience: { kind: "all" }, previewToken: p.previewToken });
}

function press(from: string, payload: string, id: string, context?: string) {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "200000000000002",
        changes: [
          {
            field: "messages",
            value: {
              metadata: { phone_number_id: "100000000000001" },
              messages: [
                { from, id, timestamp: String(Math.floor(Date.now() / 1000)), type: "button", button: { payload, text: "x" }, ...(context ? { context: { id: context } } : {}) },
              ],
            },
          },
        ],
      },
    ],
  };
}

describe("adding and removing test numbers", () => {
  it("admin only; five in total; a number that is not a guest gets a hidden test guest", async () => {
    const t = newT();
    await settingsRow(t, true);
    await t.run(async (ctx) => ctx.db.insert("allowedEmails", { email: MEMBER, role: "member", addedBy: "x", addedAt: 1 }));
    const { as: admin } = await signIn(t, ADMIN);
    const { as: member } = await signIn(t, MEMBER);
    await expect(member.mutation(api.settings.addTestRecipient, { phone: "0500000050" })).rejects.toThrow("للمشرف فقط");
    await expect(admin.mutation(api.settings.addTestRecipient, { phone: "12345" })).rejects.toThrow("سعودي");
    await expect(admin.mutation(api.settings.addTestRecipient, { phone: TEST_NUMBER })).rejects.toThrow("بالفعل");

    expect(await admin.mutation(api.settings.addTestRecipient, { phone: "050 000 0050", name: "مساعد" })).toEqual({ realGuest: false });
    const made = await t.run(async (ctx) => ctx.db.query("guests").withIndex("by_phone", (q) => q.eq("phone", EXTRA)).unique());
    expect(made).toMatchObject({ isTest: true, name: "مساعد" });
    for (const n of [51, 52, 53]) await admin.mutation(api.settings.addTestRecipient, { phone: `05000000${n}` });
    await expect(admin.mutation(api.settings.addTestRecipient, { phone: "0500000054" })).rejects.toThrow(String(MAX_TEST_RECIPIENTS));
    expect((await admin.query(api.settings.get, {})).extraTestRecipients.map((r) => r.local)).toEqual(["0500000050", "0500000051", "0500000052", "0500000053"]);

    await admin.mutation(api.settings.removeTestRecipient, { phone: EXTRA });
    expect(await t.run(async (ctx) => ctx.db.query("guests").withIndex("by_phone", (q) => q.eq("phone", EXTRA)).unique())).toBeNull();
    expect((await admin.query(api.settings.get, {})).extraTestRecipients).toHaveLength(3);
  });

  it("editing: the name and the number change in place; a taken number is refused; the old number stops receiving", async () => {
    const t = newT();
    await settingsRow(t, true);
    await t.run(async (ctx) => ctx.db.insert("allowedEmails", { email: MEMBER, role: "member", addedBy: "x", addedAt: 1 }));
    const { as: admin } = await signIn(t, ADMIN);
    const { as: member } = await signIn(t, MEMBER);
    const tpl = await approvedTemplate(t, "invitation");
    await guest(t, 1); // a real guest at REAL
    await admin.mutation(api.settings.addTestRecipient, { phone: EXTRA, name: "مساعد" });
    await admin.mutation(api.settings.addTestRecipient, { phone: "0500000051" });
    const byPhone = (phone: string) => t.run(async (ctx) => ctx.db.query("guests").withIndex("by_phone", (q) => q.eq("phone", phone)).unique());

    await expect(member.mutation(api.settings.updateTestRecipient, { phone: EXTRA, name: "x" })).rejects.toThrow("للمشرف فقط");
    await expect(admin.mutation(api.settings.updateTestRecipient, { phone: "0500000077", name: "x" })).rejects.toThrow("ليس من أرقام التجربة");
    await expect(admin.mutation(api.settings.updateTestRecipient, { phone: EXTRA, newPhone: "123" })).rejects.toThrow("سعودي");
    await expect(admin.mutation(api.settings.updateTestRecipient, { phone: EXTRA, newPhone: "0500000051" })).rejects.toThrow("بالفعل");
    await expect(admin.mutation(api.settings.updateTestRecipient, { phone: EXTRA, newPhone: TEST_NUMBER })).rejects.toThrow("بالفعل");

    // Name only.
    await admin.mutation(api.settings.updateTestRecipient, { phone: EXTRA, name: "أبو سعد" });
    expect(await byPhone(EXTRA)).toMatchObject({ isTest: true, name: "أبو سعد", greetingName: "أبو سعد" });

    // Number only: same place in the list, the name follows, the old test guest is gone.
    expect(await admin.mutation(api.settings.updateTestRecipient, { phone: EXTRA, newPhone: "0500000060" })).toEqual({ realGuest: false });
    expect((await admin.query(api.settings.get, {})).extraTestRecipients.map((r) => r.local)).toEqual(["0500000060", "0500000051"]);
    expect(await byPhone(EXTRA)).toBeNull();
    expect(await byPhone("966500000060")).toMatchObject({ isTest: true, name: "أبو سعد" });
    const calls = mockFetch([]);
    const r = await t.action(internal.whatsapp.send.send, { to: EXTRA, content: { type: "template", templateId: tpl, greetingName: "x" }, sentByEmail: ADMIN, isTestSend: true });
    expect(r.status).toBe("blocked");
    expect(calls).toHaveLength(0);

    // Moving onto a real guest's number: no test guest is made and the real guest's name is left alone.
    const real = await byPhone(REAL);
    expect(await admin.mutation(api.settings.updateTestRecipient, { phone: "0500000060", newPhone: REAL, name: "اسم آخر" })).toEqual({ realGuest: true });
    expect(await byPhone("966500000060")).toBeNull();
    expect((await byPhone(REAL))?.name).toBe(real?.name);
    expect((await admin.query(api.settings.get, {})).extraTestRecipients).toHaveLength(2);
  });

  it("a test campaign reaches every test number and nobody else; a removed number is refused at dispatch", async () => {
    const t = newT();
    await settingsRow(t, true);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t, "invitation");
    await guest(t, 1); // a real guest: never reached
    await guest(t, 42, { isTest: true });
    await admin.mutation(api.settings.addTestRecipient, { phone: EXTRA });
    const calls = mockFetch([ACCEPTED("wamid.T1"), ACCEPTED("wamid.T2")]);
    const id = await startAll(admin, tpl);
    await t.action(internal.campaigns.work, { campaignId: id });
    expect(calls.map((c) => (c.body as { to: string }).to).sort()).toEqual([TEST_NUMBER, EXTRA].sort());
    // Nothing counts: both messages are test messages and no guest is marked invited.
    const state = await t.run(async (ctx) => ({
      flags: (await ctx.db.query("messages").collect()).map((m) => m.isTest),
      invited: (await ctx.db.query("guests").collect()).filter((g) => g.invitationSentAt !== undefined).length,
    }));
    expect(state).toEqual({ flags: [true, true], invited: 0 });

    // Removed number: a new attempt to it never reaches Meta.
    await admin.mutation(api.settings.removeTestRecipient, { phone: EXTRA });
    const before = calls.length;
    const r = await t.action(internal.whatsapp.send.send, { to: EXTRA, content: { type: "template", templateId: tpl, greetingName: "x" }, sentByEmail: ADMIN, isTestSend: true });
    expect(r.status).toBe("blocked");
    expect(calls).toHaveLength(before);
  });
});

describe("the test numbers group", () => {
  it("test mode: a real campaign to the group reaches the test numbers only and counts nothing", async () => {
    const t = newT();
    await settingsRow(t, true);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t, "invitation");
    await guest(t, 1);
    await guest(t, 42, { isTest: true });
    await admin.mutation(api.settings.addTestRecipient, { phone: EXTRA });
    const audience = { kind: "test" as const };
    const p = await admin.query(api.campaigns.preview, { templateId: tpl, audience });
    expect(p).toMatchObject({ count: 2, testModeLimited: true });
    const calls = mockFetch([ACCEPTED("wamid.G1"), ACCEPTED("wamid.G2")]);
    const id = await admin.mutation(api.campaigns.start, { templateId: tpl, audience, previewToken: p.previewToken });
    await t.action(internal.campaigns.work, { campaignId: id });
    expect(calls.map((c) => (c.body as { to: string }).to).sort()).toEqual([TEST_NUMBER, EXTRA].sort());
    const state = await t.run(async (ctx) => ({
      campaign: await ctx.db.get(id),
      invited: (await ctx.db.query("guests").collect()).filter((g) => g.invitationSentAt !== undefined).length,
    }));
    expect(state.campaign).toMatchObject({ testMode: true, audience: { kind: "test" } });
    expect(state.invited).toBe(0);
  });

  it("live mode: the group is refused, in the preview and at start", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t, "invitation");
    await guest(t, 1);
    await guest(t, 42, { isTest: true });
    const audience = { kind: "test" as const };
    const calls = mockFetch([]);
    await expect(admin.query(api.campaigns.preview, { templateId: tpl, audience })).rejects.toThrow("وضع التجربة فقط");
    await expect(admin.mutation(api.campaigns.start, { templateId: tpl, audience, previewToken: "x" })).rejects.toThrow("وضع التجربة فقط");
    expect(calls).toHaveLength(0);
    expect(await t.run(async (ctx) => (await ctx.db.query("campaigns").collect()).length)).toBe(0);
  });
});

describe("answers given while testing never count", () => {
  async function setup(t: T) {
    await settingsRow(t, true, { autoReplyEnabled: true, extraTestRecipients: [REAL] });
    const tpl = await approvedTemplate(t, "invitation");
    const g = await guest(t, 1); // a REAL guest whose number is a test number
    return { tpl, g };
  }

  it("a real guest on a test number: the press lands in testRsvp, the real answer and the sheet stay untouched", async () => {
    const t = newT();
    const { g } = await setup(t);
    await t.run(async (ctx) => applyWebhook(ctx, press(REAL, "RSVP_CONFIRM", "wamid.P1")));
    const after = await t.run(async (ctx) => ({ g: await ctx.db.get(g), m: await ctx.db.query("mirrorState").first() }));
    expect(after.g).toMatchObject({ rsvp: "none", testRsvp: "confirmed" });
    expect(after.g!.rsvpAt).toBeUndefined();
    expect(after.m?.dirty ?? false).toBe(false);
    // The thank-you is still sent (to the test number), tied to the test answer.
    const jobs = await t.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect());
    const job = jobs.find((j) => j.name.includes("send"));
    expect((job!.args[0] as { autoReplyFor: unknown }).autoReplyFor).toMatchObject({ guestId: g, rsvp: "confirmed", test: true });
    const calls = mockFetch([ACCEPTED("wamid.TY")]);
    const r = await t.action(internal.whatsapp.send.send, job!.args[0] as never);
    expect(r.status).toBe("accepted");
    expect((calls[0].body as { to: string }).to).toBe(REAL);
  });

  it("after going live, a late press on an old test message still does not count; a real press does", async () => {
    const t = newT();
    const { tpl, g } = await setup(t);
    const conv = await t.run(async (ctx) => ctx.db.insert("conversations", { phone: REAL, guestId: g, lastMessageAt: 1, lastPreview: "", unreadCount: 0 }));
    await t.run(async (ctx) =>
      ctx.db.insert("messages", { conversationId: conv, phone: REAL, direction: "out", kind: "template", body: "x", status: "delivered", waMessageId: "wamid.OLDTEST", templateId: tpl, isTest: true, createdAt: 1 }),
    );
    await settingsRow(t, false, { autoReplyEnabled: false });
    await t.run(async (ctx) => applyWebhook(ctx, press(REAL, "RSVP_DECLINE", "wamid.P2", "wamid.OLDTEST")));
    expect(await t.run(async (ctx) => ctx.db.get(g))).toMatchObject({ rsvp: "none", testRsvp: "declined" });
    await t.run(async (ctx) => applyWebhook(ctx, press(REAL, "RSVP_CONFIRM", "wamid.P3")));
    expect(await t.run(async (ctx) => ctx.db.get(g))).toMatchObject({ rsvp: "confirmed", rsvpSource: "button" });
  });
});

describe("deleting conversations", () => {
  async function conversation(t: T, phone: string, msg: Record<string, unknown>) {
    return await t.run(async (ctx) => {
      const c = await ctx.db.insert("conversations", { phone, lastMessageAt: 1, lastPreview: "", unreadCount: 0 });
      const m = await ctx.db.insert("messages", { conversationId: c, phone, direction: "out", kind: "template", body: "x", status: "delivered", createdAt: 1, ...msg } as never);
      await ctx.db.insert("messageEvents", { messageId: m, status: "delivered", source: "webhook", at: 1, receivedAt: 1, matched: true });
      return c;
    });
  }

  it("admin only; a test conversation goes with its messages and history; a real template send is kept", async () => {
    const t = newT();
    await settingsRow(t, true);
    await t.run(async (ctx) => ctx.db.insert("allowedEmails", { email: MEMBER, role: "member", addedBy: "x", addedAt: 1 }));
    const { as: admin } = await signIn(t, ADMIN);
    const { as: member } = await signIn(t, MEMBER);
    const tpl = await approvedTemplate(t);
    const testConv = await conversation(t, TEST_NUMBER, { templateId: tpl, isTest: true, waMessageId: "wamid.A" });
    const realConv = await conversation(t, REAL, { templateId: tpl, waMessageId: "wamid.B" });

    await expect(member.mutation(api.inbox.deleteConversation, { conversationId: testConv })).rejects.toThrow("للمشرف فقط");
    await expect(admin.mutation(api.inbox.deleteConversation, { conversationId: realConv })).rejects.toThrow(KEEP_REAL_SEND);
    expect(await admin.mutation(api.inbox.deleteConversation, { conversationId: testConv })).toMatchObject({ messages: 1 });
    const left = await t.run(async (ctx) => ({
      c: (await ctx.db.query("conversations").collect()).map((c) => c.phone),
      m: (await ctx.db.query("messages").collect()).length,
      e: (await ctx.db.query("messageEvents").collect()).length,
    }));
    expect(left).toEqual({ c: [REAL], m: 1, e: 1 });
  });

  it("start fresh: needs the phrase; removes test conversations, test campaigns and test answers; keeps real sends", async () => {
    const t = newT();
    await settingsRow(t, true);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t);
    await guest(t, 42, { isTest: true, rsvp: "confirmed", rsvpAt: 5, autoReplyConfirmedAt: 5 });
    const real = await guest(t, 1, { testRsvp: "declined", testRsvpAt: 5, autoReplyDeclinedAt: 5, rsvp: "confirmed", rsvpAt: 2 });
    mockFetch([ACCEPTED("wamid.T1")]);
    const campaign = await startAll(admin, tpl);
    await t.action(internal.campaigns.work, { campaignId: campaign });
    await conversation(t, REAL, { templateId: tpl, waMessageId: "wamid.B" });

    await expect(admin.mutation(api.inbox.deleteAll, { confirmPhrase: "نعم" })).rejects.toThrow(DELETE_ALL_PHRASE);
    expect(await admin.query(api.inbox.deleteAllPreview, {})).toMatchObject({ conversations: 1, kept: 1, testCampaigns: 1 });
    expect(await admin.mutation(api.inbox.deleteAll, { confirmPhrase: DELETE_ALL_PHRASE })).toEqual({ conversations: 1, campaigns: 1, kept: 1, more: false });
    const left = await t.run(async (ctx) => ({
      convs: (await ctx.db.query("conversations").collect()).map((c) => c.phone),
      campaigns: (await ctx.db.query("campaigns").collect()).length,
      rows: (await ctx.db.query("campaignRecipients").collect()).length,
      guests: await ctx.db.query("guests").collect(),
    }));
    expect(left.convs).toEqual([REAL]);
    expect(left.campaigns).toBe(0);
    expect(left.rows).toBe(0);
    expect(left.guests.find((g) => g.isTest)).toMatchObject({ rsvp: "none" });
    expect(left.guests.find((g) => g.isTest)!.autoReplyConfirmedAt).toBeUndefined();
    const r = left.guests.find((g) => g._id === real)!;
    expect(r).toMatchObject({ rsvp: "confirmed", rsvpAt: 2 }); // the real answer is never touched
    expect(r.testRsvp).toBeUndefined();
    expect(r.autoReplyDeclinedAt).toBeUndefined();
  });
});
