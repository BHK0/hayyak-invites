// @vitest-environment edge-runtime
// Behavioural tests for safety review round 5 (items 1–6). fetch is always mocked; data made up.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { ACCEPTED, ADMIN, approvedTemplate, guest, mockFetch, newT, settingsRow, setEnv, signIn, TEST_NUMBER, type T } from "./harness.helper";
import { TEMPLATE_CHANGED_AGAIN, TEMPLATE_CHANGE_PENDING, TEST_CAMPAIGN_ONLY_IN_TEST_MODE } from "../campaigns";
import { contentHash, TEMPLATE_UNCONFIRMED } from "../lib/templateContent";
import { parseQuickReplies } from "../lib/templates";

const ALL = { kind: "all" as const };
const WABA = "200000000000002";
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
async function start(admin: As, templateId: Id<"templates">) {
  const p = await admin.query(api.campaigns.preview, { templateId, audience: ALL });
  return await admin.mutation(api.campaigns.start, { templateId, audience: ALL, previewToken: p.previewToken });
}
async function rows(t: T, campaignId: Id<"campaigns">) {
  return await t.run(async (ctx) => (await ctx.db.query("campaignRecipients").collect()).filter((r) => r.campaignId === campaignId));
}
const refresh = (t: T, items: Record<string, unknown>[], startedAt = Date.now()) =>
  t.mutation(internal.templates.applyMetaStatuses, { items: items as never, startedAt });
const statusHook = (t: T, metaId: number, event: string, timeSec: number) =>
  t.mutation(internal.whatsapp.webhook.ingest, {
    body: JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: WABA, time: timeSec, changes: [{ field: "message_template_status_update", value: { event, message_template_id: metaId, message_template_name: "demo_tpl", message_template_language: "ar", reason: "NONE" } }] }] }),
  });
const BTN = ["تأكيد الحضور", "اعتذار"];

describe("1. acceptance is bound to the version shown", () => {
  it("a second change after the screen was shown makes the acceptance fail; the shown values succeed", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t);
    await t.run(async (ctx) => ctx.db.patch(tpl, { metaTemplateId: "901" }));
    await guest(t, 1);
    const id = await start(admin, tpl);
    await expect(
      admin.mutation(api.campaigns.acceptTemplateChange, { campaignId: id, revision: 0, approvalRevision: 0, contentHash: "x" }),
    ).rejects.toThrow("لا تنتظر"); // running, nothing pending
    vi.setSystemTime(Date.now() + 1000);
    await refresh(t, [{ id: "901", name: "demo_tpl", language: "ar", status: "APPROVED", bodyText: "نص أول جديد يا {{1}} أهلاً.", buttonLabels: BTN }]);
    await admin.mutation(api.campaigns.pause, { campaignId: id });
    const tr1 = (await admin.query(api.templates.get, { id: tpl }))!;
    await admin.mutation(api.templates.acknowledgeContentChange, { templateId: tpl, revision: tr1.contentRevision ?? 0 });
    const shown = (await admin.query(api.campaigns.get, { id }))!.pendingTemplate!;
    expect(shown).toMatchObject({ bodyText: "نص أول جديد يا {{1}} أهلاً.", status: "APPROVED", cause: ["content"] });
    vi.setSystemTime(Date.now() + 1000);
    await refresh(t, [{ id: "901", name: "demo_tpl", language: "ar", status: "APPROVED", bodyText: "نص ثانٍ يا {{1}} أهلاً.", buttonLabels: BTN }]);
    const tr = (await admin.query(api.templates.get, { id: tpl }))!;
    await admin.mutation(api.templates.acknowledgeContentChange, { templateId: tpl, revision: tr.contentRevision ?? 0 });
    await expect(
      admin.mutation(api.campaigns.acceptTemplateChange, { campaignId: id, revision: shown.revision, approvalRevision: shown.approvalRevision, contentHash: shown.contentHash }),
    ).rejects.toThrow(TEMPLATE_CHANGED_AGAIN);
    const again = (await admin.query(api.campaigns.get, { id }))!.pendingTemplate!;
    await admin.mutation(api.campaigns.acceptTemplateChange, { campaignId: id, revision: again.revision, approvalRevision: again.approvalRevision, contentHash: again.contentHash });
    expect((await admin.query(api.campaigns.get, { id }))!).toMatchObject({ templateChangePending: false, pendingTemplate: null });
    await admin.mutation(api.campaigns.resume, { campaignId: id });
  });
});

describe("2. buttons are reconciled with Meta", () => {
  it("changed labels block every send until the admin maps each label to an action", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin, userId } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t);
    await t.run(async (ctx) => ctx.db.patch(tpl, { metaTemplateId: "902" }));
    await guest(t, 1);
    const conv = await t.run(async (ctx) => ctx.db.insert("conversations", { phone: "966500000001", lastMessageAt: 1, lastPreview: "", unreadCount: 0 }));
    const calls = mockFetch([ACCEPTED()]);
    vi.setSystemTime(Date.now() + 1000);
    await refresh(t, [{ id: "902", name: "demo_tpl", language: "ar", status: "APPROVED", bodyText: "حيّاكم الله {{1}}، نرجو تأكيد الحضور.", buttonLabels: ["اعتذار", "تأكيد الحضور"] }]);
    const row = (await admin.query(api.templates.get, { id: tpl }))!;
    expect(row.buttonsPending).toMatchObject({ labels: ["اعتذار", "تأكيد الحضور"], reason: "changed" });
    expect(row.sendBlocked.reason).toBe("buttons_changed");
    expect(row.buttons.map((b) => b.text)).toEqual(BTN); // the old mapping is NOT carried over positionally
    // every kind of send refuses
    await expect(admin.query(api.campaigns.preview, { templateId: tpl, audience: ALL })).rejects.toThrow(TEMPLATE_UNCONFIRMED);
    await expect(admin.action(api.inbox.sendTemplate, { conversationId: conv, templateId: tpl })).rejects.toThrow(TEMPLATE_UNCONFIRMED);
    expect(await t.mutation(internal.whatsapp.send.prepare, { to: "966500000001", content: { type: "template", templateId: tpl, greetingName: "س" }, sentByEmail: ADMIN, actorUserId: userId, conversationId: conv }))
      .toMatchObject({ ok: false, result: { errorCode: "template_unconfirmed" } });
    expect(await admin.action(api.campaigns.testSend, { templateId: tpl, sampleName: "س" })).toMatchObject({ status: "blocked", errorCode: "template_unconfirmed" });
    // acknowledgement must name every label, in order, with an explicit action
    const rev = row.contentRevision ?? 0;
    await expect(admin.mutation(api.templates.acknowledgeContentChange, { templateId: tpl, revision: rev })).rejects.toThrow("إجراء لكل زر");
    await expect(
      admin.mutation(api.templates.acknowledgeContentChange, { templateId: tpl, revision: rev, buttons: [{ text: "تأكيد الحضور", action: "confirm" }, { text: "اعتذار", action: "decline" }] }),
    ).rejects.toThrow("إجراء لكل زر");
    await expect(
      admin.mutation(api.templates.acknowledgeContentChange, { templateId: tpl, revision: rev - 1, buttons: [{ text: "اعتذار", action: "decline" }, { text: "تأكيد الحضور", action: "confirm" }] }),
    ).rejects.toThrow("مرة أخرى");
    await admin.mutation(api.templates.acknowledgeContentChange, { templateId: tpl, revision: rev, buttons: [{ text: "اعتذار", action: "decline" }, { text: "تأكيد الحضور", action: "confirm" }] });
    const after = (await admin.query(api.templates.get, { id: tpl }))!;
    expect(after.buttonsPending).toBeNull();
    expect(after.buttons).toEqual([{ text: "اعتذار", action: "decline" }, { text: "تأكيد الحضور", action: "confirm" }]);
    expect((await admin.query(api.campaigns.preview, { templateId: tpl, audience: ALL })).count).toBe(1);
    expect(calls).toHaveLength(0);
  });

  it("unreadable components block and cannot be acknowledged until a refresh reads them", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t);
    await t.run(async (ctx) => ctx.db.patch(tpl, { metaTemplateId: "903" }));
    vi.setSystemTime(Date.now() + 1000);
    await refresh(t, [{ id: "903", name: "demo_tpl", language: "ar", status: "APPROVED", bodyText: "حيّاكم الله {{1}}، نرجو تأكيد الحضور.", buttonLabels: null }]);
    const row = (await admin.query(api.templates.get, { id: tpl }))!;
    expect(row.buttonsPending).toMatchObject({ labels: null, reason: "unreadable" });
    expect(row.sendBlocked.reason).toBe("buttons_unreadable");
    await expect(admin.mutation(api.templates.acknowledgeContentChange, { templateId: tpl, revision: row.contentRevision ?? 0 })).rejects.toThrow("تحديث");
    vi.setSystemTime(Date.now() + 1000);
    await refresh(t, [{ id: "903", name: "demo_tpl", language: "ar", status: "APPROVED", bodyText: "حيّاكم الله {{1}}، نرجو تأكيد الحضور.", buttonLabels: BTN }]);
    // unreadable is a persistent block: a later readable read only fills the confirmation sheet
    const sheet = (await admin.query(api.templates.get, { id: tpl }))!;
    expect(sheet.buttonsPending).toMatchObject({ labels: BTN, reason: "changed" });
    await admin.mutation(api.templates.acknowledgeContentChange, {
      templateId: tpl,
      revision: sheet.contentRevision ?? 0,
      buttons: [{ text: BTN[0], action: "confirm" }, { text: BTN[1], action: "decline" }],
    });
    expect((await admin.query(api.templates.get, { id: tpl }))!.buttonsPending).toBeNull();
  });

  it("parsing and hashing", () => {
    expect(parseQuickReplies([{ type: "BODY", text: "x" }, { type: "BUTTONS", buttons: [{ type: "QUICK_REPLY", text: "أ" }, { type: "QUICK_REPLY", text: "ب" }] }])).toEqual(["أ", "ب"]);
    expect(parseQuickReplies([{ type: "BODY", text: "x" }])).toEqual([]);
    expect(parseQuickReplies([{ type: "BUTTONS", buttons: [{ type: "URL", text: "رابط" }] }])).toBeNull();
    expect(parseQuickReplies("junk")).toBeNull();
    const a = { bodyText: "x {{1}} y", buttons: [{ text: "أ", action: "confirm" as const }] };
    expect(contentHash(a)).not.toBe(contentHash({ ...a, buttons: [{ text: "أ", action: "decline" as const }] }));
  });
});

describe("3. approval interruptions are remembered", () => {
  it("APPROVED -> PAUSED -> APPROVED pauses a running campaign for acceptance (cause: approval)", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t);
    await t.run(async (ctx) => ctx.db.patch(tpl, { metaTemplateId: "904" }));
    await guest(t, 1);
    const calls = mockFetch([ACCEPTED()]);
    const id = await start(admin, tpl);
    const now = Math.floor(Date.now() / 1000);
    await statusHook(t, 904, "PAUSED", now + 10);
    await statusHook(t, 904, "REINSTATED", now + 20);
    const tRow = (await t.run(async (ctx) => ctx.db.get(tpl)))!;
    expect(tRow).toMatchObject({ status: "APPROVED", approvalRevision: 2 });
    await t.action(internal.campaigns.work, { campaignId: id });
    expect(calls).toHaveLength(0);
    const g = (await admin.query(api.campaigns.get, { id }))!;
    expect(g).toMatchObject({ status: "paused", templateChangePending: true });
    expect(g.pendingTemplate!.cause).toEqual(["approval"]);
    expect((await rows(t, id))[0].status).toBe("queued");
  });

  it("same second between a status webhook and a refresh: the more restrictive status wins and a re-fetch is scheduled", async () => {
    const t = newT();
    await settingsRow(t, true);
    const tpl = await approvedTemplate(t);
    await t.run(async (ctx) => ctx.db.patch(tpl, { metaTemplateId: "905" }));
    const sec = Math.floor(Date.now() / 1000) + 100;
    await statusHook(t, 905, "PAUSED", sec);
    await refresh(t, [{ id: "905", name: "demo_tpl", language: "ar", status: "APPROVED" }], sec * 1000 + 400);
    expect((await t.run(async (ctx) => ctx.db.get(tpl)))!.status).toBe("PAUSED");
    const jobs = await t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).filter((j) => j.name.includes("refreshFromMeta")));
    expect(jobs.length).toBeGreaterThanOrEqual(1);
  });

  it("a campaign created before review data existed needs acceptance before it can resume", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t);
    const g = await guest(t, 1);
    const id = await t.run(async (ctx) => {
      const c = await ctx.db.insert("campaigns", {
        templateId: tpl, templateName: "demo_tpl", purpose: "rsvp", audience: ALL, status: "paused",
        counts: { total: 1, queued: 1, sending: 0, sent: 0, delivered: 0, read: 0, failed: 0, blocked: 0 },
        skippedAlreadySent: 0, createdBy: ADMIN, createdAt: 1, testMode: false,
      });
      await ctx.db.insert("campaignRecipients", { campaignId: c, guestId: g, phone: "966500000001", renderedName: "1", status: "queued", queuedAt: 1, updatedAt: 1 });
      return c;
    });
    await expect(admin.mutation(api.campaigns.resume, { campaignId: id })).rejects.toThrow(TEMPLATE_CHANGE_PENDING);
    const pt = (await admin.query(api.campaigns.get, { id }))!.pendingTemplate!;
    expect(pt.cause).toEqual(["content", "buttons", "approval"]);
    await admin.mutation(api.campaigns.acceptTemplateChange, { campaignId: id, revision: pt.revision, approvalRevision: pt.approvalRevision, contentHash: pt.contentHash });
    await admin.mutation(api.campaigns.resume, { campaignId: id });
    expect((await t.run(async (ctx) => ctx.db.get(id)))!.status).toBe("running");
  });
});

describe("4. import fills missing owners on matched guests", () => {
  it("a matched guest without an owner gets one; a failure rolls the whole import back", async () => {
    const t = newT();
    await settingsRow(t, false);
    const g = await guest(t, 1); // no owner
    await t.mutation(internal.sheet.applyImport, {
      replace: true,
      actorEmail: "cli",
      guests: [{ row: 3, name: "اسم جديد", phone: "966500000001", category: MAIN, invitationSent: false, rsvp: "none", order: 3 }],
    });
    expect((await t.run(async (ctx) => ctx.db.get(g)))!).toMatchObject({ name: "اسم جديد" });
    expect((await t.run(async (ctx) => ctx.db.get(g)))!.assigneeId).toBeDefined();

    const t2 = newT();
    await settingsRow(t2, false);
    const g2 = await guest(t2, 1);
    await expect(
      t2.mutation(internal.sheet.applyImport, {
        replace: true,
        actorEmail: "cli",
        guests: [
          { row: 3, name: "تغيّر", phone: "966500000001", category: MAIN, invitationSent: false, rsvp: "none", order: 3 },
          { row: 4, name: "بلا قاعدة", phone: "966500000002", category: "فئة قديمة", invitationSent: false, rsvp: "none", order: 4 },
        ],
      }),
    ).rejects.toThrow("لا توجد قاعدة");
    expect((await t2.run(async (ctx) => ctx.db.get(g2)))!.name).toBe("ضيف 1"); // rolled back
  });
});

describe("5. pending in another campaign is its own reason", () => {
  it("counts pendingInOtherCampaign; the sum identity holds", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t);
    const g = await guest(t, 1);
    const id = await t.run(async (ctx) => {
      const mk = async (status: "done" | "running") =>
        ctx.db.insert("campaigns", {
          templateId: tpl, templateName: "demo_tpl", purpose: "rsvp", audience: ALL, status,
          counts: { total: 1, queued: 0, sending: 0, sent: 0, delivered: 0, read: 0, failed: 0, blocked: 0 },
          skippedAlreadySent: 0, createdBy: ADMIN, createdAt: 1, testMode: false,
        });
      const a = await mk("done");
      const b = await mk("running");
      await ctx.db.insert("campaignRecipients", { campaignId: a, guestId: g, phone: "966500000001", renderedName: "1", status: "failed", queuedAt: 1, updatedAt: 1 });
      await ctx.db.insert("campaignRecipients", { campaignId: b, guestId: g, phone: "966500000001", renderedName: "1", status: "queued", queuedAt: 1, updatedAt: 1 });
      return a;
    });
    const got = (await admin.query(api.campaigns.failures, { id }))!;
    expect(got.notRetryable.pendingInOtherCampaign).toBe(1);
    expect(Object.values(got.notRetryable).reduce((x, y) => x + y, 0) + got.retryableFailed).toBe(1);
  });
});

describe("6. test campaigns stay test campaigns", () => {
  it("resume/retry refused once test mode is off or the test number changed", async () => {
    const t = newT();
    await settingsRow(t, true);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t);
    await guest(t, 42, { isTest: true });
    const id = await start(admin, tpl);
    await admin.mutation(api.campaigns.pause, { campaignId: id });
    await settingsRow(t, false); // test mode off (test-only setup)
    await expect(admin.mutation(api.campaigns.resume, { campaignId: id })).rejects.toThrow(TEST_CAMPAIGN_ONLY_IN_TEST_MODE);
    await expect(admin.mutation(api.campaigns.retryFailed, { campaignId: id })).rejects.toThrow(TEST_CAMPAIGN_ONLY_IN_TEST_MODE);
    await settingsRow(t, true);
    vi.stubEnv("WHATSAPP_TEST_RECIPIENT", "966500000043");
    await expect(admin.mutation(api.campaigns.resume, { campaignId: id })).rejects.toThrow(TEST_CAMPAIGN_ONLY_IN_TEST_MODE);
    vi.stubEnv("WHATSAPP_TEST_RECIPIENT", TEST_NUMBER);
    await admin.mutation(api.campaigns.resume, { campaignId: id });
  });
});
