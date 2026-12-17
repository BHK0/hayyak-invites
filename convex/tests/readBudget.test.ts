// @vitest-environment edge-runtime
// Read budget: what each step of one campaign send (and its webhooks) reads from the database, measured
// with the read meter in functions.ts on a guest with an ordinary history (two earlier campaigns, replies).
// The bounds are a little above today's numbers: a change that reads a number's whole history again, or
// every guest, fails here.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { ACCEPTED, ADMIN, approvedTemplate, guest, mockFetch, newT, settingsRow, setEnv, signIn, type T } from "./harness.helper";

beforeEach(() => {
  vi.useFakeTimers();
  setEnv();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  delete (globalThis as { __dbReadMeter?: unknown }).__dbReadMeter;
  delete (globalThis as { __camps?: unknown }).__camps;
});

const LONG = "حيّاكم الله وبيّاكم، يسعدنا دعوتكم لحضور حفل الزواج يوم الخميس القادم في قاعة الفرح بمدينة الرياض، ونرجو تأكيد الحضور بالضغط على الزر أدناه. ";

const spent: Record<string, number> = {};
async function measure<R>(label: string, f: () => Promise<R>): Promise<R> {
  const per: Record<string, { n: number; b: number }> = {};
  (globalThis as { __dbReadMeter?: unknown }).__dbReadMeter = (table: string, bytes: number) => {
    const x = (per[table] ??= { n: 0, b: 0 });
    x.n++;
    x.b += bytes;
  };
  const r = await f();
  delete (globalThis as { __dbReadMeter?: unknown }).__dbReadMeter;
  const total = Object.values(per).reduce((a, x) => a + x.b, 0);
  const parts = Object.entries(per)
    .sort((a, b) => b[1].b - a[1].b)
    .map(([t, x]) => `${t}:${x.n}/${x.b}`)
    .join(" ");
  spent[label] = total;
  if (process.env.READ_BUDGET_LOG) console.log(`${label.padEnd(22)} ${String(total).padStart(6)} B  ${parts}`);
  return r;
}

async function history(t: T, g: Id<"guests">, phone: string, inv: Id<"templates">, rsvp: Id<"templates">) {
  await t.run(async (ctx) => {
    const conv = await ctx.db.insert("conversations", { phone, guestId: g, lastMessageAt: 10, lastPreview: "x", unreadCount: 0, lastInboundAt: 5 });
    const camps = (globalThis as { __camps?: Record<string, Id<"campaigns">> }).__camps ??= {};
    const mk = async (tpl: Id<"templates">, purpose: "invitation" | "rsvp", at: number, status: "read" | "delivered") => {
      const c = (camps[purpose] ??= await ctx.db.insert("campaigns", {
        templateId: tpl,
        templateName: purpose,
        purpose,
        audience: { kind: "all" },
        status: "done",
        counts: { total: 1, queued: 0, sending: 0, sent: 0, delivered: 0, read: 1, failed: 0, blocked: 0 },
        skippedAlreadySent: 0,
        createdBy: ADMIN,
        createdAt: at,
        testMode: false,
        templateReviewedBody: LONG + LONG,
      } as never));
      const m = await ctx.db.insert("messages", {
        conversationId: conv, phone, direction: "out", kind: "template", body: LONG + LONG, buttons: ["تأكيد الحضور", "اعتذار"],
        status, campaignId: c, isTest: false, templatePurpose: purpose, guestId: g, templateId: tpl, greetingName: "أبو محمد",
        sentByEmail: ADMIN, createdAt: at, statusAt: at, waMessageId: `wamid.${phone}.${at}`,
      } as never);
      await ctx.db.insert("campaignRecipients", { campaignId: c, guestId: g, phone, renderedName: "أبو محمد", status, messageId: m, waMessageId: `wamid.${phone}.${at}`, queuedAt: at, updatedAt: at, attemptId: "x", attemptAt: at, sentAt: at, deliveredAt: at, readAt: at, templateId: tpl, purpose, testCampaign: false } as never);
    };
    await mk(inv, "invitation", 1000, "read");
    await ctx.db.insert("messages", { conversationId: conv, phone, direction: "in", kind: "button", body: "تأكيد الحضور", status: "received", createdAt: 2000, statusAt: 2000, waMessageId: `wamid.in.${phone}` } as never);
    await ctx.db.insert("messages", { conversationId: conv, phone, direction: "out", kind: "text", body: "شكراً لتأكيد حضوركم، ننتظركم بكل شوق", status: "read", createdAt: 2100, statusAt: 2100, sentByEmail: "auto-reply" } as never);
    await mk(rsvp, "rsvp", 3000, "delivered");
    await ctx.db.insert("messages", { conversationId: conv, phone, direction: "in", kind: "text", body: "إن شاء الله حاضرين، الله يتمم بخير", status: "received", createdAt: 4000, statusAt: 4000 } as never);
    await ctx.db.insert("messages", { conversationId: conv, phone, direction: "out", kind: "text", body: "آمين، حياكم الله", status: "read", createdAt: 4100, statusAt: 4100, sentByEmail: ADMIN } as never);
  });
}

const statusBody = (wamid: string, status: string, ts: number, to: string) =>
  JSON.stringify({
    object: "whatsapp_business_account",
    entry: [{ id: "200000000000002", changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { display_phone_number: "15550000000", phone_number_id: "100000000000001" }, statuses: [{ id: wamid, status, timestamp: String(ts), recipient_id: to, conversation: { id: "c1", origin: { type: "marketing" } }, pricing: { billable: true, pricing_model: "CBP", category: "marketing" } }] } }] }],
  });

describe("read budget", () => {
  it("one campaign send reads a few KB per step, never the number's history", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const inv = await approvedTemplate(t, "invitation", "inv_tpl");
    const rsvp = await approvedTemplate(t, "rsvp", "rsvp_tpl");
    const rem = await approvedTemplate(t, "reminder", "rem_tpl");
    await t.run(async (ctx) => {
      for (const id of [inv, rsvp, rem]) await ctx.db.patch(id, { bodyText: LONG + "{{1}}" + LONG });
    });
    const gs: Id<"guests">[] = [];
    for (let n = 1; n <= 30; n++) gs.push(await guest(t, n, { greetingName: "أبو محمد", notes: "صديق العائلة" }));
    for (let n = 1; n <= 30; n++) await history(t, gs[n - 1], `9665000000${String(n).padStart(2, "0")}`, inv, rsvp);
    // the stored ticks as production has them
    await t.run(async (ctx) => {
      const { syncPhoneTicks } = await import("../lib/ticks");
      for (let n = 1; n <= 30; n++) await syncPhoneTicks(ctx as never, `9665000000${String(n).padStart(2, "0")}`);
    });

    mockFetch([ACCEPTED("wamid.NEW1")]);
    const p = await admin.query(api.campaigns.preview, { templateId: rem, audience: { kind: "all" } });
    const id = await measure("campaigns.start", () => admin.mutation(api.campaigns.start, { templateId: rem, audience: { kind: "all" }, previewToken: p.previewToken }));
    const claim = (await measure("claimOne", () => t.mutation(internal.campaigns.claimOne, { campaignId: id })))!;
    const args = { to: claim.phone, content: { type: "template" as const, templateId: rem, greetingName: claim.greetingName }, sentByEmail: ADMIN, campaignId: id, recipientId: claim.recipientId, attemptId: claim.attemptId };
    const prep = (await measure("prepare", () => t.mutation(internal.whatsapp.send.prepare, args))) as { ok: true; messageId: Id<"messages"> };
    await measure("beginDispatch", () => t.mutation(internal.whatsapp.send.beginDispatch, { messageId: prep.messageId, to: claim.phone }));
    await measure("record", () => t.mutation(internal.whatsapp.send.record, { messageId: prep.messageId, outcome: "accepted", waMessageId: "wamid.NEW1" }));
    for (const [st, ts] of [["sent", 1750000001], ["delivered", 1750000002], ["read", 1750000003]] as const) {
      await measure(`webhook ${st}`, () => t.mutation(internal.whatsapp.webhook.ingest, { body: statusBody("wamid.NEW1", st, ts, claim.phone) }));
    }
    const press = (id: string, payload: string, ts: number) =>
      JSON.stringify({
        object: "whatsapp_business_account",
        entry: [{ id: "200000000000002", changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { display_phone_number: "15550000000", phone_number_id: "100000000000001" }, contacts: [{ profile: { name: "أبو محمد" }, wa_id: claim.phone }], messages: [{ from: claim.phone, id, timestamp: String(ts), type: "button", context: { from: "15550000000", id: "wamid.NEW1" }, button: { text: "تأكيد الحضور", payload } }] } }] }],
      });
    await measure("inbound press", () => t.mutation(internal.whatsapp.webhook.ingest, { body: press("wamid.IN1", "RSVP_CONFIRM", 1750000010) }));
    await measure("inbound text", () =>
      t.mutation(internal.whatsapp.webhook.ingest, {
        body: JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "200000000000002", changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { display_phone_number: "15550000000", phone_number_id: "100000000000001" }, contacts: [{ profile: { name: "أبو محمد" }, wa_id: claim.phone }], messages: [{ from: claim.phone, id: "wamid.IN2", timestamp: "1750000020", type: "text", text: { body: "الله يحييكم" } }] } }] }] }),
      }),
    );
    await measure("afterRun", () => t.mutation(internal.campaigns.afterRun, { campaignId: id }));
    await measure("sweepStaleClaims", () => t.mutation(internal.campaigns.sweepStaleClaims, {}));
    await measure("beginMirror", () => t.mutation(internal.sheet.beginMirror, { dryRun: true }));

    const KB = 1024;
    // 30 guests: about one guest row and one new recipient row each, nothing of their message history.
    expect(spent["campaigns.start"]).toBeLessThan(35 * KB);
    expect(spent["claimOne"]).toBeLessThan(3 * KB);
    expect(spent["prepare"]).toBeLessThan(5 * KB);
    expect(spent["beginDispatch"]).toBeLessThan(8 * KB);
    expect(spent["record"]).toBeLessThan(9 * KB);
    for (const s of ["sent", "delivered", "read"]) expect(spent[`webhook ${s}`]).toBeLessThan(6 * KB);
    expect(spent["inbound press"]).toBeLessThan(8 * KB);
    expect(spent["inbound text"]).toBeLessThan(5 * KB);
    // one whole send, start to read receipt
    const send = ["claimOne", "prepare", "beginDispatch", "record", "webhook sent", "webhook delivered", "webhook read"].reduce((a, k) => a + spent[k], 0);
    expect(send).toBeLessThan(36 * KB);
  });
});
