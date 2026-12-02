import { useState } from "react";
import { ShieldAlert } from "lucide-react";
import { useBackend } from "../backend/context";
import { Wordmark } from "../components/AppShell";
import { Button } from "../components/ui";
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
    <div className="flex min-h-dvh flex-col items-center justify-center px-5 py-10">
      <div className="w-full max-w-sm">
        <div className="mb-10 text-center">
          <Wordmark className="text-[64px]" />
          <div className="mx-auto mt-5 flex w-40 items-center gap-2" aria-hidden>
            <span className="h-px flex-1 bg-brass/50" />
            <span className="size-1.5 rotate-45 bg-brass" />
            <span className="h-px flex-1 bg-brass/50" />
          </div>
          <p className="mt-4 text-[16px] text-ink-2">دعوات حفل التقاعد</p>
          <p className="text-[14px] text-muted">الجمعة 18 ديسمبر 2026</p>
        </div>
        {children}
      </div>
    </div>
  );
}

export function SignIn() {
  const { signInWithGoogle, signInError } = useBackend().useAuthActions();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  return (
    <Frame>
      <div className="rounded-sheet border border-line bg-surface p-6 text-center">
        <p className="text-[17px] font-semibold">تسجيل الدخول</p>
        <p className="mt-1 text-[14px] text-muted">للمنظّمين ومساعديهم فقط.</p>
        {signInError && (
          <p role="alert" className="mt-4 rounded-xl bg-no-soft px-3 py-2.5 text-[14px] leading-6 text-no">
            {signInError}
          </p>
        )}
        <Button
          variant="secondary"
          size="lg"
          className="mt-5 w-full"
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
      <div className="rounded-sheet border border-no/25 bg-surface p-6 text-center">
        <span className="mx-auto mb-3 flex size-12 items-center justify-center rounded-2xl bg-no-soft text-no">
          <ShieldAlert className="size-6" aria-hidden />
        </span>
        <p className="text-[17px] font-semibold">هذا البريد غير مصرّح له</p>
        {email && (
          <p className="mt-1 truncate text-[14px] text-muted" dir="ltr">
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
