// @vitest-environment edge-runtime
// Behavioural tests for safety review round 4 (items 1–6). fetch is always mocked; data made up.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { applyWebhook } from "../whatsapp/webhook";
import { ACCEPTED, ADMIN, MEMBER, approvedTemplate, guest, mockFetch, newT, settingsRow, setEnv, signIn, type T } from "./harness.helper";
import { RESEND_PHRASE, TEMPLATE_CHANGE_PENDING } from "../campaigns";
import { TEMPLATE_CHANGED_REASON } from "../lib/templateContent";

const ALL = { kind: "all" as const };
const MAIN = "المدعوين الرئيسيين";
const WABA = "200000000000002";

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

describe("1. auto-replies are re-checked before writing and at dispatch", () => {
  async function pressed(t: T) {
    await settingsRow(t, false, { autoReplyEnabled: true });
    const g = await guest(t, 1);
    const at = Math.floor(Date.now() / 1000);
    await t.run(async (ctx) =>
      applyWebhook(ctx, {
        object: "whatsapp_business_account",
        entry: [{ id: WABA, changes: [{ field: "messages", value: { metadata: { phone_number_id: "100000000000001" }, messages: [{ from: "966500000001", id: "wamid.P1", timestamp: String(at), type: "button", button: { payload: "RSVP_CONFIRM", text: "x" } }] } }] }],
      }),
    );
    const job = await t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).find((j) => j.name.includes("send")));
    const args = job!.args[0] as { to: string; content: { type: "text"; text: string }; sentByEmail: string; autoReplyFor: { guestId: Id<"guests">; rsvp: "confirmed"; rsvpAt: number } };
    expect(args.autoReplyFor).toMatchObject({ guestId: g, rsvp: "confirmed", rsvpAt: at * 1000 });
    return { g, args };
  }

  it("phone corrected while queued: refused before anything is written", async () => {
    const t = newT();
    const { g, args } = await pressed(t);
    await t.run(async (ctx) => ctx.db.patch(g, { phone: "966500000077" }));
    const before = await t.run(async (ctx) => (await ctx.db.query("messages").collect()).length);
    expect(await t.mutation(internal.whatsapp.send.prepare, args)).toMatchObject({ ok: false, result: { errorCode: "auto_reply_outdated" } });
    expect(await t.run(async (ctx) => (await ctx.db.query("messages").collect()).length)).toBe(before);
  });

  it("guest removed", async () => {
    const t = newT();
    const { g, args } = await pressed(t);
    await t.run(async (ctx) => ctx.db.delete(g));
    expect(await t.mutation(internal.whatsapp.send.prepare, args)).toMatchObject({ ok: false, result: { errorCode: "auto_reply_outdated" } });
  });

  it("auto-reply switched off between prepare and dispatch", async () => {
    const t = newT();
    const { args } = await pressed(t);
    const prep = await t.mutation(internal.whatsapp.send.prepare, args);
    expect(prep.ok).toBe(true);
    await t.run(async (ctx) => ctx.db.patch((await ctx.db.query("settings").first())!._id, { autoReplyEnabled: false }));
    expect(await t.mutation(internal.whatsapp.send.beginDispatch, { messageId: mid(prep), to: "966500000001" })).toMatchObject({ ok: false, code: "auto_reply_outdated" });
  });

  it("guest flipped the answer before dispatch; an unchanged answer passes", async () => {
    const t = newT();
    const { g, args } = await pressed(t);
    const prep = await t.mutation(internal.whatsapp.send.prepare, args);
    const prep2 = await t.mutation(internal.whatsapp.send.prepare, args);
    expect(await t.mutation(internal.whatsapp.send.beginDispatch, { messageId: mid(prep2), to: "966500000001" })).toMatchObject({ ok: true });
    await t.run(async (ctx) => ctx.db.patch(g, { rsvp: "declined", rsvpAt: Date.now() }));
    expect(await t.mutation(internal.whatsapp.send.beginDispatch, { messageId: mid(prep), to: "966500000001" })).toMatchObject({ ok: false, code: "auto_reply_outdated" });
  });
});

describe("2. a running campaign never sends content nobody reviewed", () => {
  const components = (t: T, text: string, time: number) =>
    t.mutation(internal.whatsapp.webhook.ingest, {
      body: JSON.stringify({
        object: "whatsapp_business_account",
        entry: [{ id: WABA, time, changes: [{ field: "message_template_components_update", value: { message_template_id: 888, message_template_name: "demo_tpl", message_template_language: "ar", message_template_element: text } }] }],
      }),
    });

  it("text changed after start: paused, row back to queued, nothing sent; resume refused until the change is accepted", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t);
    await t.run(async (ctx) => ctx.db.patch(tpl, { metaTemplateId: "888" }));
    await guest(t, 1);
    const calls = mockFetch([ACCEPTED("wamid.C1")]);
    const id = await start(admin, tpl);
    await components(t, "نص جديد لم يراجعه أحد يا {{1}} أهلاً.", Math.floor(Date.now() / 1000) + 5);
    await t.action(internal.campaigns.work, { campaignId: id });
    expect(calls).toHaveLength(0);
    // first only "verifying" (no acceptance needed yet) ...
    expect((await t.run(async (ctx) => ctx.db.get(id)))!.status).toBe("paused");
    // ... then the read finds new text: acceptance needed
    vi.setSystemTime(Date.now() + 60_000);
    await t.mutation(internal.templates.applyMetaStatuses, {
      items: [{ id: "888", name: "demo_tpl", language: "ar", status: "APPROVED", bodyText: "نص جديد لم يراجعه أحد يا {{1}} أهلاً.", buttonLabels: ["تأكيد الحضور", "اعتذار"] }],
      startedAt: Date.now(),
    });
    expect((await admin.query(api.campaigns.get, { id }))!).toMatchObject({ status: "paused", templateChangePending: true });
    expect(TEMPLATE_CHANGED_REASON).toBeTruthy();
    const r = (await rows(t, id))[0];
    expect(r).toMatchObject({ status: "queued" });
    expect(r.attemptId).toBeUndefined();
    await expect(admin.mutation(api.campaigns.resume, { campaignId: id })).rejects.toThrow(TEMPLATE_CHANGE_PENDING);
    // the admin acknowledges the new text on the template, then accepts it for this campaign
    const tr = (await admin.query(api.templates.get, { id: tpl }))!;
    await admin.mutation(api.templates.acknowledgeContentChange, { templateId: tpl, revision: tr.contentRevision ?? 0 });
    const pt = (await admin.query(api.campaigns.get, { id }))!.pendingTemplate!;
    await admin.mutation(api.campaigns.acceptTemplateChange, { campaignId: id, revision: pt.revision, approvalRevision: pt.approvalRevision, contentHash: pt.contentHash });
    await admin.mutation(api.campaigns.resume, { campaignId: id });
    await t.action(internal.campaigns.work, { campaignId: id });
    expect(calls).toHaveLength(1);
    expect((await rows(t, id))[0].status).toBe("accepted");
  });

  it("approval status lost after start pauses the campaign the same way", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t);
    await guest(t, 1);
    const calls = mockFetch([ACCEPTED()]);
    const id = await start(admin, tpl);
    const claim = (await t.mutation(internal.campaigns.claimOne, { campaignId: id }))!;
    const prep = await t.mutation(internal.whatsapp.send.prepare, {
      to: claim.phone, content: { type: "template", templateId: tpl, greetingName: "س" }, sentByEmail: ADMIN, campaignId: id, recipientId: claim.recipientId, attemptId: claim.attemptId,
    });
    await t.run(async (ctx) => ctx.db.patch(tpl, { status: "PAUSED" }));
    expect(await t.mutation(internal.whatsapp.send.beginDispatch, { messageId: mid(prep), to: claim.phone })).toMatchObject({ ok: false, code: "template_changed" });
    expect((await rows(t, id))[0].status).toBe("queued");
    expect((await admin.query(api.campaigns.get, { id }))!.templateChangePending).toBe(true);
    const pt = (await admin.query(api.campaigns.get, { id }))!.pendingTemplate!;
    expect(pt.cause).toContain("approval");
    await expect(
      admin.mutation(api.campaigns.acceptTemplateChange, { campaignId: id, revision: pt.revision, approvalRevision: pt.approvalRevision, contentHash: pt.contentHash }),
    ).rejects.toThrow("غير معتمد");
    expect(calls).toHaveLength(0);
  });

  it("manual template sends need APPROVED at dispatch too", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { userId } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t);
    const conv = await t.run(async (ctx) => ctx.db.insert("conversations", { phone: "966500000001", lastMessageAt: 1, lastPreview: "", unreadCount: 0 }));
    const prep = await t.mutation(internal.whatsapp.send.prepare, { to: "966500000001", content: { type: "template", templateId: tpl, greetingName: "س" }, sentByEmail: ADMIN, actorUserId: userId, conversationId: conv });
    await t.run(async (ctx) => ctx.db.patch(tpl, { status: "DISABLED" }));
    expect(await t.mutation(internal.whatsapp.send.beginDispatch, { messageId: mid(prep), to: "966500000001" })).toMatchObject({ ok: false, code: "template_not_approved" });
  });

  it("status ordering: an older refresh does not overwrite a newer status webhook, and a newer refresh does", async () => {
    const t = newT();
    await settingsRow(t, true);
    const tpl = await approvedTemplate(t);
    await t.run(async (ctx) => ctx.db.patch(tpl, { metaTemplateId: "889" }));
    const refreshStarted = Date.now();
    const status = (event: string, time: number) =>
      t.mutation(internal.whatsapp.webhook.ingest, {
        body: JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: WABA, time, changes: [{ field: "message_template_status_update", value: { event, message_template_id: 889, message_template_name: "demo_tpl", message_template_language: "ar", reason: "NONE" } }] }] }),
      });
    await status("PAUSED", Math.floor(refreshStarted / 1000) + 10);
    await t.mutation(internal.templates.applyMetaStatuses, { items: [{ id: "889", name: "demo_tpl", language: "ar", status: "APPROVED" }], startedAt: refreshStarted });
    expect((await t.run(async (ctx) => ctx.db.get(tpl)))!.status).toBe("PAUSED");
    await t.mutation(internal.templates.applyMetaStatuses, { items: [{ id: "889", name: "demo_tpl", language: "ar", status: "APPROVED" }], startedAt: refreshStarted + 60_000 });
    expect((await t.run(async (ctx) => ctx.db.get(tpl)))!.status).toBe("APPROVED");
    await status("REJECTED", Math.floor(refreshStarted / 1000) + 30); // older than that refresh: history only
    expect((await t.run(async (ctx) => ctx.db.get(tpl)))!.status).toBe("APPROVED");
  });
});

describe("3. a refused manual send leaves no trace", () => {
  it("removed sender: no message row, conversation untouched", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    await admin.mutation(api.settings.addEmail, { email: MEMBER, role: "member" });
    const { userId } = await signIn(t, MEMBER);
    const conv = await t.run(async (ctx) => ctx.db.insert("conversations", { phone: "966500000001", lastInboundAt: Date.now(), lastMessageAt: 5, lastPreview: "قبل", unreadCount: 0 }));
    await admin.mutation(api.settings.removeEmail, { email: MEMBER });
    const r = await t.mutation(internal.whatsapp.send.prepare, { to: "966500000001", content: { type: "text", text: "رد" }, sentByEmail: MEMBER, actorUserId: userId, conversationId: conv });
    expect(r).toMatchObject({ ok: false, result: { errorCode: "sender_not_allowed" } });
    const [c, msgs] = await t.run(async (ctx) => [await ctx.db.get(conv), (await ctx.db.query("messages").collect()).length] as const);
    expect(c).toMatchObject({ lastMessageAt: 5, lastPreview: "قبل" });
    expect(msgs).toBe(0);
  });
});

describe("4. no ownerless real guest, even before bootstrap", () => {
  it("create, import and split create the owners when missing and assign every real guest", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    expect(await t.run(async (ctx) => ctx.db.query("assignees").first())).toBeNull();
    const g = await admin.mutation(api.guests.create, { name: "ضيف", phone: "0500000001", category: MAIN });
    expect((await t.run(async (ctx) => ctx.db.get(g)))!.assigneeId).toBeDefined();
    expect(await t.run(async (ctx) => (await ctx.db.query("assignees").collect()).length)).toBe(4);
  });

  it("import on a fresh database assigns owners; the split creates owners too", async () => {
    const t = newT();
    await settingsRow(t, false);
    await t.mutation(internal.sheet.applyImport, {
      replace: false,
      actorEmail: "cli",
      guests: [
        { row: 3, name: "أ", phone: "966500000001", category: MAIN, invitationSent: false, rsvp: "none", order: 3 },
        { row: 4, name: "ب", phone: "966500000002", category: "طموح", invitationSent: false, rsvp: "none", order: 4 },
      ],
    });
    const gs = await t.run(async (ctx) => ctx.db.query("guests").collect());
    expect(gs.every((x) => x.assigneeId)).toBe(true);

    const t2 = newT();
    await guest(t2, 1, { category: MAIN });
    expect((await t2.mutation(internal.assignments.applyInitialSplit, {})).changed).toBe(1);
    expect(await t2.run(async (ctx) => (await ctx.db.query("assignees").collect()).length)).toBe(4);
  });

  it("the split refuses to write when some real guest has no rule", async () => {
    const t = newT();
    await guest(t, 1, { category: "فئة قديمة" });
    await expect(t.mutation(internal.assignments.applyInitialSplit, {})).rejects.toThrow("لا توجد قاعدة");
    expect((await t.mutation(internal.assignments.applyInitialSplit, { dryRun: true })).noRule).toBe(1);
  });
});

describe("5. resend approvals and paused campaigns", () => {
  it("a resend attempt returned to the queue before dispatch keeps the approval for the next attempt", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t);
    await guest(t, 1);
    const calls = mockFetch([{ status: 502, json: {} }, ACCEPTED("wamid.R2")]);
    const id = await start(admin, tpl);
    await t.action(internal.campaigns.work, { campaignId: id });
    const r = (await rows(t, id))[0];
    await admin.mutation(api.campaigns.resolveUncertain, { recipientId: r._id, as: "resend", confirmPhrase: RESEND_PHRASE });
    await admin.mutation(api.campaigns.resume, { campaignId: id });
    // attempt 1 after approval: paused between prepare and dispatch => back to the queue, approval kept
    const claim = (await t.mutation(internal.campaigns.claimOne, { campaignId: id }))!;
    const prep = await t.mutation(internal.whatsapp.send.prepare, {
      to: claim.phone, content: { type: "template", templateId: tpl, greetingName: "س" }, sentByEmail: ADMIN, campaignId: id, recipientId: claim.recipientId, attemptId: claim.attemptId,
    });
    expect(prep.ok).toBe(true);
    await admin.mutation(api.campaigns.pause, { campaignId: id });
    expect(await t.mutation(internal.whatsapp.send.beginDispatch, { messageId: mid(prep), to: claim.phone })).toMatchObject({ ok: false, code: "campaign_paused" });
    const mid1 = (await rows(t, id))[0];
    expect(mid1.status).toBe("queued");
    expect(mid1.resendWaiver?.length).toBe(1);
    expect(mid1.resendWaiverAttempt).toBeUndefined();
    // attempt 2 reaches Meta and uses the approval
    await admin.mutation(api.campaigns.resume, { campaignId: id });
    await t.action(internal.campaigns.work, { campaignId: id });
    expect(calls).toHaveLength(2);
    const done = (await rows(t, id))[0];
    expect(done.status).toBe("accepted");
    expect(done.resendWaiver).toBeUndefined();
  });

  it("test mode switched on mid-send never leaves a claimed live row blocked", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t);
    await guest(t, 1);
    await guest(t, 2);
    const id = await start(admin, tpl);
    const c1 = (await t.mutation(internal.campaigns.claimOne, { campaignId: id }))!; // claimed, no message yet
    const c2 = (await t.mutation(internal.campaigns.claimOne, { campaignId: id }))!;
    await admin.mutation(api.settings.setTestMode, { on: true });
    // c1 was returned by stopLiveSends; c2's late prepare sees the paused campaign before the guard.
    const late = await t.mutation(internal.whatsapp.send.prepare, {
      to: c2.phone, content: { type: "template", templateId: tpl, greetingName: "س" }, sentByEmail: ADMIN, campaignId: id, recipientId: c2.recipientId, attemptId: c2.attemptId,
    });
    expect(late).toMatchObject({ ok: false });
    expect((await rows(t, id)).map((r) => r.status)).toEqual(["queued", "queued"]);
    expect(c1).toBeDefined();
  });
});

describe("6. why failed rows are not retryable", () => {
  it("breakdown by reason; the sum plus retryable equals the failed count; audit wording", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t);
    const gs: Id<"guests">[] = [];
    for (let n = 1; n <= 6; n++) gs.push(await guest(t, n));
    const id = await t.run(async (ctx) => {
      const c = await ctx.db.insert("campaigns", {
        templateId: tpl, templateName: "demo_tpl", purpose: "rsvp", audience: ALL, status: "done",
        counts: { total: 6, queued: 0, sending: 0, sent: 0, delivered: 0, read: 0, failed: 6, blocked: 0 },
        skippedAlreadySent: 0, createdBy: ADMIN, createdAt: 1, testMode: false,
      });
      const row = (n: number, extra: Record<string, unknown> = {}) =>
        ctx.db.insert("campaignRecipients", { campaignId: c, guestId: gs[n - 1], phone: `9665000000${String(n).padStart(2, "0")}`, renderedName: "x", status: "failed", queuedAt: 1, updatedAt: 1, ...extra });
      await row(1, { noResend: true });
      await row(2, { waMessageId: "wamid.ACC" });
      await row(3);
      await ctx.db.patch(gs[2], { phone: "966500000093" }); // number changed
      await row(4);
      await row(5);
      await row(6); // retryable
      const conv = await ctx.db.insert("conversations", { phone: "x", lastMessageAt: 1, lastPreview: "", unreadCount: 0 });
      await ctx.db.insert("messages", { conversationId: conv, phone: "966500000004", direction: "out", kind: "template", body: "x", status: "uncertain", templateId: tpl, createdAt: 1 });
      await ctx.db.insert("messages", { conversationId: conv, phone: "966500000005", direction: "out", kind: "template", body: "x", status: "read", waMessageId: "wamid.M5", templateId: tpl, createdAt: 1 });
      return c;
    });
    const g = await admin.query(api.campaigns.failures, { id });
    expect(g!.notRetryable).toEqual({ closedNoResend: 1, restricted: 0, deliveryFailedAfterAccept: 1, guestChanged: 1, mayHaveArrived: 1, sentInOtherCampaign: 1, pendingInOtherCampaign: 0 });
    expect(g!.retryableFailed).toBe(1);
    const sum = Object.values(g!.notRetryable).reduce((a, b) => a + b, 0) + g!.retryableFailed;
    expect(sum).toBe(6);

    await admin.mutation(api.settings.setTestMode, { on: true });
    const log = await admin.query(api.settings.auditLog, {});
    expect(log[0].text).toContain("أُذن بإرسالها قبل التفعيل وقد تكون في الطريق");
  });
});
