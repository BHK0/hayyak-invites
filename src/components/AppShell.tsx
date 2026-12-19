import { useLayoutEffect } from "react";
import { NavLink, Outlet, useLocation } from "react-router-dom";
import { FileText, FlaskConical, Home, Loader2, LogOut, MessagesSquare, Send, Settings, UserX, Users } from "lucide-react";
import { useBackend, useSession } from "../backend/context";
import { cx } from "../lib/format";
import { EmptyState } from "./ui";
import { ErrorBoundary, QuietBoundary } from "./boundary";
import { ThemeIconButton, ThemeRailButton } from "./ThemeToggle";

const NAV = [
  { to: "/", label: "الرئيسية", icon: Home, end: true },
  { to: "/guests", label: "الضيوف", icon: Users },
  { to: "/templates", label: "القوالب", icon: FileText },
  { to: "/send", label: "الإرسال", icon: Send },
  { to: "/inbox", label: "المحادثات", icon: MessagesSquare },
  { to: "/settings", label: "الإعدادات", icon: Settings },
] as const;

/**
 * The last strip state read from the server. While a read is loading again or failing (a reconnect
 * after the phone slept) the strip keeps showing what it last knew instead of vanishing.
 */
let lastStrip = { on: false, settling: 0 };
function useStrip(read: { testMode?: boolean; testModeSettling?: number } | undefined) {
  if (read) lastStrip = { on: !!read.testMode, settling: read.testModeSettling ?? 0 };
  return lastStrip;
}
/** Shown in place of the strip while its read fails. */
function LastStrip() {
  return <TestModeStrip {...lastStrip} />;
}

export function TestModeBanner() {
  const strip = useStrip(useBackend().useSettings());
  return <TestModeStrip {...strip} />;
}

/**
 * The strip itself; the inbox-only shell feeds it from the inbox data (it may not read settings).
 * While earlier live sends may still be in transit it does not claim that nothing is sent.
 */
export function TestModeStrip({ on, settling = 0 }: { on: boolean; settling?: number }) {
  if (!on) return null;
  return (
    <div
      role="status"
      className="sticky top-0 z-30 border-b-2 border-brass/60 bg-brass-soft text-brass-ink"
    >
      <div className="mx-auto flex max-w-5xl items-center gap-2.5 px-4 py-2.5 text-[14px] leading-6 font-medium lg:px-8">
        {settling > 0 ? (
          <Loader2 className="size-[18px] shrink-0 animate-spin text-brass" aria-hidden />
        ) : (
          <FlaskConical className="size-[18px] shrink-0 text-brass" aria-hidden />
        )}
        {settling > 0 ? (
          <p className="min-w-0">
            <span className="block">جارٍ تفعيل وضع التجربة…</span>
            <span className="block text-[13px] leading-5 font-normal">
              الرسائل الجديدة تُرسل إلى أرقام التجربة فقط. قد تكون رسائل سابقة في الطريق.
            </span>
          </p>
        ) : (
          <p className="min-w-0">وضع التجربة مفعّل: لا تُرسل الرسائل إلا إلى أرقام التجربة</p>
        )}
      </div>
    </div>
  );
}

/** Unread conversations on the inbox tab; its own component so a failed read cannot break the shell. */
function UnreadBadge({ className }: { className: string }) {
  const unread = useBackend().useUnreadCount() ?? 0;
  if (unread <= 0) return null;
  return <span className={cx("num font-semibold text-on-pine", className)}>{unread}</span>;
}

/** The test-mode strip of the inbox-only shell, fed from the inbox data (it may not read settings). */
function InboxTestStrip() {
  const strip = useStrip(useBackend().useInboxFilters());
  return <TestModeStrip {...strip} />;
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cx("font-display leading-none text-pine", className)} lang="ar">
      حيّاك
    </span>
  );
}

export function AppShell() {
  const backend = useBackend();
  const { email } = useSession();
  const { signOut } = backend.useAuthActions();
  const loc = useLocation();
  // the inbox is a fixed-height, two-pane view; on phones an open chat also hides the tab bar
  const isInbox = loc.pathname.startsWith("/inbox");
  const inChat = /^\/inbox\/[^/]+/.test(loc.pathname);

  useLayoutEffect(() => {
    if (!window.location.hash) window.scrollTo({ top: 0, behavior: "instant" });
  }, [loc.pathname]);

  return (
    <div className="min-h-dvh lg:flex">
      {/* Desktop side bar (on the right, the start side in RTL) */}
      <a href="#main-content" className="sr-only z-50 rounded-full bg-surface px-4 py-2 text-pine focus:not-sr-only focus:fixed focus:start-3 focus:top-3">
        انتقل إلى المحتوى
      </a>
      <aside className="workspace-rail sticky top-0 hidden h-dvh w-52 shrink-0 flex-col bg-rail text-rail-text lg:flex xl:w-56">
        <div className="mx-4 mb-4 flex items-center gap-3 border-b border-white/12 px-2 pt-6 pb-5">
          <img src="/favicon.svg" alt="" width="40" height="40" className="size-10 shrink-0 rounded-xl" />
          <div className="min-w-0">
            <Wordmark className="block text-3xl text-white" />
            <p className="mt-1 text-xs">دعوات حفل التقاعد</p>
          </div>
        </div>
        <nav className="min-h-0 flex-1 space-y-1 overflow-y-auto px-3" aria-label="التنقل الرئيسي">
          {NAV.map(({ to, label, icon: Icon, ...rest }) => (
            <NavLink
              key={to}
              to={to}
              end={"end" in rest}
              className={({ isActive }) =>
                cx(
                  "mx-0.5 flex min-h-12 items-center gap-3 rounded-xl px-3 text-sm transition-colors focus-visible:outline-offset-0",
                  isActive ? "bg-rail-active font-semibold text-white" : "hover:bg-white/8 hover:text-white",
                )
              }
            >
              <Icon className="size-5 shrink-0" aria-hidden />
              <span className="flex-1">{label}</span>
              {to === "/inbox" && (
                <QuietBoundary>
                  <UnreadBadge className="rounded-full bg-pine px-2 text-xs leading-5" />
                </QuietBoundary>
              )}
            </NavLink>
          ))}
        </nav>
        <div className="border-t border-white/12 p-4">
          <p className="mb-1 truncate px-2 text-start text-xs" dir="ltr" title={email}>
            {email}
          </p>
          <ThemeRailButton />
          <button
            type="button"
            onClick={() => void signOut()}
            className="flex min-h-11 w-full items-center gap-2 rounded-xl px-2 text-sm hover:bg-white/8 hover:text-white"
          >
            <LogOut className="size-[18px]" aria-hidden />
            تسجيل الخروج
          </button>
        </div>
      </aside>

      <div className={cx("min-w-0 flex-1", isInbox && "flex h-dvh flex-col")}>
        <QuietBoundary fallback={<LastStrip />}>
          <TestModeBanner />
        </QuietBoundary>
        <main
          id="main-content"
          tabIndex={-1}
          className={cx(
            "mx-auto w-full focus:outline-none",
            // the chats page fills the screen edge to edge, as WhatsApp does
            isInbox ? "min-h-0 flex-1" : "max-w-6xl px-4 pb-[calc(6rem+env(safe-area-inset-bottom))] sm:px-6 lg:px-8 lg:pb-12",
          )}
        >
          <ErrorBoundary resetKey={loc.pathname} gutter={isInbox}>
            <Outlet />
          </ErrorBoundary>
        </main>
      </div>

      {/* Phone tab bar */}
      <nav
        aria-label="التنقل الرئيسي"
        className={cx(
          "pb-safe fixed inset-x-0 bottom-0 z-40 border-t border-line bg-surface lg:hidden",
          inChat && "hidden",
        )}
      >
        <div className="grid grid-cols-6">
          {NAV.map(({ to, label, icon: Icon, ...rest }) => (
            <NavLink
              key={to}
              to={to}
              end={"end" in rest}
              className={({ isActive }) =>
                cx(
                  "relative flex min-h-16 flex-col items-center justify-center gap-1 text-xs leading-5 font-medium focus-visible:outline-offset-[-3px] min-[360px]:text-[13px]",
                  isActive ? "font-semibold text-pine" : "text-muted",
                )
              }
            >
              {({ isActive }) => (
                <>
                  <span
                    className={cx(
                      "flex h-7 w-10 items-center justify-center rounded-full transition-colors sm:w-12",
                      isActive && "bg-pine-soft",
                    )}
                  >
                    <Icon className="size-[21px]" aria-hidden strokeWidth={isActive ? 2.2 : 1.8} />
                  </span>
                  <span className="whitespace-nowrap">{label}</span>
                  {to === "/inbox" && (
                    <QuietBoundary>
                      <UnreadBadge className="absolute top-1 start-[calc(50%+4px)] min-w-5 rounded-full border border-surface bg-pine px-1 text-center text-[10px] leading-4" />
                    </QuietBoundary>
                  )}
                </>
              )}
            </NavLink>
          ))}
        </div>
      </nav>
    </div>
  );
}

/**
 * The whole app for a "محادثات فقط" account: the inbox and nothing else.
 * No tab bar (there is nowhere else to go): a slim header with whose guests these are, and sign-out.
 * Without a linked owner the account sees nothing, and says so.
 */
/** The slim header of a "محادثات فقط" account: name, whose guests, sign out. */
export function InboxOnlyHeader({ className }: { className?: string }) {
  const { email, assignee } = useSession();
  const { signOut } = useBackend().useAuthActions();
  return (
    <header className={cx("border-b border-line bg-surface", className)}>
      <div className="flex items-center gap-3 px-4 py-2.5 lg:px-5">
        <Wordmark className="text-[30px]" />
        <div className="min-w-0 flex-1 border-s border-line ps-3">
          <p className="text-[13px] leading-5 text-muted">محادثات فقط</p>
          <p className="truncate text-[15px] leading-5 font-semibold text-ink">{assignee ? `ضيوف ${assignee.name}` : "لم يُربط بمسؤول"}</p>
        </div>
        <ThemeIconButton />
        <button
          type="button"
          onClick={() => void signOut()}
          title={email}
          className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl px-2.5 text-[14px] text-ink-2 hover:bg-sunk"
        >
          <LogOut className="size-[18px]" aria-hidden />
          خروج
        </button>
      </div>
    </header>
  );
}

export function InboxShell() {
  const { assignee } = useSession();
  const loc = useLocation();
  const inChat = /^\/inbox\/[^/]+/.test(loc.pathname);
  return (
    <div className="flex h-dvh flex-col">
      <QuietBoundary fallback={<LastStrip />}>
        <InboxTestStrip />
      </QuietBoundary>
      <InboxOnlyHeader className={cx(inChat && "hidden lg:block")} />
      <main className="min-h-0 w-full flex-1">
        <ErrorBoundary resetKey={loc.pathname} gutter>
          {assignee ? (
            <Outlet />
          ) : (
            <div className="px-4">
              <EmptyState
                icon={<UserX className="size-6" />}
                title="حسابك غير مربوط بمسؤول بعد"
                text="ترى هنا محادثات الضيوف الذين يتولاهم المسؤول المربوط بحسابك. اطلب من المنظّم ربط بريدك بأحد المسؤولين في الإعدادات، ثم أعد فتح الصفحة."
              />
            </div>
          )}
        </ErrorBoundary>
      </main>
    </div>
  );
}
