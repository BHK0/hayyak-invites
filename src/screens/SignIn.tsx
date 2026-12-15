import { useState } from "react";
import { CalendarDays, Mail, ShieldAlert } from "lucide-react";
import { useBackend } from "../backend/context";
import { Wordmark } from "../components/AppShell";
import { Button } from "../components/ui";
import { ThemeIconButton } from "../components/ThemeToggle";
import { useToast } from "../components/toast";

function GoogleMark() {
  return (
    <svg viewBox="0 0 48 48" className="size-5" aria-hidden>
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </svg>
  );
}

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <main className="grid min-h-dvh place-items-center px-4 py-6 sm:px-8">
      <div className="grid w-full max-w-4xl overflow-hidden rounded-sheet border border-line bg-surface md:grid-cols-2">
        <div className="relative isolate flex flex-col justify-center overflow-hidden bg-rail px-6 py-8 text-white sm:p-8 md:min-h-96">
          <Mail className="pointer-events-none absolute -end-8 -bottom-10 size-56 -rotate-12 text-white/7 md:size-64" strokeWidth={0.75} aria-hidden />
          <div className="flex items-center gap-3">
            <img src="/favicon.svg" alt="" width="48" height="48" className="size-12 rounded-xl" />
            <Wordmark className="text-5xl text-white" />
          </div>
          <p className="mt-4 text-2xl font-semibold md:mt-8 md:text-3xl">دعوات حفل التقاعد</p>
          <time dateTime="2026-12-18" className="mt-2 inline-flex items-center gap-2 text-sm text-rail-text">
            <CalendarDays className="size-4" aria-hidden />
            الجمعة 18 ديسمبر 2026
          </time>
        </div>
        <div className="relative flex min-w-0 flex-col justify-center p-6 sm:p-8">
          <ThemeIconButton className="absolute top-3 end-3" />
          {children}
        </div>
      </div>
    </main>
  );
}

export function SignIn() {
  const { signInWithGoogle, signInError } = useBackend().useAuthActions();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  return (
    <Frame>
      <div>
        <h1 className="page-title">تسجيل الدخول</h1>
        <p className="mt-2 text-sm text-muted">للمنظّمين ومساعديهم فقط.</p>
        {signInError && (
          <p role="alert" className="mt-4 rounded-xl bg-no-soft px-3 py-2.5 text-[14px] leading-6 text-no">
            {signInError}
          </p>
        )}
        <Button
          variant="secondary"
          size="lg"
          className="mt-6 w-full"
          busy={busy}
          icon={<GoogleMark />}
          onClick={async () => {
            setBusy(true);
            try {
              await signInWithGoogle();
            } catch (e) {
              toast.error(e);
              setBusy(false);
            }
          }}
        >
          الدخول بحساب Google
        </Button>
      </div>
    </Frame>
  );
}

export function NotAllowed({ email }: { email?: string }) {
  const { signOut } = useBackend().useAuthActions();
  return (
    <Frame>
      <div>
        <span className="mb-3 flex size-12 items-center justify-center rounded-full bg-no-soft text-no">
          <ShieldAlert className="size-6" aria-hidden />
        </span>
        <h1 className="text-2xl leading-8 font-bold">هذا البريد غير مصرّح له</h1>
        {email && (
          <p className="mt-1 text-right text-sm break-all text-muted" dir="ltr">
            {email}
          </p>
        )}
        <p className="mt-3 text-[14px] leading-6 text-ink-2">
          اطلب من المنظّم إضافة بريدك في الإعدادات، ثم سجّل الدخول من جديد.
        </p>
        <Button variant="secondary" className="mt-5 w-full" onClick={() => void signOut()}>
          تسجيل الخروج
        </Button>
      </div>
    </Frame>
  );
}
