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
    <span className="mx-px inline-flex items-center rounded bg-brass-soft px-0.5 leading-6 whitespace-nowrap text-[#6b4e12] ring-1 ring-brass/50">
      «اسم الضيف»
    </span>
  );
}

/**
 * Message text as WhatsApp shows it, but tidy: a run of blank lines becomes one paragraph gap
 * (not two or three empty lines), single line breaks stay. `after` rides at the end of the last
 * line (the time and ticks, which WhatsApp tucks into the last line when there is room).
 */
export function MessageText({ body, name, className, after }: { body: string; name?: string; className?: string; after?: ReactNode }) {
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
          {i === paras.length - 1 && after}
        </span>
      ))}
    </span>
  );
}

/** The little tail at a bubble's top outer corner. Incoming bubbles sit on the right (the page reads right to left). */
export function BubbleTail({ side, className }: { side: "in" | "out"; className?: string }) {
  return (
    <svg
      viewBox="0 0 8 13"
      width="8"
      height="13"
      aria-hidden
      className={cx("absolute top-0", side === "in" ? "-right-2 text-bubble-in" : "-left-2 -scale-x-100 text-bubble-out", className)}
    >
      <path d="M0 1h5.2c1.8 0 2.4 1.2 1.3 2.6L0 12.2z" fill="#0b141a" opacity="0.13" />
      <path d="M0 0h5.2c1.8 0 2.4 1.2 1.3 2.6L0 11.2z" fill="currentColor" />
    </svg>
  );
}

/** Quick-reply buttons as WhatsApp draws them: rows inside the bubble, under a hairline. */
export function BubbleButtons({ buttons, muted }: { buttons: string[]; muted?: boolean }) {
  return (
    <span className={cx("clear-both -mx-[9px] -mb-2 block pt-2", muted && "opacity-50 grayscale")}>
      {buttons.map((b, i) => (
        <span
          key={i}
          className="flex min-h-10 items-center justify-center gap-1.5 border-t border-[#111b21]/10 px-3 text-[15px] font-medium text-wa-link select-none"
        >
          <Reply className="size-4 shrink-0" aria-hidden />
          <span className="truncate">{b || "نص الزر"}</span>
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
  const stamp = <span className="float-left mt-[7px] mr-3 -mb-[3px] text-[11px] leading-[15px] text-wa-2">{time}</span>;
  return (
    <div className={cx("wa max-w-[19rem] pr-2", className)}>
      <div className="relative flow-root rounded-lg rounded-tr-none bg-bubble-in px-[9px] pt-1.5 pb-2 shadow-[0_1px_0.5px_rgba(11,20,26,0.13)]">
        <BubbleTail side="in" />
        <div className="text-[15.5px] leading-[22px] text-wa-ink [overflow-wrap:anywhere]">
          {body.trim() ? (
            <MessageText body={body} name={name} after={stamp} />
          ) : (
            <span className="text-wa-2">نص الرسالة يظهر هنا{stamp}</span>
          )}
        </div>
        {buttons && buttons.length > 0 && <BubbleButtons buttons={buttons} />}
      </div>
    </div>
  );
}

/** The chat wallpaper behind previews. */
export function ChatBackdrop({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx("wa-wallpaper rounded-card p-4 pe-5", className)}>{children}</div>;
}
