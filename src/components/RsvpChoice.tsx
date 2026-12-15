import { Check, X } from "lucide-react";
import { cx, formatDateTime } from "../lib/format";
import type { Rsvp, RsvpSource } from "../lib/types";

const SOURCE_TEXT: Record<RsvpSource, string> = {
  button: "من زر في واتساب",
  manual: "يدويًا",
  import: "من جدول البيانات",
};

/** When and how the answer was last recorded, in one line. */
export function rsvpNote(at?: number, source?: RsvpSource): string {
  if (!at) return "لم يُسجَّل رد بعد.";
  return `آخر تحديث ${formatDateTime(at)}${source ? ` ${SOURCE_TEXT[source]}` : ""}`;
}

/**
 * The guest's answer, set by hand: for when they tell us in words, by voice or in person rather than
 * with the button in the message. The same two choices in the chat and on the guest's page.
 */
export function RsvpChoice({
  value,
  onChange,
  disabled,
  className,
}: {
  value: Rsvp;
  onChange: (v: Rsvp) => void;
  disabled?: boolean;
  className?: string;
}) {
  const option = (v: "confirmed" | "declined", label: string, Icon: typeof Check, on: string, off: string) => (
    <button
      type="button"
      role="radio"
      aria-checked={value === v}
      disabled={disabled}
      // pressing the chosen one again clears it, as a second press on a WhatsApp reaction does
      onClick={() => onChange(value === v ? "none" : v)}
      className={cx(
        "inline-flex min-h-12 flex-1 items-center justify-center gap-2 rounded-xl border text-[16px] font-semibold transition-colors disabled:opacity-60",
        value === v ? on : off,
      )}
    >
      <Icon className="size-5" strokeWidth={2.4} aria-hidden />
      {label}
    </button>
  );
  return (
    <div className={className}>
      <div role="radiogroup" aria-label="رد الضيف" className="flex gap-2">
        {option("confirmed", "تأكيد", Check, "border-ok-solid bg-ok-solid text-white", "border-ok/40 bg-surface text-ok hover:bg-ok-soft")}
        {option("declined", "اعتذار", X, "border-no-solid bg-no-solid text-white", "border-no/40 bg-surface text-no hover:bg-no-soft")}
      </div>
      {value !== "none" && (
        <button
          type="button"
          disabled={disabled}
          onClick={() => onChange("none")}
          className="mt-1 inline-flex min-h-10 items-center text-[14px] font-medium text-ink-2 underline underline-offset-4 disabled:opacity-60"
        >
          إلغاء الرد (لم يردّ)
        </button>
      )}
    </div>
  );
}
