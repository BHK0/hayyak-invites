// @vitest-environment edge-runtime
// Stored ticks (lib/ticks.ts) and campaign count deltas: after real sends and webhooks, every stored value
// equals a fresh computation from the messages, and the campaign counts equal a full recount.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { conversationTickFrom, invitationTemplateIds, inviteTickFrom } from "../lib/ticks";
import { ACCEPTED, ADMIN, approvedTemplate, guest, mockFetch, newT, settingsRow, setEnv, signIn, type T } from "./harness.helper";

const ALL = { kind: "all" as const };
const PHONE_ID = "100000000000001";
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

const webhook = (value: Record<string, unknown>) =>
  JSON.stringify({
    object: "whatsapp_business_account",
    entry: [{ id: WABA, changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { display_phone_number: "15550000000", phone_number_id: PHONE_ID }, ...value } }] }],
  });
const status = (id: string, s: string, ts: number) => webhook({ statuses: [{ id, status: s, timestamp: String(ts), recipient_id: "x" }] });

/** Every stored tick equals a fresh computation; the campaign counts equal a recount. */
async function expectConsistent(t: T, campaignId: Id<"campaigns">) {
  await t.run(async (ctx) => {
    const inv = await invitationTemplateIds(ctx);
    for (const g of await ctx.db.query("guests").collect()) {
      const rows = await ctx.db.query("messages").withIndex("by_phone", (q) => q.eq("phone", g.phone)).order("desc").take(50);
      expect(g.inviteTick, g.phone).toEqual(inviteTickFrom(g.phone, rows, inv));
    }
    for (const c of await ctx.db.query("conversations").collect()) {
      const rows = await ctx.db.query("messages").withIndex("by_conversation", (q) => q.eq("conversationId", c._id)).order("desc").take(8);
      expect(c.tick, c.phone).toEqual(conversationTickFrom(rows));
    }
    const campaign = { counts: (await ctx.db.query("campaignCounts").withIndex("by_campaign", (q) => q.eq("campaignId", campaignId)).unique())!.counts };
    const recipients = (await ctx.db.query("campaignRecipients").collect()).filter((r) => r.campaignId === campaignId);
    const counts: Record<string, number> = { total: recipients.length, queued: 0, sending: 0, sent: 0, delivered: 0, read: 0, failed: 0, blocked: 0, uncertain: 0 };
    for (const r of recipients) counts[r.status]++;
    expect({ uncertain: 0, ...campaign.counts }).toEqual(counts);
  });
}

describe("stored ticks", () => {
  it("follow a campaign's sends, status webhooks and a reply, and the lists read them", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t, "invitation", "inv");
    for (const n of [1, 2, 3]) await guest(t, n);
    mockFetch([ACCEPTED("wamid.W1"), ACCEPTED("wamid.W2"), ACCEPTED("wamid.W3")]);
    const p = await admin.query(api.campaigns.preview, { templateId: tpl, audience: ALL });
    const id = await admin.mutation(api.campaigns.start, { templateId: tpl, audience: ALL, previewToken: p.previewToken });
    for (let i = 0; i < 5; i++) await t.action(internal.campaigns.work, { campaignId: id });
    await expectConsistent(t, id);

    const recipients = await t.run(async (ctx) => (await ctx.db.query("campaignRecipients").collect()).filter((r) => r.campaignId === id));
    const wamid = (phone: string) => recipients.find((r) => r.phone === phone)!.waMessageId!;
    expect(recipients.map((r) => r.status)).toEqual(["sent", "sent", "sent"]);

    const ts = Math.floor(Date.now() / 1000) + 60;
    for (const [phone, s, at] of [
      ["966500000001", "delivered", ts + 1],
      ["966500000001", "read", ts + 2],
      ["966500000002", "failed", ts + 3],
      ["966500000003", "delivered", ts + 4],
    ] as const) {
      await t.mutation(internal.whatsapp.webhook.ingest, { body: status(wamid(phone), s, at) });
      await expectConsistent(t, id);
    }

    const list = await admin.query(api.guests.list, {});
    expect(Object.fromEntries(list.map((g) => [g.phone, g.invitationDelivery]))).toEqual({
      "966500000001": "read",
      "966500000002": "failed",
      "966500000003": "delivered",
    });
    expect(list.every((g) => !("inviteTick" in g))).toBe(true);
    const dash = await admin.query(api.dashboard.get, {});
    expect(dash.totals.invitationDelivered).toBe(2);

    // The guest answers: the chat line has no ticks (an incoming message), the invitation tick is unchanged.
    await t.mutation(internal.whatsapp.webhook.ingest, {
      body: webhook({ contacts: [{ wa_id: "966500000003", profile: { name: "ضيف 3" } }], messages: [{ from: "966500000003", id: "wamid.IN1", timestamp: String(ts + 5), type: "text", text: { body: "شكراً" } }] }),
    });
    await expectConsistent(t, id);
    const chats = await admin.query(api.inbox.conversations, {});
    const chat3 = chats.find((c) => c.phone === "966500000003")!;
    expect(chat3).toMatchObject({ lastDirection: "in", lastStatus: "received" });
    expect("conv" in chat3).toBe(false);
    expect(chats.find((c) => c.phone === "966500000001")).toMatchObject({ lastDirection: "out", lastStatus: "read" });
  });

  it("a guest tick computed for an old number is ignored; the backfill stores every tick", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const inv = await approvedTemplate(t, "invitation", "inv");
    const g = await guest(t, 1);
    await t.run(async (ctx) => {
      const conv = await ctx.db.insert("conversations", { phone: "966500000001", lastMessageAt: 1, lastPreview: "", unreadCount: 0 });
      await ctx.db.insert("messages", { conversationId: conv, phone: "966500000001", direction: "out", kind: "template", body: "x", status: "read", templateId: inv, createdAt: 1 });
      // a stale value for another number must never be shown
      await ctx.db.patch(g, { inviteTick: { phone: "966500000099", delivery: "failed", liveDelivered: false } });
    });
    expect((await admin.query(api.guests.list, {}))[0].invitationDelivery).toBe("read");
    await t.mutation(internal.ticks.backfill, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const [row] = await t.run(async (ctx) => ctx.db.query("guests").collect());
    expect(row.inviteTick).toMatchObject({ phone: "966500000001", delivery: "read", liveDelivered: true });
    const [conv] = await t.run(async (ctx) => ctx.db.query("conversations").collect());
    expect(conv.tick).toMatchObject({ direction: "out", status: "read" });
  });
});
