import type {
  AudienceKind,
  ButtonAction,
  CampaignStatus,
  RecipientStatus,
  Rsvp,
  TemplatePurpose,
  TemplateStatus,
} from "./types";

export type Tone = "ok" | "no" | "wait" | "info" | "warn" | "odd" | "pine" | "brass";

export const RSVP_LABEL: Record<Rsvp, string> = {
  none: "لم يردّ",
  confirmed: "أكّد",
  declined: "اعتذر",
};
export const RSVP_TONE: Record<Rsvp, Tone> = { none: "wait", confirmed: "ok", declined: "no" };

export const TEMPLATE_STATUS_LABEL: Record<TemplateStatus, string> = {
  draft: "مسودة",
  PENDING: "قيد المراجعة",
  APPROVED: "معتمد",
  REJECTED: "مرفوض",
  PAUSED: "موقوف مؤقتًا",
  DISABLED: "معطّل",
};
export const TEMPLATE_STATUS_TONE: Record<TemplateStatus, Tone> = {
  draft: "wait",
  PENDING: "info",
  APPROVED: "ok",
  REJECTED: "no",
  PAUSED: "warn",
  DISABLED: "no",
};

export const PURPOSE_LABEL: Record<TemplatePurpose, string> = {
  invitation: "دعوة",
  rsvp: "تأكيد الحضور",
  reminder: "تذكير",
  custom: "أخرى",
};

export const BUTTON_ACTION_LABEL: Record<ButtonAction, string> = {
  confirm: "تأكيد",
  decline: "اعتذار",
  none: "بدون",
};

/**
 * One word per state, everywhere: pills, counters, chat, timeline, summaries.
 * (A definite failure is always "فشلت"; an unknown result is always "غير مؤكدة".)
 */
export const STATE_LABEL = {
  none: "لم تُرسل",
  queued: "في الانتظار",
  sending: "جارٍ الإرسال",
  dispatching: "جارٍ الإرسال",
  sent: "أُرسلت",
  delivered: "وصلت",
  read: "قُرئت",
  failed: "فشلت",
  blocked: "محجوبة",
  uncertain: "غير مؤكدة",
} as const;
export type DeliveryState = keyof typeof STATE_LABEL;

export const RECIPIENT_STATUS_LABEL: Record<RecipientStatus, string> = STATE_LABEL;

/** Pipeline order, then the problems. The same order drives counters and the bar. */
export const PIPELINE: RecipientStatus[] = ["queued", "sending", "sent", "delivered", "read", "failed", "blocked", "uncertain"];
/** Background class per status; counters' dots and bar segments both use it. */
export const STATUS_BG: Record<RecipientStatus, string> = {
  queued: "bg-st-queued",
  sending: "bg-st-sending",
  sent: "bg-st-sent",
  delivered: "bg-st-delivered",
  read: "bg-st-read",
  failed: "bg-st-failed",
  blocked: "bg-st-blocked",
  uncertain: "bg-st-uncertain",
};
export const RECIPIENT_STATUS_TONE: Record<RecipientStatus, Tone> = {
  queued: "wait",
  sending: "wait",
  sent: "info",
  delivered: "info",
  read: "info",
  failed: "no",
  blocked: "wait",
  uncertain: "warn",
};

export const CAMPAIGN_STATUS_LABEL: Record<CampaignStatus, string> = {
  queued: "في الطابور",
  running: "يُرسَل الآن",
  paused: "موقوف",
  done: "انتهى",
};
export const CAMPAIGN_STATUS_TONE: Record<CampaignStatus, Tone> = {
  queued: "wait",
  running: "info",
  paused: "warn",
  done: "ok",
};

export const AUDIENCE_LABEL: Record<AudienceKind, string> = {
  all: "كل الضيوف",
  category: "فئة واحدة",
  notSent: "لم تصلهم الدعوة بعد",
  noAnswer: "لم يردّوا بعد",
  confirmed: "أكّدوا الحضور",
  declined: "اعتذروا",
};

export const TONE_CLASS: Record<Tone, string> = {
  ok: "bg-ok-soft text-ok",
  no: "bg-no-soft text-no",
  wait: "bg-wait-soft text-wait",
  info: "bg-info-soft text-info",
  warn: "bg-warn-soft text-warn",
  odd: "bg-odd-soft text-odd",
  pine: "bg-pine-soft text-pine",
  brass: "bg-brass-soft text-warn",
};
export const TONE_DOT: Record<Tone, string> = {
  ok: "bg-ok",
  no: "bg-no",
  wait: "bg-wait",
  info: "bg-info",
  warn: "bg-warn",
  odd: "bg-odd",
  pine: "bg-pine",
  brass: "bg-brass",
};

/** Why a template cannot be used to send right now (null when it can). */
export function templateBlockedReason(t: { buttonsPending?: { reason: string } | null }): string | null {
  if (t.buttonsPending) return "غيّرت واتساب أزرار هذا القالب، ولن يُرسل حتى يؤكد المشرف وظيفة كل زر.";
  return null;
}

/** The Arabic name to show for a template: its title, or its purpose when it has none. */
export function templateTitle(t: { title?: string; purpose: TemplatePurpose }): string {
  return t.title?.trim() || PURPOSE_LABEL[t.purpose];
}
