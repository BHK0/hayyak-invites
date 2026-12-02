import { Component, useCallback, useEffect, useState, type ReactNode } from "react";
import { RefreshCw } from "lucide-react";
import { useBackend } from "../backend/context";
import { AUTH_GRACE_MS } from "../backend/authIntent";
import { isOutdatedClientError, isSignedOutError } from "../lib/errors";
import { Button, ErrorState, ListSkeleton } from "./ui";

type Kind = "auth" | "outdated" | "other";

function kindOf(e: Error): Kind {
  if (isSignedOutError(e)) return "auth";
  if (isOutdatedClientError(e)) return "outdated";
  return "other";
}

/** Catches a render error and hands it up; the wrapper decides what to show and when to try again. */
class Catcher extends Component<{ children: ReactNode; onError: (e: Error) => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: Error) {
    this.props.onError(error);
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

/** How often a "not signed in" screen quietly tries again while the session comes back. */
const AUTH_RETRY_MS = 1200;
/** After a retry renders without error for this long, the "not signed in" episode is over. */
const AUTH_SETTLE_MS = 3000;

/**
 * Error boundary for a screen. A retry remounts the screen, which drops its query subscriptions
 * and makes fresh ones, so it can really recover (re-rendering alone would throw the same error).
 *
 * - "Not signed in" from the server is treated as a passing state (token refresh, reconnect after
 *   the phone slept): a loading skeleton shows and the screen is retried every ~1 s and as soon as
 *   the session is confirmed again. If the session has not come back within AUTH_GRACE_MS the
 *   person is signed out and sees the sign-in screen. The red card never shows for it.
 * - An old build calling functions the server no longer has: "تم تحديث التطبيق" with a reload button.
 * - Anything else: the error card. It retries by itself when the page becomes visible again or the
 *   network returns, on route change, and from its "إعادة المحاولة" button.
 */
export function ErrorBoundary({
  children,
  resetKey,
  gutter = false,
}: {
  children: ReactNode;
  resetKey?: string;
  /** the screen sits edge to edge on phones (the inbox): give the fallbacks the usual side margin */
  gutter?: boolean;
}) {
  const backend = useBackend();
  const authReady = backend.useAuthReady();
  const { signOut } = backend.useAuthActions();

  const [error, setError] = useState<Error | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [authSince, setAuthSince] = useState<number | null>(null);
  const [prevKey, setPrevKey] = useState(resetKey);
  const [prevReady, setPrevReady] = useState(authReady);

  const retry = useCallback(() => {
    setError(null);
    setAttempt((n) => n + 1);
  }, []);

  // a new route starts clean
  if (prevKey !== resetKey) {
    setPrevKey(resetKey);
    setAuthSince(null);
    if (error) retry();
  }
  // the session is confirmed again: retry a "not signed in" screen at once
  if (prevReady !== authReady) {
    setPrevReady(authReady);
    if (authReady && error && kindOf(error) === "auth") retry();
  }

  const kind = error ? kindOf(error) : null;

  const onError = useCallback((e: Error) => {
    setError(e);
    if (isSignedOutError(e)) setAuthSince((t) => t ?? Date.now());
  }, []);

  // "not signed in": try again shortly, and give up (sign-in screen) after the grace period
  useEffect(() => {
    if (kind !== "auth" || authSince === null) return;
    if (Date.now() - authSince >= AUTH_GRACE_MS) {
      void signOut();
      return;
    }
    const t = setTimeout(retry, AUTH_RETRY_MS);
    return () => clearTimeout(t);
  }, [kind, authSince, attempt, retry, signOut]);

  // a retry that holds for a few seconds ends the "not signed in" episode
  useEffect(() => {
    if (error || authSince === null) return;
    const t = setTimeout(() => setAuthSince(null), AUTH_SETTLE_MS);
    return () => clearTimeout(t);
  }, [error, authSince, attempt]);

  // any other error: coming back to the page or back online is a good moment to try again
  useEffect(() => {
    if (kind !== "other") return;
    const onVisible = () => document.visibilityState === "visible" && retry();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", retry);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", retry);
    };
  }, [kind, retry]);

  if (error) {
    const msg = /[؀-ۿ]/.test(error.message) ? error.message : "حدث خطأ أثناء جلب البيانات من الخادم.";
    return (
      <div className={gutter ? "px-4 lg:px-0" : undefined}>
        {kind === "auth" ? (
          <ReconnectingState />
        ) : kind === "outdated" ? (
          <OutdatedState />
        ) : (
          <ErrorState text={msg} onRetry={retry} />
        )}
      </div>
    );
  }
  return (
    <Catcher key={attempt} onError={onError}>
      {children}
    </Catcher>
  );
}

/**
 * For small pieces outside a screen (the test-mode strip, the unread count): on any error show
 * the fallback (nothing by default) and try again a moment later, so a passing failure never takes the whole app down.
 */
export function QuietBoundary({ children, fallback = null }: { children: ReactNode; fallback?: ReactNode }) {
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!failed) return;
    const t = setTimeout(() => {
      setFailed(false);
      setAttempt((n) => n + 1);
    }, 2000);
    return () => clearTimeout(t);
  }, [failed]);
  if (failed) return fallback;
  return (
    <Catcher key={attempt} onError={() => setFailed(true)}>
      {children}
    </Catcher>
  );
}

/** The screen's place while the session comes back: the usual loading look, nothing alarming. */
function ReconnectingState() {
  return (
    <div className="pt-6" role="status">
      <span className="sr-only">جارٍ استعادة الاتصال…</span>
      <div className="skeleton mb-5 h-7 w-40 rounded-lg" />
      <ListSkeleton rows={5} />
    </div>
  );
}

/** This tab runs an older build than the server: only a reload helps. */
function OutdatedState() {
  return (
    <div className="mt-6 flex flex-col items-center rounded-card border border-pine/20 bg-pine-soft/60 px-6 py-10 text-center">
      <RefreshCw className="mb-3 size-7 text-pine" aria-hidden />
      <p className="text-[16px] font-semibold text-ink">تم تحديث التطبيق</p>
      <p className="mt-1 max-w-sm text-[14px] text-ink-2">صدرت نسخة أحدث من التطبيق. أعد التحميل لمتابعة العمل.</p>
      <Button className="mt-4" onClick={() => window.location.reload()}>
        <RefreshCw className="size-4" aria-hidden />
        أعد التحميل
      </Button>
    </div>
  );
}
