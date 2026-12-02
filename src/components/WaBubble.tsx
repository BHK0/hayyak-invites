import type { ReactNode } from "react";
import { Reply } from "lucide-react";
import { cx, NAME_TOKEN } from "../lib/format";

/** Body text with the guest-name variable shown as a highlighted name (or a chip when no name is given). */
export function BodyWithName({ body, name }: { body: string; name?: string }) {
  const parts = body.split(NAME_TOKEN);
  const out: ReactNode[] = [];
  parts.forEach((p, i) => {
    out.push(<span key={`t${i}`}>{p}</span>);
    if (i < parts.length - 1)
      out.push(
        name ? (
          <mark key={`n${i}`} className="rounded bg-brass-soft px-0.5 whitespace-nowrap text-inherit">
            {name}
          </mark>
        ) : (
          <NameChip key={`n${i}`} />
        ),
      );
  });
  return <>{out}</>;
}

export function NameChip() {
  return (
    <span className="mx-px inline-flex items-center rounded-md bg-brass-soft px-1.5 text-[0.9em] leading-6 font-medium text-[#6b4e12] ring-1 ring-brass/40">
      اسم الضيف
    </span>
  );
}

/**
 * Message text as WhatsApp shows it, but tidy: a run of blank lines becomes one paragraph gap
 * (not two or three empty lines), single line breaks stay.
 */
export function MessageText({ body, name, className }: { body: string; name?: string; className?: string }) {
  const paras = body
    .replace(/\r\n/g, "\n")
    .split(/\n[ \t]*\n+/)
    .map((p) => p.replace(/^\n+|\n+$/g, ""))
    .filter((p) => p.trim() !== "");
  return (
    <span className={cx("block space-y-2", className)}>
      {paras.map((p, i) => (
        <span key={i} className="block whitespace-pre-wrap">
          <BodyWithName body={p} name={name} />
        </span>
      ))}
    </span>
  );
}

/** A WhatsApp-style message as the guest will see it. */
export function WaBubble({
  body,
  name,
  buttons,
  time = "9:41 م",
  className,
}: {
  body: string;
  name?: string;
  buttons?: string[];
  time?: string;
  className?: string;
}) {
  return (
    <div className={cx("max-w-[19rem]", className)}>
      <div className="rounded-2xl rounded-ss-sm bg-bubble-in px-3 pt-2 pb-1.5 shadow-[0_1px_0.5px_rgba(0,0,0,0.13)]">
        <div className="text-[15px] leading-7 text-[#111b21] [overflow-wrap:anywhere]">
          {body.trim() ? <MessageText body={body} name={name} /> : <span className="text-muted">نص الرسالة يظهر هنا</span>}
        </div>
        <p className="mt-0.5 text-end text-[11px] text-[#667781]">{time}</p>
      </div>
      {buttons && buttons.length > 0 && (
        <div className="mt-0.5 space-y-0.5">
          {buttons.map((b, i) => (
            <div
              key={i}
              className="flex min-h-10 items-center justify-center gap-1.5 rounded-xl bg-bubble-in px-3 text-[15px] font-medium text-[#027eb5] shadow-[0_1px_0.5px_rgba(0,0,0,0.13)]"
            >
              <Reply className="size-4" aria-hidden />
              <span className="truncate">{b || "نص الزر"}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** The chat wallpaper behind previews. */
export function ChatBackdrop({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cx("rounded-card bg-chat p-4", className)}
      style={{
        backgroundImage:
          "radial-gradient(rgba(24,48,42,0.06) 1px, transparent 1px), radial-gradient(rgba(24,48,42,0.04) 1px, transparent 1px)",
        backgroundSize: "18px 18px, 18px 18px",
        backgroundPosition: "0 0, 9px 9px",
      }}
    >
      {children}
    </div>
  );
}
