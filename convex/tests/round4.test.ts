// @vitest-environment edge-runtime
// Behavioural tests for safety review round 2 (items 1–13). fetch is always mocked.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { applyWebhook } from "../whatsapp/webhook";
import { ACCEPTED, ADMIN, approvedTemplate, guest, mockFetch, newT, settingsRow, setEnv, signIn, TEST_NUMBER, type T } from "./harness.helper";
import { STALE_PREVIEW, TEST_MODE_BLOCKS_LIVE } from "../campaigns";
import { DUPLICATE_TEMPLATE } from "../inbox";
import { MAX_OTHER_EMAILS } from "../lib/access";
import { reviewSnapshot } from "../lib/templateContent";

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
const ALL = { kind: "all" as const };

async function start(admin: As, templateId: Id<"templates">) {
  const p = await admin.query(api.campaigns.preview, { templateId, audience: ALL });
  return await admin.mutation(api.campaigns.start, { templateId, audience: ALL, previewToken: p.previewToken });
}
async function rows(t: T, campaignId: Id<"campaigns">) {
  return await t.run(async (ctx) => (await ctx.db.query("campaignRecipients").collect()).filter((r) => r.campaignId === campaignId));
}
async function scheduledWork(t: T) {
  return await t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect()).filter((j) => j.name.endsWith("work") && j.state.kind === "pending").length,
  );
}
async function scheduledSends(t: T) {
  return await t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).filter((j) => j.name.includes("send")).length);
}

describe("1. the preview token binds phone and greeting", () => {
  it("editing a greeting or a phone after the preview forces a fresh preview", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t);
    const g = await guest(t, 1);
    const p = await admin.query(api.campaigns.preview, { templateId: tpl, audience: ALL });
    await t.run(async (ctx) => ctx.db.patch(g, { greetingName: "أبو سعد" }));
    await expect(admin.mutation(api.campaigns.start, { templateId: tpl, audience: ALL, previewToken: p.previewToken })).rejects.toThrow(STALE_PREVIEW);
    const p2 = await admin.query(api.campaigns.preview, { templateId: tpl, audience: ALL });
    await t.run(async (ctx) => ctx.db.patch(g, { phone: "966500000077" }));
    await expect(admin.mutation(api.campaigns.start, { templateId: tpl, audience: ALL, previewToken: p2.previewToken })).rejects.toThrow(STALE_PREVIEW);
  });
});

describe("2. stale recipient rows", () => {
  it("a phone edit blocks the guest's queued rows in the same mutation", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t);
    const g = await guest(t, 1);
    const id = await start(admin, tpl);
    await admin.mutation(api.guests.update, { id: g, name: "ضيف 1", phone: "0500000077", category: "المدعوين الرئيسيين" });
    expect((await rows(t, id))[0]).toMatchObject({ status: "blocked", errorCode: "guest_changed" });
  });

  it("prepare and the gate refuse when the guest's phone changed or the guest was deleted; nothing is sent", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t);
    const g1 = await guest(t, 1);
    const g2 = await guest(t, 2);
    const calls = mockFetch([ACCEPTED()]);
    const id = await start(admin, tpl);
    const c1 = (await t.mutation(internal.campaigns.claimOne, { campaignId: id }))!;
    const c2 = (await t.mutation(internal.campaigns.claimOne, { campaignId: id }))!;
    const send = (c: typeof c1) => ({
      to: c.phone,
      content: { type: "template" as const, templateId: tpl, greetingName: c.greetingName },
      sentByEmail: ADMIN,
      campaignId: id,
      recipientId: c.recipientId,
      attemptId: c.attemptId,
    });
    // guest of claim 1 changes phone before prepare
    const first = c1.phone === "966500000001" ? g1 : g2;
    await t.run(async (ctx) => ctx.db.patch(first, { phone: "966500000078" }));
    expect(await t.mutation(internal.whatsapp.send.prepare, send(c1))).toMatchObject({ ok: false, result: { errorCode: "guest_changed" } });
    // guest of claim 2 is deleted between prepare and the gate
    const prep = await t.mutation(internal.whatsapp.send.prepare, send(c2));
    expect(prep.ok).toBe(true);
    await t.run(async (ctx) => ctx.db.delete(first === g1 ? g2 : g1));
    const gate = await t.mutation(internal.whatsapp.send.beginDispatch, { messageId: (prep as { messageId: Id<"messages"> }).messageId, to: c2.phone });
    expect(gate).toMatchObject({ ok: false, code: "guest_changed" });
    expect((await rows(t, id)).map((r) => r.status).sort()).toEqual(["blocked", "blocked"]);
    expect(calls).toHaveLength(0);
  });

  it("a confirmed send marks the guest of the row (by guestId)", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t, "invitation", "inv");
    const g = await guest(t, 1);
    mockFetch([ACCEPTED("wamid.I1")]);
    const id = await start(admin, tpl);
    await t.action(internal.campaigns.work, { campaignId: id });
    expect((await t.run(async (ctx) => ctx.db.get(g)))!.invitationSentAt).toBeUndefined();
    await t.run(ctx => applyWebhook(ctx, { entry: [{ id: process.env.WHATSAPP_BUSINESS_ACCOUNT_ID, changes: [{
      field: "messages", value: { metadata: { phone_number_id: process.env.WHATSAPP_PHONE_NUMBER_ID }, statuses: [{id:"wamid.I1", status:"sent"}] }
    }] }] }));
    expect((await t.run(async (ctx) => ctx.db.get(g)))!.invitationSentAt).toBeDefined();
  });
});

describe("3. possibly sent survives closing", () => {
  it("a row closed as failed_no_resend keeps the phone out of a NEW campaign with that template", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t);
    await guest(t, 1);
    mockFetch([{ status: 502, json: {} }]);
    const id = await start(admin, tpl);
    await t.action(internal.campaigns.work, { campaignId: id });
    const r = (await rows(t, id))[0];
    expect(r.status).toBe("uncertain");
    await admin.mutation(api.campaigns.resolveUncertain, { recipientId: r._id, as: "failed_no_resend" });
    const p = await admin.query(api.campaigns.preview, { templateId: tpl, audience: ALL });
    expect(p).toMatchObject({ count: 0, alreadySent: 1 });
  });
});

describe("4. retry never releases a paused queue", () => {
  it("retryFailed re-queues but leaves paused campaigns paused; done becomes paused; only resume schedules the worker", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t);
    await guest(t, 1);
    await guest(t, 2);
    mockFetch([{ status: 400, json: { error: { code: 131026, message: "x" } } }]);
    const id = await start(admin, tpl);
    await t.action(internal.campaigns.work, { campaignId: id });
    await t.run(async (ctx) => {
      for (const j of await ctx.db.system.query("_scheduled_functions").collect()) if (j.state.kind === "pending") await ctx.scheduler.cancel(j._id);
    });
    await t.mutation(internal.campaigns.afterRun, { campaignId: id });
    expect((await t.run(async (ctx) => ctx.db.get(id)))!.status).toBe("done");
    expect({ ...(await admin.query(api.campaigns.get, { id })), ...(await admin.query(api.campaigns.failures, { id })) }).toMatchObject({ retryableFailed: 2, queued: 0 });

    expect(await admin.mutation(api.campaigns.retryFailed, { campaignId: id })).toEqual({ requeued: 2, skippedDuplicates: 0 });
    expect((await t.run(async (ctx) => ctx.db.get(id)))!.status).toBe("paused");
    expect(await scheduledWork(t)).toBe(0);
    expect({ ...(await admin.query(api.campaigns.get, { id })), ...(await admin.query(api.campaigns.failures, { id })) }).toMatchObject({ queued: 2, retryableFailed: 0 });

    await admin.mutation(api.campaigns.resume, { campaignId: id });
    expect(await scheduledWork(t)).toBe(1);
  });

  it("resume and retryFailed are refused for a live campaign while test mode is on", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t);
    await guest(t, 1);
    const id = await start(admin, tpl);
    await admin.mutation(api.settings.setTestMode, { on: true }); // pauses it
    await expect(admin.mutation(api.campaigns.resume, { campaignId: id })).rejects.toThrow(TEST_MODE_BLOCKS_LIVE);
    await expect(admin.mutation(api.campaigns.retryFailed, { campaignId: id })).rejects.toThrow(TEST_MODE_BLOCKS_LIVE);
  });
});

describe("5. the approved text is what we show and send", () => {
  it("a components webhook only blocks for verification; a later read adopts the body (history kept, acknowledgement needed)", async () => {
    const t = newT();
    await settingsRow(t, true);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t);
    await t.run(async (ctx) => ctx.db.patch(tpl, { metaTemplateId: "555" }));
    const ev = (text: string, time: number) =>
      JSON.stringify({
        object: "whatsapp_business_account",
        entry: [{ id: "200000000000002", time, changes: [{ field: "message_template_components_update", value: { message_template_id: 555, message_template_name: "demo_tpl", message_template_language: "ar", message_template_element: text } }] }],
      });
    await t.mutation(internal.whatsapp.webhook.ingest, { body: ev("نص واتساب الجديد يا {{1}} حياكم.", Math.floor(Date.now() / 1000)) });
    let row = (await admin.query(api.templates.get, { id: tpl }))!;
    expect(row.bodyText).toContain("نرجو تأكيد الحضور"); // webhooks never change content
    expect(row.sendBlocked.reason).toBe("verifying");
    vi.setSystemTime(Date.now() + 60_000);
    await t.mutation(internal.templates.applyMetaStatuses, {
      items: [{ id: "555", name: "demo_tpl", language: "ar", status: "APPROVED", bodyText: "نص واتساب الجديد يا {{1}} حياكم.", buttonLabels: ["تأكيد الحضور", "اعتذار"] }],
      startedAt: Date.now(),
    });
    row = (await admin.query(api.templates.get, { id: tpl }))!;
    expect(row).toMatchObject({ bodyText: "نص واتساب الجديد يا {{1}} حياكم.", contentChangePending: true, buttonsPending: null });
    expect(row.sendBlocked.reason).toBe("content_ack");
    expect(row.bodyHistory![0].bodyText).toContain("نرجو تأكيد الحضور");
    await admin.mutation(api.templates.acknowledgeContentChange, { templateId: tpl, revision: row.contentRevision ?? 0 });
    expect((await admin.query(api.templates.get, { id: tpl }))!).toMatchObject({ contentChangePending: false, sendBlocked: { reason: null } });
  });
  it("refresh adopts Meta's body; sends wait for the admin's acknowledgement; then the preview shows it", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t);
    await guest(t, 1);
    await t.run(async (ctx) => ctx.db.patch(tpl, { metaTemplateId: "556" }));
    await t.mutation(internal.templates.applyMetaStatuses, {
      items: [{ id: "556", name: "demo_tpl", language: "ar", status: "APPROVED", bodyText: "مرحباً {{1}}، النص المعتمد." }],
    });
    await expect(admin.query(api.campaigns.preview, { templateId: tpl, audience: ALL })).rejects.toThrow();
    const row = (await admin.query(api.templates.get, { id: tpl }))!;
    await admin.mutation(api.templates.acknowledgeContentChange, { templateId: tpl, revision: row.contentRevision ?? 0 });
    const p = await admin.query(api.campaigns.preview, { templateId: tpl, audience: ALL });
    expect(p.samples[0].body).toBe("مرحباً ضيف 1، النص المعتمد.");
  });
});

describe("6. invitation reservation across templates", () => {
  it("two simultaneous invitation campaigns (different templates) cannot both reach one guest", async () => {
    const t = newT();
    await settingsRow(t, false);
    const invA = await approvedTemplate(t, "invitation", "inv_a");
    const invB = await approvedTemplate(t, "invitation", "inv_b");
    const g = await guest(t, 1);
    const calls = mockFetch([ACCEPTED("wamid.A")]);
    const ids = await t.run(async (ctx) => {
      const mk = async (templateId: Id<"templates">) => {
        const c = await ctx.db.insert("campaigns", {
          templateId,
          templateName: "inv",
          purpose: "invitation",
          audience: ALL,
          status: "running",
          counts: { total: 1, queued: 1, sending: 0, sent: 0, delivered: 0, read: 0, failed: 0, blocked: 0 },
          skippedAlreadySent: 0,
          createdBy: ADMIN,
          createdAt: 1,
          testMode: false,
          ...reviewSnapshot((await ctx.db.get(templateId))!), // reviewed at start, like campaigns.start
        });
        await ctx.db.insert("campaignRecipients", { campaignId: c, guestId: g, phone: "966500000001", renderedName: "ضيف 1", status: "queued", queuedAt: 1, updatedAt: 1 });
        return c;
      };
      return [await mk(invA), await mk(invB)];
    });
    const claims = [];
    for (const [i, id] of ids.entries()) claims.push({ ...(await t.mutation(internal.campaigns.claimOne, { campaignId: id }))!, id, tpl: [invA, invB][i] });
    const preps = [];
    for (const c of claims) {
      preps.push(
        await t.mutation(internal.whatsapp.send.prepare, {
          to: c.phone,
          content: { type: "template", templateId: c.tpl, greetingName: "ضيف 1" },
          sentByEmail: ADMIN,
          campaignId: c.id,
          recipientId: c.recipientId,
          attemptId: c.attemptId,
        }),
      );
    }
    expect(preps.every((p) => p.ok)).toBe(true);
    const gates = [];
    for (const [i, p] of preps.entries()) gates.push(await t.mutation(internal.whatsapp.send.beginDispatch, { messageId: (p as { messageId: Id<"messages"> }).messageId, to: claims[i].phone }));
    expect(gates.map((x) => x.ok)).toEqual([true, false]);
    expect(gates[1]).toMatchObject({ code: "duplicate" });
    expect(calls).toHaveLength(0);
  });

  it("a manual invitation send keeps the guest out of a later invitation campaign", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const invA = await approvedTemplate(t, "invitation", "inv_a");
    const invB = await approvedTemplate(t, "invitation", "inv_b");
    await guest(t, 1);
    await t.run(async (ctx) => {
      const conv = await ctx.db.insert("conversations", { phone: "966500000001", lastMessageAt: 1, lastPreview: "", unreadCount: 0 });
      await ctx.db.insert("messages", { conversationId: conv, phone: "966500000001", direction: "out", kind: "template", body: "x", status: "uncertain", templateId: invA, templatePurpose: "invitation", createdAt: 1 });
    });
    const p = await admin.query(api.campaigns.preview, { templateId: invB, audience: ALL });
    expect(p).toMatchObject({ count: 0, alreadySent: 1 });
  });
});

describe("7. test bookkeeping comes from the stored campaign", () => {
  it("a test-mode campaign to an ORDINARY guest with the test number never sets invitationSentAt nor blocks a later live campaign", async () => {
    const t = newT();
    await settingsRow(t, true);
    const { as: admin } = await signIn(t, ADMIN);
    const inv = await approvedTemplate(t, "invitation", "inv");
    const g = await guest(t, 42, { isTest: false }); // the test number belongs to a real guest
    mockFetch([ACCEPTED("wamid.T42")]);
    const id = await start(admin, inv);
    await t.action(internal.campaigns.work, { campaignId: id });
    expect((await rows(t, id))[0].status).toBe("accepted");
    expect((await t.run(async (ctx) => ctx.db.get(g)))!.invitationSentAt).toBeUndefined();
    await settingsRow(t, false);
    const p = await admin.query(api.campaigns.preview, { templateId: inv, audience: ALL });
    expect(p).toMatchObject({ count: 1, alreadySent: 0, skippedInvitedAlready: 0 });
  });

  it("clearTestInvitations clears only guests whose accepted invitations were all test sends", async () => {
    const t = newT();
    const inv = await approvedTemplate(t, "invitation", "inv");
    const gTest = await guest(t, 1, { invitationSentAt: 5 });
    const gReal = await guest(t, 2, { invitationSentAt: 5 });
    const gImport = await guest(t, 3, { invitationSentAt: 5 });
    await t.run(async (ctx) => {
      const testC = await ctx.db.insert("campaigns", {
        templateId: inv, templateName: "inv", purpose: "invitation", audience: ALL, status: "done",
        counts: { total: 1, queued: 0, sending: 0, sent: 1, delivered: 0, read: 0, failed: 0, blocked: 0 },
        skippedAlreadySent: 0, createdBy: ADMIN, createdAt: 1, testMode: true,
      });
      const conv = await ctx.db.insert("conversations", { phone: "x", lastMessageAt: 1, lastPreview: "", unreadCount: 0 });
      await ctx.db.insert("messages", { conversationId: conv, phone: "966500000001", direction: "out", kind: "template", body: "x", status: "read", templateId: inv, templatePurpose: "invitation", campaignId: testC, createdAt: 1 });
      await ctx.db.insert("messages", { conversationId: conv, phone: "966500000002", direction: "out", kind: "template", body: "x", status: "read", templateId: inv, templatePurpose: "invitation", campaignId: testC, createdAt: 1 });
      await ctx.db.insert("messages", { conversationId: conv, phone: "966500000002", direction: "out", kind: "template", body: "x", status: "delivered", templateId: inv, templatePurpose: "invitation", createdAt: 2 });
    });
    expect(await t.mutation(internal.maintenance.clearTestInvitations, { dryRun: true })).toEqual({ dryRun: true, cleared: 1, keptReal: 1, keptNoMessages: 1 });
    expect((await t.run(async (ctx) => ctx.db.get(gTest)))!.invitationSentAt).toBe(5);
    await t.mutation(internal.maintenance.clearTestInvitations, {});
    const [a, b, c] = await t.run(async (ctx) => [await ctx.db.get(gTest), await ctx.db.get(gReal), await ctx.db.get(gImport)]);
    expect([a!.invitationSentAt, b!.invitationSentAt, c!.invitationSentAt]).toEqual([undefined, 5, 5]);
  });
});

describe("8. test-mode activation reports in-flight sends", () => {
  it("setTestMode returns inFlight and settings.get shows testModeSettling until record settles it", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t);
    const prep = await t.mutation(internal.whatsapp.send.prepare, { to: "966500000001", content: { type: "template", templateId: tpl, greetingName: "س" }, sentByEmail: ADMIN });
    const messageId = (prep as { messageId: Id<"messages"> }).messageId;
    expect((await t.mutation(internal.whatsapp.send.beginDispatch, { messageId, to: "966500000001" })).ok).toBe(true);
    expect(await admin.mutation(api.settings.setTestMode, { on: true })).toMatchObject({ inFlight: 1 });
    expect((await admin.query(api.settings.get, {})).testModeSettling).toBe(1);
    await t.mutation(internal.whatsapp.send.record, { messageId, outcome: "accepted", waMessageId: "wamid.F" });
    expect((await admin.query(api.settings.get, {})).testModeSettling).toBe(0);
  });
});

describe("9. worker recovery and body timeouts", () => {
  it("the sweep schedules a worker for a running campaign with queued rows and none scheduled", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t);
    await guest(t, 1);
    const id = await start(admin, tpl);
    await t.run(async (ctx) => {
      for (const j of await ctx.db.system.query("_scheduled_functions").collect()) if (j.state.kind === "pending") await ctx.scheduler.cancel(j._id);
    });
    expect(await scheduledWork(t)).toBe(0);
    expect(await t.mutation(internal.campaigns.sweepStaleClaims, {})).toMatchObject({ workersStarted: 1 });
    expect(await scheduledWork(t)).toBe(1);
    expect(id).toBeDefined();
  });

  it("a body that breaks off mid-read is uncertain, not failed", async () => {
    const t = newT();
    await settingsRow(t, false);
    const tpl = await approvedTemplate(t);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{"error":')); c.error(new Error("stalled")); } }), { status: 400 })),
    );
    const res = await t.action(internal.whatsapp.send.send, { to: "966500000001", content: { type: "template", templateId: tpl, greetingName: "س" }, sentByEmail: ADMIN });
    expect(res.status).toBe("uncertain");
  });
});

describe("10. manual template sends follow the duplicate rule", () => {
  it("a second manual send needs confirmDuplicate; a later campaign skips the phone", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t);
    await guest(t, 1);
    const conv = await t.run(async (ctx) => ctx.db.insert("conversations", { phone: "966500000001", lastMessageAt: 1, lastPreview: "", unreadCount: 0 }));
    const calls = mockFetch([ACCEPTED("wamid.M1"), ACCEPTED("wamid.M2")]);
    expect((await admin.action(api.inbox.sendTemplate, { conversationId: conv, templateId: tpl })).status).toBe("accepted");
    expect((await admin.query(api.campaigns.preview, { templateId: tpl, audience: ALL })).alreadySent).toBe(1);
    await expect(admin.action(api.inbox.sendTemplate, { conversationId: conv, templateId: tpl })).rejects.toThrow(DUPLICATE_TEMPLATE);
    expect((await admin.action(api.inbox.sendTemplate, { conversationId: conv, templateId: tpl, confirmDuplicate: true })).status).toBe("accepted");
    expect(calls).toHaveLength(2);
  });
});

describe("11. auto-reply cooldown", () => {
  it("flipping between the buttons gets at most one thank-you per answer per 12 hours", async () => {
    const t = newT();
    await settingsRow(t, true, { autoReplyEnabled: true });
    await guest(t, 1);
    let n = 0;
    const press = (payload: string) => ({
      object: "whatsapp_business_account",
      entry: [{ id: "200000000000002", changes: [{ field: "messages", value: { metadata: { phone_number_id: "100000000000001" }, messages: [{ from: "966500000001", id: `wamid.P${++n}`, timestamp: String(Math.floor(Date.now() / 1000) + n), type: "button", button: { payload, text: "x" } }] } }] }],
    });
    for (const p of ["RSVP_CONFIRM", "RSVP_DECLINE", "RSVP_CONFIRM", "RSVP_DECLINE"]) await t.run(async (ctx) => applyWebhook(ctx, press(p)));
    expect(await scheduledSends(t)).toBe(2);
  });
});

describe("12. effective cap and provider time", () => {
  it("only ADMIN_EMAIL and the oldest other rows up to the cap have access", async () => {
    const t = newT();
    await t.run(async (ctx) => {
      for (const [i, e] of [...Array.from({ length: MAX_OTHER_EMAILS - 2 }, (_, k) => `p${k}`), "b", "c", "d"].entries()) await ctx.db.insert("allowedEmails", { email: `${e}@example.invalid`, role: "member", addedBy: "x", addedAt: 10 + i });
      await ctx.db.insert("allowedEmails", { email: ADMIN, role: "member", addedBy: "x", addedAt: 1 }); // does not count
    });
    const { as: d } = await signIn(t, "d@example.invalid");
    const { as: c } = await signIn(t, "c@example.invalid");
    expect(await d.query(api.me.get, {})).toMatchObject({ status: "notAllowed" });
    expect(await c.query(api.me.get, {})).toMatchObject({ status: "signedIn" });
    const list = await c.query(api.settings.allowedEmails, {});
    expect(list.find((r) => r.email === "d@example.invalid")!.active).toBe(false);
    expect(list.find((r) => r.email === "c@example.invalid")!.active).toBe(true);
  });

  it("the display-name summary is the latest by provider time, not by arrival", async () => {
    const t = newT();
    await settingsRow(t, true);
    const { as: admin } = await signIn(t, ADMIN);
    await t.run(async (ctx) => {
      await ctx.db.insert("accountEvents", { at: 200, receivedAt: 1, field: "phone_number_name_update", summary: "x", severity: "info", handled: true, raw: '{"decision":"APPROVED"}' });
      await ctx.db.insert("accountEvents", { at: 100, receivedAt: 2, field: "phone_number_name_update", summary: "y", severity: "warning", handled: true, raw: '{"decision":"PENDING"}' });
    });
    expect((await admin.query(api.settings.account, {})).displayName!.decision).toBe("APPROVED");
  });
});

describe("13. delivery state agrees with the chat; dashboard names both counts", () => {
  it("list shows the latest invitation's current status; dashboard counts accepted and delivered", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const inv = await approvedTemplate(t, "invitation", "inv");
    await guest(t, 1, { invitationSentAt: 5 });
    await guest(t, 2, { invitationSentAt: 5 });
    const conv = await t.run(async (ctx) => {
      const c = await ctx.db.insert("conversations", { phone: "966500000001", lastMessageAt: 1, lastPreview: "", unreadCount: 0 });
      await ctx.db.insert("messages", { conversationId: c, phone: "966500000001", direction: "out", kind: "template", body: "x", status: "delivered", waMessageId: "wamid.D1", templateId: inv, templatePurpose: "invitation", createdAt: 1 });
      const c2 = await ctx.db.insert("conversations", { phone: "966500000002", lastMessageAt: 1, lastPreview: "", unreadCount: 0 });
      await ctx.db.insert("messages", { conversationId: c2, phone: "966500000002", direction: "out", kind: "template", body: "x", status: "sent", waMessageId: "wamid.D2", templateId: inv, templatePurpose: "invitation", createdAt: 1 });
      return c;
    });
    await t.mutation(internal.whatsapp.webhook.ingest, {
      body: JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "200000000000002", changes: [{ field: "messages", value: { metadata: { phone_number_id: "100000000000001" }, statuses: [{ id: "wamid.D1", status: "read", timestamp: "1750000000" }] } }] }] }),
    });
    const chat = await admin.query(api.inbox.messages, { conversationId: conv });
    const list = await admin.query(api.guests.list, {});
    expect(chat[0].status).toBe("read");
    expect(list.find((g) => g.phone === "966500000001")!.invitationDelivery).toBe("read");
    const d = await admin.query(api.dashboard.get, {});
    expect(d.totals).toMatchObject({ invitationAccepted: 2, invitationDelivered: 1 });
    expect(TEST_NUMBER).toBe("966500000042");
  });
});
