// The "sent" marks of the two later message types (confirmation = purpose "rsvp", reminder), which
// the sheet shows as «تم إرسال التأكيد» and «تم إرسال التذكير». The invitation's mark is not theirs.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { ACCEPTED, ADMIN, TEST_NUMBER, approvedTemplate, guest, mockFetch, newT, settingsRow, setEnv, signIn } from "./harness.helper";
import { applyWebhook } from "../whatsapp/webhook";

beforeEach(() => {
  vi.useFakeTimers();
  setEnv();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const OURS = { phoneNumberId: "100000000000001", wabaId: "200000000000002" };
const P1 = "966500000001";
const status = (id: string, st: string, at: number, to = P1) => ({
  object: "whatsapp_business_account",
  entry: [
    {
      id: OURS.wabaId,
      changes: [
        {
          field: "messages",
          value: {
            metadata: { phone_number_id: OURS.phoneNumberId },
            statuses: [{ id, status: st, timestamp: String(at), recipient_id: to, ...(st === "failed" ? { errors: [{ code: 131049, title: "x" }] } : {}) }],
          },
        },
      ],
    },
  ],
});

type T = ReturnType<typeof newT>;
const read = (t: T, id: Id<"guests">) => t.run(async (ctx) => (await ctx.db.get(id))!);
async function sendToAll(t: T, admin: Awaited<ReturnType<typeof signIn>>["as"], templateId: Id<"templates">) {
  const p = await admin.query(api.campaigns.preview, { templateId, audience: { kind: "all" } });
  const id = await admin.mutation(api.campaigns.start, { templateId, audience: { kind: "all" }, previewToken: p.previewToken });
  await t.action(internal.campaigns.work, { campaignId: id });
  const rows = await t.run(ctx => ctx.db.query("campaignRecipients").withIndex("by_campaign_status", q => q.eq("campaignId", id)).collect());
  for (const r of rows) if (r.waMessageId) {
    await t.run(ctx => applyWebhook(ctx, status(r.waMessageId!, "sent", Math.floor(Date.now()/1000), r.phone)));
  }
  return id;
}

describe("sent marks of the confirmation and reminder messages", () => {
  it("each message type sets its own mark and leaves the others alone", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const g1 = await guest(t, 1, { invitationSentAt: 5 });
    mockFetch([ACCEPTED("wamid.R1"), ACCEPTED("wamid.M1")]);

    await sendToAll(t, admin, await approvedTemplate(t, "rsvp", "second"));
    let g = await read(t, g1);
    expect(g.rsvpSentAt).toBeDefined();
    expect(g.reminderSentAt).toBeUndefined();
    expect(g.invitationSentAt).toBe(5);

    await sendToAll(t, admin, await approvedTemplate(t, "reminder", "third"));
    g = await read(t, g1);
    expect(g.reminderSentAt).toBeDefined();
    expect(g.invitationSentAt).toBe(5);
  });

  it("a message WhatsApp reports as failed clears its mark and tells the sheet to drop the tick; delivered puts it back", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const g1 = await guest(t, 1, { invitationSentAt: 5 });
    const g2 = await guest(t, 2, { invitationSentAt: 5 });
    mockFetch([ACCEPTED("wamid.R1"), ACCEPTED("wamid.R2")]);
    await sendToAll(t, admin, await approvedTemplate(t, "rsvp", "second"));
    const wamid = (await t.run(async (ctx) => (await ctx.db.query("messages").withIndex("by_phone", (q) => q.eq("phone", P1)).collect())[0].waMessageId))!;
    const now = Math.floor(Date.now() / 1000);

    await t.run(async (ctx) => applyWebhook(ctx, status(wamid, "failed", now)));
    let g = await read(t, g1);
    expect(g.rsvpSentAt).toBeUndefined();
    expect(g.rsvpSheetUntick).toBe(true);
    expect(g.invitationSentAt).toBe(5); // the invitation's mark is not touched
    expect((await read(t, g2)).rsvpSentAt).toBeDefined();
    expect((await t.run(async (ctx) => ctx.db.query("mirrorState").first()))?.dirty).toBe(true);

    await t.run(async (ctx) => applyWebhook(ctx, status(wamid, "delivered", now + 5)));
    g = await read(t, g1);
    expect(g.rsvpSentAt).toBeDefined();
    expect(g.rsvpSheetUntick).toBeUndefined();
  });

  it("a test-mode campaign sets no mark", async () => {
    const t = newT();
    await settingsRow(t, true);
    const { as: admin } = await signIn(t, ADMIN);
    const g1 = await guest(t, 1, { phone: TEST_NUMBER }); // an ordinary guest who has the test number
    mockFetch([ACCEPTED("wamid.T1")]);
    await sendToAll(t, admin, await approvedTemplate(t, "rsvp", "second"));
    expect((await read(t, g1)).rsvpSentAt).toBeUndefined();
  });
});

describe("ticks made by hand in the sheet", () => {
  it("are taken over as sent by hand, survive a failure report, and are released when the tick is removed", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const g1 = await guest(t, 1);
    mockFetch([ACCEPTED("wamid.R1")]);
    await sendToAll(t, admin, await approvedTemplate(t, "rsvp", "second"));
    const now = Math.floor(Date.now() / 1000);
    await t.run(async (ctx) => applyWebhook(ctx, status("wamid.R1", "failed", now)));

    // While the app's own withdrawn tick may still be in the sheet, a tick is not taken over.
    await t.mutation(internal.sheet.applySheetTicks, { adopt: [{ phone: P1, purpose: "rsvp" }], release: [] });
    expect((await read(t, g1)).rsvpSentAt).toBeUndefined();

    // The mirror removed it; the organiser then sends by hand and ticks the box.
    await t.mutation(internal.sheet.clearSheetUnticks, { ids: [g1] });
    await t.mutation(internal.sheet.applySheetTicks, { adopt: [{ phone: P1, purpose: "rsvp" }, { phone: P1, purpose: "reminder" }], release: [] });
    let g = await read(t, g1);
    expect(g).toMatchObject({ rsvpSentManually: true, reminderSentManually: true });
    expect(g.rsvpSentAt).toBeDefined();

    // A repeated failure report does not clear a mark made by hand.
    await t.run(async (ctx) => applyWebhook(ctx, status("wamid.R1", "failed", now + 9)));
    expect((await read(t, g1)).rsvpSentAt).toBeDefined();

    // Unticked in the sheet: released, and nothing of the app's own reached the guest, so it stays clear.
    await t.mutation(internal.sheet.applySheetTicks, { adopt: [], release: [{ phone: P1, purpose: "rsvp" }] });
    g = await read(t, g1);
    expect(g.rsvpSentAt).toBeUndefined();
    expect(g.rsvpSentManually).toBeUndefined();
    expect(g.reminderSentAt).toBeDefined();
  });

  it("releasing a hand tick keeps the mark when a message of the app's own reached the guest", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const g1 = await guest(t, 1, { rsvpSentAt: 3, rsvpSentManually: true });
    mockFetch([ACCEPTED("wamid.R1")]);
    await sendToAll(t, admin, await approvedTemplate(t, "rsvp", "second"));
    await t.mutation(internal.sheet.applySheetTicks, { adopt: [], release: [{ phone: P1, purpose: "rsvp" }] });
    const g = await read(t, g1);
    expect(g.rsvpSentManually).toBeUndefined();
    expect(g.rsvpSentAt).toBeDefined();
  });

  it("an import takes the ticks of the later types as sent by hand and never clears a mark", async () => {
    const t = newT();
    await settingsRow(t, false);
    const g1 = await guest(t, 1, { reminderSentAt: 7 });
    await t.mutation(internal.sheet.applyImport, {
      replace: true,
      actorEmail: "cli",
      guests: [
        { row: 3, name: "أ", phone: P1, category: "المدعوين الرئيسيين", invitationSent: false, rsvpSent: true, reminderSent: false, rsvp: "none", order: 3 },
        { row: 4, name: "ب", phone: "966500000002", category: "المدعوين الرئيسيين", invitationSent: false, rsvpSent: false, reminderSent: true, rsvp: "none", order: 4 },
      ],
    });
    const g = await read(t, g1);
    expect(g).toMatchObject({ rsvpSentManually: true, reminderSentAt: 7 });
    expect(g.rsvpSentAt).toBeDefined();
    const created = await t.run(async (ctx) => ctx.db.query("guests").withIndex("by_phone", (q) => q.eq("phone", "966500000002")).unique());
    expect(created).toMatchObject({ reminderSentManually: true });
    expect(created?.rsvpSentAt).toBeUndefined();
  });
});
