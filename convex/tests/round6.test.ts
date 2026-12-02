// @vitest-environment edge-runtime
// Behavioural tests for safety review round 3 (items 1–8). fetch is always mocked; data made up.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { ACCEPTED, ADMIN, MEMBER, approvedTemplate, guest, mockFetch, newT, settingsRow, setEnv, signIn, type T } from "./harness.helper";
import { RESEND_PHRASE, TEST_MODE_BLOCKS_LIVE } from "../campaigns";
import { INVITATION_CONFIRM_ADMIN_ONLY } from "../inbox";

const INBOX = "inbox@example.invalid";
const ALL = { kind: "all" as const };
const MAIN = "المدعوين الرئيسيين";

beforeEach(() => {
  vi.useFakeTimers();
  setEnv();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

type As = Awaited<ReturnType<typeof signIn>>["as"];
async function owners(t: T) {
  await t.mutation(internal.bootstrap.run, {});
  return await t.run(async (ctx) => (await ctx.db.query("assignees").withIndex("by_order").collect()).map((a) => a._id));
}
async function conversation(t: T, phone: string, guestId?: Id<"guests">, lastInboundAt = Date.now()) {
  return await t.run(async (ctx) => ctx.db.insert("conversations", { phone, guestId, lastInboundAt, lastMessageAt: lastInboundAt, lastPreview: "", unreadCount: 0 }));
}
async function start(admin: As, templateId: Id<"templates">) {
  const p = await admin.query(api.campaigns.preview, { templateId, audience: ALL });
  return await admin.mutation(api.campaigns.start, { templateId, audience: ALL, previewToken: p.previewToken });
}
async function rows(t: T, campaignId: Id<"campaigns">) {
  return await t.run(async (ctx) => (await ctx.db.query("campaignRecipients").collect()).filter((r) => r.campaignId === campaignId));
}
const mid = (p: unknown) => (p as { messageId: Id<"messages"> }).messageId;

describe("1. manual sends are re-authorised at dispatch", () => {
  it("guest reassigned between prepare and dispatch (inbox account)", async () => {
    const t = newT();
    await settingsRow(t, false);
    const [o1, o2] = await owners(t);
    const { as: admin } = await signIn(t, ADMIN);
    await admin.mutation(api.settings.addEmail, { email: INBOX, role: "inbox" });
    await admin.mutation(api.settings.setAssigneeEmail, { assigneeId: o1, email: INBOX });
    const { userId } = await signIn(t, INBOX);
    const g = await guest(t, 1, { assigneeId: o1 });
    const conv = await conversation(t, "966500000001", g);
    const calls = mockFetch([ACCEPTED()]);
    const prep = await t.mutation(internal.whatsapp.send.prepare, { to: "966500000001", content: { type: "text", text: "أهلاً" }, sentByEmail: INBOX, actorUserId: userId, conversationId: conv });
    expect(prep.ok).toBe(true);
    await t.run(async (ctx) => ctx.db.patch(g, { assigneeId: o2 }));
    expect(await t.mutation(internal.whatsapp.send.beginDispatch, { messageId: mid(prep), to: "966500000001" })).toMatchObject({ ok: false, code: "out_of_scope" });
    expect(calls).toHaveLength(0);
  });

  it("account removed between prepare and dispatch", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    await admin.mutation(api.settings.addEmail, { email: MEMBER, role: "member" });
    const { userId } = await signIn(t, MEMBER);
    await guest(t, 1);
    const conv = await conversation(t, "966500000001");
    const prep = await t.mutation(internal.whatsapp.send.prepare, { to: "966500000001", content: { type: "text", text: "أهلاً" }, sentByEmail: MEMBER, actorUserId: userId, conversationId: conv });
    await admin.mutation(api.settings.removeEmail, { email: MEMBER });
    expect(await t.mutation(internal.whatsapp.send.beginDispatch, { messageId: mid(prep), to: "966500000001" })).toMatchObject({ ok: false, code: "sender_not_allowed" });
  });

  it("role changed to inbox before a template dispatch", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    await admin.mutation(api.settings.addEmail, { email: MEMBER, role: "member" });
    const { userId } = await signIn(t, MEMBER);
    const tpl = await approvedTemplate(t);
    await guest(t, 1);
    const conv = await conversation(t, "966500000001");
    const prep = await t.mutation(internal.whatsapp.send.prepare, {
      to: "966500000001",
      content: { type: "template", templateId: tpl, greetingName: "س" },
      sentByEmail: MEMBER,
      actorUserId: userId,
      conversationId: conv,
    });
    expect(prep.ok).toBe(true);
    await admin.mutation(api.settings.setRole, { email: MEMBER, role: "inbox" });
    expect(await t.mutation(internal.whatsapp.send.beginDispatch, { messageId: mid(prep), to: "966500000001" })).toMatchObject({ ok: false, code: "sender_not_allowed" });
  });

  it("the 24-hour window expires between prepare and dispatch", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin, userId } = await signIn(t, ADMIN);
    await guest(t, 1);
    const conv = await conversation(t, "966500000001", undefined, Date.now() - 24 * 3600_000 + 60_000);
    const prep = await t.mutation(internal.whatsapp.send.prepare, { to: "966500000001", content: { type: "text", text: "أهلاً" }, sentByEmail: ADMIN, actorUserId: userId, conversationId: conv });
    expect(prep.ok).toBe(true);
    vi.setSystemTime(Date.now() + 2 * 60_000);
    expect(await t.mutation(internal.whatsapp.send.beginDispatch, { messageId: mid(prep), to: "966500000001" })).toMatchObject({ ok: false, code: "window_closed" });
    expect(admin).toBeDefined();
  });
});

describe("2. possible sends are remembered per attempt", () => {
  it("uncertain A, approved resend B rejected => retryFailed and a later campaign still skip the phone", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t);
    await guest(t, 1);
    mockFetch([{ status: 502, json: {} }, { status: 400, json: { error: { code: 131026, message: "x" } } }]);
    const id = await start(admin, tpl);
    await t.action(internal.campaigns.work, { campaignId: id });
    const r = (await rows(t, id))[0];
    expect(r.status).toBe("uncertain");
    await admin.mutation(api.campaigns.resolveUncertain, { recipientId: r._id, as: "resend", confirmPhrase: RESEND_PHRASE });
    await admin.mutation(api.campaigns.resume, { campaignId: id }).catch(() => undefined); // campaign may be paused
    await t.action(internal.campaigns.work, { campaignId: id });
    const after = (await rows(t, id))[0];
    expect(after.status).toBe("failed"); // B was rejected
    expect(after.resendWaiver).toBeUndefined(); // the approval is used up
    expect(await admin.mutation(api.campaigns.retryFailed, { campaignId: id })).toEqual({ requeued: 0, skippedDuplicates: 1 });
    expect(await admin.query(api.campaigns.get, { id })).toMatchObject({ retryableFailed: 0, failedDuplicateBlocked: 1 });
    expect((await admin.query(api.campaigns.preview, { templateId: tpl, audience: ALL })).alreadySent).toBe(1);
  });

  it("an uncertain manual invitation still blocks after its template is gone; sent templates cannot be deleted", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const invA = await approvedTemplate(t, "invitation", "inv_a");
    const invB = await approvedTemplate(t, "invitation", "inv_b");
    const g = await guest(t, 1);
    await t.run(async (ctx) => {
      const conv = await ctx.db.insert("conversations", { phone: "966500000001", lastMessageAt: 1, lastPreview: "", unreadCount: 0 });
      await ctx.db.insert("messages", { conversationId: conv, phone: "966500000001", direction: "out", kind: "template", body: "x", status: "uncertain", templateId: invA, templatePurpose: "invitation", guestId: g, createdAt: 1 });
    });
    await expect(admin.mutation(api.templates.remove, { id: invA })).rejects.toThrow("لا يمكن حذفه");
    await t.run(async (ctx) => ctx.db.delete(invA)); // even if it disappeared somehow
    expect(await admin.query(api.campaigns.preview, { templateId: invB, audience: ALL })).toMatchObject({ count: 0, alreadySent: 1 });
  });
});

describe("3. resend is refused for a live campaign under test mode", () => {
  it("same error as resume/retry", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t);
    await guest(t, 1);
    mockFetch([{ status: 502, json: {} }]);
    const id = await start(admin, tpl);
    await t.action(internal.campaigns.work, { campaignId: id });
    await admin.mutation(api.settings.setTestMode, { on: true });
    await expect(admin.mutation(api.campaigns.resolveUncertain, { campaignId: id, as: "resend", confirmPhrase: RESEND_PHRASE })).rejects.toThrow(TEST_MODE_BLOCKS_LIVE);
  });
});

describe("4. template content ordering", () => {
  const webhook = (t: T, text: string, time: number) =>
    t.mutation(internal.whatsapp.webhook.ingest, {
      body: JSON.stringify({
        object: "whatsapp_business_account",
        entry: [{ id: "200000000000002", time, changes: [{ field: "message_template_components_update", value: { message_template_id: 777, message_template_name: "demo_tpl", message_template_language: "ar", message_template_element: text } }] }],
      }),
    });

  it("a refresh that started before a webhook changed the body discards its body and schedules a re-fetch", async () => {
    const t = newT();
    await settingsRow(t, true);
    const tpl = await approvedTemplate(t);
    await t.run(async (ctx) => ctx.db.patch(tpl, { metaTemplateId: "777" }));
    const refreshStarted = Date.now();
    vi.setSystemTime(refreshStarted + 1000);
    await webhook(t, "نص من الويبهوك يا {{1}} أهلاً.", Math.floor(Date.now() / 1000));
    await t.mutation(internal.templates.applyMetaStatuses, {
      items: [{ id: "777", name: "demo_tpl", language: "ar", status: "PAUSED", bodyText: "نص قديم من التحديث يا {{1}} أهلاً." }],
      startedAt: refreshStarted,
    });
    const row = (await t.run(async (ctx) => ctx.db.get(tpl)))!;
    expect(row.bodyText).toBe("نص من الويبهوك يا {{1}} أهلاً.");
    expect(row.status).toBe("PAUSED"); // statuses still apply
    expect(row.contentRevision).toBe(2); // body adopted (+1) and quick replies unreadable until a refresh (+1)
    // re-fetches are scheduled (one for the discarded body, one for the unreadable quick replies)
    const jobs = await t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).filter((j) => j.name.includes("refreshFromMeta")));
    expect(jobs.length).toBeGreaterThanOrEqual(1);
  });

  it("a webhook older than the latest applied observation is history only", async () => {
    const t = newT();
    await settingsRow(t, true);
    const tpl = await approvedTemplate(t);
    await t.run(async (ctx) => ctx.db.patch(tpl, { metaTemplateId: "777" }));
    const startedAt = Date.now();
    await t.mutation(internal.templates.applyMetaStatuses, { items: [{ id: "777", name: "demo_tpl", language: "ar", status: "APPROVED", bodyText: "نص التحديث يا {{1}} أهلاً." }], startedAt });
    await webhook(t, "نص ويبهوك أقدم يا {{1}} أهلاً.", Math.floor((startedAt - 60_000) / 1000));
    const row = (await t.run(async (ctx) => ctx.db.get(tpl)))!;
    expect(row.bodyText).toBe("نص التحديث يا {{1}} أهلاً.");
    expect(row.contentObservedAt).toBe(startedAt);
    const history = await t.run(async (ctx) => (await ctx.db.query("accountEvents").collect()).filter((e) => e.field === "message_template_components_update"));
    expect(history).toHaveLength(1);
    expect(history[0].summary).toContain("السجل فقط");
  });
});

describe("5. owners are never silently lost", () => {
  it("import with replace updates in place by phone, removes the rest (blocking queued rows), and gives new guests an owner", async () => {
    const t = newT();
    await settingsRow(t, false);
    const [o1, o2, o3, o4] = await owners(t);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t);
    const keep = await guest(t, 1, { assigneeId: o4, rsvp: "confirmed", rsvpSource: "button", rsvpAt: 5 });
    const gone = await guest(t, 2, { assigneeId: o2 });
    const conv = await conversation(t, "966500000001", keep);
    const id = await start(admin, tpl); // queued rows for both
    const r = await t.mutation(internal.sheet.applyImport, {
      replace: true,
      actorEmail: "cli",
      guests: [
        { row: 3, name: "اسم محدّث", phone: "966500000001", category: MAIN, invitationSent: false, rsvp: "confirmed", order: 3 },
        { row: 4, name: "ضيف جديد", phone: "966500000003", category: "سلطانة", invitationSent: false, rsvp: "none", order: 4 },
      ],
    });
    expect(r).toMatchObject({ created: 1, updated: 1, removed: 1 });
    const [k, gGone, c] = await t.run(async (ctx) => [await ctx.db.get(keep), await ctx.db.get(gone), await ctx.db.get(conv)]);
    expect(k).toMatchObject({ name: "اسم محدّث", assigneeId: o4, rsvpSource: "button", rsvpAt: 5 });
    expect(gGone).toBeNull();
    expect(c!.guestId).toBe(keep);
    const goneRow = (await rows(t, id)).find((x) => x.guestId === gone)!;
    expect(goneRow).toMatchObject({ status: "blocked", errorCode: "guest_changed" });
    const fresh = await t.run(async (ctx) => ctx.db.query("guests").withIndex("by_phone", (q) => q.eq("phone", "966500000003")).unique());
    expect(fresh!.assigneeId).toBe(o4);
    expect([o1, o3]).toBeDefined();
  });

  it("guests.create applies the standing rule; update cannot remove a real guest's owner", async () => {
    const t = newT();
    await settingsRow(t, false);
    const [o1, , o3, o4] = await owners(t);
    const { as: admin } = await signIn(t, ADMIN);
    await t.run(async (ctx) => {
      for (let i = 0; i < 69; i++) {
        await ctx.db.insert("guests", { name: `م${i}`, phone: `96650100${String(i).padStart(4, "0")}`, category: MAIN, rsvp: "none", order: i, isTest: false, assigneeId: o1, createdAt: 1, updatedAt: 1 });
      }
    });
    const a = await admin.mutation(api.guests.create, { name: "السبعون", phone: "0500000070", category: MAIN });
    const b = await admin.mutation(api.guests.create, { name: "الحادي والسبعون", phone: "0500000071", category: MAIN });
    const c = await admin.mutation(api.guests.create, { name: "سلطانة", phone: "0500000072", category: "سلطانة" });
    const got = await t.run(async (ctx) => [(await ctx.db.get(a))!.assigneeId, (await ctx.db.get(b))!.assigneeId, (await ctx.db.get(c))!.assigneeId]);
    expect(got).toEqual([o1, o3, o4]);
    await expect(admin.mutation(api.guests.update, { id: a, name: "السبعون", phone: "0500000070", category: MAIN, assigneeId: null })).rejects.toThrow("لا بد من مسؤول");
    expect((await admin.query(api.guests.counts, {})).unassigned).toBe(0);
  });
});

describe("6. owner links move atomically; one-save editor", () => {
  it("setAssigneeEmail moves the link; updateAssignee renames and links at once", async () => {
    const t = newT();
    await settingsRow(t, true);
    const [o1, o2] = await owners(t);
    const { as: admin } = await signIn(t, ADMIN);
    await admin.mutation(api.settings.addEmail, { email: INBOX, role: "inbox" });
    await admin.mutation(api.settings.setAssigneeEmail, { assigneeId: o1, email: INBOX });
    await admin.mutation(api.settings.setAssigneeEmail, { assigneeId: o2, email: INBOX });
    let list = await admin.query(api.settings.assignees, {});
    expect([list[0].email, list[1].email]).toEqual([undefined, INBOX]);
    await admin.mutation(api.settings.updateAssignee, { assigneeId: o1, name: "اسم جديد", email: INBOX });
    list = await admin.query(api.settings.assignees, {});
    expect([list[0].name, list[0].email, list[1].email]).toEqual(["اسم جديد", INBOX, undefined]);
  });
});

describe("7. UI data", () => {
  it("inbox.filters carries testMode and testModeSettling for inbox accounts", async () => {
    const t = newT();
    await settingsRow(t, true);
    const [o1] = await owners(t);
    const { as: admin } = await signIn(t, ADMIN);
    await admin.mutation(api.settings.addEmail, { email: INBOX, role: "inbox" });
    await admin.mutation(api.settings.setAssigneeEmail, { assigneeId: o1, email: INBOX });
    const { as: inbox } = await signIn(t, INBOX);
    expect(await inbox.query(api.inbox.filters, {})).toMatchObject({ testMode: true, testModeSettling: 0 });
  });

  it("the duplicate refusal carries a machine-readable reason; invitation confirmation is admin-only", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    await admin.mutation(api.settings.addEmail, { email: MEMBER, role: "member" });
    const { as: member } = await signIn(t, MEMBER);
    const invA = await approvedTemplate(t, "invitation", "inv_a");
    const invB = await approvedTemplate(t, "invitation", "inv_b");
    await guest(t, 1);
    const conv = await conversation(t, "966500000001");
    mockFetch([ACCEPTED("wamid.X1"), ACCEPTED("wamid.X2")]);
    await admin.action(api.inbox.sendTemplate, { conversationId: conv, templateId: invA });
    let data: unknown;
    try {
      await member.action(api.inbox.sendTemplate, { conversationId: conv, templateId: invB });
    } catch (e) {
      data = (e as { data?: unknown }).data;
    }
    expect(data).toMatchObject({ code: "duplicate", reason: "other_invitation" });
    await expect(member.action(api.inbox.sendTemplate, { conversationId: conv, templateId: invB, confirmDuplicate: true })).rejects.toThrow(INVITATION_CONFIRM_ADMIN_ONLY);
    expect((await admin.action(api.inbox.sendTemplate, { conversationId: conv, templateId: invB, confirmDuplicate: true })).status).toBe("sent");
  });

  it("campaigns.get explains failed vs retryable", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t);
    await guest(t, 1);
    await guest(t, 2);
    mockFetch([{ status: 502, json: {} }, { status: 400, json: { error: { code: 131026, message: "x" } } }]);
    const id = await start(admin, tpl);
    await t.action(internal.campaigns.work, { campaignId: id });
    const uncertain = (await rows(t, id)).find((r) => r.status === "uncertain")!;
    await admin.mutation(api.campaigns.resolveUncertain, { recipientId: uncertain._id, as: "failed_no_resend" });
    expect(await admin.query(api.campaigns.get, { id })).toMatchObject({ retryableFailed: 1, failedClosedNoResend: 1, failedDuplicateBlocked: 0 });
  });
});
