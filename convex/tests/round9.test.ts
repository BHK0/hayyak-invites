// @vitest-environment edge-runtime
// Behavioural tests for safety review round 6 (items 1–6). fetch is always mocked; data made up.
// (convex-test databases are isolated and in memory: switching test mode here touches no deployment.)
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { ACCEPTED, ADMIN, approvedTemplate, guest, mockFetch, newT, settingsRow, setEnv, signIn, TEST_NUMBER, type T } from "./harness.helper";
import { readComponents } from "../lib/templateContent";

const ALL = { kind: "all" as const };
const WABA = "200000000000002";
const BTN = ["تأكيد الحضور", "اعتذار"];
const BODY = "حيّاكم الله {{1}}، نرجو تأكيد الحضور.";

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
const mid = (p: unknown) => (p as { messageId: Id<"messages"> }).messageId;
const read = (t: T, metaId: string, items: Partial<{ status: string; bodyText: string; buttonLabels: string[] | null }>, startedAt = Date.now()) =>
  t.mutation(internal.templates.applyMetaStatuses, {
    items: [{ id: metaId, name: "demo_tpl", language: "ar", status: items.status ?? "APPROVED", bodyText: items.bodyText ?? BODY, buttonLabels: items.buttonLabels === undefined ? BTN : items.buttonLabels }],
    startedAt,
  });
const components = (t: T, metaId: number, timeSec: number) =>
  t.mutation(internal.whatsapp.webhook.ingest, {
    body: JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: WABA, time: timeSec, changes: [{ field: "message_template_components_update", value: { message_template_id: metaId, message_template_name: "demo_tpl", message_template_language: "ar", message_template_element: "x" } }] }] }),
  });
const status = (t: T, metaId: number, event: string, timeSec: number) =>
  t.mutation(internal.whatsapp.webhook.ingest, {
    body: JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: WABA, time: timeSec, changes: [{ field: "message_template_status_update", value: { event, message_template_id: metaId, message_template_name: "demo_tpl", message_template_language: "ar", reason: "NONE" } }] }] }),
  });

describe("1. test messages at the gate", () => {
  it("test mode switched off while a test campaign's worker is mid-send: campaign paused in the same mutation, nothing sent", async () => {
    const t = newT();
    await settingsRow(t, true);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t);
    await guest(t, 42, { isTest: true });
    const calls = mockFetch([ACCEPTED()]);
    const id = await start(admin, tpl);
    const c = (await t.mutation(internal.campaigns.claimOne, { campaignId: id }))!;
    const prep = await t.mutation(internal.whatsapp.send.prepare, {
      to: c.phone, content: { type: "template", templateId: tpl, greetingName: "س" }, sentByEmail: ADMIN, campaignId: id, recipientId: c.recipientId, attemptId: c.attemptId,
    });
    expect(prep.ok).toBe(true);
    await admin.mutation(api.settings.setTestMode, { on: false, confirmPhrase: "إيقاف وضع التجربة" });
    expect((await t.run(async (ctx) => ctx.db.get(id)))!.status).toBe("paused");
    expect((await t.mutation(internal.whatsapp.send.beginDispatch, { messageId: mid(prep), to: c.phone })).ok).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it("a single test send prepared under test mode is refused once test mode is off, or once the test number changed", async () => {
    const t = newT();
    await settingsRow(t, true);
    const tpl = await approvedTemplate(t);
    const calls = mockFetch([ACCEPTED()]);
    const prep1 = await t.mutation(internal.whatsapp.send.prepare, { to: TEST_NUMBER, content: { type: "template", templateId: tpl, greetingName: "س" }, sentByEmail: ADMIN, isTestSend: true });
    const prep2 = await t.mutation(internal.whatsapp.send.prepare, { to: TEST_NUMBER, content: { type: "template", templateId: tpl, greetingName: "س" }, sentByEmail: ADMIN, isTestSend: true });
    await settingsRow(t, false); // test-only: test mode off
    expect(await t.mutation(internal.whatsapp.send.beginDispatch, { messageId: mid(prep1), to: TEST_NUMBER })).toMatchObject({ ok: false, code: "test_send_outside_test_mode" });
    await settingsRow(t, true);
    vi.stubEnv("WHATSAPP_TEST_RECIPIENT", "966500000043");
    expect((await t.mutation(internal.whatsapp.send.beginDispatch, { messageId: mid(prep2), to: TEST_NUMBER })).ok).toBe(false);
    expect(calls).toHaveLength(0);
  });
});

describe("2. the payload is built at dispatch", () => {
  it("a prepared attempt survives pause, button remap, acceptance and resume: refused, then re-sent with the NEW mapping", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t);
    await t.run(async (ctx) => ctx.db.patch(tpl, { metaTemplateId: "990" }));
    await guest(t, 1);
    const calls = mockFetch([ACCEPTED("wamid.NEW")]);
    const id = await start(admin, tpl);
    const c = (await t.mutation(internal.campaigns.claimOne, { campaignId: id }))!;
    const prep = await t.mutation(internal.whatsapp.send.prepare, {
      to: c.phone, content: { type: "template", templateId: tpl, greetingName: "س" }, sentByEmail: ADMIN, campaignId: id, recipientId: c.recipientId, attemptId: c.attemptId,
    });
    expect(prep.ok).toBe(true);
    await admin.mutation(api.campaigns.pause, { campaignId: id });
    // Meta swapped the labels; the admin maps them explicitly; the campaign accepts the new version.
    vi.setSystemTime(Date.now() + 2000);
    await read(t, "990", { buttonLabels: ["اعتذار", "تأكيد الحضور"] });
    const tr = (await admin.query(api.templates.get, { id: tpl }))!;
    await admin.mutation(api.templates.acknowledgeContentChange, {
      templateId: tpl, revision: tr.contentRevision ?? 0, buttons: [{ text: "اعتذار", action: "decline" }, { text: "تأكيد الحضور", action: "confirm" }],
    });
    const pt = (await admin.query(api.campaigns.get, { id }))!.pendingTemplate!;
    expect(pt.reviewed!.buttons.map((b) => b.text)).toEqual(BTN); // before
    expect(pt.buttons.map((b) => b.text)).toEqual(["اعتذار", "تأكيد الحضور"]); // after
    await admin.mutation(api.campaigns.acceptTemplateChange, { campaignId: id, revision: pt.revision, approvalRevision: pt.approvalRevision, contentHash: pt.contentHash });
    await admin.mutation(api.campaigns.resume, { campaignId: id });
    // the OLD prepared attempt is refused (content changed since prepare) and goes back to the queue
    expect(await t.mutation(internal.whatsapp.send.beginDispatch, { messageId: mid(prep), to: c.phone })).toMatchObject({ ok: false, code: "template_changed" });
    expect((await rows(t, id))[0].status).toBe("queued");
    await t.action(internal.campaigns.work, { campaignId: id });
    expect(calls).toHaveLength(1);
    const buttons = (calls[0].body as { template: { components: { type: string; index?: string; parameters: { payload?: string }[] }[] } }).template.components.filter((x) => x.type === "button");
    expect(buttons.map((b) => [b.index, b.parameters[0].payload])).toEqual([["0", "RSVP_DECLINE"], ["1", "RSVP_CONFIRM"]]);
  });

  it("a manual template send prepared before a remap is blocked at dispatch", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin, userId } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t);
    await t.run(async (ctx) => ctx.db.patch(tpl, { metaTemplateId: "991" }));
    const conv = await t.run(async (ctx) => ctx.db.insert("conversations", { phone: "966500000001", lastMessageAt: 1, lastPreview: "", unreadCount: 0 }));
    const prep = await t.mutation(internal.whatsapp.send.prepare, { to: "966500000001", content: { type: "template", templateId: tpl, greetingName: "س" }, sentByEmail: ADMIN, actorUserId: userId, conversationId: conv });
    vi.setSystemTime(Date.now() + 2000);
    await read(t, "991", { buttonLabels: ["اعتذار", "تأكيد الحضور"] });
    const tr = (await admin.query(api.templates.get, { id: tpl }))!;
    await admin.mutation(api.templates.acknowledgeContentChange, {
      templateId: tpl, revision: tr.contentRevision ?? 0, buttons: [{ text: "اعتذار", action: "decline" }, { text: "تأكيد الحضور", action: "confirm" }],
    });
    expect(await t.mutation(internal.whatsapp.send.beginDispatch, { messageId: mid(prep), to: "966500000001" })).toMatchObject({ ok: false, code: "template_changed" });
  });
});

describe("3. whole-second comparisons; ambiguity blocks", () => {
  it("a components webhook in the same second as the last observation is ambiguous (blocked), strictly older is history", async () => {
    const t = newT();
    await settingsRow(t, true);
    const tpl = await approvedTemplate(t);
    await t.run(async (ctx) => ctx.db.patch(tpl, { metaTemplateId: "992" }));
    const s0 = Math.floor(Date.now() / 1000);
    await read(t, "992", {}, s0 * 1000 + 700); // observation at second s0
    await components(t, 992, s0 - 1); // strictly older by a full second
    expect((await t.run(async (ctx) => ctx.db.get(tpl)))!.buttonsPending ?? null).toBeNull();
    await components(t, 992, s0); // same second: ambiguous
    expect((await t.run(async (ctx) => ctx.db.get(tpl)))!.buttonsPending).toMatchObject({ reason: "verify" });
  });

  it("two status webhooks in the same second keep the more restrictive status, in either order, and schedule a read", async () => {
    for (const order of [["APPROVED", "PAUSED"], ["PAUSED", "APPROVED"]]) {
      const t = newT();
      await settingsRow(t, true);
      const tpl = await approvedTemplate(t);
      await t.run(async (ctx) => ctx.db.patch(tpl, { metaTemplateId: "993", status: "PENDING" }));
      const s = Math.floor(Date.now() / 1000) + 10;
      await status(t, 993, order[0], s);
      await status(t, 993, order[1], s);
      expect((await t.run(async (ctx) => ctx.db.get(tpl)))!.status).toBe("PAUSED");
      const jobs = await t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).filter((j) => j.name.includes("refreshFromMeta")));
      expect(jobs.length).toBeGreaterThanOrEqual(1);
    }
  });
});

describe("4. unreadable is a persistent block; verify clears only on an identical later read", () => {
  it("the parser never throws and calls every odd shape unreadable", () => {
    for (const bad of [null, "x", {}, [], [null], [{ type: "BODY" }], [{ type: "BODY", text: "a" }, { type: "BODY", text: "b" }], [{ type: "HEADER", text: "h" }, { type: "BODY", text: "a" }], [{ type: "BODY", text: "a" }, { type: "BUTTONS", buttons: [{ type: "URL", text: "u" }] }], [{ type: "BODY", text: "a" }, { type: "BUTTONS" }], [{ type: "WHAT" }]]) {
      expect(readComponents(bad)).toEqual({ ok: false });
    }
    expect(readComponents([{ type: "BODY", text: " a " }, { type: "BUTTONS", buttons: [{ type: "QUICK_REPLY", text: "ب" }] }])).toEqual({ ok: true, body: "a", labels: ["ب"], buttons: [{ type: "QUICK_REPLY", text: "ب" }] });
  });

  it("blockUnreadable persists the block in its own transaction; a later readable read only fills the sheet", async () => {
    const t = newT();
    await settingsRow(t, true);
    const tpl = await approvedTemplate(t);
    await t.run(async (ctx) => ctx.db.patch(tpl, { metaTemplateId: "994" }));
    await t.mutation(internal.templates.blockUnreadable, { items: [{ id: "994", name: "demo_tpl", language: "ar" }], startedAt: Date.now() });
    expect((await t.run(async (ctx) => ctx.db.get(tpl)))!.buttonsPending).toMatchObject({ reason: "unreadable", labels: null });
    vi.setSystemTime(Date.now() + 5000);
    await read(t, "994", {});
    expect((await t.run(async (ctx) => ctx.db.get(tpl)))!.buttonsPending).toMatchObject({ reason: "changed", labels: BTN });
  });

  it("verify: a read too early keeps it; an identical read a second later clears it; a different read turns it into 'changed'", async () => {
    const t = newT();
    await settingsRow(t, true);
    const tpl = await approvedTemplate(t);
    await t.run(async (ctx) => ctx.db.patch(tpl, { metaTemplateId: "995" }));
    await components(t, 995, Math.floor(Date.now() / 1000));
    const blockAt = (await t.run(async (ctx) => ctx.db.get(tpl)))!.buttonsPending!.at!;
    await read(t, "995", {}, blockAt + 500); // too early
    expect((await t.run(async (ctx) => ctx.db.get(tpl)))!.buttonsPending).toMatchObject({ reason: "verify" });
    vi.setSystemTime(blockAt + 2000);
    await read(t, "995", {}, blockAt + 1500);
    const cleared = (await t.run(async (ctx) => ctx.db.get(tpl)))!;
    expect(cleared.buttonsPending).toBeNull();
    expect(cleared.contentRevision ?? 0).toBe(0);

    vi.setSystemTime(Date.now() + 10_000);
    await components(t, 995, Math.floor(Date.now() / 1000));
    vi.setSystemTime(Date.now() + 5000);
    await read(t, "995", { buttonLabels: ["نعم", "لا"] });
    expect((await t.run(async (ctx) => ctx.db.get(tpl)))!.buttonsPending).toMatchObject({ reason: "changed", labels: ["نعم", "لا"] });
  });
});

describe("5. verification that reads back identical needs no re-acceptance", () => {
  it("campaign pauses while verifying (no acceptance), resumes after an identical read, revision unchanged", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t);
    await t.run(async (ctx) => ctx.db.patch(tpl, { metaTemplateId: "996" }));
    await guest(t, 1);
    const calls = mockFetch([ACCEPTED("wamid.V")]);
    const id = await start(admin, tpl);
    await components(t, 996, Math.floor(Date.now() / 1000));
    await t.action(internal.campaigns.work, { campaignId: id });
    expect(calls).toHaveLength(0);
    let g = (await admin.query(api.campaigns.get, { id }))!;
    expect(g).toMatchObject({ status: "paused", templateChangePending: false, templateVerifying: true });
    await expect(admin.mutation(api.campaigns.resume, { campaignId: id })).rejects.toThrow("قيد التحقق");
    vi.setSystemTime(Date.now() + 5000);
    await read(t, "996", {});
    g = (await admin.query(api.campaigns.get, { id }))!;
    expect(g).toMatchObject({ templateChangePending: false, templateVerifying: false, pendingTemplate: null });
    await admin.mutation(api.campaigns.resume, { campaignId: id });
    await t.action(internal.campaigns.work, { campaignId: id });
    expect(calls).toHaveLength(1);
  });
});

describe("6. list shows why a template cannot be sent", () => {
  it("sendBlocked.reason for each state", async () => {
    const t = newT();
    await settingsRow(t, true);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t);
    await t.run(async (ctx) => ctx.db.patch(tpl, { metaTemplateId: "997" }));
    const reason = async () => (await admin.query(api.templates.list, {})).find((x) => x._id === tpl)!.sendBlocked.reason;
    expect(await reason()).toBeNull();
    await components(t, 997, Math.floor(Date.now() / 1000));
    expect(await reason()).toBe("verifying");
    vi.setSystemTime(Date.now() + 5000);
    await read(t, "997", { bodyText: "نص جديد يا {{1}} أهلاً." });
    expect(await reason()).toBe("content_ack");
    vi.setSystemTime(Date.now() + 5000);
    await read(t, "997", { bodyText: "نص جديد يا {{1}} أهلاً.", buttonLabels: ["نعم", "لا"] });
    expect(await reason()).toBe("buttons_changed");
    await t.mutation(internal.templates.blockUnreadable, { items: [{ id: "997", name: "demo_tpl", language: "ar" }], startedAt: Date.now() });
    expect(await reason()).toBe("buttons_unreadable");
  });
});
