// @vitest-environment edge-runtime
// Files guests send us, files we send, and the "failed to send" group. fetch is mocked; all data is made up.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import { ACCEPTED, ADMIN, approvedTemplate, guest, mockFetch, newT, settingsRow, setEnv, signIn } from "./harness.helper";
import { applyWebhook } from "../whatsapp/webhook";
import { parseWebhook } from "../lib/webhookParse";
import { buildMediaSendPayload, classifyUpload } from "../lib/media";
import { FAILED_GROUP_NO_CAMPAIGN } from "../campaigns";

beforeEach(() => {
  vi.useFakeTimers();
  setEnv();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const FROM = "966500000001";
const OURS = { phoneNumberId: "100000000000001", wabaId: "200000000000002" };

function inbound(message: Record<string, unknown>) {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: OURS.wabaId,
        changes: [
          {
            field: "messages",
            value: {
              metadata: { phone_number_id: OURS.phoneNumberId },
              contacts: [{ wa_id: FROM, profile: { name: "ضيف" } }],
              messages: [{ from: FROM, timestamp: String(Math.floor(Date.now() / 1000)), ...message }],
            },
          },
        ],
      },
    ],
  };
}

describe("parsing what a guest sends", () => {
  const one = (m: Record<string, unknown>) => parseWebhook(inbound(m), OURS).messages[0];

  it("every file type keeps its id, type, name and caption", () => {
    expect(one({ id: "w1", type: "image", image: { id: "M1", mime_type: "image/jpeg", caption: "بطاقة" } })).toMatchObject({
      kind: "media",
      body: "[صورة] بطاقة",
      media: { type: "image", waMediaId: "M1", mime: "image/jpeg", caption: "بطاقة" },
    });
    expect(one({ id: "w2", type: "audio", audio: { id: "M2", mime_type: "audio/ogg; codecs=opus", voice: true } }).media).toMatchObject({ type: "voice", mime: "audio/ogg" });
    expect(one({ id: "w3", type: "audio", audio: { id: "M3", mime_type: "audio/mpeg" } }).media?.type).toBe("audio");
    expect(one({ id: "w4", type: "document", document: { id: "M4", mime_type: "application/pdf", filename: "ملف.pdf" } }).media).toMatchObject({ type: "document", filename: "ملف.pdf" });
    expect(one({ id: "w5", type: "video", video: { id: "M5", mime_type: "video/mp4" } }).media?.type).toBe("video");
    expect(one({ id: "w6", type: "sticker", sticker: { id: "M6", mime_type: "image/webp" } }).media?.type).toBe("sticker");
  });

  it("a place and a contact card keep their details", () => {
    expect(one({ id: "w7", type: "location", location: { latitude: 24.7, longitude: 46.6, name: "القاعة", address: "الرياض" } })).toMatchObject({
      body: "[موقع] القاعة",
      location: { latitude: 24.7, longitude: 46.6, name: "القاعة", address: "الرياض" },
    });
    expect(one({ id: "w8", type: "contacts", contacts: [{ name: { formatted_name: "سعد المثال" }, phones: [{ phone: "+966500000009" }] }] })).toMatchObject({
      body: "[جهة اتصال] سعد المثال",
      contacts: [{ name: "سعد المثال", phones: ["+966500000009"] }],
    });
  });
});

describe("copying a guest's file from WhatsApp", () => {
  it("the file is fetched with two GETs, stored, and shown in the chat with a link", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    await guest(t, 1);
    await t.run(async (ctx) => applyWebhook(ctx, inbound({ id: "wamid.IMG", type: "image", image: { id: "MEDIA1", mime_type: "image/jpeg", caption: "صورة الدعوة" } })));
    const msg = await t.run(async (ctx) => (await ctx.db.query("messages").collect())[0]);
    expect(msg.media).toMatchObject({ type: "image", state: "pending", waMediaId: "MEDIA1" });

    const calls: { url: string; method?: string }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL, init?: RequestInit) => {
        calls.push({ url: String(url), method: init?.method });
        if (String(url).includes("MEDIA1")) return new Response(JSON.stringify({ url: "https://lookaside.example/file", mime_type: "image/jpeg", file_size: 4 }), { status: 200 });
        return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
      }),
    );
    await t.action(internal.whatsapp.media.fetchInbound, { messageId: msg._id });
    expect(calls.map((c) => c.method ?? "GET")).toEqual(["GET", "GET"]);
    expect(calls.every((c) => !c.url.includes("/messages"))).toBe(true);

    const conv = await t.run(async (ctx) => (await ctx.db.query("conversations").collect())[0]);
    const shown = await admin.query(api.inbox.messages, { conversationId: conv._id });
    expect(shown[0].media).toMatchObject({ type: "image", state: "done", caption: "صورة الدعوة", size: 4 });
    expect(shown[0].media?.url).toBeTruthy();
  });

  it("a failed copy is retried a few times, then shown as failed with a way to try again", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    await guest(t, 1);
    await t.run(async (ctx) => applyWebhook(ctx, inbound({ id: "wamid.DOC", type: "document", document: { id: "MEDIA2", mime_type: "application/pdf", filename: "a.pdf" } })));
    const msg = await t.run(async (ctx) => (await ctx.db.query("messages").collect())[0]);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 500 })));
    for (let i = 0; i < 4; i++) await t.action(internal.whatsapp.media.fetchInbound, { messageId: msg._id });
    const conv = await t.run(async (ctx) => (await ctx.db.query("conversations").collect())[0]);
    const shown = await admin.query(api.inbox.messages, { conversationId: conv._id });
    expect(shown[0].media).toMatchObject({ state: "failed", canRetry: true, filename: "a.pdf" });
    await admin.mutation(api.inbox.retryMedia, { messageId: msg._id });
    expect((await t.run(async (ctx) => ctx.db.get(msg._id)))?.media?.state).toBe("pending");
  });
});

describe("sending a file", () => {
  it("how a file is sent follows its type and size", () => {
    expect(classifyUpload("image/jpeg", 1000)).toEqual({ ok: true, type: "image" });
    expect(classifyUpload("image/jpeg", 6 * 1024 * 1024)).toEqual({ ok: true, type: "document" });
    expect(classifyUpload("image/heic", 1000)).toEqual({ ok: true, type: "document" });
    expect(classifyUpload("video/mp4", 1000)).toEqual({ ok: true, type: "video" });
    expect(classifyUpload("audio/mpeg", 1000)).toEqual({ ok: true, type: "audio" });
    expect(classifyUpload("application/pdf", 0).ok).toBe(false);
    expect(classifyUpload("application/pdf", 101 * 1024 * 1024).ok).toBe(false);
    expect(buildMediaSendPayload("9665", { type: "audio", link: "L", caption: "x" })).toMatchObject({ type: "audio", audio: { link: "L" } });
    expect(buildMediaSendPayload("9665", { type: "document", link: "L", caption: "x", filename: "f.pdf" })).toMatchObject({ document: { link: "L", caption: "x", filename: "f.pdf" } });
  });

  it("goes through the send lock: needs an open window, is blocked in test mode, and is sent by link", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    await guest(t, 1);
    const storageId = await t.run(async (ctx) => ctx.storage.store(new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" })));
    // no inbound message yet: the window is closed
    const conversationId = await t.run(async (ctx) => ctx.db.insert("conversations", { phone: FROM, lastMessageAt: 1, lastPreview: "", unreadCount: 0 }));
    const calls = mockFetch([ACCEPTED("wamid.OUT1")]);
    await expect(admin.action(api.inbox.sendMedia, { conversationId, storageId, caption: "تفضل" })).rejects.toThrow("24");
    expect(calls).toHaveLength(0);

    await t.run(async (ctx) => ctx.db.patch(conversationId, { lastInboundAt: Date.now() }));
    const again = await t.run(async (ctx) => ctx.storage.store(new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" })));
    const r = await admin.action(api.inbox.sendMedia, { conversationId, storageId: again, caption: "تفضل" });
    expect(r.status).toBe("accepted");
    expect(calls).toHaveLength(1);
    const body = calls[0].body as { to: string; type: string; image: { link: string; caption: string } };
    expect(body).toMatchObject({ to: FROM, type: "image", image: { caption: "تفضل" } });
    expect(body.image.link).toBeTruthy();

    // test mode on: a real guest is never reached, with a file either
    await t.run(async (ctx) => {
      const s = (await ctx.db.query("settings").first())!;
      await ctx.db.patch(s._id, { testMode: true });
    });
    const third = await t.run(async (ctx) => ctx.storage.store(new Blob([new Uint8Array([1])], { type: "image/png" })));
    const blocked = await admin.action(api.inbox.sendMedia, { conversationId, storageId: third });
    expect(blocked.status).toBe("blocked");
    expect(calls).toHaveLength(1);
  });
});

describe("the failed-to-send group", () => {
  it("one campaign: its failed guests; all campaigns: guests whose latest send failed; test mode and test campaigns excluded", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const tplA = await approvedTemplate(t, "invitation");
    const g1 = await guest(t, 1);
    const g2 = await guest(t, 2);
    const g3 = await guest(t, 3);
    const mk = (testMode: boolean) =>
      t.run(async (ctx) =>
        ctx.db.insert("campaigns", {
          templateId: tplA,
          templateName: "x",
          purpose: "invitation",
          audience: { kind: "all" },
          status: "done",
          counts: { total: 0, queued: 0, sending: 0, sent: 0, delivered: 0, read: 0, failed: 0, blocked: 0, uncertain: 0 },
          skippedAlreadySent: 0,
          createdBy: ADMIN,
          createdAt: Date.now(),
          testMode,
        } as never),
      );
    const row = (campaignId: Awaited<ReturnType<typeof mk>>, guestId: typeof g1, n: number, status: "failed" | "sent") =>
      t.run(async (ctx) =>
        ctx.db.insert("campaignRecipients", { campaignId, guestId, phone: `96650000000${n}`, renderedName: `ضيف ${n}`, status, queuedAt: Date.now(), updatedAt: Date.now() } as never),
      );
    const c1 = await mk(false);
    await row(c1, g1, 1, "failed");
    await row(c1, g2, 2, "failed");
    await row(c1, g3, 3, "sent");
    const c2 = await mk(false);
    await row(c2, g2, 2, "sent"); // reached later: no longer "failed" across all campaigns
    const cTest = await mk(true);
    await row(cTest, g3, 3, "failed"); // a test campaign never counts

    const tplB = await approvedTemplate(t, "rsvp");
    const inOne = await admin.query(api.campaigns.preview, { templateId: tplB, audience: { kind: "failed", campaignId: c1 } });
    expect(inOne.audienceCount).toBe(2);
    const inAll = await admin.query(api.campaigns.preview, { templateId: tplB, audience: { kind: "failed" } });
    expect(inAll.audienceCount).toBe(1);
    await expect(admin.query(api.campaigns.preview, { templateId: tplB, audience: { kind: "failed", campaignId: cTest } })).rejects.toThrow(FAILED_GROUP_NO_CAMPAIGN);
  });
});

describe("several categories in one campaign", () => {
  it("takes the chosen categories and, when asked, leaves out the guests who declined", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t, "rsvp");
    const a1 = await guest(t, 1, { category: "المدعوين الرئيسيين" });
    await guest(t, 2, { category: "المدعوين الرئيسيين", rsvp: "declined" });
    const b1 = await guest(t, 3, { category: "الروائع", rsvp: "confirmed" });
    await guest(t, 4, { category: "الروائع", rsvp: "declined" });
    await guest(t, 5, { category: "العصف" }); // not chosen
    const categories = ["المدعوين الرئيسيين", "الروائع"];

    const withDeclined = await admin.query(api.campaigns.preview, { templateId: tpl, audience: { kind: "category", categories } });
    expect(withDeclined).toMatchObject({ count: 4, audienceCount: 4 });

    const audience = { kind: "category" as const, categories, excludeDeclined: true };
    const p = await admin.query(api.campaigns.preview, { templateId: tpl, audience });
    expect(p).toMatchObject({ count: 2, audienceCount: 2 });
    const id = await admin.mutation(api.campaigns.start, { templateId: tpl, audience, previewToken: p.previewToken });
    const rows = await admin.query(api.campaigns.recipients, { campaignId: id });
    expect(rows.map((r) => r.guestId).sort()).toEqual([a1, b1].sort());

    // only those who have not answered: the confirmed guest is left out too
    const waiting = await admin.query(api.campaigns.preview, { templateId: await approvedTemplate(t, "rsvp", "third"), audience: { ...audience, onlyNoAnswer: true } });
    expect(waiting).toMatchObject({ count: 1, audienceCount: 1 });

    // an older campaign's single category still works; an empty or unknown choice is refused
    expect((await admin.query(api.campaigns.preview, { templateId: tpl, audience: { kind: "category", category: "العصف" } })).audienceCount).toBe(1);
    await expect(admin.query(api.campaigns.preview, { templateId: tpl, audience: { kind: "category", categories: [] } })).rejects.toThrow("اختر فئة");
    await expect(admin.query(api.campaigns.preview, { templateId: tpl, audience: { kind: "category", categories: ["غير موجودة"] } })).rejects.toThrow("اختر فئة");
  });
});

describe("an invitation WhatsApp reports as failed", () => {
  const status = (id: string, st: string, at: number) => ({
    object: "whatsapp_business_account",
    entry: [
      {
        id: OURS.wabaId,
        changes: [
          {
            field: "messages",
            value: {
              metadata: { phone_number_id: OURS.phoneNumberId },
              statuses: [{ id, status: st, timestamp: String(at), recipient_id: FROM, ...(st === "failed" ? { errors: [{ code: 131049, title: "x" }] } : {}) }],
            },
          },
        ],
      },
    ],
  });

  it("clears the sent mark, puts the guest in the failed group, and lets the invitation be sent again", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t, "invitation");
    const g1 = await guest(t, 1);
    await guest(t, 2);
    const calls = mockFetch([ACCEPTED("wamid.A1"), ACCEPTED("wamid.A2"), ACCEPTED("wamid.A3")]);
    const p = await admin.query(api.campaigns.preview, { templateId: tpl, audience: { kind: "all" } });
    const c1 = await admin.mutation(api.campaigns.start, { templateId: tpl, audience: { kind: "all" }, previewToken: p.previewToken });
    await t.action(internal.campaigns.work, { campaignId: c1 });
    expect(calls).toHaveLength(2);
    const marked = () => t.run(async (ctx) => (await ctx.db.query("guests").collect()).filter((g) => g.invitationSentAt !== undefined).length);
    expect(await marked()).toBe(0);
    for (const id of ["wamid.A1", "wamid.A2"]) await t.run(ctx => applyWebhook(ctx, status(id, "sent", Date.now())));
    expect(await marked()).toBe(2);

    const failedId = (calls.find((c) => (c.body as { to: string }).to === FROM) ? await t.run(async (ctx) => (await ctx.db.query("messages").withIndex("by_phone", (q) => q.eq("phone", FROM)).collect())[0].waMessageId) : "")!;
    const now = Math.floor(Date.now() / 1000);
    await t.run(async (ctx) => applyWebhook(ctx, status(failedId, "failed", now)));
    expect(await marked()).toBe(1);
    expect((await t.run(async (ctx) => ctx.db.get(g1)))?.invitationSentAt).toBeUndefined();

    // The failed group of that campaign is exactly this guest, and the invitation may go again.
    const again = await admin.query(api.campaigns.preview, { templateId: tpl, audience: { kind: "failed", campaignId: c1 } });
    expect(again).toMatchObject({ count: 1, audienceCount: 1 });
    // "Not sent yet" also holds only this guest; the delivered one is still skipped everywhere.
    expect((await admin.query(api.campaigns.preview, { templateId: tpl, audience: { kind: "notSent" } })).count).toBe(1);
    expect((await admin.query(api.campaigns.preview, { templateId: tpl, audience: { kind: "all" } })).count).toBe(1);

    const c2 = await admin.mutation(api.campaigns.start, { templateId: tpl, audience: { kind: "failed", campaignId: c1 }, previewToken: again.previewToken });
    await t.action(internal.campaigns.work, { campaignId: c2 });
    expect(calls).toHaveLength(3);
    expect((calls[2].body as { to: string }).to).toBe(FROM);
    await t.run(ctx => applyWebhook(ctx, status("wamid.A3", "sent", Date.now())));
    expect(await marked()).toBe(2);
  });

  it("a later delivered for the same message puts the mark back", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t, "invitation");
    const g1 = await guest(t, 1);
    mockFetch([ACCEPTED("wamid.B1")]);
    const p = await admin.query(api.campaigns.preview, { templateId: tpl, audience: { kind: "all" } });
    const c1 = await admin.mutation(api.campaigns.start, { templateId: tpl, audience: { kind: "all" }, previewToken: p.previewToken });
    await t.action(internal.campaigns.work, { campaignId: c1 });
    const now = Math.floor(Date.now() / 1000);
    await t.run(async (ctx) => applyWebhook(ctx, status("wamid.B1", "failed", now)));
    expect((await t.run(async (ctx) => ctx.db.get(g1)))?.invitationSentAt).toBeUndefined();
    await t.run(async (ctx) => applyWebhook(ctx, status("wamid.B1", "delivered", now + 5)));
    expect((await t.run(async (ctx) => ctx.db.get(g1)))?.invitationSentAt).toBeDefined();
    expect((await admin.query(api.campaigns.preview, { templateId: tpl, audience: { kind: "all" } })).count).toBe(0);
  });
});
