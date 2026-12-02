// DEV ONLY. Made-up data (phones 9665000000NN). Never touches test mode.
//   npx convex run seed:run
//   npx convex run seed:clearDev '{"scope":"guests"}'   (or "all")
// seed:run refuses when any non-test guest came from the sheet, when the sheet was
// imported, when the database is not empty, or when it already ran.
// seed:clearDev refuses unless seed:run left its marker (settings.devSeededAt).
import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { CATEGORIES } from "./lib/categories";
import { normalizeSaudiMobile } from "./lib/phone";
import { ensureSettings, preview } from "./lib/store";
import { renderBody } from "./lib/templates";

export const INVITATION_TEXT = `المكرم/ {{1}}  حفظه الله
السلام عليكم ورحمة الله وبركاته

يسرّنا دعوتكم لحضور حفل تكريم أبي أيوب الفايز بمناسبة تقاعده، وذلك يوم الجمعة 18 ديسمبر 2026م.

الوقت: بعد صلاة العشاء مباشرة
المكان: قاعة …

حضوركم يشرّفنا ويسعدنا، ونأمل تأكيد حضوركم بالرد على هذه الرسالة.`;

export const RSVP_TEXT = `حيّاكم الله {{1}}،
نرجو التكرّم بتأكيد حضوركم حفل تكريم أبي أيوب الفايز يوم الجمعة 18 ديسمبر 2026م بعد صلاة العشاء، باختيار أحد الزرّين أدناه.`;

export const REMINDER_TEXT = `تذكير كريم يا {{1}}:
حفل تكريم أبي أيوب الفايز غداً الجمعة 18 ديسمبر بعد صلاة العشاء مباشرة. في انتظاركم، وحضوركم يسعدنا.`;

const FIRST = ["عبدالله", "محمد", "خالد", "سعد", "فهد", "ناصر", "تركي", "سلمان", "عبدالعزيز", "ماجد", "بندر", "سامي", "حمد", "يوسف", "إبراهيم"];
const FAMILY = ["الحربي", "القحطاني", "العتيبي", "الشمري", "الدوسري", "المطيري", "الزهراني", "الغامدي", "السبيعي", "العنزي", "الرشيدي", "البقمي"];
const NOTES = ["", "", "", "يحضر مع ابنه", "زميل في العمل سابقاً", "", "من الأقارب", ""];

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

function seedPhone(n: number) {
  return `9665000000${String(n).padStart(2, "0")}`;
}

async function isEmpty(ctx: MutationCtx) {
  for (const t of ["guests", "templates", "campaigns", "conversations", "messages"] as const) {
    if ((await ctx.db.query(t).first()) !== null) return false;
  }
  return true;
}

export const run = internalMutation({
  args: {},
  handler: async (ctx) => {
    const settings = await ensureSettings(ctx); // creates the row with test mode ON if missing
    const imported = (await ctx.db.query("guests").collect()).some((g) => !g.isTest && g.source === "import");
    if (imported || settings.importedAt) throw new Error("seed refused: guests were imported from the sheet");
    if (settings.devSeededAt) throw new Error("seed refused: already seeded (run seed:clearDev with scope all first)");
    if (!(await isEmpty(ctx))) throw new Error("seed refused: database is not empty");

    const now = Date.now();
    // ---- guests ----
    const guestIds: Id<"guests">[] = [];
    let n = 0;
    const perCategory = [8, 8, 6, 5, 5, 5, 4, 4]; // 45
    for (let c = 0; c < CATEGORIES.length; c++) {
      for (let k = 0; k < perCategory[c]; k++) {
        n++;
        const name = `${FIRST[(n * 7) % FIRST.length]} ${FAMILY[(n * 5) % FAMILY.length]}`;
        const rsvp = n % 3 === 0 ? "confirmed" : n % 7 === 0 ? "declined" : n % 5 === 0 ? "confirmed" : "none";
        const sent = n <= 32;
        const id = await ctx.db.insert("guests", {
          name,
          phone: seedPhone(n),
          category: CATEGORIES[c],
          greetingName: n % 4 === 0 ? `أبو ${FIRST[(n * 3) % FIRST.length]}` : undefined,
          notes: NOTES[n % NOTES.length] || undefined,
          rsvp: sent ? rsvp : "none",
          rsvpAt: sent && rsvp !== "none" ? now - (n % 5) * DAY - n * HOUR : undefined,
          rsvpSource: sent && rsvp !== "none" ? (n % 2 ? "button" : "manual") : undefined,
          invitationSentAt: sent ? now - 4 * DAY + n * 60_000 : undefined,
          order: k + 1,
          isTest: false,
          source: "seed",
          createdAt: now,
          updatedAt: now,
        });
        guestIds.push(id);
      }
    }
    // The test guest: phone read at run time, never hard-coded.
    const testPhone = normalizeSaudiMobile(process.env.WHATSAPP_TEST_RECIPIENT);
    if (testPhone) {
      await ctx.db.insert("guests", {
        name: "ضيف التجربة",
        phone: testPhone,
        category: CATEGORIES[0],
        greetingName: "ضيف التجربة",
        notes: "رقم التجربة — لا يظهر في الجدول ولا في العدّادات",
        rsvp: "none",
        order: 0,
        isTest: true,
        source: "seed",
        createdAt: now,
        updatedAt: now,
      });
    }

    // ---- templates ----
    const tInvite = await ctx.db.insert("templates", {
      name: "hayyak_invitation",
      language: "ar",
      metaCategory: "UTILITY",
      purpose: "invitation",
      bodyText: INVITATION_TEXT,
      exampleName: "محمد العتيبي",
      buttons: [],
      status: "draft",
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("templates", {
      name: "hayyak_rsvp",
      language: "ar",
      metaCategory: "UTILITY",
      purpose: "rsvp",
      bodyText: RSVP_TEXT,
      exampleName: "محمد العتيبي",
      buttons: [
        { text: "تأكيد الحضور", action: "confirm" },
        { text: "اعتذار", action: "decline" },
      ],
      status: "draft",
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("templates", {
      name: "hayyak_reminder",
      language: "ar",
      metaCategory: "UTILITY",
      purpose: "reminder",
      bodyText: REMINDER_TEXT,
      exampleName: "محمد العتيبي",
      buttons: [],
      status: "draft",
      createdAt: now,
      updatedAt: now,
    });
    const tApproved = await ctx.db.insert("templates", {
      name: "demo_rsvp_approved",
      language: "ar",
      metaCategory: "UTILITY",
      purpose: "rsvp",
      bodyText: RSVP_TEXT,
      exampleName: "محمد العتيبي",
      buttons: [
        { text: "تأكيد الحضور", action: "confirm" },
        { text: "اعتذار", action: "decline" },
      ],
      status: "APPROVED",
      metaStatusRaw: "APPROVED",
      metaTemplateId: "000000000000001", // fake: never submitted, exists only in this dev database
      qualityScore: "UNKNOWN",
      lastSyncedAt: now - DAY,
      submittedAt: now - 5 * DAY,
      createdAt: now - 6 * DAY,
      updatedAt: now - DAY,
    });
    void tInvite;
    const approved = (await ctx.db.get(tApproved))!;

    // ---- campaigns ----
    const counts0 = { total: 0, queued: 0, sending: 0, sent: 0, delivered: 0, read: 0, failed: 0, blocked: 0 };
    const c1 = await ctx.db.insert("campaigns", {
      templateId: tApproved,
      templateName: approved.name,
      purpose: "rsvp",
      audience: { kind: "category", category: CATEGORIES[0] },
      status: "done",
      counts: counts0,
      skippedAlreadySent: 0,
      createdBy: "seed@example.invalid",
      createdAt: now - 4 * DAY,
      startedAt: now - 4 * DAY,
      finishedAt: now - 4 * DAY + 10 * 60_000,
      testMode: false,
    });
    const c2 = await ctx.db.insert("campaigns", {
      templateId: tApproved,
      templateName: approved.name,
      purpose: "rsvp",
      audience: { kind: "category", category: CATEGORIES[1] },
      status: "paused",
      pausedReason: "توقّفت الحملة تلقائياً: واتساب طلب الإبطاء (حد الإرسال 130429). استأنفها بعد بضع دقائق.",
      counts: counts0,
      skippedAlreadySent: 0,
      createdBy: "seed@example.invalid",
      createdAt: now - DAY,
      startedAt: now - DAY,
      testMode: false,
    });
    const c1States = ["read", "read", "delivered", "read", "sent", "failed", "delivered", "read"] as const;
    const recipientByGuest = new Map<number, { id: Id<"campaignRecipients">; campaign: Id<"campaigns">; status: string; wamid?: string }>();
    for (let i = 0; i < 8; i++) {
      const g = (await ctx.db.get(guestIds[i]))!;
      const st = c1States[i];
      const wamid = st === "failed" ? undefined : `wamid.SEED${String(i + 1).padStart(4, "0")}`;
      const id = await ctx.db.insert("campaignRecipients", {
        campaignId: c1,
        guestId: g._id,
        phone: g.phone,
        renderedName: g.greetingName ?? g.name,
        status: st,
        waMessageId: wamid,
        errorCode: st === "failed" ? "131026" : undefined,
        errorMessage: st === "failed" ? "تعذّر التسليم: الرقم ليس على واتساب أو لم يقبل الشروط" : undefined,
        queuedAt: now - 4 * DAY,
        claimedAt: now - 4 * DAY,
        sentAt: wamid ? now - 4 * DAY + i * 1000 : undefined,
        deliveredAt: st === "delivered" || st === "read" ? now - 4 * DAY + 60_000 : undefined,
        readAt: st === "read" ? now - 4 * DAY + 3 * HOUR : undefined,
        failedAt: st === "failed" ? now - 4 * DAY : undefined,
        updatedAt: now - 3 * DAY,
      });
      recipientByGuest.set(i, { id, campaign: c1, status: st, wamid });
    }
    const c2States = ["sent", "delivered", "sending", "failed", "queued", "queued", "queued", "blocked"] as const;
    for (let i = 0; i < 8; i++) {
      const g = (await ctx.db.get(guestIds[8 + i]))!;
      const st = c2States[i];
      const wamid = st === "sent" || st === "delivered" ? `wamid.SEED${String(100 + i)}` : undefined;
      await ctx.db.insert("campaignRecipients", {
        campaignId: c2,
        guestId: g._id,
        phone: g.phone,
        renderedName: g.greetingName ?? g.name,
        status: st,
        waMessageId: wamid,
        errorCode: st === "failed" ? "130429" : st === "blocked" ? "blocked" : undefined,
        errorMessage:
          st === "failed"
            ? "تجاوز حد الإرسال في واتساب"
            : st === "blocked"
              ? "وضع التجربة مفعّل: الإرسال مسموح إلى رقم التجربة فقط"
              : st === "sending"
                ? "انقطع الاتصال بواتساب؛ لا نعرف إن وصلت الرسالة"
                : undefined,
        queuedAt: now - DAY,
        claimedAt: st === "queued" ? undefined : now - DAY,
        sentAt: wamid ? now - DAY + 2000 : undefined,
        deliveredAt: st === "delivered" ? now - DAY + 60_000 : undefined,
        failedAt: st === "failed" || st === "blocked" ? now - DAY : undefined,
        updatedAt: now - DAY,
      });
    }
    for (const c of [c1, c2]) {
      const rows = await ctx.db
        .query("campaignRecipients")
        .withIndex("by_campaign_status", (q) => q.eq("campaignId", c))
        .collect();
      const counts = { ...counts0, total: rows.length };
      for (const r of rows) counts[r.status]++;
      await ctx.db.patch(c, { counts });
    }

    // ---- conversations ----
    type Msg = { dir: "in" | "out"; kind: "text" | "template" | "button"; body: string; ago: number; payload?: string; by?: string; status?: string; wamid?: string; campaign?: Id<"campaigns">; template?: Id<"templates"> };
    const conv = async (phone: string, guestId: Id<"guests"> | undefined, profileName: string, unread: number, msgs: Msg[]) => {
      const sorted = [...msgs].sort((a, b) => b.ago - a.ago);
      const last = sorted[sorted.length - 1];
      const lastIn = sorted.filter((m) => m.dir === "in").pop();
      const cid = await ctx.db.insert("conversations", {
        phone,
        guestId,
        profileName,
        lastInboundAt: lastIn ? now - lastIn.ago : undefined,
        lastMessageAt: now - last.ago,
        lastPreview: preview(last.body),
        unreadCount: unread,
      });
      for (const m of sorted) {
        const at = now - m.ago;
        const status = (m.dir === "in" ? "received" : (m.status ?? "read")) as "received" | "read" | "delivered" | "sent" | "failed";
        const mid = await ctx.db.insert("messages", {
          conversationId: cid,
          phone,
          direction: m.dir,
          kind: m.kind,
          body: m.body,
          buttons: m.kind === "template" ? approved.buttons.map((b) => b.text) : undefined,
          buttonPayload: m.payload,
          waMessageId: m.wamid ?? `wamid.SEEDCONV${Math.round(at / 1000)}${m.dir}`,
          status,
          errorCode: status === "failed" ? "131026" : undefined,
          errorMessage: status === "failed" ? "Message undeliverable" : undefined,
          campaignId: m.campaign,
          templateId: m.template,
          sentByEmail: m.dir === "out" ? (m.by ?? "seed@example.invalid") : undefined,
          pricingCategory: m.kind === "template" ? "utility" : undefined,
          billable: m.kind === "template" ? true : undefined,
          createdAt: at,
          statusAt: at,
        });
        if (m.dir === "out") {
          const steps: [string, "local" | "api" | "webhook", number][] = [["queued", "local", 0], ["api_accepted", "api", 800]];
          if (status !== "failed") steps.push(["sent", "webhook", 2000]);
          if (status === "delivered" || status === "read") steps.push(["delivered", "webhook", 60_000]);
          if (status === "read") steps.push(["read", "webhook", 2 * HOUR]);
          if (status === "failed") steps.push(["failed", "webhook", 3000]);
          for (const [s, source, d] of steps) {
            await ctx.db.insert("messageEvents", {
              messageId: mid,
              waMessageId: m.wamid,
              status: s,
              source,
              at: at + d,
              receivedAt: at + d,
              matched: true,
              errorCode: s === "failed" ? "131026" : undefined,
              errorTitle: s === "failed" ? "Message undeliverable" : undefined,
              errorDetails: s === "failed" ? "Message Undeliverable." : undefined,
              pricingCategory: m.kind === "template" && s === "sent" ? "utility" : undefined,
              billable: m.kind === "template" && s === "sent" ? true : undefined,
            });
          }
        }
      }
    };
    const g = async (i: number) => (await ctx.db.get(guestIds[i]))!;
    const body = async (i: number) => renderBody(RSVP_TEXT, (await g(i)).greetingName ?? (await g(i)).name);

    // 1. open window: confirmed by button, auto-reply sent
    await conv(seedPhone(1), guestIds[0], (await g(0)).name, 0, [
      { dir: "out", kind: "template", body: await body(0), ago: 4 * DAY, status: "read", wamid: recipientByGuest.get(0)!.wamid, campaign: c1, template: tApproved },
      { dir: "in", kind: "button", body: "تأكيد الحضور", payload: "RSVP_CONFIRM", ago: 2 * HOUR },
      { dir: "out", kind: "text", body: "شكراً لتأكيد حضوركم، يسعدنا لقاؤكم يوم الجمعة 18 ديسمبر بإذن الله.", ago: 2 * HOUR - 5000, by: "auto-reply", status: "read" },
    ]);
    // 2. open window: a question, unread
    await conv(seedPhone(2), guestIds[1], (await g(1)).name, 1, [
      { dir: "out", kind: "template", body: await body(1), ago: 4 * DAY, status: "read", wamid: recipientByGuest.get(1)!.wamid, campaign: c1, template: tApproved },
      { dir: "in", kind: "text", body: "السلام عليكم، جزاكم الله خير على الدعوة. هل يوجد موقف للسيارات قريب من القاعة؟", ago: 3 * HOUR },
    ]);
    // 3. closed window: declined with a reason
    await conv(seedPhone(3), guestIds[2], (await g(2)).name, 0, [
      { dir: "out", kind: "template", body: await body(2), ago: 4 * DAY, status: "delivered", wamid: recipientByGuest.get(2)!.wamid, campaign: c1, template: tApproved },
      { dir: "in", kind: "button", body: "اعتذار", payload: "RSVP_DECLINE", ago: 3 * DAY },
      { dir: "in", kind: "text", body: "أعتذر منكم لظرف سفر، وأبلغوا أبا أيوب تحياتي وتهنئتي.", ago: 3 * DAY - 60_000 },
      { dir: "out", kind: "text", body: "نشكر لكم ردّكم الكريم، ونتمنى لكم سفراً موفقاً.", ago: 3 * DAY - 30 * 60_000, status: "read" },
    ]);
    // 4. closed window: free-text answer two days ago
    await conv(seedPhone(4), guestIds[3], (await g(3)).name, 0, [
      { dir: "out", kind: "template", body: await body(3), ago: 4 * DAY, status: "read", wamid: recipientByGuest.get(3)!.wamid, campaign: c1, template: tApproved },
      { dir: "in", kind: "text", body: "الله يحفظكم، بإذن الله نحضر ونشارككم الفرحة.", ago: 2 * DAY },
      { dir: "out", kind: "text", body: "حيّاكم الله، ننتظركم.", ago: 2 * DAY - HOUR, status: "read" },
    ]);
    // 5. not a guest: open window, unread
    await conv(seedPhone(99), undefined, "زائر", 2, [
      { dir: "in", kind: "text", body: "مرحباً، وصلتني صورة الدعوة من أحد الأصدقاء. هل يمكنني الحضور؟", ago: 40 * 60_000 },
      { dir: "in", kind: "text", body: "وما موعد الحفل بالضبط؟", ago: 38 * 60_000 },
    ]);
    // 6. failed delivery, no reply (closed)
    await conv(seedPhone(6), guestIds[5], (await g(5)).name, 0, [
      { dir: "out", kind: "template", body: await body(5), ago: 4 * DAY, status: "failed", campaign: c1, template: tApproved },
    ]);

    await ctx.db.patch(settings._id, { devSeededAt: now });
    return { guests: guestIds.length, testGuest: !!testPhone, templates: 4, campaigns: 2, conversations: 6 };
  },
});

/** Clear seeded dev data. Refuses unless the seed marker is present. */
export const clearDev = internalMutation({
  args: { scope: v.union(v.literal("guests"), v.literal("all")) },
  handler: async (ctx, { scope }) => {
    const s = await ensureSettings(ctx);
    if (!s.devSeededAt) throw new Error("clearDev refused: no dev seed marker on this deployment");
    let deleted = 0;
    const tables =
      scope === "guests"
        ? (["guests"] as const)
        : (["guests", "campaignRecipients", "campaigns", "messageEvents", "messages", "conversations", "templates", "accountEvents"] as const);
    for (const t of tables) {
      for (const row of await ctx.db.query(t).collect()) {
        await ctx.db.delete(row._id);
        deleted++;
      }
    }
    if (scope === "guests") {
      for (const c of await ctx.db.query("conversations").collect()) {
        if (c.guestId) await ctx.db.patch(c._id, { guestId: undefined });
      }
      await ctx.db.patch(s._id, { importedAt: undefined });
    } else {
      await ctx.db.patch(s._id, { importedAt: undefined, devSeededAt: undefined, mirrorDirty: false, mirrorScheduledFor: undefined });
    }
    return { deleted };
  },
});
