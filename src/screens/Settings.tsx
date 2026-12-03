import { useEffect, useState, type ReactNode } from "react";
import { AlertTriangle, FlaskConical, Info, Link2, LogOut, OctagonAlert, Pencil, Plus, RefreshCw, ShieldCheck, Trash2 } from "lucide-react";
import { useBackend, useSession } from "../backend/context";
import { Avatar, Badge, Button, ConfirmSheet, EmailText, Field, IconButton, PageHeader, Panel, Sheet, Spinner, Switch } from "../components/ui";
import { useRun, useToast } from "../components/toast";
import { cx, formatAgo, formatDateTime } from "../lib/format";
import type { AccountEvent, AllowedEmail, Assignee, AuditEntry, DryRunResult, Role, Settings, TestRecipient } from "../lib/types";
import { campaignsText, guestsText, messagesText } from "../lib/arabic";
import type { Tone } from "../lib/labels";

/** Same number as MAX_ALLOWED_EMAILS in convex/lib/access.ts (the server enforces it). */
const MAX_EMAILS = 12;

const OFF_PHRASE = "إيقاف وضع التجربة";

function Section({ id, title, sub, children, aside }: { id?: string; title: string; sub?: ReactNode; children: ReactNode; aside?: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-20">
      <div className="mb-2 flex items-end justify-between gap-3 px-1">
        <div className="min-w-0">
          <h2 className="text-[17px] font-bold">{title}</h2>
          {sub && <p className="text-[13px] leading-5 text-muted">{sub}</p>}
        </div>
        {aside}
      </div>
      {children}
    </section>
  );
}

export function SettingsScreen() {
  const { isAdmin, email } = useSession();
  const { signOut } = useBackend().useAuthActions();
  useEffect(() => {
    if (window.location.hash) document.getElementById(window.location.hash.slice(1))?.scrollIntoView();
  }, []);

  return (
    <>
      <PageHeader title="الإعدادات" />
      <div className="space-y-8">
        <TestModeSection />
        {isAdmin && <StartFreshSection />}
        {isAdmin && <AccountEventsSection />}
        <EmailsSection />
        {isAdmin && <AssigneesSection />}
        {isAdmin && <AutoReplySection />}
        {isAdmin && <SheetSection />}
        {isAdmin && <AuditSection />}
        <Section title="حسابك">
          <Panel className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
            <div className="min-w-0 flex-1">
              <EmailText email={email} className="text-[15px] font-medium" />
              <p className="text-[13px] text-muted">{isAdmin ? "مشرف" : "مساعد"}</p>
            </div>
            <Button variant="secondary" className="w-full sm:w-auto" icon={<LogOut className="size-[18px]" />} onClick={() => void signOut()}>
              تسجيل الخروج
            </Button>
          </Panel>
          {!isAdmin && (
            <p className="mt-3 flex items-start gap-2 px-1 text-[13px] leading-5 text-muted">
              <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
              بقية الإعدادات للمشرف فقط.
            </p>
          )}
        </Section>
      </div>
    </>
  );
}

/* ---------- Test mode ---------- */

function TestModeSection() {
  const b = useBackend();
  const { isAdmin } = useSession();
  const s = b.useSettings();
  const { setTestMode } = b.useSettingsActions();
  const { run, busy } = useRun();
  const toast = useToast();
  const [askOff, setAskOff] = useState(false);
  const [askOn, setAskOn] = useState(false);
  const settling = s?.testMode ? (s.testModeSettling ?? 0) : 0;
  const lastDigits = s?.testRecipientMasked?.match(/(\d{2,4})\s*$/)?.[1];

  return (
    <Section title="وضع التجربة">
      <Panel className={cx("p-4", s?.testMode && "border-brass/50")}>
        {s === undefined ? (
          <Spinner />
        ) : (
          <div className="flex items-start gap-3">
            <span className={cx("flex size-10 shrink-0 items-center justify-center rounded-xl", s.testMode ? "bg-brass-soft text-brass" : "bg-ok-soft text-ok")}>
              {s.testMode ? <FlaskConical className="size-5" /> : <ShieldCheck className="size-5" />}
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[16px] font-semibold">
                {!s.testMode ? "متوقف: الرسائل تصل إلى الضيوف" : settling ? "جارٍ التفعيل" : "مفعّل"}
              </p>
              <p className="mt-0.5 text-[14px] leading-6 text-ink-2">
                {s.testMode ? (
                  <>
                    لا تُرسل أي رسالة إلا إلى أرقام التجربة، وأي رسالة لغيرها تُحجب وتظهر «محجوبة». ما يُرسل في وضع التجربة لا يدخل في أعداد الدعوات ولا الردود.
                  </>
                ) : (
                  "كل الرسائل تُرسل فعلًا إلى أرقام الضيوف."
                )}
              </p>
            </div>
            {isAdmin && (
              <Switch
                label="وضع التجربة"
                checked={s.testMode}
                disabled={busy === "on"}
                onChange={(v) => (v ? setAskOn(true) : setAskOff(true))}
              />
            )}
          </div>
        )}
        {settling > 0 && (
          <p role="status" className="mt-3 flex items-start gap-2 rounded-lg bg-warn-soft px-3 py-2.5 text-[14px] leading-6 text-warn">
            <Spinner className="mt-1 size-4 shrink-0 text-warn" />
            <span>
              جارٍ التفعيل: {messagesText(settling)} أُذن بإرسالها قبل التفعيل، وقد تكون في الطريق ولا يمكن إيقافها. يكتمل خلال دقائق.
            </span>
          </p>
        )}
        {s && <TestNumbers s={s} lastDigits={lastDigits} />}
      </Panel>
      <ConfirmSheet
        open={askOff}
        onClose={() => setAskOff(false)}
        title="إيقاف وضع التجربة؟"
        danger
        phrase={OFF_PHRASE}
        confirmLabel="إيقاف وضع التجربة"
        text={
          <div className="space-y-2">
            <p className="flex items-start gap-2 rounded-xl bg-no-soft px-3 py-2.5 font-medium text-no">
              <OctagonAlert className="mt-1 size-5 shrink-0" aria-hidden />
              بعد الإيقاف تصل الرسائل إلى الضيوف الحقيقيين، ولا يمكن استرجاع ما أُرسل.
            </p>
            <p>تأكد أن القوالب معتمدة، والمستلمين صحيحون، والإرسال التجريبي نجح. يُسجَّل هذا التغيير باسمك في سجل العمليات.</p>
          </div>
        }
        onConfirm={(typed) => run("off", () => setTestMode(false, typed), "أُوقف وضع التجربة")}
      />
      <ConfirmSheet
        open={askOn}
        onClose={() => setAskOn(false)}
        title="تفعيل وضع التجربة؟"
        confirmLabel="تفعيل وضع التجربة"
        text={
          <div className="space-y-2">
            <p>تتوقف كل الحملات الجارية فورًا، ولا يُرسل بعدها شيء إلا إلى رقم التجربة.</p>
            <p className="rounded-xl bg-warn-soft px-3 py-2.5 text-warn">
              الرسائل التي أُذن بإرسالها قبل لحظة التفعيل قد تكون في الطريق، ولا يمكن إيقافها ولا استرجاعها.
            </p>
          </div>
        }
        onConfirm={async () => {
          const r = await run("on", () => setTestMode(true));
          const bits = [
            r.pausedCampaigns ? `أُوقفت ${campaignsText(r.pausedCampaigns)}` : "",
            r.cancelledMessages ? `أُلغيت ${messagesText(r.cancelledMessages)}` : "",
          ].filter(Boolean);
          const inFlight = r.inFlight
            ? ` ${messagesText(r.inFlight)} أُذن بإرسالها قبل التفعيل وقد تكون في الطريق.`
            : "";
          toast.ok(`فُعّل وضع التجربة${bits.length ? `. ${bits.join("، ")}.` : "."}${inFlight}`);
        }}
      />
    </Section>
  );
}

/** The numbers that may receive messages while test mode is on: the permanent one plus up to four added by an admin. */
function TestNumbers({ s, lastDigits }: { s: Settings; lastDigits?: string }) {
  const { isAdmin } = useSession();
  const a = useBackend().useSettingsActions();
  const { run, busy } = useRun();
  const toast = useToast();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<TestRecipient | null>(null);
  const [phone, setPhone] = useState("");
  const [name, setName] = useState("");
  const [touched, setTouched] = useState(false);
  const [remove, setRemove] = useState<TestRecipient | null>(null);
  const extras = s.extraTestRecipients ?? [];
  const max = s.maxTestRecipients ?? 5;
  const count = 1 + extras.length;
  const digits = phone.replace(/[^0-9٠-٩]/g, "");
  const phoneOk = digits.length >= 9 && digits.length <= 14;

  const startEdit = (r: TestRecipient) => {
    setPhone(r.local);
    setName(r.realGuest ? "" : (r.guestName ?? ""));
    setTouched(false);
    setEditing(r);
  };
  const close = () => {
    setAdding(false);
    setEditing(null);
    setPhone("");
    setName("");
    setTouched(false);
  };
  const save = async () => {
    setTouched(true);
    if (!phoneOk) return;
    try {
      if (editing) {
        const samePhone = phone.trim() === editing.local;
        const typedName = name.trim();
        const sameName = editing.realGuest || !typedName || typedName === (editing.guestName ?? "");
        if (!samePhone || !sameName) {
          const r = await run("addTest", () =>
            a.updateTestRecipient(editing.phone, { newPhone: samePhone ? undefined : phone.trim(), name: typedName || undefined }),
          );
          toast.ok(r.realGuest && !samePhone ? "حُفظ التعديل. هذا الرقم لضيف في القائمة، وردوده في التجربة لا تُحسب." : "حُفظ التعديل");
        }
        close();
        return;
      }
      const r = await run("addTest", () => a.addTestRecipient(phone.trim(), name.trim() || undefined));
      toast.ok(r.realGuest ? "أُضيف رقم التجربة. هذا الرقم لضيف في القائمة، وردوده في التجربة لا تُحسب." : "أُضيف رقم التجربة");
      close();
    } catch {
      /* toast shown */
    }
  };

  return (
    <div className="mt-4 border-t border-line pt-3">
      <div className="flex items-center justify-between gap-3">
        <p className="text-[14px] font-semibold">أرقام التجربة</p>
        <span className="text-[13px] text-muted tabular-nums">
          {count}/{max}
        </span>
      </div>
      <ul className="mt-1 divide-y divide-line">
        <li className="flex min-h-11 items-center gap-3 py-2">
          <span className="min-w-0 flex-1 text-[15px]">
            الرقم الدائم
            {lastDigits && <span className="text-muted"> (المنتهي بـ {lastDigits})</span>}
          </span>
          <Badge tone="brass">ثابت</Badge>
        </li>
        {extras.map((r) => (
          <li key={r.phone} className="flex min-h-11 items-center gap-3 py-1">
            <span className="min-w-0 flex-1">
              <span className="block text-[15px] tabular-nums" dir="ltr" style={{ textAlign: "right" }}>
                {r.local}
              </span>
              {r.guestName && (
                <span className="block truncate text-[13px] text-muted">
                  {r.guestName}
                  {r.realGuest && " · ضيف في القائمة"}
                </span>
              )}
            </span>
            {isAdmin && (
              <>
                <IconButton label={`تعديل ${r.local}`} onClick={() => startEdit(r)}>
                  <Pencil className="size-5" />
                </IconButton>
                <IconButton label={`إزالة ${r.local}`} tone="danger" onClick={() => setRemove(r)}>
                  <Trash2 className="size-5" />
                </IconButton>
              </>
            )}
          </li>
        ))}
      </ul>
      {isAdmin && (
        <div className="mt-2">
          <Button
            variant="secondary"
            className="w-full sm:w-auto"
            disabled={count >= max}
            icon={<Plus className="size-[18px]" />}
            onClick={() => setAdding(true)}
          >
            إضافة رقم تجربة
          </Button>
          {count >= max && <p className="hint">وصلت إلى الحد الأقصى. أزل رقمًا لإضافة غيره.</p>}
        </div>
      )}
      <Sheet
        open={adding || !!editing}
        onClose={close}
        title={editing ? "تعديل رقم التجربة" : "إضافة رقم تجربة"}
        footer={
          <div className="flex gap-2">
            <Button className="flex-1" busy={busy === "addTest"} onClick={save}>
              {editing ? "حفظ" : "إضافة"}
            </Button>
            <Button variant="secondary" onClick={close}>
              إلغاء
            </Button>
          </div>
        }
      >
        <div className="space-y-5">
          <p className="text-[14px] leading-6 text-ink-2">
            يستقبل هذا الرقم رسائل التجربة ما دام وضع التجربة مفعّلًا. تأكد أن صاحبه يعلم أنها تجربة.
          </p>
          <Field label="رقم الجوال" error={touched && !phoneOk ? "اكتب رقم جوال سعودي، مثل 05XXXXXXXX." : null}>
            {(id) => (
              <input
                id={id}
                type="tel"
                inputMode="tel"
                dir="ltr"
                className="field text-left"
                placeholder="05XXXXXXXX"
                value={phone}
                onChange={(ev) => setPhone(ev.target.value)}
                autoComplete="off"
              />
            )}
          </Field>
          {editing?.realGuest && phone.trim() === editing.local ? (
            <p className="flex items-start gap-2 text-[14px] leading-6 text-ink-2">
              <Info className="mt-1 size-4 shrink-0 text-muted" aria-hidden />
              <span>هذا الرقم لضيف في القائمة ({editing.guestName}). عدّل اسمه من صفحة الضيوف.</span>
            </p>
          ) : (
            <Field label="الاسم في الرسالة (اختياري)" hint={editing?.realGuest ? "يُستخدم إن لم يكن الرقم الجديد لضيف في القائمة." : undefined}>
              {(id) => <input id={id} className="field" placeholder="مثال: أبو محمد" value={name} onChange={(ev) => setName(ev.target.value)} maxLength={80} />}
            </Field>
          )}
        </div>
      </Sheet>
      <ConfirmSheet
        open={!!remove}
        onClose={() => setRemove(null)}
        title="إزالة رقم التجربة؟"
        danger
        confirmLabel="إزالة"
        text={<>لن تصل رسائل التجربة إلى {remove?.local} بعد الآن.</>}
        onConfirm={async () => {
          if (remove) await run("removeTest", () => a.removeTestRecipient(remove.phone), "أُزيل رقم التجربة");
        }}
      />
    </div>
  );
}

/* ---------- Start fresh ---------- */

const DELETE_ALL_PHRASE = "حذف كل الرسائل";

function StartFreshSection() {
  const b = useBackend();
  const preview = b.useDeleteAllPreview(true);
  const { deleteAll } = b.useInboxActions();
  const { run } = useRun();
  const toast = useToast();
  const [ask, setAsk] = useState(false);
  const nothing = !!preview && preview.conversations === 0 && preview.testCampaigns === 0;

  return (
    <Section title="بداية جديدة" sub="احذف رسائل التجربة قبل الإرسال الحقيقي. قائمة الضيوف وردودهم الحقيقية لا تتغير.">
      <Panel className="p-4">
        {preview === undefined ? (
          <Spinner />
        ) : (
          <>
            <p className="text-[15px] leading-7 text-ink-2">
              {nothing ? (
                "لا شيء للحذف."
              ) : (
                <>
                  سيُحذف: <span className="font-semibold text-ink tabular-nums">{preview.conversations}</span> محادثة (
                  <span className="tabular-nums">{preview.messages}</span> رسالة) و
                  <span className="font-semibold text-ink tabular-nums">{preview.testCampaigns}</span> حملة تجربة.
                </>
              )}
            </p>
            {preview.kept > 0 && (
              <p className="mt-2 flex items-start gap-2 rounded-lg bg-info-soft px-3 py-2 text-[13px] leading-5 text-info">
                <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
                <span>
                  تبقى <span className="tabular-nums">{preview.kept}</span> محادثة: فيها قالب أُرسل لضيف حقيقي أو رسالة قيد الإرسال، وحفظها يمنع
                  الإرسال له مرتين.
                </span>
              </p>
            )}
            <Button
              variant="danger"
              className="mt-3 w-full sm:w-auto"
              disabled={nothing}
              icon={<Trash2 className="size-[18px]" />}
              onClick={() => setAsk(true)}
            >
              حذف كل الرسائل
            </Button>
          </>
        )}
      </Panel>
      <ConfirmSheet
        open={ask}
        onClose={() => setAsk(false)}
        title="حذف كل الرسائل؟"
        danger
        phrase={DELETE_ALL_PHRASE}
        confirmLabel="حذف"
        text={
          <div className="space-y-2">
            <p className="flex items-start gap-2 rounded-xl bg-no-soft px-3 py-2.5 font-medium text-no">
              <OctagonAlert className="mt-1 size-5 shrink-0" aria-hidden />
              تُحذف المحادثات ورسائلها وحملات التجربة نهائيًا، ولا يمكن استرجاعها.
            </p>
            <p>لا يُحذف شيء من واتساب نفسه: الرسائل تبقى في جوالات من استلمها.</p>
          </div>
        }
        onConfirm={async (typed) => {
          const r = await run("fresh", () => deleteAll(typed));
          toast.ok(`حُذفت ${r.conversations} محادثة و${r.campaigns} حملة تجربة${r.kept ? `، وبقيت ${r.kept}` : ""}`);
        }}
      />
    </Section>
  );
}

/* ---------- Account events ---------- */

const SEVERITY: Record<AccountEvent["severity"], { icon: typeof Info; tone: string }> = {
  info: { icon: Info, tone: "bg-info-soft text-info" },
  warning: { icon: AlertTriangle, tone: "bg-warn-soft text-warn" },
  critical: { icon: OctagonAlert, tone: "bg-no-soft text-no" },
};

const NAME_STATUS: Record<string, { label: string; tone: Tone }> = {
  APPROVED: { label: "معتمد", tone: "ok" },
  AVAILABLE_WITHOUT_REVIEW: { label: "متاح", tone: "ok" },
  PENDING_REVIEW: { label: "قيد المراجعة", tone: "info" },
  DECLINED: { label: "مرفوض", tone: "no" },
  EXPIRED: { label: "منتهٍ", tone: "no" },
  NONE: { label: "لا يوجد", tone: "wait" },
};
const PHONE_QUALITY: Record<string, { label: string; tone: Tone }> = {
  GREEN: { label: "عالية", tone: "ok" },
  YELLOW: { label: "متوسطة", tone: "warn" },
  RED: { label: "منخفضة", tone: "no" },
  UNKNOWN: { label: "غير معروفة", tone: "wait" },
};

function PhoneStatus() {
  const s = useBackend().useSettings();
  if (!s) return null;
  const p = s.phone;
  if (!p)
    return <p className="border-b border-line px-4 py-3 text-[14px] text-muted">لم تُقرأ حالة الرقم من واتساب بعد. تُحدَّث كل 30 دقيقة.</p>;
  const name = p.nameStatus ? (NAME_STATUS[p.nameStatus] ?? { label: p.nameStatus, tone: "wait" as Tone }) : null;
  const q = p.qualityRating ? (PHONE_QUALITY[p.qualityRating] ?? { label: p.qualityRating, tone: "wait" as Tone }) : null;
  return (
    <dl className="divide-y divide-line border-b border-line text-[14px]">
      <Row label="اسم العرض">
        <span className="flex flex-wrap items-center justify-end gap-2">
          <span className="font-medium">{p.verifiedName ?? "غير معروف"}</span>
          {name && <Badge tone={name.tone}>{name.label}</Badge>}
        </span>
      </Row>
      <Row label="جودة الرقم">{q ? <Badge tone={q.tone} dot>{q.label}</Badge> : "غير معروفة"}</Row>
      {p.error && (
        <Row label="آخر قراءة">
          <span className="text-no" dir="auto">
            {p.error}
          </span>
        </Row>
      )}
      {p.checkedAt && <p className="px-4 py-2 text-[12px] text-muted">آخر فحص {formatAgo(p.checkedAt)}</p>}
    </dl>
  );
}

function AccountEventsSection() {
  const events = useBackend().useAccountEvents(true);
  return (
    <Section id="account" title="حساب واتساب" sub="حالة الرقم وما تبلغ به واتساب: اسم العرض، الجودة، والتنبيهات.">
      <Panel>
        <PhoneStatus />
        {events === undefined ? (
          <div className="p-4">
            <Spinner />
          </div>
        ) : events.length === 0 ? (
          <p className="px-4 py-5 text-[14px] text-muted">لا تنبيهات من واتساب.</p>
        ) : (
          <ul className="divide-y divide-line">
            {events.map((e) => {
              const S = SEVERITY[e.severity] ?? SEVERITY.info;
              const Icon = S.icon;
              return (
                <li key={e._id} className="flex items-start gap-3 px-4 py-3">
                  <span className={cx("flex size-9 shrink-0 items-center justify-center rounded-lg", S.tone)}>
                    <Icon className="size-[18px]" aria-hidden />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-[15px] font-medium">{e.title}</p>
                    {e.detail && <p className="text-[14px] leading-6 text-ink-2" dir="auto">{e.detail}</p>}
                    <p className="text-[12px] text-muted">{formatAgo(e.at)}</p>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Panel>
    </Section>
  );
}

/* ---------- Allowed emails ---------- */

const ROLE_LABEL: Record<Role, string> = { admin: "مشرف", member: "مساعد", inbox: "محادثات فقط" };
const ROLE_HELP: Record<Role, string> = {
  admin: "كل شيء: الإرسال للمجموعات، القوالب، الإعدادات.",
  member: "يرد على الضيوف، ويضيف ويعدّل بياناتهم، ويرسل قالبًا لمحادثة واحدة.",
  inbox: "يرى محادثات ضيوف المسؤول المربوط ببريده فقط، ويرد عليهم بالكتابة ما دامت نافذة الـ24 ساعة مفتوحة، ولا يرسل قوالب.",
};

function EmailsSection() {
  const b = useBackend();
  const { isAdmin, email: myEmail } = useSession();
  const list = b.useAllowedEmails();
  const owners = b.useAssignees(isAdmin);
  const a = b.useSettingsActions();
  const { run } = useRun();
  const [editing, setEditing] = useState<AllowedEmail | "new" | null>(null);
  const ownerOf = (e: AllowedEmail) => e.assigneeName ?? owners?.find((o) => o.email === e.email)?.name;
  const [remove, setRemove] = useState<string | null>(null);
  const full = (list?.length ?? 0) >= MAX_EMAILS;

  return (
    <Section
      title="من يدخل التطبيق"
      sub={`${MAX_EMAILS} عنوانًا بحد أقصى.`}
      aside={list && <span className="shrink-0 text-[13px] text-muted tabular-nums">{list.length}/{MAX_EMAILS}</span>}
    >
      <Panel>
        {list === undefined ? (
          <div className="p-4">
            <Spinner />
          </div>
        ) : (
          <ul className="divide-y divide-line">
            {list.map((e) => {
              const inactive = e.active === false;
              return (
                <li key={e.email} className={cx("px-4 py-3", inactive && "bg-sunk/50")}>
                  <div className="flex items-start gap-3">
                    <div className={cx("min-w-0 flex-1", inactive && "opacity-60")}>
                      <EmailText email={e.email} className="text-[15px]" />
                      <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-muted">
                        <Badge tone={e.role === "admin" ? "pine" : e.role === "inbox" ? "info" : "wait"}>{ROLE_LABEL[e.role]}</Badge>
                        {ownerOf(e) && <span>مسؤول: {ownerOf(e)}</span>}
                        <span>{e.permanent ? "المشرف الدائم" : e.email === myEmail ? "أنت" : e.addedAt ? `أُضيف ${formatAgo(e.addedAt)}` : ""}</span>
                      </p>
                    </div>
                    {isAdmin && !e.permanent && (
                      <div className="flex shrink-0 items-center">
                        <IconButton label={`تعديل ${e.email}`} onClick={() => setEditing(e)}>
                          <Pencil className="size-[18px]" />
                        </IconButton>
                        <IconButton label={`إزالة ${e.email}`} tone="danger" onClick={() => setRemove(e.email)}>
                          <Trash2 className="size-5" />
                        </IconButton>
                      </div>
                    )}
                  </div>
                  {inactive && (
                    <p className="mt-2 text-[13px] leading-5 text-warn">لا يدخل: تجاوز الحد الأقصى ({MAX_EMAILS} عنوانًا). أزل عنوانًا آخر ليعمل.</p>
                  )}
                  {!inactive && e.role === "inbox" && owners && !ownerOf(e) && (
                    <p className="mt-2 flex items-start gap-1.5 rounded-lg bg-warn-soft px-3 py-2 text-[13px] leading-5 text-warn">
                      <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
                      لن يرى أي محادثة حتى يُربط بمسؤول (من قسم «المسؤولون» أدناه).
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {isAdmin && (
          <div className="border-t border-line p-4">
            <Button
              variant="secondary"
              className="w-full sm:w-auto"
              disabled={full}
              icon={<Plus className="size-[18px]" />}
              onClick={() => setEditing("new")}
            >
              إضافة بريد
            </Button>
            {full && <p className="hint">وصلت إلى الحد الأقصى. أزل بريدًا لإضافة غيره.</p>}
          </div>
        )}
      </Panel>
      {editing && <AccountSheet key={editing === "new" ? "new" : editing.email} account={editing} onClose={() => setEditing(null)} />}
      <ConfirmSheet
        open={!!remove}
        onClose={() => setRemove(null)}
        title="إزالة البريد؟"
        danger
        confirmLabel="إزالة"
        text={
          <>
            يفقد {remove && <EmailText email={remove} className="font-medium text-ink" />} الدخول إلى التطبيق فورًا، ويُسجَّل خروجه.
          </>
        }
        onConfirm={async () => {
          if (remove) await run("remove", () => a.removeEmail(remove), "أُزيل البريد");
        }}
      />
    </Section>
  );
}

/** Add an email, or change its account type and (for "محادثات فقط") its categories. */
function AccountSheet({ account, onClose }: { account: AllowedEmail | "new"; onClose: () => void }) {
  const a = useBackend().useSettingsActions();
  const { run, busy } = useRun();
  const isNew = account === "new";
  const [email, setEmail] = useState(isNew ? "" : account.email);
  const [role, setRole] = useState<Role>(isNew ? "member" : account.role);
  const [touched, setTouched] = useState(false);
  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());

  const save = async () => {
    setTouched(true);
    if (!emailOk) return;
    const e = email.trim().toLowerCase();
    try {
      if (isNew) await run("acct", () => a.addEmail(e, role), "أُضيف البريد");
      else await run("acct", () => a.setRole(e, role), "حُفظ التعديل");
      onClose();
    } catch {
      /* toast shown */
    }
  };

  return (
    <Sheet
      open
      onClose={onClose}
      title={isNew ? "إضافة بريد" : "تعديل الحساب"}
      footer={
        <div className="flex gap-2">
          <Button className="flex-1" busy={busy === "acct"} onClick={save}>
            {isNew ? "إضافة" : "حفظ"}
          </Button>
          <Button variant="secondary" onClick={onClose}>
            إلغاء
          </Button>
        </div>
      }
    >
      <div className="space-y-5">
        {isNew ? (
          <Field label="البريد (حساب Google)" error={touched && !emailOk ? "اكتب بريدًا إلكترونيًا صحيحًا." : null}>
            {(id) => (
              <input
                id={id}
                type="email"
                dir="ltr"
                className="field text-left"
                placeholder="name@gmail.com"
                value={email}
                onChange={(ev) => setEmail(ev.target.value)}
                autoComplete="off"
                autoCapitalize="off"
              />
            )}
          </Field>
        ) : (
          <EmailText email={email} className="text-[16px] font-medium" />
        )}

        <fieldset>
          <legend className="label">نوع الحساب</legend>
          <div role="radiogroup" className="space-y-2">
            {(["admin", "member", "inbox"] as const).map((r) => (
              <button
                key={r}
                type="button"
                role="radio"
                aria-checked={role === r}
                onClick={() => setRole(r)}
                className={cx(
                  "flex w-full items-start gap-3 rounded-xl border px-3.5 py-3 text-start transition-colors",
                  role === r ? "border-pine bg-pine-soft/50" : "border-line hover:border-line-strong",
                )}
              >
                <span
                  className={cx(
                    "mt-1 flex size-5 shrink-0 items-center justify-center rounded-full border-2",
                    role === r ? "border-pine" : "border-line-strong",
                  )}
                  aria-hidden
                >
                  {role === r && <span className="size-2.5 rounded-full bg-pine" />}
                </span>
                <span className="min-w-0">
                  <span className="block text-[15px] font-semibold">{ROLE_LABEL[r]}</span>
                  <span className="block text-[13px] leading-5 text-muted">{ROLE_HELP[r]}</span>
                </span>
              </button>
            ))}
          </div>
        </fieldset>

        {role === "inbox" && (
          <p className="rounded-lg bg-info-soft px-3 py-2.5 text-[13px] leading-5 text-info">
            بعد الإضافة اربط هذا البريد بأحد المسؤولين في قسم «المسؤولون»، وإلا فلن يرى أي محادثة.
          </p>
        )}
      </div>
    </Sheet>
  );
}

/* ---------- Owners ---------- */

/**
 * The four organisers who each look after a share of the guests. Linking an allowed email to an
 * owner lets that person see the conversations of exactly those guests.
 */
function AssigneesSection() {
  const b = useBackend();
  const { isAdmin } = useSession();
  const owners = b.useAssignees(true);
  const [editing, setEditing] = useState<Assignee | null>(null);
  return (
    <Section id="owners" title="المسؤولون" sub="كل ضيف له مسؤول. من يُربط بريده بمسؤول يرى محادثات ضيوفه في صندوقه.">
      <Panel>
        {owners === undefined ? (
          <div className="p-4">
            <Spinner />
          </div>
        ) : (
          <ul className="divide-y divide-line">
            {owners.map((o) => (
              <li key={o._id} className="flex items-start gap-3 px-4 py-3">
                <Avatar name={o.name} className="mt-0.5" />
                <div className="min-w-0 flex-1">
                  <p className="text-[15px] leading-6 font-semibold">{o.name}</p>
                  <p className="text-[13px] text-muted">{guestsText(o.guestCount)}</p>
                  {o.email ? (
                    <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[13px] text-ink-2">
                      <Link2 className="size-3.5 shrink-0 text-pine" aria-hidden />
                      <EmailText email={o.email} />
                    </p>
                  ) : (
                    <p className="mt-0.5 text-[13px] text-muted">غير مربوط ببريد</p>
                  )}
                </div>
                {isAdmin && (
                  <IconButton label={`تعديل ${o.name}`} onClick={() => setEditing(o)}>
                    <Pencil className="size-[18px]" />
                  </IconButton>
                )}
              </li>
            ))}
          </ul>
        )}
      </Panel>
      {editing && <AssigneeSheet key={editing._id} owner={editing} onClose={() => setEditing(null)} />}
    </Section>
  );
}

function AssigneeSheet({ owner, onClose }: { owner: Assignee; onClose: () => void }) {
  const b = useBackend();
  const a = b.useSettingsActions();
  const emails = b.useAllowedEmails();
  const owners = b.useAssignees(true);
  const { run, busy } = useRun();
  const [name, setName] = useState(owner.name);
  const [email, setEmail] = useState(owner.email ?? "");
  const takenBy = (e: string) => owners?.find((o) => o._id !== owner._id && o.email === e)?.name;

  const save = async () => {
    try {
      // one save: the name and the link change together, or not at all
      const change: { name?: string; email?: string | null } = {};
      if (name.trim() && name.trim() !== owner.name) change.name = name.trim();
      if ((email || null) !== (owner.email ?? null)) change.email = email || null;
      if (change.name !== undefined || change.email !== undefined)
        await run("owner", () => a.updateAssignee(owner._id, change), "حُفظ");
      onClose();
    } catch {
      /* toast shown */
    }
  };

  return (
    <Sheet
      open
      onClose={onClose}
      title="تعديل المسؤول"
      footer={
        <div className="flex gap-2">
          <Button className="flex-1" busy={busy === "owner"} disabled={!name.trim()} onClick={save}>
            حفظ
          </Button>
          <Button variant="secondary" onClick={onClose}>
            إلغاء
          </Button>
        </div>
      }
    >
      <div className="space-y-5">
        <Field label="الاسم">{(id) => <input id={id} className="field" value={name} onChange={(e) => setName(e.target.value)} />}</Field>
        <fieldset>
          <legend className="label">البريد المربوط</legend>
          <div role="radiogroup" className="divide-y divide-line rounded-xl border border-line">
            {[{ email: "" }, ...(emails ?? [])].map((x) => {
              const sel = email === x.email;
              const other = x.email ? takenBy(x.email) : undefined;
              return (
                <button
                  key={x.email || "none"}
                  type="button"
                  role="radio"
                  aria-checked={sel}
                  onClick={() => setEmail(x.email)}
                  className={cx("flex min-h-12 w-full items-center gap-3 px-3.5 py-2 text-start", sel && "bg-pine-soft/50")}
                >
                  <span
                    className={cx("flex size-5 shrink-0 items-center justify-center rounded-full border-2", sel ? "border-pine" : "border-line-strong")}
                    aria-hidden
                  >
                    {sel && <span className="size-2.5 rounded-full bg-pine" />}
                  </span>
                  <span className="min-w-0 flex-1">
                    {x.email ? <EmailText email={x.email} className="text-[15px]" /> : <span className="text-[15px]">بلا ربط</span>}
                    {other && <span className="block text-[12px] text-warn">مرتبط حاليًا بـ{other} وسيُنقل الربط إلى هنا</span>}
                  </span>
                </button>
              );
            })}
          </div>
          <p className="hint">صاحب البريد المربوط يرى محادثات ضيوف {owner.name}. يُضاف البريد أولًا في «من يدخل التطبيق».</p>
        </fieldset>
      </div>
    </Sheet>
  );
}

/* ---------- Auto reply ---------- */

function AutoReplySection() {
  const b = useBackend();
  const s = b.useSettings();
  const { setAutoReply } = b.useSettingsActions();
  const { act, busy } = useRun();
  const [draft, setDraft] = useState<{ enabled: boolean; confirmText: string; declineText: string } | null>(null);
  useEffect(() => {
    if (s && !draft) setDraft({ enabled: s.autoReplyEnabled, confirmText: s.autoReplyConfirmText, declineText: s.autoReplyDeclineText });
  }, [s, draft]);
  const dirty =
    !!s && !!draft && (draft.enabled !== s.autoReplyEnabled || draft.confirmText !== s.autoReplyConfirmText || draft.declineText !== s.autoReplyDeclineText);

  return (
    <Section title="الرد التلقائي" sub="رسالة شكر تُرسل فور ضغط الضيف زر التأكيد أو الاعتذار.">
      <Panel className="space-y-4 p-4">
        {!draft ? (
          <Spinner />
        ) : (
          <>
            <div className="flex items-center justify-between gap-3">
              <p className="text-[15px] font-medium">{draft.enabled ? "الرد التلقائي يعمل" : "الرد التلقائي متوقف"}</p>
              <Switch label="الرد التلقائي" checked={draft.enabled} onChange={(v) => setDraft({ ...draft, enabled: v })} />
            </div>
            <div>
              <label className="label" htmlFor="ar-confirm">
                عند تأكيد الحضور
              </label>
              <textarea id="ar-confirm" rows={2} className="field" value={draft.confirmText} disabled={!draft.enabled} onChange={(e) => setDraft({ ...draft, confirmText: e.target.value })} />
            </div>
            <div>
              <label className="label" htmlFor="ar-decline">
                عند الاعتذار
              </label>
              <textarea id="ar-decline" rows={2} className="field" value={draft.declineText} disabled={!draft.enabled} onChange={(e) => setDraft({ ...draft, declineText: e.target.value })} />
            </div>
            <div className="flex justify-end">
              <Button size="sm" disabled={!dirty} busy={busy === "ar"} onClick={() => act("ar", () => setAutoReply(draft), "حُفظ الرد التلقائي")}>
                حفظ
              </Button>
            </div>
          </>
        )}
      </Panel>
    </Section>
  );
}

/* ---------- Sheet ---------- */

function SheetSection() {
  const b = useBackend();
  const st = b.useSheetStatus();
  const a = b.useSheetActions();
  const { run, act, busy } = useRun();
  const toast = useToast();
  const [dry, setDry] = useState<DryRunResult | null>(null);
  const [askImport, setAskImport] = useState(false);
  const [replace, setReplace] = useState(false);
  const [askMirror, setAskMirror] = useState(false);

  return (
    <Section title="جدول البيانات" sub="نسخة من قائمة الضيوف في Google Sheets.">
      <Panel>
        {st === undefined ? (
          <div className="p-4">
            <Spinner />
          </div>
        ) : (
          <>
            <dl className="divide-y divide-line text-[14px]">
              <Row label="آخر مزامنة">
                {st.lastMirrorAt ? formatAgo(st.lastMirrorAt) : "لم تتم بعد"}
                {st.mirrorDirty && st.mirrorEnabled && <span className="ms-2 text-warn">تغييرات بانتظار المزامنة</span>}
              </Row>
              {st.lastMirrorError && (
                <Row label="آخر خطأ">
                  <span className="text-no" dir="auto">
                    {st.lastMirrorError}
                  </span>
                </Row>
              )}
              <Row label="آخر استيراد">{st.importedAt ? formatDateTime(st.importedAt) : "لم يتم"}</Row>
            </dl>
            <div className="border-t border-line p-4">
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1">
                  <p className="text-[15px] font-medium">تحديث الجدول تلقائيًا</p>
                  <p className="text-[13px] leading-5 text-muted">بعد كل تغيير في الضيوف يُكتب الجدول من جديد خلال ثوانٍ.</p>
                </div>
                <Switch
                  label="تحديث الجدول تلقائيًا"
                  checked={st.mirrorEnabled}
                  disabled={busy === "mirror"}
                  onChange={(v) => (v ? setAskMirror(true) : act("mirror", () => a.setMirrorEnabled(false), "أُوقف التحديث التلقائي"))}
                />
              </div>
              <p className="mt-3 flex items-start gap-2 rounded-lg bg-warn-soft px-3 py-2 text-[13px] leading-5 text-warn">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
                التطبيق هو المرجع: أي تعديل يدوي في الجدول يُستبدل عند المزامنة.
              </p>
            </div>
            <div className="flex flex-wrap gap-2 border-t border-line p-4">
              <Button
                variant="secondary"
                size="sm"
                busy={busy === "dry"}
                onClick={() =>
                  run("dry", a.dryRun)
                    .then(setDry)
                    .catch(() => {})
                }
              >
                تجربة دون كتابة
              </Button>
              <Button
                variant="secondary"
                size="sm"
                busy={busy === "sync"}
                icon={<RefreshCw className="size-[18px]" />}
                onClick={() =>
                  run("sync", a.syncNow)
                    .then((r) => toast.ok(r.changedCells ? `تمت المزامنة: تغيّرت ${r.changedCells} خلية` : "تمت المزامنة: الجدول مطابق"))
                    .catch(() => {})
                }
              >
                مزامنة الآن
              </Button>
              <Button variant="secondary" size="sm" onClick={() => setAskImport(true)}>
                استيراد من الجدول
              </Button>
            </div>
            {dry && (
              <p className="border-t border-line px-4 py-3 text-[14px] text-ink-2" role="status">
                المزامنة ستغيّر <span className="num font-semibold text-ink">{dry.changedCells}</span> خلية في{" "}
                <span className="num">{dry.rows}</span> صفًا. لم يُكتب شيء.
              </p>
            )}
          </>
        )}
      </Panel>
      <ConfirmSheet
        open={askMirror}
        onClose={() => setAskMirror(false)}
        title="تشغيل التحديث التلقائي؟"
        confirmLabel="تشغيل"
        text="يُكتب الجدول من التطبيق بعد كل تغيير. أي تعديل يدوي في أعمدة الاسم والرقم والفئة والحالة والملاحظات يُستبدل. الأعمدة المحسوبة لا تُلمس."
        onConfirm={() => run("mirror", () => a.setMirrorEnabled(true), "شُغّل التحديث التلقائي")}
      />
      <ConfirmSheet
        open={askImport}
        onClose={() => {
          setAskImport(false);
          setReplace(false);
        }}
        title="استيراد الضيوف من الجدول؟"
        danger={replace}
        confirmLabel={replace ? "استبدال القائمة" : "استيراد"}
        text="يُقرأ الجدول من الصف الثالث وتُضاف الأسماء بترتيبها."
        onConfirm={async () => {
          const r = await run("import", () => a.importGuests(replace));
          const skipped = r.skipped?.length
            ? r.skipped.map((x) => `${x.row} (${SKIP_REASON[x.reason] ?? x.reason})`).join("، ")
            : r.skippedRows.join("، ");
          toast.ok(`استُورد ${r.created} ضيفًا` + (skipped ? `، وتُخطّيت الصفوف: ${skipped}` : ""));
        }}
      >
        <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-xl border border-line px-3.5 py-3">
          <input type="checkbox" className="mt-1 size-5 shrink-0 accent-[var(--color-no)]" checked={replace} onChange={(e) => setReplace(e.target.checked)} />
          <span className="text-[14px] leading-6">
            استبدال الضيوف الحاليين
            <span className="block text-muted">يُحذف الضيوف المسجّلون ويُستورد الجدول مكانهم.</span>
          </span>
        </label>
      </ConfirmSheet>
    </Section>
  );
}

const SKIP_REASON: Record<string, string> = {
  noName: "بلا اسم",
  badPhone: "رقم غير صحيح",
  badCategory: "فئة غير معروفة",
  duplicatePhone: "رقم مكرر",
  bothConfirmedAndDeclined: "مؤكد ومعتذر معًا",
  testNumber: "رقم التجربة",
};

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 px-4 py-3">
      <dt className="text-muted">{label}</dt>
      <dd className="min-w-0 text-ink">{children}</dd>
    </div>
  );
}

/* ---------- Audit log ---------- */

const ACTION_LABEL: Record<string, string> = {
  "settings.testMode": "وضع التجربة",
  "settings.setTestMode": "وضع التجربة",
  "settings.autoReply": "الرد التلقائي",
  "allowedEmails.add": "إضافة بريد",
  "allowedEmails.remove": "إزالة بريد",
  "allowedEmails.role": "تغيير دور",
  "campaign.start": "بدء حملة",
  "campaign.pause": "إيقاف حملة",
  "campaign.resume": "استئناف حملة",
  "campaign.retryFailed": "إعادة الفاشلة",
  "template.submit": "إرسال قالب للمراجعة",
  "template.remove": "حذف قالب",
  "guest.remove": "حذف ضيف",
  "sheet.import": "استيراد من الجدول",
  "sheet.mirror": "مزامنة الجدول",
};

/** The server sends a ready Arabic sentence (`text`); this is the fallback for older rows. */
function auditSentence(e: AuditEntry): string {
  if (e.text) return e.text;
  const d = (e.detail ?? "").trim();
  const role = /\(admin\)/.test(d) ? "مشرفًا" : /\(member\)/.test(d) ? "مساعدًا" : "";
  const clean = d.replace(/\((admin|member)\)/g, "").trim();
  switch (e.action) {
    case "settings.testMode":
    case "settings.setTestMode":
      return d === "off" || d === "false" ? "أُوقف وضع التجربة" : "فُعّل وضع التجربة";
    case "allowedEmails.add":
      return `أُضيف ${clean}${role ? ` ${role}` : ""}`;
    case "allowedEmails.remove":
      return `أُزيل ${clean}`;
    case "allowedEmails.role":
      return `صار ${clean}${role ? ` ${role}` : ""}`;
  }
  const label = ACTION_LABEL[e.action] ?? "عملية";
  return clean && !/^(on|off|true|false)$/.test(clean) ? `${label}: ${clean}` : label;
}

function AuditSection() {
  const log = useBackend().useAuditLog(true);
  const [all, setAll] = useState(false);
  const shown = all ? log : log?.slice(0, 8);
  return (
    <Section title="سجل العمليات" sub="من فعل ماذا ومتى.">
      <Panel>
        {shown === undefined ? (
          <div className="p-4">
            <Spinner />
          </div>
        ) : shown.length === 0 ? (
          <p className="px-4 py-5 text-[14px] text-muted">لا عمليات بعد.</p>
        ) : (
          <ul className="divide-y divide-line">
            {shown.map((e) => (
              <li key={e._id} className="px-4 py-3">
                <p className="text-[15px] leading-6">{auditSentence(e)}</p>
                <p className="mt-0.5 flex flex-wrap gap-x-2 text-[12px] text-muted">
                  <span>{formatAgo(e.at)}</span>
                  <EmailText email={e.actorEmail} />
                </p>
              </li>
            ))}
          </ul>
        )}
        {log && log.length > 8 && !all && (
          <div className="border-t border-line p-2">
            <Button variant="ghost" size="sm" className="w-full" onClick={() => setAll(true)}>
              عرض الكل (<span className="num">{log.length}</span>)
            </Button>
          </div>
        )}
      </Panel>
    </Section>
  );
}
