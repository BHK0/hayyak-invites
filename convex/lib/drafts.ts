// The starting draft templates, shared by bootstrap.ts (production-safe) and seed.ts (dev).
// Category: MARKETING. Meta's guidelines (templates/template-categorization) allow UTILITY only for
// non-promotional messages tied to the user's own order/account/request; an invitation to an event
// the guest did not ask about is the "Awareness" marketing case ("Join us at {{location}} on
// {{date}}..."), and since 9 April 2025 a UTILITY template judged marketing is approved as MARKETING
// anyway (repeat misclassification can restrict the account).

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

export const TEST_RSVP_TEXT = "مرحباً {{1}}، هذه رسالة تجريبية من تطبيق حياك. هل تؤكد الحضور؟";

export const RSVP_BUTTONS = [
  { text: "تأكيد الحضور", action: "confirm" as const },
  { text: "اعتذار", action: "decline" as const },
];

export type DraftSpec = {
  name: string;
  title: string;
  purpose: "invitation" | "rsvp" | "reminder" | "custom";
  metaCategory: "MARKETING" | "UTILITY";
  bodyText: string;
  exampleName: string;
  buttons: { text: string; action: "confirm" | "decline" | "none" }[];
};

/** Created when no template with the same purpose exists. */
export const PURPOSE_DRAFTS: DraftSpec[] = [
  { name: "hayyak_invitation", title: "الدعوة", purpose: "invitation", metaCategory: "MARKETING", bodyText: INVITATION_TEXT, exampleName: "محمد العتيبي", buttons: [] },
  { name: "hayyak_rsvp", title: "تأكيد الحضور", purpose: "rsvp", metaCategory: "MARKETING", bodyText: RSVP_TEXT, exampleName: "محمد العتيبي", buttons: RSVP_BUTTONS },
  { name: "hayyak_reminder", title: "التذكير", purpose: "reminder", metaCategory: "MARKETING", bodyText: REMINDER_TEXT, exampleName: "محمد العتيبي", buttons: [] },
];

/** The lead's end-to-end test template; created when no template has this name. */
export const TEST_DRAFT: DraftSpec = {
  name: "hayyak_test_rsvp",
  title: "قالب تجريبي",
  purpose: "custom",
  metaCategory: "MARKETING",
  bodyText: TEST_RSVP_TEXT,
  exampleName: "محمد",
  buttons: RSVP_BUTTONS,
};

export const TEST_GUEST_NAME = "ضيف تجريبي";
