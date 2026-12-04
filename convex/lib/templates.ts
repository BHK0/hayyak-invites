// Pure helpers for WhatsApp message templates (Graph API v25.0, positional parameters).
// Docs: https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/overview
//       https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/components

export type ButtonAction = "confirm" | "decline" | "none";
export type TemplateButton = { text: string; action: ButtonAction };
export type TemplateLike = {
  name: string;
  language: string;
  metaCategory: "MARKETING" | "UTILITY";
  bodyText: string;
  exampleName: string;
  buttons: TemplateButton[];
};

export const RSVP_CONFIRM = "RSVP_CONFIRM";
export const RSVP_DECLINE = "RSVP_DECLINE";
export const NAME_PLACEHOLDER = "{{1}}";

export function payloadForButton(action: ButtonAction, index: number): string {
  if (action === "confirm") return RSVP_CONFIRM;
  if (action === "decline") return RSVP_DECLINE;
  return `BUTTON_${index}`;
}

/** Problems with a template draft, as Arabic messages. Empty array = valid. */
export function validateTemplate(t: TemplateLike): string[] {
  const errors: string[] = [];
  if (!/^[a-z0-9_]{1,512}$/.test(t.name)) {
    errors.push("اسم القالب يجب أن يكون بحروف إنجليزية صغيرة وأرقام وشرطة سفلية فقط");
  }
  const body = t.bodyText;
  if (!body.trim()) errors.push("نص الرسالة فارغ");
  if (body.length > 1024) errors.push("نص الرسالة أطول من 1024 حرفاً");
  const vars = body.match(/\{\{[^}]*\}\}/g) ?? [];
  if (vars.some((x) => x !== NAME_PLACEHOLDER)) {
    errors.push("المتغيّر الوحيد المسموح هو اسم الضيف");
  }
  if (vars.length > 0) {
    const trimmed = body.trim();
    if (trimmed.startsWith(NAME_PLACEHOLDER) || trimmed.endsWith(NAME_PLACEHOLDER)) {
      errors.push("لا يمكن أن يبدأ النص أو ينتهي باسم الضيف (شرط من واتساب)");
    }
    if (!t.exampleName.trim()) errors.push("اكتب اسماً مثالاً لاسم الضيف");
  }
  if (t.buttons.length > 3) errors.push("الحد الأقصى ثلاثة أزرار");
  t.buttons.forEach((b) => {
    if (!b.text.trim()) errors.push("نص الزر فارغ");
    if ([...b.text].length > 25) errors.push(`نص الزر "${b.text}" أطول من 25 حرفاً`);
  });
  const actions = t.buttons.map((b) => b.action).filter((a) => a !== "none");
  if (new Set(actions).size !== actions.length) errors.push("لا يتكرر زر التأكيد أو الاعتذار");
  const texts = t.buttons.map((b) => b.text.trim());
  if (new Set(texts).size !== texts.length) errors.push("نصوص الأزرار يجب أن تختلف");
  return errors;
}

export function usesName(bodyText: string): boolean {
  return bodyText.includes(NAME_PLACEHOLDER);
}

/** The text the guest sees. */
export function renderBody(bodyText: string, greetingName: string): string {
  return bodyText.split(NAME_PLACEHOLDER).join(greetingName);
}

/** POST /{waba-id}/message_templates body. */
export function buildCreatePayload(t: TemplateLike): Record<string, unknown> {
  const components: Record<string, unknown>[] = [];
  const body: Record<string, unknown> = { type: "BODY", text: t.bodyText };
  if (usesName(t.bodyText)) body.example = { body_text: [[t.exampleName]] };
  components.push(body);
  if (t.buttons.length > 0) {
    components.push({
      type: "BUTTONS",
      buttons: t.buttons.map((b) => ({ type: "QUICK_REPLY", text: b.text })),
    });
  }
  return {
    name: t.name,
    language: t.language,
    category: t.metaCategory,
    parameter_format: "positional",
    components,
  };
}

/** Request body for sending a template message (used only by whatsapp/send.ts). */
export function buildTemplateSendPayload(
  t: Pick<TemplateLike, "name" | "language" | "bodyText" | "buttons">,
  to: string,
  greetingName: string,
): Record<string, unknown> {
  const components: Record<string, unknown>[] = [];
  if (usesName(t.bodyText)) {
    components.push({ type: "body", parameters: [{ type: "text", text: greetingName }] });
  }
  t.buttons.forEach((b, i) => {
    components.push({
      type: "button",
      sub_type: "quick_reply",
      index: String(i),
      parameters: [{ type: "payload", payload: payloadForButton(b.action, i) }],
    });
  });
  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to,
    type: "template",
    template: { name: t.name, language: { code: t.language }, components },
  };
}

export function buildTextSendPayload(to: string, text: string, replyTo?: string): Record<string, unknown> {
  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to,
    // a reply: WhatsApp shows the quoted message above the text
    ...(replyTo ? { context: { message_id: replyTo } } : {}),
    type: "text",
    text: { preview_url: false, body: text },
  };
}

/** An emoji on a message the guest sent; an empty emoji takes ours off again. */
export function buildReactionSendPayload(to: string, targetWaMessageId: string, emoji: string): Record<string, unknown> {
  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to,
    type: "reaction",
    reaction: { message_id: targetWaMessageId, emoji },
  };
}

/** Is this text one emoji (with its modifiers), as a reaction must be? Pure. */
export function isSingleEmoji(text: string): boolean {
  if (!text || text.length > 24 || !/\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(text)) return false;
  if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
    const parts = [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)];
    if (parts.length !== 1) return false;
  }
  // no letters, digits or spaces riding along
  return !/[\p{L}\s]/u.test(text) && !/^[0-9#*]+$/.test(text);
}

export type TemplateStatus = "draft" | "PENDING" | "APPROVED" | "REJECTED" | "PAUSED" | "DISABLED";

/**
 * Map a status string from Meta (GET status field, or the `event` of a
 * message_template_status_update webhook) to our status. Unknown or
 * informational values keep the current status (the raw value is stored separately).
 */
export function mapMetaTemplateStatus(raw: string, current: TemplateStatus): TemplateStatus {
  switch (raw.toUpperCase()) {
    case "APPROVED":
    case "REINSTATED":
      return "APPROVED";
    case "PENDING":
    case "IN_APPEAL":
      return "PENDING";
    case "REJECTED":
      return "REJECTED";
    case "PAUSED":
      return "PAUSED";
    case "DISABLED":
    case "DELETED":
    case "PENDING_DELETION":
    case "ARCHIVED":
      return "DISABLED";
    case "UNARCHIVED": // restored to its previous status; a refresh will tell
    case "FLAGGED": // still sendable, at risk
    case "LOCKED":
    case "LIMIT_EXCEEDED":
    default:
      return current;
  }
}

/**
 * Ordered quick-reply labels from Meta's `components`. [] = no buttons. null = could not be read, or
 * Meta has buttons we do not support (URL, phone...): callers treat null as a difference. Pure.
 */
export function parseQuickReplies(components: unknown): string[] | null {
  if (!Array.isArray(components)) return null;
  const blocks = components.filter((c) => String((c as { type?: unknown })?.type ?? "").toUpperCase() === "BUTTONS");
  const labels: string[] = [];
  for (const b of blocks) {
    const buttons = (b as { buttons?: unknown }).buttons;
    if (!Array.isArray(buttons)) return null;
    for (const x of buttons) {
      const type = String((x as { type?: unknown })?.type ?? "").toUpperCase();
      const text = (x as { text?: unknown })?.text;
      if (type !== "QUICK_REPLY" || typeof text !== "string" || !text.trim()) return null;
      labels.push(text.trim());
    }
  }
  return labels;
}

export const RATE_LIMIT_CODES = new Set(["130429", "131056"]);
