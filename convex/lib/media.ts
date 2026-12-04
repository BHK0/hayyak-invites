// What WhatsApp accepts for a file we send, and how it is sent. Pure (used by the server and the screens).
export type OutMediaType = "image" | "video" | "audio" | "document";

const MB = 1024 * 1024;
export const MEDIA_LIMIT_BYTES: Record<OutMediaType, number> = { image: 5 * MB, video: 16 * MB, audio: 16 * MB, document: 100 * MB };

const IMAGE = new Set(["image/jpeg", "image/png"]);
const VIDEO = new Set(["video/mp4", "video/3gpp"]);
const AUDIO = new Set(["audio/aac", "audio/mp4", "audio/mpeg", "audio/amr", "audio/ogg"]);

export const MEDIA_TYPE_LABEL: Record<string, string> = {
  image: "[صورة]",
  video: "[فيديو]",
  audio: "[مقطع صوتي]",
  voice: "[رسالة صوتية]",
  document: "[مستند]",
  sticker: "[ملصق]",
};

/**
 * How a file is sent. A picture, video or sound WhatsApp can show goes as such; anything else,
 * or one over its size limit, goes as a document (WhatsApp shows it as a file to open).
 */
export function classifyUpload(mimeRaw: string | undefined | null, size: number): { ok: true; type: OutMediaType } | { ok: false; reason: string } {
  const mime = (mimeRaw ?? "").split(";")[0].trim().toLowerCase();
  if (!(size > 0)) return { ok: false, reason: "الملف فارغ" };
  if (size > MEDIA_LIMIT_BYTES.document) return { ok: false, reason: "الملف أكبر من 100 ميغابايت، وهو الحد الأقصى في واتساب" };
  if (IMAGE.has(mime) && size <= MEDIA_LIMIT_BYTES.image) return { ok: true, type: "image" };
  if (VIDEO.has(mime) && size <= MEDIA_LIMIT_BYTES.video) return { ok: true, type: "video" };
  if (AUDIO.has(mime) && size <= MEDIA_LIMIT_BYTES.audio) return { ok: true, type: "audio" };
  return { ok: true, type: "document" };
}

export const MAX_CAPTION = 1024;

/** The message we POST for a stored file, by public link. Audio takes no caption. */
export function buildMediaSendPayload(
  to: string,
  m: { type: OutMediaType; link: string; caption?: string; filename?: string },
  replyTo?: string,
): Record<string, unknown> {
  const body: Record<string, unknown> = { link: m.link };
  if (m.caption && m.type !== "audio") body.caption = m.caption;
  if (m.type === "document" && m.filename) body.filename = m.filename;
  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to,
    ...(replyTo ? { context: { message_id: replyTo } } : {}),
    type: m.type,
    [m.type]: body,
  };
}
