// Made-up data for the development-only mock mode (?mock=1).
// Every name here is invented; every number has the form 9665000000NN.
import { CATEGORIES } from "../lib/categories";
import { VOICE_NOTE_OGG } from "./voiceNote";
import type {
  AccountEvent,
  AllowedEmail,
  AuditEntry,
  Campaign,
  Conversation,
  Guest,
  Message,
  MessageEvent,
  Recipient,
  Settings,
  SheetStatus,
  Template,
} from "../lib/types";

/** A drawn invitation card, standing in for the picture an organiser would upload. */
export const MOCK_CARD =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 520"><rect width="800" height="520" fill="#0f3d36"/><rect x="28" y="28" width="744" height="464" rx="18" fill="none" stroke="#c9a55a" stroke-width="3"/><rect x="44" y="44" width="712" height="432" rx="12" fill="none" stroke="#c9a55a" stroke-opacity=".45"/><text x="400" y="200" text-anchor="middle" font-family="Tahoma, Arial" font-size="42" fill="#e9d6a6">بكل محبة</text><text x="400" y="285" text-anchor="middle" font-family="Tahoma, Arial" font-size="54" fill="#fff">حفل تقاعد أبي خالد</text><text x="400" y="350" text-anchor="middle" font-family="Tahoma, Arial" font-size="36" fill="#c9d8d3">الجمعة 25 ديسمبر · بعد صلاة المغرب</text></svg>`,
  );

const FIRST = [
  "عبدالله", "سارة", "محمد", "نورة", "فهد", "هيفاء", "خالد", "ريم", "سلمان", "لمى",
  "تركي", "دانة", "ماجد", "أروى", "بندر", "جود", "نايف", "شهد", "يزيد", "رهف",
  "عبدالعزيز بن سليمان", "مشاعل", "زياد", "غادة", "حمد",
];
const FAMILY = [
  "الحربي", "القحطاني", "الدوسري", "الشمري", "العتيبي", "الزهراني", "الغامدي", "المطيري",
  "السبيعي", "البقمي", "الرشيدي", "العنزي",
];

export const MOCK_NOW = Date.now();
const H = 3_600_000;
const pad = (n: number) => String(n).padStart(2, "0");
export const mockPhone = (n: number) => `9665000000${pad(n)}`;

function buildGuests(): Guest[] {
  const guests: Guest[] = [
    {
      _id: "g00",
      name: "رقم التجربة",
      phone: mockPhone(1),
      category: CATEGORIES[0],
      greetingName: "أبو تجربة",
      rsvp: "none",
      isTest: true,
      conversationId: "c00",
    },
  ];
  // 62 made-up guests spread over the eight categories
  for (let i = 0; i < 62; i++) {
    const first = FIRST[i % FIRST.length];
    const fam = FAMILY[(i * 7) % FAMILY.length];
    const cat = CATEGORIES[[0, 0, 1, 1, 1, 2, 3, 4, 5, 6, 7, 1][i % 12]];
    const r = (i * 37) % 10;
    const rsvp = r < 4 ? "confirmed" : r < 6 ? "declined" : "none";
    const sent = i % 9 !== 0;
    const delivery = !sent ? "none" : (["read", "read", "delivered", "sent", "read", "delivered", "failed", "read", "uncertain", "read"] as const)[i % 10];
    guests.push({
      _id: `g${pad(i + 2)}`,
      name: i === 5 ? "الأستاذ الدكتور عبدالرحمن بن عبدالعزيز بن محمد آل الفلاني" : `${first} ${fam}`,
      phone: mockPhone(i + 2),
      category: cat,
      greetingName: i % 4 === 0 ? `أبو ${FIRST[(i + 3) % FIRST.length]}` : undefined,
      notes: i === 3 ? "يحضر مع والده" : undefined,
      rsvp: sent ? rsvp : "none",
      rsvpAt: sent && rsvp !== "none" ? MOCK_NOW - (i + 1) * 2 * H : undefined,
      rsvpSource: sent && rsvp !== "none" ? (i % 5 === 0 ? "manual" : "button") : undefined,
      invitationSentAt: sent ? MOCK_NOW - 30 * H : undefined,
      delivery,
      isTest: false,
      conversationId: i < 9 ? `c${pad(i + 1)}` : undefined,
    });
  }
  return guests;
}

export const INVITE_BODY =
  "السلام عليكم {{1}}،\n\nيسعدنا دعوتكم لحضور حفل تكريم والدنا بمناسبة تقاعده، وذلك مساء يوم الجمعة 25 ديسمبر 2026 بعد صلاة المغرب.\n\nحضوركم يسعدنا ويشرّفنا.";

function buildTemplates(): Template[] {
  return [
    {
      _id: "t1",
      title: "دعوة الحفل",
      name: "retirement_invitation",
      language: "ar",
      metaCategory: "UTILITY",
      purpose: "invitation",
      bodyText: INVITE_BODY,
      exampleName: "أبو محمد",
      buttons: [{ text: "موقع القاعة", action: "none", type: "URL", url: "https://maps.example.invalid/hall" }],
      header: { format: "IMAGE", storageId: "mock-card", mime: "image/svg+xml", filename: "card.svg", size: 48_000 },
      headerUrl: MOCK_CARD,
      footer: "للاستفسار: أبو خالد",
      status: "APPROVED",
      quality: "GREEN",
      effectiveCategory: "UTILITY",
      categoryChange: { from: "UTILITY", to: "MARKETING", effectiveAt: MOCK_NOW + 72 * H, pending: true },
      lastSyncedAt: MOCK_NOW - 2 * H,
    },
    {
      _id: "t2",
      title: "تأكيد الحضور",
      name: "retirement_rsvp",
      language: "ar",
      metaCategory: "UTILITY",
      purpose: "rsvp",
      bodyText: "حيّاك الله {{1}}، نرجو تأكيد حضورك لحفل التقاعد يوم الجمعة 25 ديسمبر.",
      exampleName: "أبو محمد",
      buttons: [
        { text: "تأكيد الحضور", action: "confirm" },
        { text: "اعتذار", action: "decline" },
        { text: "اتصل بنا", action: "none", type: "PHONE_NUMBER", phone: "+966500000001" },
      ],
      header: { format: "TEXT", text: "دعوة {{1}}" },
      footer: "اضغط أحد الأزرار للرد",
      status: "APPROVED",
      quality: "YELLOW",
      effectiveCategory: "MARKETING",
      categoryChange: { from: "UTILITY", to: "MARKETING", at: MOCK_NOW - 6 * H, pending: false },
      lastSyncedAt: MOCK_NOW - 2 * H,
    },
    {
      _id: "t3",
      title: "تذكير يوم الحفل",
      name: "retirement_reminder",
      language: "ar",
      metaCategory: "UTILITY",
      purpose: "reminder",
      bodyText: "تذكير لطيف {{1}}: موعدنا الليلة بعد صلاة المغرب. بانتظاركم.",
      exampleName: "أبو محمد",
      buttons: [],
      status: "PENDING",
      lastSyncedAt: MOCK_NOW - 20 * 60_000,
    },
    {
      _id: "t4",
      title: "موقع الحفل",
      name: "retirement_location",
      language: "ar",
      metaCategory: "MARKETING",
      purpose: "custom",
      bodyText: "أهلًا {{1}}، هذا موقع الحفل على الخريطة. نراكم قريبًا!",
      exampleName: "أبو محمد",
      buttons: [],
      header: { format: "LOCATION", location: { latitude: 24.7136, longitude: 46.6753, name: "قاعة الفرح", address: "حي النخيل، الرياض" } },
      status: "REJECTED",
      rejectedReason: "INVALID_FORMAT",
      lastSyncedAt: MOCK_NOW - 5 * H,
    },
    {
      _id: "t5",
      title: "شكر بعد الحفل",
      name: "thank_you_after",
      language: "ar",
      metaCategory: "UTILITY",
      purpose: "custom",
      bodyText: "شكرًا {{1}} على حضوركم ومشاركتنا فرحتنا.",
      exampleName: "أبو محمد",
      buttons: [],
      status: "draft",
    },
  ];
}

function buildConversations(guests: Guest[]): Conversation[] {
  const texts = [
    "تأكيد الحضور",
    "إن شاء الله حاضرين، الله يبارك فيه",
    "اعتذار",
    "وين موقع الحفل بالضبط؟",
    "مبروك التقاعد، الله يجزاه خير",
    "تأكيد الحضور",
    "ممكن أجيب معي ولدي؟",
    "شكرًا على الدعوة",
    "تم",
  ];
  const convs: Conversation[] = texts.map((t, i) => {
    const g = guests[i + 1];
    const last = MOCK_NOW - (i === 0 ? 4 * 60_000 : i * 5 * H);
    return {
      _id: `c${pad(i + 1)}`,
      phone: g.phone,
      guestId: g._id,
      guestName: g.name,
      guestGreetingName: g.greetingName,
      guestCategory: g.category,
      profileName: g.name.split(" ")[0],
      lastInboundAt: last,
      lastMessageAt: last,
      lastPreview: t,
      unreadCount: i < 3 ? (i === 1 ? 2 : 1) : 0,
    };
  });
  convs.push({
    _id: "c90",
    phone: mockPhone(90),
    profileName: "Abu Saad",
    lastInboundAt: MOCK_NOW - 50 * H,
    lastMessageAt: MOCK_NOW - 50 * H,
    lastPreview: "السلام عليكم، من معي؟",
    unreadCount: 0,
  });
  convs.push({
    _id: "c00",
    phone: guests[0].phone,
    guestId: guests[0]._id,
    guestName: guests[0].name,
    guestIsTest: true,
    guestCategory: guests[0].category,
    lastInboundAt: MOCK_NOW - 2 * H,
    lastMessageAt: MOCK_NOW - 2 * H,
    lastPreview: "تجربة الرد",
    unreadCount: 0,
  });
  return convs.sort((a, b) => (b.lastMessageAt ?? 0) - (a.lastMessageAt ?? 0));
}

function buildMessages(convs: Conversation[], templates: Template[], guests: Guest[]): Record<string, Message[]> {
  const out: Record<string, Message[]> = {};
  for (const c of convs) {
    const t0 = (c.lastMessageAt ?? MOCK_NOW) - 26 * H;
    const g = guests.find((x) => x._id === c.guestId);
    const name = g?.greetingName ?? c.guestName?.split(" ")[0] ?? "";
    const msgs: Message[] = [];
    if (c.guestId) {
      msgs.push({
        _id: `${c._id}-m1`,
        direction: "out",
        kind: "template",
        body: templates[0].bodyText.replace("{{1}}", name),
        media: { type: "image", state: "done", url: MOCK_CARD, caption: templates[0].bodyText.replace("{{1}}", name) },
        footer: templates[0].footer,
        buttons: templates[0].buttons.map((b) => b.text),
        buttonTypes: templates[0].buttons.map((b) => b.type ?? "QUICK_REPLY"),
        status: "read",
        createdAt: t0,
        sentByEmail: "organiser@example.com",
        sentByName: "عبدالرحمن",
      });
      msgs.push({
        _id: `${c._id}-m2`,
        direction: "out",
        kind: "template",
        body: templates[1].bodyText.replace("{{1}}", name),
        headerText: (templates[1].header?.text ?? "").replace("{{1}}", name) || undefined,
        footer: templates[1].footer,
        buttons: templates[1].buttons.map((b) => b.text),
        buttonTypes: templates[1].buttons.map((b) => b.type ?? "QUICK_REPLY"),
        status: c._id === "c06" ? "blocked" : c._id === "c03" ? "uncertain" : c._id === "c02" ? "delivered" : "read",
        errorArabic:
          c._id === "c06"
            ? "محجوبة: وضع التجربة مفعّل، والرسائل لا تُرسل إلا إلى رقم التجربة."
            : c._id === "c03"
              ? "لا نعرف إن وصلت: انقطع الاتصال بواتساب قبل أن يصل الرد. تحقّق قبل إعادة الإرسال."
              : undefined,
        errorCode: c._id === "c03" ? "network_timeout" : undefined,
        errorMessage: c._id === "c03" ? "fetch failed: ETIMEDOUT after 30000ms" : undefined,
        createdAt: t0 + 60_000,
        sentByEmail: "organiser@example.com",
        sentByName: "عبدالرحمن",
      });
    }
    if (c.lastInboundAt) {
      msgs.push({
        _id: `${c._id}-m3`,
        direction: "in",
        kind: c.lastPreview === "تأكيد الحضور" || c.lastPreview === "اعتذار" ? "button" : "text",
        body: c.lastPreview ?? "",
        status: "received",
        createdAt: c.lastInboundAt,
      });
    }
    if (c._id === "c02" && c.lastInboundAt) {
      // one of every kind a guest can send, as the chat shows them
      const at = c.lastInboundAt;
      const svg = "data:image/svg+xml;utf8," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="480" height="320"><rect width="480" height="320" fill="#1f5a4c"/><circle cx="240" cy="160" r="70" fill="#d8b46a"/></svg>');
      const inMsg = (n: number, body: string, extra: Partial<Message>): Message => ({ _id: `${c._id}-x${n}`, direction: "in", kind: "media", body, status: "received", createdAt: at + n, ...extra });
      msgs.push(
        inMsg(1, "[صورة] بطاقة الدعوة وصلتنا", { media: { type: "image", state: "done", url: svg, caption: "بطاقة الدعوة وصلتنا", size: 48_000 } }),
        inMsg(2, "[رسالة صوتية]", { media: { type: "voice", state: "done", url: VOICE_NOTE_OGG, mime: "audio/ogg", size: 5_700 } }),
        inMsg(3, "[مستند]", { media: { type: "document", state: "done", url: svg, filename: "قائمة المرافقين.pdf", mime: "application/pdf", size: 1_240_000 } }),
        inMsg(4, "[فيديو]", { media: { type: "video", state: "pending" } }),
        inMsg(5, "[صورة]", { media: { type: "image", state: "failed", canRetry: true } }),
        inMsg(6, "[موقع] قاعة الاحتفال", { kind: "other", location: { latitude: 24.7136, longitude: 46.6753, name: "قاعة الاحتفال", address: "طريق الملك فهد، الرياض" } }),
        inMsg(7, "[جهة اتصال] مرافق تجريبي", { kind: "other", contacts: [{ name: "مرافق تجريبي", phones: ["+966 50 000 0099"] }] }),
      );
    }
    if (c._id === "c02") {
      msgs.push({
        _id: `${c._id}-m4`,
        direction: "out",
        kind: "text",
        body: "الله يحييك، بانتظاركم إن شاء الله",
        status: "delivered",
        createdAt: c.lastInboundAt! + 60_000,
        sentByEmail: "helper@example.com",
        sentByName: "سارة",
      });
    }
    if (c._id === "c04") {
      msgs.push({
        _id: `${c._id}-m5`,
        direction: "out",
        kind: "text",
        body: "الموقع: قاعة الفرح، حي الياسمين",
        status: "failed",
        errorCode: 131047,
        errorArabic: "كانت نافذة الرد مغلقة وقت الإرسال (مرّت 24 ساعة على آخر رسالة من الضيف)، فلم تصل. أرسل قالبًا معتمدًا.",
        errorMessage: "Re-engagement message: more than 24 hours have passed since the customer last replied.",
        createdAt: c.lastInboundAt! - 26 * H,
        sentByEmail: "organiser@example.com",
        sentByName: "عبدالرحمن",
      });
      // replies both ways, a reaction from each side, and a forwarded message
      const asked = msgs.find((x) => x._id === `${c._id}-m3`)!;
      asked.reactions = { ours: "👍" };
      const answer: Message = {
        _id: `${c._id}-m6`,
        direction: "out",
        kind: "text",
        body: "حيّاكم الله، المرافقون اثنان مع كل دعوة",
        quoted: { _id: asked._id, direction: "in", kind: asked.kind, body: asked.body },
        reactions: { theirs: "🙏" },
        status: "read",
        createdAt: c.lastInboundAt! + 2 * 60_000,
        sentByEmail: "organiser@example.com",
        sentByName: "عبدالرحمن",
      };
      msgs.push(
        answer,
        {
          _id: `${c._id}-m7`,
          direction: "in",
          kind: "text",
          body: "جزاكم الله خيرًا، نحضر إن شاء الله",
          quoted: { _id: answer._id, direction: "out", kind: "text", body: answer.body },
          status: "received",
          createdAt: c.lastInboundAt! + 5 * 60_000,
        },
        { _id: `${c._id}-m8`, direction: "in", kind: "text", body: "موقع القاعة على الخريطة لمن يسأل", forwarded: true, status: "received", createdAt: c.lastInboundAt! + 6 * 60_000 },
        { _id: `${c._id}-m9`, direction: "in", kind: "text", body: "🌹🌹", status: "received", createdAt: c.lastInboundAt! + 7 * 60_000 },
      );
    }
    out[c._id] = msgs.sort((x, y) => x.createdAt - y.createdAt);
  }
  return out;
}

function buildCampaigns(guests: Guest[]): { campaigns: Campaign[]; recipients: Record<string, Recipient[]> } {
  const real = guests.filter((g) => !g.isTest);
  const statuses: Recipient["status"][] = ["read", "delivered", "sent", "read", "failed", "read", "delivered", "queued", "uncertain", "blocked", "read", "queued"];
  const rec1: Recipient[] = real.slice(0, 40).map((g, i) => {
    const status = statuses[i % statuses.length];
    return {
      _id: `r1-${i}`,
      guestId: g._id,
      name: g.name,
      phone: g.phone,
      status,
      errorCode: status === "failed" ? 131026 : status === "uncertain" ? "network_timeout" : undefined,
      errorArabic:
        status === "failed"
          ? "تعذّر التسليم: الرقم غير مسجّل في واتساب، أو تطبيقه قديم، أو لم يقبل الشروط الجديدة."
          : status === "blocked"
            ? "محجوبة: وضع التجربة مفعّل، والرسائل لا تُرسل إلا إلى رقم التجربة."
            : status === "uncertain"
              ? "لا نعرف إن وصلت: انقطع الاتصال بواتساب قبل أن يصل الرد."
              : undefined,
      errorMessage:
        status === "failed"
          ? "Message undeliverable: receiver is incapable of receiving this message."
          : status === "uncertain"
            ? "fetch failed: ETIMEDOUT after 30000ms"
            : undefined,
      updatedAt: MOCK_NOW - i * 60_000,
    };
  });
  const count = (rs: Recipient[]) => {
    const c = { total: rs.length, queued: 0, sending: 0, accepted: 0, held: 0, sent: 0, delivered: 0, read: 0, failed: 0, blocked: 0, uncertain: 0 };
    for (const r of rs) c[r.status]++;
    return c;
  };
  const rec2: Recipient[] = real.slice(0, 1).map((g) => ({
    _id: "r2-0",
    guestId: g._id,
    name: "رقم التجربة",
    phone: mockPhone(1),
    status: "read",
    updatedAt: MOCK_NOW - 40 * H,
  }));
  const rec3: Recipient[] = real.slice(10, 15).map((g, i) => ({
    _id: `r3-${i}`,
    guestId: g._id,
    name: g.name,
    phone: g.phone,
    status: i < 2 ? "read" : "queued",
    updatedAt: MOCK_NOW - 90 * 60_000,
  }));
  return {
    campaigns: [
      {
        _id: "k1",
        templateId: "t2",
        templateName: "retirement_rsvp",
        templateTitle: "تأكيد الحضور",
        purpose: "rsvp",
        audience: { kind: "notSent" },
        status: "paused",
        counts: count(rec1),
        createdBy: "organiser@example.com",
        createdAt: MOCK_NOW - 3 * H,
        testMode: false,
        pausedReason: "أوقفه المنظّم",
        // one failed recipient already has a WhatsApp id, so only the others can be retried
        // 3 failed: 1 can be retried, 1 already went out in another campaign, 1 is waiting in another campaign
        retryableFailed: Math.max(0, rec1.filter((r) => r.status === "failed").length - 2),
        failedClosedNoResend: 0,
        failedDuplicateBlocked: 1,
        notRetryable: {
          closedNoResend: 0,
          sentInOtherCampaign: 1,
          pendingInOtherCampaign: 1,
          mayHaveArrived: 0,
          guestChanged: 0,
          deliveryFailedAfterAccept: 0,
        },
      },
      {
        _id: "k2",
        templateId: "t1",
        templateName: "retirement_invitation",
        templateTitle: "دعوة الحفل",
        purpose: "invitation",
        audience: { kind: "all" },
        status: "done",
        counts: count(rec2),
        createdBy: "organiser@example.com",
        createdAt: MOCK_NOW - 41 * H,
        testMode: true,
      },
      {
        // paused because the template's approved text changed after review
        _id: "k3",
        templateId: "t1",
        templateName: "retirement_invitation",
        templateTitle: "دعوة الحفل",
        purpose: "invitation",
        audience: { kind: "category", category: "الروائع" },
        status: "paused",
        counts: count(rec3),
        createdBy: "organiser@example.com",
        createdAt: MOCK_NOW - 1.5 * H,
        testMode: true,
        pausedReason: "تغيّر نص القالب أو حالته بعد المراجعة؛ راجع القالب ثم اقبل التغيير أو أنشئ إرسالًا جديدًا",
        templateChangePending: true,
        pendingTemplate: {
          revision: 3,
          approvalRevision: 2,
          contentHash: "mock-h3",
          status: "APPROVED",
          bodyText:
            "السلام عليكم {{1}}،\n\nيسعدنا دعوتكم لحضور حفل تكريم والدنا بمناسبة تقاعده، مساء الجمعة 25 ديسمبر 2026 بعد صلاة المغرب، في قاعة الفرح.\n\nحضوركم يسعدنا ويشرّفنا.",
          buttons: [],
          cause: ["content"],
          reviewed: {
            bodyText:
              "السلام عليكم {{1}}،\n\nيسعدنا دعوتكم لحضور حفل تكريم والدنا بمناسبة تقاعده، وذلك مساء يوم الجمعة 25 ديسمبر 2026 بعد صلاة المغرب.\n\nحضوركم يسعدنا ويشرّفنا.",
            buttons: [],
          },
        },
      },
    ],
    recipients: { k1: rec1, k2: rec2, k3: rec3 },
  };
}

export function buildFixtures() {
  const guests = buildGuests();
  const templates = buildTemplates();
  const conversations = buildConversations(guests);
  const messages = buildMessages(conversations, templates, guests);
  const { campaigns, recipients } = buildCampaigns(guests);
  const settings: Settings = {
    testMode: true,
    testRecipientMasked: "9665••••••01",
    extraTestRecipients: [{ phone: "966500000077", local: "0500000077", guestName: "ضيف تجربة 2", realGuest: false }],
    maxTestRecipients: 5,
    autoReplyEnabled: true,
    autoReplyConfirmText: "شكرًا لتأكيد حضورك، بانتظارك يوم الجمعة بإذن الله.",
    autoReplyDeclineText: "نقدّر ردّك، وإن شاء الله نلتقي في مناسبات قادمة.",
    phone: { verifiedName: "حفل التقاعد", nameStatus: "APPROVED", qualityRating: "YELLOW", checkedAt: MOCK_NOW - 12 * 60_000 },
  };
  const allowed: AllowedEmail[] = [
    { email: "organiser@example.com", role: "admin", permanent: true },
    { _id: "e1", email: "helper.one@example.com", role: "member", permanent: false, addedBy: "organiser@example.com", addedAt: MOCK_NOW - 72 * H },
    {
      _id: "e3",
      email: "reception.desk@example.com",
      role: "inbox",
      permanent: false,
      active: true,
      addedBy: "organiser@example.com",
      addedAt: MOCK_NOW - 24 * H,
    },
  ];
  const audit: AuditEntry[] = [
    { _id: "a1", at: MOCK_NOW - 3 * H, actorEmail: "organiser@example.com", action: "campaign.pause", detail: "retirement_rsvp", text: "أوقف عبدالرحمن حملة «تأكيد الحضور» مؤقتًا" },
    { _id: "a2", at: MOCK_NOW - 3.2 * H, actorEmail: "organiser@example.com", action: "campaign.start", detail: "retirement_rsvp", text: "بدأ عبدالرحمن حملة «تأكيد الحضور» إلى 40 ضيفًا" },
    { _id: "a3", at: MOCK_NOW - 30 * H, actorEmail: "helper.two@example.com", action: "guest.remove", detail: "ضيف مكرر", text: "حذفت سارة ضيفًا مكررًا من القائمة" },
    { _id: "a4", at: MOCK_NOW - 48 * H, actorEmail: "organiser@example.com", action: "allowedEmails.add", detail: "helper.two@example.com (admin)" },
    { _id: "a5", at: MOCK_NOW - 72 * H, actorEmail: "organiser@example.com", action: "settings.testMode", detail: "on" },
  ];
  const sheet: SheetStatus = {
    configured: true,
    mirrorEnabled: false,
    mirrorDirty: true,
    lastMirrorAt: undefined,
    lastMirrorError: undefined,
    importedAt: MOCK_NOW - 96 * H,
    guestCount: guests.filter((g) => !g.isTest).length,
  };
  const accountEvents: AccountEvent[] = [
    {
      _id: "ae1",
      at: MOCK_NOW - 5 * H,
      kind: "phone_quality",
      title: "انخفضت جودة الرقم إلى متوسطة",
      detail: "أبلغ بعض المستلمين عن الرسائل أو حظروها. خفّف الإرسال الجماعي لبعض الوقت.",
      severity: "warning",
    },
    {
      _id: "ae2",
      at: MOCK_NOW - 50 * H,
      kind: "display_name",
      title: "اعتُمد اسم العرض",
      detail: "يظهر اسم الحساب للمستلمين الآن.",
      severity: "info",
    },
  ];
  // message status history, keyed by message id
  const events: Record<string, MessageEvent[]> = {};
  for (const list of Object.values(messages)) {
    for (const m of list) {
      if (m.direction !== "out") continue;
      const t = m.createdAt;
      if (m.status === "blocked") {
        events[m._id] = [
          { status: "queued", at: t },
          { status: "blocked", at: t + 400, errorArabic: m.errorArabic },
        ];
      } else if (m.status === "failed") {
        events[m._id] = [
          { status: "queued", at: t },
          { status: "api_accepted", at: t + 900 },
          { status: "failed", at: t + 5000, errorCode: m.errorCode, errorArabic: m.errorArabic, errorMessage: m.errorMessage },
        ];
      } else if (m.status === "uncertain") {
        events[m._id] = [
          { status: "queued", at: t },
          { status: "api_uncertain", at: t + 30_000, errorCode: m.errorCode, errorArabic: m.errorArabic, errorMessage: m.errorMessage },
        ];
      } else {
        const order = ["queued", "api_accepted", "sent", "delivered", "read"];
        const upto = order.indexOf(m.status);
        events[m._id] = order.slice(0, upto + 1).map((st, i) => ({ status: st, at: t + [0, 800, 2500, 9000, 3_600_000][i] }));
      }
    }
  }
  for (const rs of Object.values(recipients)) {
    for (const r of rs) {
      r.messageId = `rm-${r._id}`;
      const t = r.updatedAt ?? MOCK_NOW;
      events[r.messageId] =
        r.status === "failed"
          ? [
              { status: "queued", at: t - 4000 },
              { status: "api_accepted", at: t - 3000 },
              { status: "failed", at: t, errorCode: r.errorCode, errorArabic: r.errorArabic, errorMessage: r.errorMessage },
            ]
          : r.status === "blocked"
            ? [{ status: "queued", at: t - 1000 }, { status: "blocked", at: t, errorArabic: r.errorArabic }]
            : r.status === "queued"
              ? []
              : r.status === "uncertain"
                ? [
                    { status: "queued", at: t - 31_000 },
                    { status: "api_uncertain", at: t, errorCode: r.errorCode, errorArabic: r.errorArabic, errorMessage: r.errorMessage },
                  ]
                : r.status === "sending"
                ? [{ status: "queued", at: t - 1000 }]
                : ["queued", "api_accepted", "sent", "delivered", "read"]
                    .slice(0, ["queued", "api_accepted", "sent", "delivered", "read"].indexOf(r.status) + 1)
                    .map((st, i) => ({ status: st, at: t - 600_000 + i * 90_000 }));
    }
  }
  // A guest's invitation state follows what their chat shows (the invitation is the first template message).
  for (const c of conversations) {
    const g = guests.find((x) => x._id === c.guestId);
    const invite = messages[c._id]?.find((m) => m.direction === "out" && m.kind === "template");
    // a button press in the chat is the guest's answer
    const press = [...(messages[c._id] ?? [])].reverse().find((m) => m.direction === "in" && m.kind === "button");
    if (g && press) {
      g.rsvp = press.body === "اعتذار" ? "declined" : "confirmed";
      g.rsvpAt = press.createdAt;
      g.rsvpSource = "button";
    }
    if (g && invite) {
      g.invitationSentAt ??= invite.createdAt;
      const st = invite.status;
      g.delivery =
        st === "queued" || st === "held" || st === "accepted" || st === "dispatching" || st === "received" ? "sending" : st === "blocked" ? "none" : st;
    }
  }
  // the four organisers who each look after a share of the guests (made-up guests, real owner names)
  const assignees: Array<{ _id: string; name: string; email?: string }> = [
    { _id: "as1", name: "إبراهيم الدبيان", email: "organiser@example.com" },
    { _id: "as2", name: "عبدالعزيز الأحمد" },
    { _id: "as3", name: "إبراهيم المقبل", email: "reception.desk@example.com" },
    { _id: "as4", name: "أبو نورة المحيميد" },
  ];
  guests.forEach((g, i) => {
    if (g.isTest) return;
    const a = assignees[i % 4];
    g.assigneeId = a._id;
    g.assigneeName = a.name;
  });
  // (the "WhatsApp changed the text" example is t6 below, blocked until acknowledged)
  // WhatsApp changed this template's quick-reply buttons: it cannot be sent until an admin confirms each one
  templates[1].contentRevision = 4;
  templates[1].buttons = [
    { text: "سأحضر", action: "none" },
    { text: "أعتذر", action: "none" },
  ];
  templates[1].buttonsPending = { labels: ["سأحضر", "أعتذر"], reason: "changed" };
  templates[1].sendBlocked = { reason: "buttons_changed" };
  // two more approved templates that cannot be sent right now, for the other reasons
  templates.push(
    {
      _id: "t6",
      title: "تذكير بالموقع",
      name: "venue_reminder",
      language: "ar",
      metaCategory: "UTILITY",
      purpose: "reminder",
      bodyText: "تذكير {{1}}: الحفل في قاعة الفرح، حي الياسمين، بعد صلاة المغرب.",
      exampleName: "أبو محمد",
      buttons: [],
      status: "APPROVED",
      contentChangePending: true,
      contentRevision: 2,
      sendBlocked: { reason: "content_ack" },
      lastSyncedAt: MOCK_NOW - 40 * 60_000,
    },
    {
      _id: "t7",
      title: "شكر على الرد",
      name: "thanks_reply",
      language: "ar",
      metaCategory: "UTILITY",
      purpose: "custom",
      bodyText: "شكرًا {{1}} على ردك، وصلنا.",
      exampleName: "أبو محمد",
      buttons: [],
      status: "APPROVED",
      sendBlocked: { reason: "verifying" },
      lastSyncedAt: MOCK_NOW - 2 * 60_000,
    },
  );
  return { guests, templates, conversations, messages, campaigns, recipients, settings, allowed, audit, sheet, accountEvents, events, assignees };
}
export type Fixtures = ReturnType<typeof buildFixtures>;
