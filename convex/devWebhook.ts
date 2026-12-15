// DEV ONLY: feed made-up webhook payloads through the same code the signed HTTP
// endpoint uses (whatsapp/webhook.ts applyWebhook), with our real phone-number and
// WABA ids filled in server-side (never returned). Refuses without the dev seed marker.
//   npx convex run devWebhook:simulate '{"scenario":"all"}'
// Nothing here sends anything: an auto-reply, if enabled, goes through the send lock.
import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { applyWebhook } from "./whatsapp/webhook";
import { requireDevTools } from "./lib/devTools";
import { readMetaPhone } from "./lib/store";

const T = () => String(Math.floor(Date.now() / 1000));

export const simulate = internalMutation({
  args: {
    scenario: v.union(
      v.literal("all"),
      v.literal("inbound"),
      v.literal("rsvp"),
      v.literal("statuses"),
      v.literal("templates"),
      v.literal("account"),
      v.literal("foreign"),
    ),
  },
  handler: async (ctx, { scenario }) => {
    // Inert on production: needs ALLOW_DEV_TOOLS=1, the dev seed marker, and no sheet import.
    requireDevTools("simulate");
    const settings = await ctx.db.query("settings").first();
    if (!settings?.devSeededAt) throw new Error("simulate refused: no dev seed marker on this deployment");
    if (settings.importedAt) throw new Error("simulate refused: guests were imported on this deployment");
    const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID ?? "missing";
    const waba = process.env.WHATSAPP_BUSINESS_ACCOUNT_ID ?? "missing";
    // Our display number (from the read-only phone poll) so phone-scoped events pass the scope check.
    const display = (await readMetaPhone(ctx, settings))?.displayPhoneNumber ?? "15550000000";
    const meta = { display_phone_number: display, phone_number_id: phoneNumberId };
    const msgs = (value: Record<string, unknown>, pid = phoneNumberId) => ({
      object: "whatsapp_business_account",
      entry: [{ id: waba, changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { ...meta, phone_number_id: pid }, ...value } }] }],
    });
    const acct = (field: string, value: Record<string, unknown>) => ({
      object: "whatsapp_business_account",
      entry: [{ id: waba, time: Math.floor(Date.now() / 1000), changes: [{ field, value }] }],
    });
    const results: Record<string, unknown> = {};
    const run = async (name: string, payload: unknown) => {
      results[name] = await applyWebhook(ctx, payload, { noSend: true });
    };

    if (scenario === "all" || scenario === "inbound") {
      const p = msgs({
        contacts: [{ profile: { name: "ضيف تجريبي" }, wa_id: "966500000005" }],
        messages: [{ from: "966500000005", id: "wamid.SIM.IN1", timestamp: T(), type: "text", text: { body: "السلام عليكم، هل الحفل عائلي؟" } }],
      });
      await run("inbound", p);
      await run("inboundDuplicate", p); // same id again: must not add a second message
    }
    if (scenario === "all" || scenario === "rsvp") {
      await run(
        "rsvpGuest",
        msgs({
          contacts: [{ profile: { name: "ضيف" }, wa_id: "966500000007" }],
          messages: [
            {
              from: "966500000007",
              id: "wamid.SIM.BTN1",
              timestamp: T(),
              type: "button",
              context: { from: "15550000000", id: "wamid.SEED0007" },
              button: { payload: "RSVP_CONFIRM", text: "تأكيد الحضور" },
            },
          ],
        }),
      );
      await run(
        "rsvpNonGuest",
        msgs({
          contacts: [{ profile: { name: "ليس ضيفاً" }, wa_id: "966500000088" }],
          messages: [{ from: "966500000088", id: "wamid.SIM.BTN2", timestamp: T(), type: "button", button: { payload: "RSVP_DECLINE", text: "اعتذار" } }],
        }),
      );
    }
    if (scenario === "all" || scenario === "statuses") {
      await run(
        "statuses",
        msgs({
          statuses: [
            // seeded campaign 1, recipient 5 is "sent": goes to delivered then read
            { id: "wamid.SEED0005", status: "delivered", timestamp: T(), recipient_id: "966500000005", pricing: { billable: true, pricing_model: "PMP", type: "regular", category: "utility" } },
            { id: "wamid.SEED0005", status: "read", timestamp: T(), recipient_id: "966500000005" },
            // recipient 3 is "delivered": a late failed must not move it back
            { id: "wamid.SEED0003", status: "failed", timestamp: T(), recipient_id: "966500000003", errors: [{ code: 131026, title: "Message undeliverable" }] },
            // unknown id: stored as unmatched
            { id: "wamid.SIM.UNKNOWN", status: "sent", timestamp: T(), recipient_id: "966500000044" },
          ],
        }),
      );
    }
    if (scenario === "all" || scenario === "templates") {
      await run("templateQuality", acct("message_template_quality_update", { previous_quality_score: "UNKNOWN", new_quality_score: "YELLOW", message_template_id: "000000000000001", message_template_name: "demo_rsvp_approved", message_template_language: "ar" }));
      await run(
        "templateCategory",
        acct("template_category_update", { message_template_id: "000000000000001", message_template_name: "demo_rsvp_approved", message_template_language: "ar", correct_category: "MARKETING", new_category: "UTILITY", category_update_timestamp: Math.floor(Date.now() / 1000) + 86400 }),
      );
      await run("templateFlagged", acct("message_template_status_update", { event: "FLAGGED", message_template_id: "000000000000001", message_template_name: "demo_rsvp_approved", message_template_language: "ar", reason: "NONE" }));
      // a never-submitted draft with the same name as a Meta template must not change
      await run("draftUntouched", acct("message_template_status_update", { event: "APPROVED", message_template_id: "999", message_template_name: "hayyak_rsvp", message_template_language: "ar", reason: "NONE" }));
    }
    if (scenario === "all" || scenario === "account") {
      await run("displayName", acct("phone_number_name_update", { display_phone_number: display, decision: "APPROVED", requested_verified_name: "حيّاك", rejection_reason: "NONE" }));
      await run("alert", acct("account_alerts", { entity_type: "WABA", entity_id: "1", alert_info: { alert_severity: "WARNING", alert_status: "ACTIVE", alert_type: "TEST_ALERT", alert_description: "تنبيه تجريبي مختلق" } }));
      await run("unknownField", acct("some_new_field", { anything: 1 }));
    }
    if (scenario === "all" || scenario === "foreign") {
      await run("foreignPhone", msgs({ messages: [{ from: "966500000005", id: "wamid.SIM.FOREIGN", timestamp: T(), type: "text", text: { body: "x" } }] }, "000000000000000"));
    }

    // Read back what matters.
    const byWamid = async (id: string) =>
      await ctx.db
        .query("messages")
        .withIndex("by_waMessageId", (q) => q.eq("waMessageId", id))
        .collect();
    const guest7 = await ctx.db.query("guests").withIndex("by_phone", (q) => q.eq("phone", "966500000007")).unique();
    const nonGuestConv = await ctx.db.query("conversations").withIndex("by_phone", (q) => q.eq("phone", "966500000088")).unique();
    const rec = async (id: string) => (await ctx.db.query("campaignRecipients").withIndex("by_waMessageId", (q) => q.eq("waMessageId", id)).first())?.status;
    const tpl = (await ctx.db.query("templates").collect()).map((t) => ({ name: t.name, status: t.status, raw: t.metaStatusRaw, quality: t.qualityScore, categoryChange: t.categoryChange?.kind }));
    const unmatched = await ctx.db.query("messageEvents").withIndex("by_waMessageId", (q) => q.eq("waMessageId", "wamid.SIM.UNKNOWN")).collect();
    return {
      results,
      check: {
        inboundRows: (await byWamid("wamid.SIM.IN1")).length,
        foreignRows: (await byWamid("wamid.SIM.FOREIGN")).length,
        guest7Rsvp: guest7 ? { rsvp: guest7.rsvp, source: guest7.rsvpSource } : null,
        nonGuestButtonStored: (await byWamid("wamid.SIM.BTN2")).length,
        nonGuestConversationLinked: nonGuestConv ? !!nonGuestConv.guestId : null,
        recipientSeed5: await rec("wamid.SEED0005"),
        recipientSeed3: await rec("wamid.SEED0003"),
        unmatchedEvents: unmatched.map((e) => ({ status: e.status, matched: e.matched })),
        templates: tpl,
        accountEvents: (await ctx.db.query("accountEvents").collect()).map((e) => `${e.field}:${e.severity}:${e.handled}`),
      },
    };
  },
});
