// @vitest-environment edge-runtime
// Rows that many screens read stay still while the app is busy: a send's status updates move only the
// campaign's counts row (never the campaign), and the 30-minute phone poll never touches settings.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import { ACCEPTED, ADMIN, approvedTemplate, guest, mockFetch, newT, settingsRow, setEnv, signIn } from "./harness.helper";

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

const status = (id: string, s: string, ts: number) =>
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
              statuses: [{ id, status: s, timestamp: String(ts), recipient_id: "x" }],
            },
          },
        ],
      },
    ],
  });

describe("quiet rows", () => {
  it("status updates move the counts row, never the campaign row", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t, "invitation", "inv");
    for (const n of [1, 2]) await guest(t, n);
    mockFetch([ACCEPTED("wamid.Q1"), ACCEPTED("wamid.Q2")]);
    const p = await admin.query(api.campaigns.preview, { templateId: tpl, audience: ALL });
    const id = await admin.mutation(api.campaigns.start, { templateId: tpl, audience: ALL, previewToken: p.previewToken });
    for (let i = 0; i < 3; i++) await t.action(internal.campaigns.work, { campaignId: id });

    const before = await t.run(async (ctx) => ctx.db.get(id));
    expect(before).toMatchObject({ status: "done" });
    expect(before!.counts).toBeUndefined();

    const ts = Math.floor(Date.now() / 1000) + 60;
    await t.mutation(internal.whatsapp.webhook.ingest, { body: status("wamid.Q1", "delivered", ts + 1) });
    await t.mutation(internal.whatsapp.webhook.ingest, { body: status("wamid.Q1", "read", ts + 2) });
    await t.mutation(internal.whatsapp.webhook.ingest, { body: status("wamid.Q2", "failed", ts + 3) });

    expect(await t.run(async (ctx) => ctx.db.get(id))).toEqual(before);
    const got = (await admin.query(api.campaigns.get, { id }))!;
    expect(got.counts).toMatchObject({ total: 2, sent: 0, read: 1, failed: 1, queued: 0 });
    const [listed] = await admin.query(api.campaigns.counts, {});
    expect(listed).toEqual({ campaignId: id, counts: got.counts });
    // Meta accepted the failed one, so it is not retried; the analysis says why.
    expect(await admin.query(api.campaigns.failures, { id })).toMatchObject({ retryableFailed: 0, notRetryable: { deliveryFailedAfterAccept: 1 } });
  });

  it("a campaign made before the counts table: read from its row, moved out on the first update or by the migration", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t, "invitation", "inv");
    const g1 = await guest(t, 1);
    const g2 = await guest(t, 2);
    const legacy = { total: 1, queued: 0, sending: 0, sent: 1, delivered: 0, read: 0, failed: 0, blocked: 0 };
    const [a, b] = await t.run(async (ctx) => {
      const mk = async (guestId: typeof g1, phone: string) => {
        const c = await ctx.db.insert("campaigns", {
          templateId: tpl,
          templateName: "inv",
          purpose: "invitation",
          audience: ALL,
          status: "done",
          counts: legacy,
          skippedAlreadySent: 0,
          createdBy: "a@x",
          createdAt: 1,
          testMode: false,
        });
        await ctx.db.insert("campaignRecipients", { campaignId: c, guestId, phone, renderedName: "x", status: "sent", queuedAt: 1, updatedAt: 1 });
        return c;
      };
      return [await mk(g1, "966500000001"), await mk(g2, "966500000002")];
    });
    expect((await admin.query(api.campaigns.get, { id: a }))!.counts).toMatchObject({ ...legacy, accepted: 0, held: 0, uncertain: 0 });

    await t.mutation(internal.campaigns.moveCountsOut, {});
    await t.mutation(internal.campaigns.moveCountsOut, {}); // safe to re-run
    const rows = await t.run(async (ctx) => ctx.db.query("campaignCounts").collect());
    expect(rows.map((r) => r.campaignId).sort()).toEqual([a, b].sort());
    for (const id of [a, b]) {
      expect((await t.run(async (ctx) => ctx.db.get(id)))!.counts).toBeUndefined();
      expect((await admin.query(api.campaigns.get, { id }))!.counts).toEqual({ ...legacy, accepted: 0, held: 0, uncertain: 0 });
    }
  });

  it("the phone poll writes its own row, never settings; an older copy on settings is still read, then cleared", async () => {
    const t = newT();
    await settingsRow(t, false, { metaPhone: { checkedAt: 1, displayPhoneNumber: "15550000000", qualityRating: "GREEN" } });
    const { as: admin } = await signIn(t, ADMIN);
    expect((await admin.query(api.settings.get, {})).account.phone).toMatchObject({ checkedAt: 1, qualityRating: "GREEN" });

    await t.mutation(internal.whatsapp.graph.saveMetaPhone, { phone: { checkedAt: 2, displayPhoneNumber: "15550000000", qualityRating: "GREEN" } });
    const settings1 = await t.run(async (ctx) => ctx.db.query("settings").first());
    expect(settings1!.metaPhone).toBeUndefined();
    expect((await admin.query(api.settings.get, {})).account.phone).toMatchObject({ checkedAt: 2 });

    // Later polls (and a failed one, which keeps the last good values) touch only the phone row.
    await t.mutation(internal.whatsapp.graph.saveMetaPhone, { phone: { checkedAt: 3, displayPhoneNumber: "15550000000", qualityRating: "GREEN" } });
    await t.mutation(internal.whatsapp.graph.saveMetaPhone, { phone: { checkedAt: 4, error: "500: down" } });
    expect(await t.run(async (ctx) => ctx.db.query("settings").first())).toEqual(settings1);
    expect((await admin.query(api.settings.get, {})).account.phone).toMatchObject({ checkedAt: 4, error: "500: down", qualityRating: "GREEN" });
    expect(await t.run(async (ctx) => (await ctx.db.query("metaPhone").collect()).length)).toBe(1);
  });
});
