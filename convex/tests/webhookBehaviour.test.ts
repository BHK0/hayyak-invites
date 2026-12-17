// @vitest-environment edge-runtime
// Behavioural tests: webhook ingest (dedupe, ordering, scope), HTTP endpoint, guests and inbox views.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import { computeSignature } from "../lib/signature";
import { applyWebhook } from "../whatsapp/webhook";
import { ACCEPTED, ADMIN, approvedTemplate, guest, mockFetch, newT, settingsRow, setEnv, signIn } from "./harness.helper";

const WABA = "200000000000002";
const PHONE_ID = "100000000000001";
const SECRET = "made-up-app-secret-for-tests";

beforeEach(() => {
  vi.useFakeTimers();
  setEnv({ META_APP_SECRET: SECRET, WHATSAPP_WEBHOOK_VERIFY_TOKEN: "made-up-verify-token" });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const messages = (value: Record<string, unknown>, entryId = WABA) => ({
  object: "whatsapp_business_account",
  entry: [{ id: entryId, changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { display_phone_number: "15550000000", phone_number_id: PHONE_ID }, ...value } }] }],
});
const field = (name: string, value: Record<string, unknown>, time: number) => ({
  object: "whatsapp_business_account",
  entry: [{ id: WABA, time, changes: [{ field: name, value }] }],
});

describe("ingest", () => {
  it("a repeated status event is counted, not appended or re-applied", async () => {
    const t = newT();
    await settingsRow(t, true);
    const body = JSON.stringify(messages({ statuses: [{ id: "wamid.Z", status: "delivered", timestamp: "1750000000", recipient_id: "966500000001" }] }));
    await t.mutation(internal.whatsapp.webhook.ingest, { body });
    await t.mutation(internal.whatsapp.webhook.ingest, { body });
    const events = await t.run(async (ctx) => ctx.db.query("messageEvents").collect());
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ repeats: 1, matched: false });
  });

  it("an older template status never overwrites a newer one (still kept in history)", async () => {
    const t = newT();
    await settingsRow(t, true);
    const tpl = await approvedTemplate(t);
    await t.run(async (ctx) => ctx.db.patch(tpl, { metaTemplateId: "777" }));
    const ev = (event: string, time: number) =>
      JSON.stringify(field("message_template_status_update", { event, message_template_id: 777, message_template_name: "demo_tpl", message_template_language: "ar", reason: "NONE" }, time));
    await t.mutation(internal.whatsapp.webhook.ingest, { body: ev("PAUSED", 1_750_000_200) });
    await t.mutation(internal.whatsapp.webhook.ingest, { body: ev("APPROVED", 1_750_000_100) }); // older
    const row = await t.run(async (ctx) => ctx.db.get(tpl));
    expect(row).toMatchObject({ status: "PAUSED", metaStatusRaw: "PAUSED" });
    const history = await t.run(async (ctx) => ctx.db.query("accountEvents").collect());
    expect(history).toHaveLength(2);
    // the same event twice: one history row with repeats
    await t.mutation(internal.whatsapp.webhook.ingest, { body: ev("PAUSED", 1_750_000_200) });
    expect(await t.run(async (ctx) => ctx.db.query("accountEvents").collect())).toHaveLength(2);
  });

  it("drops messages addressed to another WABA, and phone-scoped fields for another number", async () => {
    const t = newT();
    await settingsRow(t, true, { metaPhone: { checkedAt: 1, displayPhoneNumber: "15550000000" } });
    const r1 = await t.mutation(internal.whatsapp.webhook.ingest, {
      body: JSON.stringify(messages({ messages: [{ from: "966500000001", id: "wamid.IN", timestamp: "1750000000", type: "text", text: { body: "x" } }] }, "999")),
    });
    expect(r1).toMatchObject({ messages: 0, ignored: 1 });
    const r2 = await t.mutation(internal.whatsapp.webhook.ingest, {
      body: JSON.stringify(field("phone_number_name_update", { display_phone_number: "15559999999", decision: "APPROVED" }, 1_750_000_000)),
    });
    expect(r2).toMatchObject({ accountEvents: 0, ignored: 1 });
    const r3 = await t.mutation(internal.whatsapp.webhook.ingest, {
      body: JSON.stringify(field("phone_number_name_update", { display_phone_number: "15550000000", decision: "APPROVED" }, 1_750_000_000)),
    });
    expect(r3).toMatchObject({ accountEvents: 1, ignored: 0 });
  });

  it("auto-reply is scheduled for a real press, never with noSend", async () => {
    const t = newT();
    await settingsRow(t, true, { autoReplyEnabled: true });
    await guest(t, 1);
    const press = (id: string, payload: string) =>
      messages({ messages: [{ from: "966500000001", id, timestamp: String(Math.floor(Date.now() / 1000)), type: "button", button: { payload, text: "x" } }] });
    await t.run(async (ctx) => applyWebhook(ctx, press("wamid.P1", "RSVP_CONFIRM"), { noSend: true }));
    let scheduled = await t.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expect(scheduled).toHaveLength(0);
    await t.run(async (ctx) => applyWebhook(ctx, press("wamid.P2", "RSVP_DECLINE")));
    scheduled = await t.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expect(scheduled.filter((f) => f.name.includes("send"))).toHaveLength(1);
  });
});

describe("HTTP endpoint", () => {
  it("verifies GET token, rejects bad signatures and oversized bodies, stores unparseable signed bodies", async () => {
    const t = newT();
    await settingsRow(t, true);
    expect((await t.fetch("/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=7", { method: "GET" })).status).toBe(403);
    const ok = await t.fetch("/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=made-up-verify-token&hub.challenge=7", { method: "GET" });
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("7");

    const body = JSON.stringify(messages({}));
    expect((await t.fetch("/whatsapp/webhook", { method: "POST", body, headers: { "x-hub-signature-256": "sha256=" + "0".repeat(64) } })).status).toBe(401);
    const big = "x".repeat(1_000_001);
    expect((await t.fetch("/whatsapp/webhook", { method: "POST", body: big, headers: { "x-hub-signature-256": await computeSignature(new TextEncoder().encode(big), SECRET) } })).status).toBe(413);

    const good = await t.fetch("/whatsapp/webhook", { method: "POST", body, headers: { "x-hub-signature-256": await computeSignature(new TextEncoder().encode(body), SECRET) } });
    expect(good.status).toBe(200);
    const junk = "{not json";
    const r = await t.fetch("/whatsapp/webhook", { method: "POST", body: junk, headers: { "x-hub-signature-256": await computeSignature(new TextEncoder().encode(junk), SECRET) } });
    expect(r.status).toBe(200);
    const failures = await t.run(async (ctx) => ctx.db.query("webhookFailures").collect());
    expect(failures).toHaveLength(1);
    expect(failures[0].body).toBe(junk);
  });
});

describe("guests and inbox views", () => {
  it("editing a guest's phone moves the conversation link in the same mutation, and sendTemplate greets the now non-guest number neutrally", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t);
    const g = await guest(t, 1, { greetingName: "أبو خالد" });
    const [convOld, convNew] = await t.run(async (ctx) => [
      await ctx.db.insert("conversations", { phone: "966500000001", guestId: g, profileName: "صاحب الرقم القديم", lastMessageAt: 1, lastPreview: "", unreadCount: 0 }),
      await ctx.db.insert("conversations", { phone: "966500000009", lastMessageAt: 1, lastPreview: "", unreadCount: 0 }),
    ]);
    await admin.mutation(api.guests.update, { id: g, name: "ضيف 1", phone: "0500000009", category: "المدعوين الرئيسيين", greetingName: "أبو خالد" });
    const [a, b] = await t.run(async (ctx) => [await ctx.db.get(convOld), await ctx.db.get(convNew)]);
    expect(a!.guestId).toBeUndefined();
    expect(b!.guestId).toBe(g);

    const calls = mockFetch([ACCEPTED("wamid.G1")]);
    await admin.action(api.inbox.sendTemplate, { conversationId: convOld, templateId: tpl });
    const params = (calls[0].body as { template: { components: { type: string; parameters: { text?: string }[] }[] } }).template.components[0].parameters;
    expect(params[0].text).toBe("ضيفنا الكريم"); // not a guest any more: neutral greeting, never the profile name
  });

  it("guests.list shows invitation delivery; guests.counts excludes test guests", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const inv = await approvedTemplate(t, "invitation", "inv");
    await guest(t, 1);
    await guest(t, 2);
    await guest(t, 42, { isTest: true });
    await t.run(async (ctx) => {
      const conv = await ctx.db.insert("conversations", { phone: "966500000001", lastMessageAt: 1, lastPreview: "", unreadCount: 0 });
      await ctx.db.insert("messages", { conversationId: conv, phone: "966500000001", direction: "out", kind: "template", body: "x", status: "read", templateId: inv, templatePurpose: "invitation", createdAt: 1 });
    });
    const list = await admin.query(api.guests.list, {});
    const byPhone = Object.fromEntries(list.map((g) => [g.phone, g.invitationDelivery]));
    expect(byPhone["966500000001"]).toBe("read");
    expect(byPhone["966500000002"]).toBe("none");
    const counts = await admin.query(api.guests.counts, {});
    expect(counts.total).toBe(2);
    expect(counts.testGuests).toBe(1);
    expect(counts.byCategory.find((c) => c.category === "المدعوين الرئيسيين")!.count).toBe(2);
  });

  it("guests.addInternal adds with the rules of create, skips a number that is already a guest, and writes nothing on a dry run", async () => {
    const t = newT();
    await settingsRow(t, false);
    await t.mutation(internal.bootstrap.run, {});
    await guest(t, 1);
    const count = () => t.run(async (ctx) => (await ctx.db.query("guests").collect()).length);
    const before = await count();
    const list = [
      { name: "د. تجريبي", phone: "0500000055", category: "المدعوين الرئيسيين", greetingName: "الدكتور تجريبي" },
      { name: "ضيف مكرر", phone: "+966 50 000 0001", category: "المدعوين الرئيسيين" },
      { name: "ضيف بلا لقب", phone: "0500000056", category: "المدعوين الرئيسيين" },
    ];
    const dry = await t.mutation(internal.guests.addInternal, { dryRun: true, guests: list });
    expect(dry.added.map((g) => g.greeting)).toEqual(["الدكتور تجريبي", "الأستاذ ضيف بلا لقب"]);
    expect(dry.skipped).toHaveLength(1);
    expect(await count()).toBe(before);
    const real = await t.mutation(internal.guests.addInternal, { dryRun: false, guests: list });
    expect(real.added).toHaveLength(2);
    const rows = await t.run(async (ctx) => ctx.db.query("guests").collect());
    expect(rows).toHaveLength(before + 2);
    const g = rows.find((r) => r.phone === "966500000055")!;
    expect(g).toMatchObject({ name: "د. تجريبي", greetingName: "الدكتور تجريبي", rsvp: "none", isTest: false, source: "manual" });
    expect(g.assigneeId).toBeDefined();
    expect(g.invitationSentAt).toBeUndefined();
    await expect(t.mutation(internal.guests.addInternal, { dryRun: true, guests: [{ name: "x", phone: "123", category: "المدعوين الرئيسيين" }] })).rejects.toThrow();
  });

  it("inbox messages expose sentByName (never an email) and errorArabic", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const conv = await t.run(async (ctx) => {
      const c = await ctx.db.insert("conversations", { phone: "966500000001", lastMessageAt: 1, lastPreview: "", unreadCount: 0 });
      await ctx.db.insert("messages", { conversationId: c, phone: "966500000001", direction: "out", kind: "text", body: "a", status: "failed", errorCode: "131026", errorMessage: "Message undeliverable", sentByEmail: ADMIN, createdAt: 1 });
      await ctx.db.insert("messages", { conversationId: c, phone: "966500000001", direction: "out", kind: "text", body: "b", status: "sent", sentByEmail: "auto-reply", createdAt: 2 });
      await ctx.db.insert("messages", { conversationId: c, phone: "966500000001", direction: "out", kind: "text", body: "c", status: "sent", sentByEmail: "stranger@example.invalid", createdAt: 3 });
      return c;
    });
    const rows = await admin.query(api.inbox.messages, { conversationId: conv });
    expect(rows.map((r) => r.sentByName)).toEqual(["المشرف", "رد تلقائي", "فريق التطبيق"]);
    expect(rows[0].errorArabic).toContain("ليس على واتساب");
  });

  it("templates expose the effective category and an announced change", async () => {
    const t = newT();
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t);
    await t.run(async (ctx) => ctx.db.patch(tpl, { categoryChange: { kind: "impending", newCategory: "UTILITY", effectiveAt: 5, at: 1 } }));
    const row = await admin.query(api.templates.get, { id: tpl });
    expect(row).toMatchObject({ effectiveCategory: "MARKETING", pendingCategory: "UTILITY", pendingCategoryAt: 5 });
  });
});
