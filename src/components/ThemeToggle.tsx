import { Moon, Sun } from "lucide-react";
import { cx } from "../lib/format";
import { setTheme, toggleTheme, useTheme, type Theme } from "../lib/theme";

/** What the switch does next: from dark it offers light, and back. */
function next(theme: Theme) {
  return theme === "dark"
    ? { label: "الوضع الفاتح", Icon: Sun }
    : { label: "الوضع الداكن", Icon: Moon };
}

/** A row in the desktop side bar, above sign-out. */
export function ThemeRailButton() {
  const { label, Icon } = next(useTheme());
  return (
    <button
      type="button"
      onClick={toggleTheme}
      className="flex min-h-11 w-full items-center gap-2 rounded-xl px-2 text-sm hover:bg-white/8 hover:text-white"
    >
      <Icon className="size-[18px]" aria-hidden />
      {label}
    </button>
  );
}

/** A round icon button for slim headers (the chats-only account, the sign-in page). */
export function ThemeIconButton({ className }: { className?: string }) {
  const { label, Icon } = next(useTheme());
  return (
    <button
      type="button"
      onClick={toggleTheme}
      aria-label={label}
      title={label}
      className={cx("inline-flex size-11 shrink-0 items-center justify-center rounded-xl text-ink-2 hover:bg-sunk", className)}
    >
      <Icon className="size-5" aria-hidden />
    </button>
  );
}

const OPTIONS: { value: Theme; label: string; Icon: typeof Sun }[] = [
  { value: "dark", label: "داكن", Icon: Moon },
  { value: "light", label: "فاتح", Icon: Sun },
];

/** Two-way choice for the settings page. */
export function ThemeChoice() {
  const theme = useTheme();
  return (
    <div role="radiogroup" aria-label="المظهر" className="inline-grid w-full grid-cols-2 gap-1 rounded-full bg-sunk p-1 sm:w-auto">
      {OPTIONS.map(({ value, label, Icon }) => {
        const on = theme === value;
        return (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => setTheme(value)}
            className={cx(
              "inline-flex min-h-11 items-center justify-center gap-2 rounded-full px-5 text-[15px] transition-colors",
              on ? "bg-surface font-semibold text-ink shadow-sm" : "text-muted hover:text-ink",
            )}
          >
            <Icon className="size-[18px]" aria-hidden />
            {label}
          </button>
        );
      })}
    </div>
  );
}
