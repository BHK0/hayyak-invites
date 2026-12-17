// @vitest-environment edge-runtime
// The app's synced copies (sync.ts): a full load, then only what changed. After real sends, status
// webhooks, a reply, guest edits and deletes, the copy built from deltas equals a fresh full load, the
// deltas hold only the rows that changed, and an inbox account's copy follows its scope.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { ACCEPTED, ADMIN, approvedTemplate, guest, mockFetch, newT, settingsRow, setEnv, signIn, type T } from "./harness.helper";

const ALL = { kind: "all" as const };
const PHONE_ID = "100000000000001";
const WABA = "200000000000002";
const INBOX = "inbox@example.invalid";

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

type Delta = { full: boolean; rows: Array<{ _id: string }>; gone: string[]; cursor: number; key?: string };

/** The app's copy: a full answer replaces it, a delta upserts rows and drops the gone ids. */
class Copy {
  rows = new Map<string, unknown>();
  cursor: number | undefined;
  key: string | undefined;
  apply(d: Delta) {
    if (d.full) this.rows = new Map();
    for (const r of d.rows) this.rows.set(r._id, r);
    for (const id of d.gone) this.rows.delete(id);
    this.cursor = d.cursor;
    this.key = d.key;
  }
  sorted() {
    return [...this.rows.values()].sort((a, b) => ((a as { _id: string })._id < (b as { _id: string })._id ? -1 : 1));
  }
}
const byId = (rows: Array<{ _id: string }>) => [...rows].sort((a, b) => (a._id < b._id ? -1 : 1));

async function sendCampaign(t: T, admin: Awaited<ReturnType<typeof signIn>>["as"], wamids: string[]) {
  const tpl = await approvedTemplate(t, "invitation", "inv");
  mockFetch(wamids.map((w) => ACCEPTED(w)));
  const p = await admin.query(api.campaigns.preview, { templateId: tpl, audience: ALL });
  const id = await admin.mutation(api.campaigns.start, { templateId: tpl, audience: ALL, previewToken: p.previewToken });
  for (let i = 0; i < 5; i++) await t.action(internal.campaigns.work, { campaignId: id });
  return id;
}

describe("synced copies", () => {
  it("every write through the mutation builders stamps syncAt; a delete leaves a tombstone", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const g = await guest(t, 1);
    expect((await t.run(async (ctx) => ctx.db.get(g)))!.syncAt).toBeUndefined();
    const before = Date.now();
    await admin.mutation(api.guests.update, { id: g, name: "اسم جديد", phone: "0500000001", category: "المدعوين الرئيسيين" });
    expect((await t.run(async (ctx) => ctx.db.get(g)))!.syncAt).toBeGreaterThanOrEqual(before);
    await admin.mutation(api.guests.remove, { id: g });
    const tombs = await t.run(async (ctx) => ctx.db.query("syncTombstones").collect());
    expect(tombs).toMatchObject([{ table: "guests", docId: g }]);
    expect(tombs[0].syncAt).toBeGreaterThanOrEqual(before);
  });

  it("guests, inbox and recipients: deltas rebuild exactly the full answer, and hold only what changed", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    for (const n of [1, 2, 3, 4]) await guest(t, n);
    const guests = new Copy();
    const inbox = new Copy();
    guests.apply(await admin.query(api.sync.guests, {}));
    inbox.apply(await admin.query(api.sync.inbox, {}));
    expect(guests.rows.size).toBe(4);
    expect(inbox.rows.size).toBe(0);

    const check = async (campaignId?: Id<"campaigns">, recipients?: Copy) => {
      vi.advanceTimersByTime(1000);
      const g = await admin.query(api.sync.guests, { since: guests.cursor });
      expect(g.full).toBe(false);
      guests.apply(g);
      expect(guests.sorted()).toEqual(byId((await admin.query(api.sync.guests, {})).rows));
      const i = await admin.query(api.sync.inbox, { since: inbox.cursor });
      inbox.apply(i);
      expect(inbox.sorted()).toEqual(byId((await admin.query(api.sync.inbox, {})).rows));
      if (campaignId && recipients) {
        recipients.apply(await admin.query(api.sync.recipients, { campaignId, since: recipients.cursor }));
        expect(recipients.sorted()).toEqual(byId((await admin.query(api.sync.recipients, { campaignId })).rows));
      }
      return { guests: g.rows.length, inbox: i.rows.length };
    };

    const campaignId = await sendCampaign(t, admin, ["wamid.S1", "wamid.S2", "wamid.S3", "wamid.S4"]);
    const recipients = new Copy();
    recipients.apply(await admin.query(api.sync.recipients, { campaignId }));
    expect(recipients.rows.size).toBe(4);
    await check(campaignId, recipients);

    // Later, quiet: one status update changes one guest, one chat and one recipient row.
    vi.advanceTimersByTime(60_000);
    await check(campaignId, recipients);
    const ts = Math.floor(Date.now() / 1000) + 60;
    await t.mutation(internal.whatsapp.webhook.ingest, { body: status("wamid.S2", "read", ts) });
    const one = await check(campaignId, recipients);
    expect(one).toEqual({ guests: 1, inbox: 1 });
    expect((await admin.query(api.sync.recipients, { campaignId, since: recipients.cursor! - 1000 })).rows.map((r) => r.phone)).toEqual(["966500000002"]);

    // A reply, an edit (the chat row follows the guest's new name), a removed guest.
    vi.advanceTimersByTime(60_000);
    await t.mutation(internal.whatsapp.webhook.ingest, {
      body: webhook({ contacts: [{ wa_id: "966500000003", profile: { name: "ضيف 3" } }], messages: [{ from: "966500000003", id: "wamid.IN1", timestamp: String(ts + 5), type: "text", text: { body: "شكراً" } }] }),
    });
    await check(campaignId, recipients);
    const g1 = (await admin.query(api.sync.guests, {})).rows.find((g) => g.phone === "966500000001")!;
    await admin.mutation(api.guests.update, { id: g1._id, name: "الاسم الجديد", phone: "0500000001", category: g1.category });
    await check(campaignId, recipients);
    expect([...inbox.rows.values()].some((r) => (r as { guestName?: string }).guestName === "الاسم الجديد")).toBe(true);
    const g4 = (await admin.query(api.sync.guests, {})).rows.find((g) => g.phone === "966500000004")!;
    await admin.mutation(api.guests.remove, { id: g4._id });
    await check(campaignId, recipients);
    expect(guests.rows.has(g4._id)).toBe(false);
  });

  it("an inbox account's copy follows its scope: a chat whose guest moves to another owner leaves it", async () => {
    const t = newT();
    await settingsRow(t, false);
    await t.mutation(internal.bootstrap.run, {});
    const [o1, o2] = await t.run(async (ctx) => (await ctx.db.query("assignees").withIndex("by_order").collect()).map((a) => a._id));
    const { as: admin } = await signIn(t, ADMIN);
    await admin.mutation(api.settings.addEmail, { email: INBOX, role: "inbox" });
    const { as: inbox } = await signIn(t, INBOX);
    await admin.mutation(api.settings.setAssigneeEmail, { assigneeId: o1, email: INBOX });
    const g1 = await guest(t, 1, { assigneeId: o1 });
    await guest(t, 2, { assigneeId: o2 });
    const now = Date.now();
    await t.run(async (ctx) => {
      for (const [phone, guestId] of [["966500000001", g1]] as const) {
        await ctx.db.insert("conversations", { phone, guestId, lastInboundAt: now, lastMessageAt: now, lastPreview: "مرحبا", unreadCount: 1 });
      }
    });
    const copy = new Copy();
    copy.apply(await inbox.query(api.sync.inbox, {}));
    expect(copy.rows.size).toBe(1);
    expect(copy.key).toBe(`owner:${o1}`);
    vi.advanceTimersByTime(60_000);
    await admin.mutation(api.guests.update, { id: g1, name: "ضيف 1", phone: "0500000001", category: "المدعوين الرئيسيين", assigneeId: o2 });
    const d = await inbox.query(api.sync.inbox, { since: copy.cursor });
    expect(d.rows).toEqual([]);
    copy.apply(d);
    expect(copy.rows.size).toBe(0);
    expect(await inbox.query(api.sync.meta, {})).toMatchObject({ role: "inbox", mine: { id: o1 }, testMode: false });
    await expect(inbox.query(api.sync.guests, {})).rejects.toThrow();
  });
});
