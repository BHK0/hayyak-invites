import { Contact, Download, FileText, MapPin, RefreshCw } from "lucide-react";
import { Spinner } from "./ui";
import { MessageText } from "./WaBubble";
import type { Message } from "../lib/types";

const TYPE_LABEL: Record<string, string> = {
  image: "صورة",
  video: "فيديو",
  audio: "مقطع صوتي",
  voice: "رسالة صوتية",
  document: "مستند",
  sticker: "ملصق",
};

export function sizeText(bytes?: number): string {
  if (!bytes) return "";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} ك.ب`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} م.ب`;
}

/** The file, place or contact card of a message, as WhatsApp would show it. */
export function MessageMedia({ m, onRetry }: { m: Message; onRetry?: () => void }) {
  const media = m.media;
  return (
    <span className="block">
      {media && <MediaBody media={media} onRetry={onRetry} />}
      {media?.caption && (
        <span dir="auto" className="mt-1 block text-[15px] leading-7 text-[#111b21] [overflow-wrap:anywhere]">
          <MessageText body={media.caption} />
        </span>
      )}
      {m.location && (
        <a
          href={`https://www.google.com/maps?q=${m.location.latitude},${m.location.longitude}`}
          target="_blank"
          rel="noreferrer"
          className="flex min-h-11 items-center gap-2.5 rounded-xl bg-black/5 px-3 py-2 text-start"
        >
          <MapPin className="size-5 shrink-0 text-pine" aria-hidden />
          <span className="min-w-0">
            <span className="block text-[15px] font-medium text-[#111b21]">{m.location.name ?? "موقع"}</span>
            {m.location.address && <span className="block text-[13px] leading-5 text-[#3e4c53]">{m.location.address}</span>}
            <span className="block text-[13px] font-medium text-[#027eb5]">فتح في الخرائط</span>
          </span>
        </a>
      )}
      {m.contacts?.map((c, i) => (
        <span key={i} className="mt-1 flex items-start gap-2.5 rounded-xl bg-black/5 px-3 py-2 first:mt-0">
          <Contact className="mt-0.5 size-5 shrink-0 text-pine" aria-hidden />
          <span className="min-w-0">
            <span className="block text-[15px] font-medium text-[#111b21]">{c.name || "جهة اتصال"}</span>
            {c.phones.map((p) => (
              <a key={p} href={`tel:${p.replace(/[^\d+]/g, "")}`} dir="ltr" className="num block text-end text-[14px] leading-6 text-[#027eb5]">
                {p}
              </a>
            ))}
          </span>
        </span>
      ))}
    </span>
  );
}

function MediaBody({ media, onRetry }: { media: NonNullable<Message["media"]>; onRetry?: () => void }) {
  const label = TYPE_LABEL[media.type] ?? "مرفق";
  if (media.state === "pending") {
    return (
      <span className="flex min-h-11 items-center gap-2 rounded-xl bg-black/5 px-3 text-[14px] text-[#3e4c53]">
        <Spinner className="size-4" />
        جارٍ تحميل {label}…
      </span>
    );
  }
  if (media.state !== "done" || !media.url) {
    return (
      <span className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 rounded-xl bg-black/5 px-3 py-2 text-[14px] leading-6 text-[#3e4c53]">
        <span>
          {label}: {media.state === "too_large" ? `أكبر من أن يُعرض هنا${media.size ? ` (${sizeText(media.size)})` : ""}. افتحه من واتساب.` : "تعذّر تحميله."}
        </span>
        {media.canRetry && onRetry && (
          <button type="button" onClick={onRetry} className="inline-flex min-h-9 items-center gap-1 font-medium text-pine">
            <RefreshCw className="size-4" aria-hidden />
            إعادة المحاولة
          </button>
        )}
      </span>
    );
  }
  if (media.type === "image" || media.type === "sticker") {
    return (
      <a href={media.url} target="_blank" rel="noreferrer" className="block" aria-label={`فتح ال${label}`}>
        <img
          src={media.url}
          alt={media.caption ?? label}
          loading="lazy"
          className={media.type === "sticker" ? "size-32 object-contain" : "max-h-80 w-auto max-w-full rounded-xl object-contain"}
        />
      </a>
    );
  }
  if (media.type === "video") {
    return <video src={media.url} controls preload="metadata" playsInline className="max-h-80 w-full max-w-full rounded-xl bg-black" />;
  }
  if (media.type === "audio" || media.type === "voice") {
    return (
      <span className="block">
        <span className="mb-1 block text-[12px] font-medium text-[#3e4c53]">{label}</span>
        <audio src={media.url} controls preload="metadata" className="h-10 w-60 max-w-full" />
      </span>
    );
  }
  return (
    <a
      href={media.url}
      target="_blank"
      rel="noreferrer"
      download={media.filename}
      className="flex min-h-12 items-center gap-2.5 rounded-xl bg-black/5 px-3 py-2 text-start"
    >
      <FileText className="size-6 shrink-0 text-pine" aria-hidden />
      <span className="min-w-0 flex-1">
        <span dir="auto" className="block truncate text-[15px] font-medium text-[#111b21]">
          {media.filename ?? label}
        </span>
        <span className="block text-[12px] text-[#3e4c53]">{[label, sizeText(media.size)].filter(Boolean).join(" · ")}</span>
      </span>
      <Download className="size-5 shrink-0 text-[#3e4c53]" aria-hidden />
    </a>
  );
}
