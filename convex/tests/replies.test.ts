// @vitest-environment edge-runtime
// Behavioural tests: quoted replies both ways, emoji reactions both ways, and recording a guest's
// answer by hand from the chat. All data made up; fetch is always mocked.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { ACCEPTED, ADMIN, guest, mockFetch, newT, settingsRow, setEnv, signIn, type T } from "./harness.helper";
import { NOT_FOUND, NOT_REACTABLE } from "../inbox";
import { isSingleEmoji } from "../lib/templates";

const WABA = "200000000000002";
const PHONE_ID = "100000000000001";
const INBOX = "inbox@example.invalid";
const PHONE = "966500000001";

beforeEach(() => {
  vi.useFakeTimers();
  setEnv();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const inbound = (messages: Record<string, unknown>[]) =>
  JSON.stringify({
    object: "whatsapp_business_account",
    entry: [
      {
        id: WABA,
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: { display_phone_number: "15550000000", phone_number_id: PHONE_ID },
              contacts: [{ profile: { name: "ضيف" }, wa_id: PHONE }],
              messages,
            },
          },
        ],
      },
    ],
  });
const stamp = (ms: number) => String(Math.floor(ms / 1000));

/** One guest (owner 1, linked to the inbox account) with an open chat: a message from them and one of ours. */
async function world(t: T) {
  await settingsRow(t, false);
  await t.mutation(internal.bootstrap.run, {});
  const [o1, o2] = await t.run(async (ctx) => (await ctx.db.query("assignees").withIndex("by_order").collect()).map((a) => a._id));
  const { as: admin } = await signIn(t, ADMIN);
  await admin.mutation(api.settings.addEmail, { email: INBOX, role: "inbox" });
  const { as: inbox } = await signIn(t, INBOX);
  await admin.mutation(api.settings.setAssigneeEmail, { assigneeId: o1, email: INBOX });
  const g1 = await guest(t, 1, { assigneeId: o1 });
  const g2 = await guest(t, 2, { assigneeId: o2 });
  const now = Date.now();
  const ids = await t.run(async (ctx) => {
    const c = await ctx.db.insert("conversations", { phone: PHONE, guestId: g1, lastInboundAt: now, lastMessageAt: now, lastPreview: "هل الحفل عائلي؟", unreadCount: 0 });
    const theirs = await ctx.db.insert("messages", { conversationId: c, phone: PHONE, direction: "in", kind: "text", body: "هل الحفل عائلي؟", waMessageId: "wamid.IN1", status: "received", createdAt: now - 3000 });
    const ours = await ctx.db.insert("messages", { conversationId: c, phone: PHONE, direction: "out", kind: "text", body: "نعم، حيّاكم الله", waMessageId: "wamid.OUT1", status: "delivered", sentByEmail: ADMIN, createdAt: now - 2000 });
    const other = await ctx.db.insert("conversations", { phone: "966500000002", guestId: g2, lastInboundAt: now, lastMessageAt: now, lastPreview: "مرحبا", unreadCount: 0 });
    const otherMsg = await ctx.db.insert("messages", { conversationId: other, phone: "966500000002", direction: "in", kind: "text", body: "مرحبا", waMessageId: "wamid.IN2", status: "received", createdAt: now - 1000 });
    return { c, theirs, ours, other, otherMsg };
  });
  return { admin, inbox, g1, g2, ids };
}

describe("quoted replies", () => {
  it("a reply names the quoted message to WhatsApp and the chat shows what it answers", async () => {
    const t = newT();
    const w = await world(t);
    const calls = mockFetch([ACCEPTED("wamid.R1")]);
    const r = await w.admin.action(api.inbox.sendText, { conversationId: w.ids.c, text: "عائلي إن شاء الله", replyTo: w.ids.theirs });
    expect(r.status).toBe("accepted");
    expect(calls).toHaveLength(1);
    expect(calls[0].body).toMatchObject({ to: PHONE, type: "text", context: { message_id: "wamid.IN1" }, text: { body: "عائلي إن شاء الله" } });
    const rows = await w.admin.query(api.inbox.messages, { conversationId: w.ids.c });
    const last = rows[rows.length - 1];
    expect(last.quoted).toMatchObject({ _id: w.ids.theirs, direction: "in", body: "هل الحفل عائلي؟" });
    expect(rows[0].quoted).toBeUndefined();
    expect(rows.every((m) => m.onWhatsApp)).toBe(true);
  });

  it("a plain message carries no context, and a message of another conversation is never quoted", async () => {
    const t = newT();
    const w = await world(t);
    const calls = mockFetch([ACCEPTED("wamid.P1"), ACCEPTED("wamid.P2")]);
    await w.admin.action(api.inbox.sendText, { conversationId: w.ids.c, text: "أهلًا" });
    await w.admin.action(api.inbox.sendText, { conversationId: w.ids.c, text: "مرحبًا", replyTo: w.ids.otherMsg });
    expect(calls).toHaveLength(2);
    expect(calls[0].body).not.toHaveProperty("context");
    expect(calls[1].body).not.toHaveProperty("context");
    const rows = await w.admin.query(api.inbox.messages, { conversationId: w.ids.c });
    expect(rows.slice(-2).map((m) => m.quoted)).toEqual([undefined, undefined]);
  });

  it("a guest's reply to one of our messages is stored with what it quotes; a forwarded one is marked", async () => {
    const t = newT();
    const w = await world(t);
    const now = Date.now();
    await t.mutation(internal.whatsapp.webhook.ingest, {
      body: inbound([
        { from: PHONE, id: "wamid.IN3", timestamp: stamp(now), type: "text", context: { from: "15550000000", id: "wamid.OUT1" }, text: { body: "شكرًا" } },
        { from: PHONE, id: "wamid.IN4", timestamp: stamp(now + 1000), type: "text", context: { forwarded: true }, text: { body: "موقع القاعة" } },
      ]),
    });
    const rows = await w.admin.query(api.inbox.messages, { conversationId: w.ids.c });
    const reply = rows.find((m) => m.body === "شكرًا")!;
    expect(reply.quoted).toMatchObject({ _id: w.ids.ours, direction: "out", body: "نعم، حيّاكم الله" });
    const fwd = rows.find((m) => m.body === "موقع القاعة")!;
    expect(fwd.forwarded).toBe(true);
    expect(fwd.quoted).toBeUndefined();
  });
});

describe("emoji reactions", () => {
  it("our reaction goes to WhatsApp for the guest's message, shows on it, and is not a bubble", async () => {
    const t = newT();
    const w = await world(t);
    const calls = mockFetch([ACCEPTED("wamid.RX1"), ACCEPTED("wamid.RX2"), ACCEPTED("wamid.RX3")]);
    const r = await w.admin.action(api.inbox.react, { messageId: w.ids.theirs, emoji: "👍" });
    expect(r.status).toBe("accepted");
    expect(calls[0].body).toEqual({ messaging_product: "whatsapp", recipient_type: "individual", to: PHONE, type: "reaction", reaction: { message_id: "wamid.IN1", emoji: "👍" } });
    let rows = await w.admin.query(api.inbox.messages, { conversationId: w.ids.c });
    expect(rows).toHaveLength(2);
    expect(rows[0].reactions).toEqual({ theirs: undefined, ours: "👍" });
    let list = await w.admin.query(api.inbox.conversations, {});
    let row = list.find((c) => c._id === w.ids.c)!;
    expect(row.lastPreview).toBe("تفاعلت بـ 👍 على: «هل الحفل عائلي؟»");
    expect(row.lastDirection).toBeUndefined();
    expect(row.unreadCount).toBe(0);

    // changing it replaces it; an empty emoji takes it off and the list shows the last message again
    await w.admin.action(api.inbox.react, { messageId: w.ids.theirs, emoji: "❤️" });
    rows = await w.admin.query(api.inbox.messages, { conversationId: w.ids.c });
    expect(rows[0].reactions?.ours).toBe("❤️");
    await w.admin.action(api.inbox.react, { messageId: w.ids.theirs, emoji: "" });
    expect(calls[2].body).toMatchObject({ type: "reaction", reaction: { message_id: "wamid.IN1", emoji: "" } });
    rows = await w.admin.query(api.inbox.messages, { conversationId: w.ids.c });
    expect(rows).toHaveLength(2);
    expect(rows[0].reactions).toBeUndefined();
    list = await w.admin.query(api.inbox.conversations, {});
    row = list.find((c) => c._id === w.ids.c)!;
    expect(row.lastPreview).toBe("نعم، حيّاكم الله");
    expect(row).toMatchObject({ lastDirection: "out", lastStatus: "delivered" });
  });

  it("only a guest's message can be reacted to, with one emoji, inside the 24-hour window", async () => {
    const t = newT();
    const w = await world(t);
    const calls = mockFetch([ACCEPTED("wamid.RX1")]);
    await expect(w.admin.action(api.inbox.react, { messageId: w.ids.ours, emoji: "👍" })).rejects.toThrow(NOT_REACTABLE);
    await expect(w.admin.action(api.inbox.react, { messageId: w.ids.theirs, emoji: "نعم" })).rejects.toThrow();
    await expect(w.admin.action(api.inbox.react, { messageId: w.ids.theirs, emoji: "👍👍" })).rejects.toThrow();
    await t.run(async (ctx) => ctx.db.patch(w.ids.c, { lastInboundAt: Date.now() - 25 * 60 * 60 * 1000 }));
    await expect(w.admin.action(api.inbox.react, { messageId: w.ids.theirs, emoji: "👍" })).rejects.toThrow("24");
    expect(calls).toHaveLength(0);
    expect(await t.run(async (ctx) => (await ctx.db.query("messages").collect()).filter((m) => m.kind === "reaction").length)).toBe(0);
  });

  it("a reaction WhatsApp refuses does not show", async () => {
    const t = newT();
    const w = await world(t);
    mockFetch([{ status: 400, json: { error: { code: 131009, message: "Parameter value is not valid" } } }]);
    const r = await w.admin.action(api.inbox.react, { messageId: w.ids.theirs, emoji: "👍" });
    expect(r.status).toBe("failed");
    const rows = await w.admin.query(api.inbox.messages, { conversationId: w.ids.c });
    expect(rows[0].reactions).toBeUndefined();
  });

  it("test mode blocks a reaction to a number that is not a test number", async () => {
    const t = newT();
    const w = await world(t);
    await settingsRow(t, true);
    const calls = mockFetch([ACCEPTED("wamid.RX1")]);
    const r = await w.admin.action(api.inbox.react, { messageId: w.ids.theirs, emoji: "👍" });
    expect(r.status).toBe("blocked");
    expect(calls).toHaveLength(0);
    const rows = await w.admin.query(api.inbox.messages, { conversationId: w.ids.c });
    expect(rows[0].reactions).toBeUndefined();
  });

  it("the guest's reaction lands on our message without an unread count; taking it off clears it", async () => {
    const t = newT();
    const w = await world(t);
    const now = Date.now() + 1000;
    await t.mutation(internal.whatsapp.webhook.ingest, {
      body: inbound([{ from: PHONE, id: "wamid.RIN1", timestamp: stamp(now), type: "reaction", reaction: { message_id: "wamid.OUT1", emoji: "🙏" } }]),
    });
    let rows = await w.admin.query(api.inbox.messages, { conversationId: w.ids.c });
    expect(rows).toHaveLength(2);
    expect(rows[1].reactions).toEqual({ theirs: "🙏", ours: undefined });
    let row = (await w.admin.query(api.inbox.conversations, {})).find((c) => c._id === w.ids.c)!;
    expect(row.unreadCount).toBe(0);
    expect(row.lastPreview).toBe("تفاعل بـ 🙏 على: «نعم، حيّاكم الله»");

    // the same webhook again changes nothing; a removal (no emoji) clears the mark
    await t.mutation(internal.whatsapp.webhook.ingest, {
      body: inbound([{ from: PHONE, id: "wamid.RIN1", timestamp: stamp(now), type: "reaction", reaction: { message_id: "wamid.OUT1", emoji: "🙏" } }]),
    });
    await t.mutation(internal.whatsapp.webhook.ingest, {
      body: inbound([{ from: PHONE, id: "wamid.RIN2", timestamp: stamp(now + 2000), type: "reaction", reaction: { message_id: "wamid.OUT1" } }]),
    });
    rows = await w.admin.query(api.inbox.messages, { conversationId: w.ids.c });
    expect(rows).toHaveLength(2);
    expect(rows[1].reactions).toBeUndefined();
    row = (await w.admin.query(api.inbox.conversations, {})).find((c) => c._id === w.ids.c)!;
    expect(row.lastPreview).toBe("نعم، حيّاكم الله");
    expect(row.unreadCount).toBe(0);
  });

  it("an inbox-only account reacts inside its own conversations only", async () => {
    const t = newT();
    const w = await world(t);
    const calls = mockFetch([ACCEPTED("wamid.RX1")]);
    expect((await w.inbox.action(api.inbox.react, { messageId: w.ids.theirs, emoji: "👍" })).status).toBe("accepted");
    await expect(w.inbox.action(api.inbox.react, { messageId: w.ids.otherMsg, emoji: "👍" })).rejects.toThrow(NOT_FOUND);
    expect(calls).toHaveLength(1);
  });

  it("isSingleEmoji accepts one emoji with its modifiers and nothing else", () => {
    for (const ok of ["👍", "❤️", "🙏🏽", "👨‍👩‍👧", "🇸🇦", "✅"]) expect(isSingleEmoji(ok), ok).toBe(true);
    for (const no of ["", "a", "نعم", "👍👍", "👍 ", "1", "ok👍"]) expect(isSingleEmoji(no), no).toBe(false);
  });
});

describe("recording the answer by hand from the chat", () => {
  it("sets the guest's answer as manual, for staff and for the guest's own inbox account only", async () => {
    const t = newT();
    const w = await world(t);
    await w.inbox.mutation(api.inbox.setGuestRsvp, { conversationId: w.ids.c, rsvp: "confirmed" });
    let g = await t.run(async (ctx) => ctx.db.get(w.g1));
    expect(g).toMatchObject({ rsvp: "confirmed", rsvpSource: "manual" });
    expect(g!.rsvpAt).toBeTypeOf("number");
    await w.admin.mutation(api.inbox.setGuestRsvp, { conversationId: w.ids.c, rsvp: "declined" });
    g = await t.run(async (ctx) => ctx.db.get(w.g1));
    expect(g!.rsvp).toBe("declined");
    // another owner's guest is out of reach for the inbox account
    await expect(w.inbox.mutation(api.inbox.setGuestRsvp, { conversationId: w.ids.other, rsvp: "confirmed" })).rejects.toThrow(NOT_FOUND);
    expect((await t.run(async (ctx) => ctx.db.get(w.g2)))!.rsvp).toBe("none");
    const log = await t.run(async (ctx) => (await ctx.db.query("auditLog").collect()).filter((a) => a.action === "guest.rsvp"));
    expect(log).toHaveLength(2);
    // the chat's rows carry the answer, to show it beside the name
    const row = (await w.admin.query(api.inbox.conversations, {})).find((c) => c._id === w.ids.c)!;
    expect(row.guestRsvp).toBe("declined");
  });

  it("a number that is not a guest has no answer to record", async () => {
    const t = newT();
    const w = await world(t);
    const stranger = await t.run(async (ctx) => ctx.db.insert("conversations", { phone: "966500000099", lastMessageAt: 1, lastPreview: "", unreadCount: 0 }));
    await expect(w.admin.mutation(api.inbox.setGuestRsvp, { conversationId: stranger as Id<"conversations">, rsvp: "confirmed" })).rejects.toThrow("ليس في قائمة الضيوف");
  });
});
