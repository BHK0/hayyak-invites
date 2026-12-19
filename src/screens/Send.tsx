import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Check, ChevronDown, ChevronLeft, FileText, FlaskConical, Info, Send as SendIcon, Users } from "lucide-react";
import { useBackend, useSession } from "../backend/context";
import { Badge, Button, ConfirmSheet, EmptyState, Field, ListSkeleton, PageHeader, Panel, Segmented, Sheet, Spinner } from "../components/ui";
import { useRun, useToast } from "../components/toast";
import { ChatBackdrop, TemplateBubble, WaBubble } from "../components/WaBubble";
import { CATEGORIES } from "../lib/categories";
import { cx, formatStamp, toLocalPhone } from "../lib/format";
import { guestsText, messagesText } from "../lib/arabic";
import { errorText } from "../lib/errors";
import { AUDIENCE_LABEL, CAMPAIGN_STATUS_LABEL, CAMPAIGN_STATUS_TONE, templateBlocked, templateBlockedReason, templateTitle } from "../lib/labels";
import { BodyWithName } from "../components/WaBubble";
import { campaignTitle } from "./Campaign";
import { campaignState, CampaignCheck, CampaignHealth, parseTimes, TimingPicker, TimingSummary, type TimeInputs } from "./CampaignOptions";
import { audienceCategories } from "../../convex/lib/audience";
import type { Audience, AudienceKind, Campaign, CampaignPreview, Dashboard, Template } from "../lib/types";

export function audienceText(a: Audience, campaigns?: Campaign[]): string {
  if (a.kind === "category") {
    const cats = audienceCategories(a);
    if (cats.length) {
      const base = cats.length === 1 ? `فئة ${cats[0]}` : cats.length === CATEGORIES.length ? "كل الفئات" : `الفئات: ${cats.join("، ")}`;
      return a.onlyNoAnswer ? `${base} (من لم يردّ بعد)` : a.excludeDeclined ? `${base} (دون المعتذرين)` : base;
    }
  }
  if (a.kind === "failed") {
    if (!a.campaignId) return "فشل الإرسال إليهم في كل الحملات";
    const c = campaigns?.find((x) => x._id === a.campaignId);
    return c ? `فشل الإرسال إليهم في حملة «${campaignTitle(c)}» (${formatStamp(c.createdAt)})` : "فشل الإرسال إليهم في حملة محددة";
  }
  return AUDIENCE_LABEL[a.kind];
}

export function SendScreen() {
  const { isAdmin } = useSession();
  const [testOpen, setTestOpen] = useState(false);
  return (
    <>
      <PageHeader
        title="الإرسال"
        sub="قالب معتمد إلى مجموعة من الضيوف"
        actions={
          isAdmin && (
            <Button variant="secondary" size="sm" icon={<FlaskConical className="size-[18px] text-brass" />} onClick={() => setTestOpen(true)}>
              إرسال تجريبي
            </Button>
          )
        }
      />
      {isAdmin ? (
        <Wizard />
      ) : (
        <p className="flex items-start gap-2 rounded-xl bg-sunk px-4 py-3 text-[14px] leading-6 text-ink-2">
          <Info className="mt-1 size-4 shrink-0" aria-hidden />
          الإرسال إلى مجموعة للمشرف فقط. يمكنك متابعة الحملات أدناه، والرد على الضيوف من المحادثات.
        </p>
      )}
      <PastCampaigns />
      {isAdmin && <TestSendSheet open={testOpen} onClose={() => setTestOpen(false)} />}
    </>
  );
}

/* ---------------- Wizard ---------------- */

const STEPS = ["القالب", "المستلمون", "المراجعة"];

function Steps({ step, onJump }: { step: number; onJump: (i: number) => void }) {
  return (
    <ol className="mb-4 grid grid-cols-3 gap-1 rounded-xl bg-sunk p-1" aria-label="خطوات الإرسال">
      {STEPS.map((s, i) => (
        <li key={s} className="min-w-0">
          <button
            type="button"
            disabled={i > step}
            onClick={() => onJump(i)}
            aria-current={i === step ? "step" : undefined}
            className={cx(
              "flex min-h-11 w-full flex-wrap items-center justify-center gap-x-2 gap-y-0.5 rounded-lg px-1 py-1 text-center disabled:cursor-default sm:px-2",
              i === step ? "bg-surface shadow-sm" : i < step && "hover:bg-surface/70",
            )}
          >
            <span
              className={cx(
                "num flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
                i < step ? "bg-pine-soft text-pine-ink" : i === step ? "bg-pine text-on-pine" : "bg-surface text-muted",
              )}
            >
              {i < step ? <Check className="size-4" /> : i + 1}
            </span>
            <span className={cx("text-xs whitespace-nowrap", i === step ? "font-semibold text-ink" : "text-muted")}>{s}</span>
          </button>
        </li>
      ))}
    </ol>
  );
}

function audienceCount(d: Dashboard | undefined, a: Audience): number | undefined {
  if (!d) return undefined;
  switch (a.kind) {
    case "all":
      return d.totals.total;
    case "category": {
      const cats = audienceCategories(a);
      if (cats.length === 0) return undefined;
      return d.byCategory.filter((c) => cats.includes(c.category)).reduce((n, c) => n + reachIn(c, whoOf(a)), 0);
    }
    case "notSent":
      return d.totals.total - d.totals.sent;
    case "noAnswer":
      return d.totals.noAnswer;
    case "confirmed":
      return d.totals.confirmed;
    case "declined":
      return d.totals.declined;
    case "test":
    case "failed":
      return undefined;
  }
}

/** Select one guest at a time so navigating hundreds of personalised cards takes one tap. */
function GuestPreview({ preview, template }: { preview: CampaignPreview; template?: Template }) {
  const [index, setIndex] = useState(0);
  const samples = preview.samples;
  const shown = samples[index] ?? samples[0];
  return (
    <div className="space-y-2">
      <Field label="الرسالة كما ستصل للضيف">
        {id => (
          <select id={id} className="field" value={index} onChange={event => setIndex(Number(event.target.value))}>
            {samples.map((s, i) => <option key={s.phone} value={i}>{s.name} · {toLocalPhone(s.phone)}</option>)}
          </select>
        )}
      </Field>
      <ChatBackdrop>
        <div className="min-w-0" aria-live="polite">
          {template ? <TemplateBubble t={template} body={shown.body} header={shown.headerText} /> :
            <WaBubble body={shown.body} buttons={preview.buttons} />}
          {shown.urls?.map((url, j) => <bdi key={j} className="mt-2 block rounded-lg bg-surface px-3 py-2 text-sm text-ink-2 [overflow-wrap:anywhere]" dir="ltr">{url}</bdi>)}
        </div>
      </ChatBackdrop>
    </div>
  );
}

function Wizard() {
  const b = useBackend();
  const templates = b.useTemplates();
  const dash = b.useDashboard();
  const unanswered = b.useGuests({ rsvp: "none" });
  const invitedNoAnswer = unanswered?.filter(g => !g.isTest && g.invitationSentAt !== undefined).length;
  const settings = b.useSettings();
  const actions = b.useCampaignActions();
  const nav = useNavigate();
  const { run } = useRun();
  const toast = useToast();
  const [step, setStep] = useState(0);
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [picked, setAudience] = useState<Audience>({ kind: "notSent" });
  // the "categories" group keeps its choices while the organiser looks at the other groups
  const [cats, setCats] = useState<string[]>([]);
  const [who, setWho] = useState<Who>("notDeclined");
  const audience: Audience = picked.kind === "category" ? categoryAudience(cats, who) : picked;
  const needsCategory = audience.kind === "category" && cats.length === 0;
  const [preview, setPreview] = useState<CampaignPreview | null>(null);
  const [checked, setChecked] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [times, setTimes] = useState<TimeInputs>({ start: null, end: null });
  const { timing, error: timingError } = parseTimes(times);
  const reminder = audience.kind === "invitedNoAnswer" || audience.kind === "noAnswer" || !!audience.onlyNoAnswer;
  const [staleNote, setStaleNote] = useState(false);
  const stepTop = useRef<HTMLDivElement>(null);
  const previousStep = useRef(step);
  const reviewTop = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (previousStep.current === step) return;
    previousStep.current = step;
    stepTop.current?.scrollIntoView({ block: "nearest", behavior: "instant" });
    stepTop.current?.focus({ preventScroll: true });
  }, [step]);
  // when the preview is refreshed after a refused send, bring the refreshed review into view
  useEffect(() => {
    if (staleNote && preview) {
      reviewTop.current?.scrollIntoView({ block: "start", behavior: "smooth" });
      reviewTop.current?.focus({ preventScroll: true });
    }
  }, [staleNote, preview]);

  // Test mode has one group, the test numbers; the guest groups come back when it is turned off.
  const testMode = settings?.testMode;
  useEffect(() => {
    if (testMode === undefined) return;
    setAudience((a) => (testMode ? (a.kind === "test" ? a : { kind: "test" }) : a.kind === "test" ? { kind: "notSent" } : a));
  }, [testMode]);
  const testNumbers = settings?.extraTestRecipients ?? [];
  // real campaigns that have failed sends, newest first: the choices of the "failed" group
  const campaigns = b.useCampaigns();
  const withFailed = (campaigns ?? []).filter((x) => !x.testMode && x.counts.failed > 0);
  const failedTotal = withFailed.reduce((n, x) => n + x.counts.failed, 0);

  const approved = templates?.filter((t) => t.status === "APPROVED");
  const available = approved?.filter((t) => !templateBlocked(t));
  const unavailable = approved?.flatMap((t) => {
    const blocker = templateBlocked(t);
    return blocker ? [{ template: t, blocker }] : [];
  });
  const tpl = approved?.find((t) => t._id === templateId);
  const selectedAvailable = !!tpl && !templateBlocked(tpl);

  const loadPreview = async (keepNote = false) => {
    if (!templateId) return;
    setPreview(null);
    setChecked(false);
    if (!keepNote) setStaleNote(false);
    setStep(2);
    try {
      setPreview(await run("preview", () => actions.preview(templateId, audience, timing)));
    } catch {
      setStep(1);
    }
  };

  return (
    <Panel className="p-3 sm:p-4 lg:p-5">
      <div ref={stepTop} tabIndex={-1} className="scroll-mt-24 outline-none">
        <Steps step={step} onJump={setStep} />
      </div>

      {step === 0 &&
        (approved === undefined ? (
          <ListSkeleton rows={2} />
        ) : approved.length === 0 ? (
          <EmptyState
            icon={<FileText className="size-6" />}
            title="لا يوجد قالب معتمد"
            text="تحتاج قالبًا اعتمدته واتساب قبل الإرسال."
            action={
              <Link to="/templates" className="font-medium text-pine">
                الذهاب إلى القوالب
              </Link>
            }
          />
        ) : (
          <div className="space-y-4">
            {available?.length ? (
              <>
                <div role="radiogroup" aria-label="القالب" className="space-y-2">
                  {available.map((t) => (
                    <TemplateOption key={t._id} t={t} selected={t._id === templateId} onSelect={() => setTemplateId(t._id)} />
                  ))}
                </div>
                <div className="flex justify-end">
                  <Button className="w-full sm:w-auto" disabled={!selectedAvailable} onClick={() => setStep(1)}>
                    التالي
                  </Button>
                </div>
              </>
            ) : (
              <p className="rounded-xl bg-warn-soft px-4 py-3 text-sm text-warn">
                لا يوجد قالب جاهز للإرسال الآن. راجع أسباب عدم الإتاحة أدناه.
              </p>
            )}
            {!!unavailable?.length && (
              <details className="group rounded-xl border border-line bg-paper" open={available?.length ? undefined : true}>
                <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-xl px-4 text-sm font-medium [&::-webkit-details-marker]:hidden">
                  <span className="flex-1">القوالب غير المتاحة</span>
                  <span className="num text-muted">{unavailable.length}</span>
                  <ChevronDown className="size-4 shrink-0 text-muted group-open:rotate-180" aria-hidden />
                </summary>
                <ul className="divide-y divide-line border-t border-line px-4">
                  {unavailable.map(({ template, blocker }) => (
                    <li key={template._id} className="py-3">
                      <Link to={`/templates/${template._id}`} className="font-semibold text-ink hover:text-pine hover:underline">
                        {templateTitle(template)} · {template.language === "ar" ? "العربية" : "English"}
                      </Link>
                      <p className={cx("mt-1 text-sm leading-6", blocker.tone === "warn" ? "text-warn" : "text-no")}>
                        {blocker.text}
                      </p>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        ))}

      {step === 1 && (
        <div className="space-y-2">
          <div role="radiogroup" aria-label="المستلمون" className="space-y-2">
            {testMode && (
              <div className="rounded-xl border border-pine bg-pine-soft/50">
                <div role="radio" aria-checked className="flex min-h-13 w-full items-center gap-3 px-3.5 py-2">
                  <Radio on />
                  <span className="flex-1 text-[15px] font-medium">{AUDIENCE_LABEL.test}</span>
                  <span className="text-[13px] text-muted">
                    <span className="num">{1 + testNumbers.length}</span> من 5
                  </span>
                </div>
                <ul className="space-y-1 px-3.5 pb-3 text-[14px] text-ink-2">
                  <li>
                    الرقم الدائم{settings?.testRecipientMasked && <span className="num text-muted">{` (${settings.testRecipientMasked})`}</span>}
                  </li>
                  {testNumbers.map((r) => (
                    <li key={r.phone}>
                      <span className="num">{r.local}</span>
                      {r.guestName && <span className="text-muted"> · {r.guestName}</span>}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {(Object.keys(AUDIENCE_LABEL) as AudienceKind[]).filter((k) => k !== "test" && !testMode).map((k) => {
              const a: Audience =
                k === "category" ? categoryAudience(cats, who) : k === "failed" ? { kind: k, campaignId: audience.campaignId } : { kind: k };
              const n = k === "invitedNoAnswer" ? invitedNoAnswer : audienceCount(dash, a);
              // Across campaigns a guest can have multiple failures. Count failed messages here.
              const failed = a.campaignId ? withFailed.find(c => c._id === a.campaignId)?.counts.failed : failedTotal;
              const count = n !== undefined ? guestsText(n) : k === "failed" && campaigns && failed !== undefined ? messagesText(failed) : undefined;
              const sel = audience.kind === k;
              return (
                <div key={k} className={cx("rounded-xl border transition-colors", sel ? "border-pine bg-pine-soft/50" : "border-line")}>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={sel}
                    onClick={() => setAudience(a)}
                    className="flex min-h-13 w-full items-center gap-3 px-3.5 py-2 text-start"
                  >
                    <Radio on={sel} />
                    <span className="flex-1 text-[15px] font-medium">{AUDIENCE_LABEL[k]}</span>
                    {count && (
                      <span className="shrink-0 text-[15px] font-medium text-ink-2 tabular-nums">{count}</span>
                    )}
                  </button>
                  {k === "failed" && sel && (
                    <div className="px-3.5 pb-3">
                      <select
                        aria-label="الحملة"
                        className="field"
                        value={audience.campaignId ?? ""}
                        onChange={(e) => setAudience({ kind: "failed", campaignId: e.target.value || undefined })}
                      >
                        <option value="">في كل الحملات{failedTotal ? ` (${failedTotal})` : ""}</option>
                        {withFailed.map((x) => (
                          <option key={x._id} value={x._id}>
                            {campaignTitle(x)} · {formatStamp(x.createdAt)} ({x.counts.failed})
                          </option>
                        ))}
                      </select>
                      <p className="hint">
                        {withFailed.length === 0
                          ? "لا توجد حملة فيها رسائل فشلت."
                          : "في «كل الحملات» يُحسب آخر إرسال لكل ضيف: من فشل ثم وصلته رسالة لاحقًا لا يدخل. ومن وصله هذا القالب من قبل يُتخطّى كالعادة."}
                      </p>
                    </div>
                  )}
                  {k === "category" && sel && (
                    <CategoryPicker dash={dash} chosen={cats} onChosen={setCats} who={who} onWho={setWho} />
                  )}
                </div>
              );
            })}
          </div>
          {testMode ? (
            <p className="hint">
              وضع التجربة مفعّل: الحملة حقيقية بالقالب المعتمد، لكنها تصل إلى أرقام التجربة فقط ولا تدخل في الأعداد. مجموعات الضيوف تظهر بعد إيقاف وضع التجربة. تُدار الأرقام من{" "}
              <Link to="/settings" className="font-medium text-pine">
                الإعدادات
              </Link>
              .
            </p>
          ) : (
            <p className="text-[15px] leading-6 font-medium text-ink-2">نستبعد تلقائيًا من سبق إرسال هذا القالب إليه لتجنّب التكرار.</p>
          )}
          <TimingPicker value={times} onChange={setTimes} reminder={reminder} />
          <div className="flex justify-between gap-2 pt-2">
            <Button variant="secondary" onClick={() => setStep(0)}>
              السابق
            </Button>
            <Button className="flex-1 sm:max-w-60" disabled={!selectedAvailable || needsCategory || !!timingError} onClick={() => loadPreview()}>
              معاينة <ChevronLeft className="size-5" aria-hidden />
            </Button>
          </div>
        </div>
      )}

      {step === 2 && (
        <div>
          {preview === null ? (
            <div className="flex flex-col items-center gap-3 py-12 text-[14px] text-muted">
              <Spinner className="size-6" />
              نراجع المستلمين وحالة واتساب…
            </div>
          ) : (
            <div className="mx-auto max-w-xl space-y-4">
              <div ref={reviewTop} tabIndex={-1} className="scroll-mt-16 outline-none" aria-hidden={!staleNote}>
                {staleNote && (
                  <p role="status" className="rounded-xl border border-info/30 bg-info-soft px-3.5 py-3 text-[14px] leading-6 text-info">
                    تغيّرت البيانات منذ المعاينة السابقة، فحدّثناها. راجعها ثم أرسل.
                  </p>
                )}
              </div>
              <div className="rounded-xl bg-paper px-4 py-3">
                <p className="text-base font-semibold text-ink">{tpl ? templateTitle(tpl) + (tpl.language === "ar" ? " · العربية" : " · English") : "القالب"}</p>
                <TimingSummary timing={timing} />
                {preview.testModeLimited || settings?.testMode ? (
                  <div className="mt-1 flex items-start gap-2 text-sm text-warn">
                    <FlaskConical className="mt-0.5 size-4 shrink-0" aria-hidden />
                    <p>
                      {preview.count ? "سيُرسل إلى أرقام التجربة فقط" : "لا يوجد مستلمون في وضع التجربة"}
                      {audience.kind !== "test" && preview.audienceCount !== undefined && preview.audienceCount !== preview.count && (
                        <span className="block">في هذه المجموعة {guestsText(preview.audienceCount)} لن يصلهم شيء الآن.</span>
                      )}
                    </p>
                  </div>
                ) : (
                  <div className="my-2 border-t border-line pt-2">
                    <p className="flex flex-wrap items-baseline justify-between gap-x-2 text-base font-medium">
                      المستلمون
                      <strong className="text-xl text-pine-ink">{guestsText(preview.count)}</strong>
                    </p>
                    <p className="text-[15px] leading-6 text-ink-2">{audienceText(audience, campaigns)}</p>
                  </div>
                )}
                {!preview.testModeLimited && audience.kind === "category" && whoOf(audience) !== "all" && leftOutIn(dash, cats, whoOf(audience)) > 0 && (
                  <p className="text-[15px] leading-6 text-ink-2">
                    {whoOf(audience) === "noAnswer" ? (
                      <>
                        استثنينا <span className="num">{leftOutIn(dash, cats, "noAnswer")}</span> ممن ردّوا من قبل (أكّدوا أو اعتذروا).
                      </>
                    ) : (
                      <>
                        استثنينا <span className="num">{leftOutIn(dash, cats, "notDeclined")}</span> من المعتذرين في هذه الفئات.
                      </>
                    )}
                  </p>
                )}
                {!!preview.stopped && <p className="text-sm text-muted">استبعدنا {guestsText(preview.stopped)} أوقفوا الرسائل التسويقية.</p>}
                {!!preview.blocked && <p className="text-sm text-muted">استبعدنا {guestsText(preview.blocked)} بسبب الحظر أو تغيّر المعرّف.</p>}
                {!!preview.incomplete?.length && (
                  <details className="rounded-xl bg-warn-soft p-3 text-sm text-warn">
                    <summary className="cursor-pointer font-semibold">استبعدنا {guestsText(preview.incomplete.length)} لنقص بيانات الدعوة</summary>
                    <ul className="mt-2 max-h-48 overflow-y-auto">{preview.incomplete.map(g => (
                      <li key={g.phone}>{g.name} · <bdi>{toLocalPhone(g.phone)}</bdi> — {g.missing.join("، ")}</li>
                    ))}</ul>
                  </details>
                )}
                {preview.alreadySent > 0 && (
                  <p className="text-[15px] leading-6 text-ink-2">استبعدنا {guestsText(preview.alreadySent)} لسبق إرسال هذه الرسالة.</p>
                )}
                {(preview.skippedInvitedAlready ?? 0) > 0 && (
                  <p className="text-[15px] leading-6 text-ink-2">
                    استبعدنا {guestsText(preview.skippedInvitedAlready!)} لسبق إرسال الدعوة بقالب آخر.
                  </p>
                )}
              </div>
              <CampaignHealth preview={preview} marketing={tpl?.metaCategory === "MARKETING"} />
              {preview.samples.length > 0 ? (
                <GuestPreview preview={preview} template={tpl} />
              ) : (
                <p className="text-[15px] text-muted">لا يوجد من يستحق هذه الرسالة في هذه المجموعة.</p>
              )}
              {preview.count > 0 && !preview.health?.blocked && (
                <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-xl border border-line px-3.5 py-3">
                  <CampaignCheck checked={checked} onChange={setChecked} />
                  <span className="text-[15px] leading-6">
                    {timing.scheduledAt ? "راجعت النص والمستلمين وموعد الإرسال." : "راجعت النص والمستلمين، وأريد الإرسال الآن."}
                    {staleNote && !checked && (
                      // the reason is repeated right where the organiser looks to tick the box again
                      <span className="mt-1 block text-[13px] leading-5 font-medium text-info">
                        أزلنا العلامة لأن البيانات تغيّرت بعد معاينتك؛ راجع المعاينة الجديدة ثم ضعها من جديد.
                      </span>
                    )}
                  </span>
                </label>
              )}
              <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-start sm:justify-between">
                <Button variant="secondary" size="lg" onClick={() => setStep(1)}>
                  السابق
                </Button>
                {preview.count > 0 && !preview.health?.blocked && (
                  <div className="flex flex-col gap-1 sm:items-end">
                    <Button
                      size="lg"
                      className="w-full sm:w-auto"
                      disabled={!checked}
                      icon={<SendIcon className="size-[18px] -scale-x-100" />}
                      onClick={() => setConfirm(true)}
                    >
                      {sendLabel(preview, timing.scheduledAt)}
                    </Button>
                    {!checked && <p className="text-center text-[13px] text-muted sm:text-end">ضع علامة المراجعة أعلاه أولًا.</p>}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {preview && templateId && (
        <ConfirmSheet
          open={confirm}
          onClose={() => setConfirm(false)}
          title={timing.scheduledAt ? "جدولة الإرسال؟" : "بدء الإرسال؟"}
          confirmLabel={sendLabel(preview, timing.scheduledAt)}
          text={
            <>
              <p>
                تُرسل {tpl ? `رسالة «${templateTitle(tpl)}»` : "الرسالة"} إلى{" "}
                <strong className="text-ink">{preview.testModeLimited ? "أرقام التجربة" : guestsText(preview.count)}</strong> على دفعات.
                يمكنك إيقافها مؤقتًا في أي وقت، لكن ما وصل إلى واتساب لا يُسترجع.
              </p>
              <TimingSummary timing={timing} />
              {reminder && !preview.testModeLimited && <p>سنتخطّى تلقائيًا من يردّ قبل دوره.</p>}
              {preview.testModeLimited && <p className="mt-2 font-medium text-brass-ink">وضع التجربة مفعّل: تذهب إلى أرقام التجربة فقط.</p>}
            </>
          }
          onConfirm={async () => {
            try {
              const id = await actions.start(templateId, audience, preview.previewToken, timing);
              toast.ok(timing.scheduledAt ? "جُدولت الحملة" : "بدأ الإرسال");
              nav(`/send/${id}`);
            } catch (e) {
              if (/المعاينة/.test(errorText(e))) {
                // the list, the template or test mode changed: show the fresh preview instead
                setConfirm(false);
                setStaleNote(true);
                void loadPreview(true);
                return;
              }
              toast.error(e);
              throw e;
            }
          }}
        />
      )}
    </Panel>
  );
}

/** Who in the chosen categories gets the message. */
type Who = "notDeclined" | "noAnswer" | "all";
const WHO_OPTIONS: Array<{ value: Who; label: string }> = [
  { value: "notDeclined", label: "غير المعتذرين" },
  { value: "noAnswer", label: "لم يردّوا" },
  { value: "all", label: "الجميع" },
];

function categoryAudience(categories: string[], who: Who): Audience {
  return { kind: "category", categories, excludeDeclined: who !== "all", onlyNoAnswer: who === "noAnswer" };
}
function whoOf(a: Audience): Who {
  return a.onlyNoAnswer ? "noAnswer" : a.excludeDeclined ? "notDeclined" : "all";
}
type CategoryCounts = { total: number; declined: number; noAnswer: number };
/** How many guests of one category the message reaches. */
function reachIn(c: CategoryCounts, who: Who): number {
  return who === "noAnswer" ? c.noAnswer : who === "notDeclined" ? c.total - c.declined : c.total;
}
/** How many guests of these categories are left out by the choice. */
function leftOutIn(d: Dashboard | undefined, cats: string[], who: Who): number {
  return (d?.byCategory ?? []).filter((c) => cats.includes(c.category)).reduce((n, c) => n + c.total - reachIn(c, who), 0);
}

/** The "categories" group: any number of categories, and who in them gets the message. */
function CategoryPicker({
  dash,
  chosen,
  onChosen,
  who,
  onWho,
}: {
  dash: Dashboard | undefined;
  chosen: string[];
  onChosen: (v: string[]) => void;
  who: Who;
  onWho: (v: Who) => void;
}) {
  const all = chosen.length === CATEGORIES.length;
  const rows = (dash?.byCategory ?? []).filter((c) => chosen.includes(c.category));
  const sum = (f: (c: CategoryCounts) => number) => rows.reduce((n, c) => n + f(c), 0);
  // kept in the fixed order whatever the order of the taps
  const toggle = (c: string) => onChosen(CATEGORIES.filter((x) => (x === c ? !chosen.includes(x) : chosen.includes(x))));
  return (
    <div className="space-y-3 px-3.5 pb-3.5">
      <div className="flex min-h-9 items-center justify-between gap-3">
        <p className={cx("text-[14px]", chosen.length ? "text-ink-2" : "font-medium text-warn")}>
          {chosen.length ? (
            <>
              اخترت <span className="num">{chosen.length}</span> من <span className="num">{CATEGORIES.length}</span>
            </>
          ) : (
            "اختر فئة واحدة أو أكثر"
          )}
        </p>
        <button
          type="button"
          className="-mx-2 min-h-9 rounded-lg px-2 text-[14px] font-medium text-pine hover:bg-pine-soft"
          onClick={() => onChosen(all ? [] : [...CATEGORIES])}
        >
          {all ? "إلغاء الكل" : "تحديد الكل"}
        </button>
      </div>
      <div role="group" aria-label="الفئات" className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
        {CATEGORIES.map((c) => {
          const on = chosen.includes(c);
          const row = dash?.byCategory.find((x) => x.category === c);
          const n = row && reachIn(row, who);
          return (
            <button
              key={c}
              type="button"
              role="checkbox"
              aria-checked={on}
              onClick={() => toggle(c)}
              className={cx(
                "flex min-h-11 items-center gap-2.5 rounded-lg border px-3 py-2 text-start transition-colors",
                on ? "border-pine bg-surface" : "border-line bg-surface/60 hover:bg-surface",
              )}
            >
              <Tick on={on} />
              <span className={cx("min-w-0 flex-1 text-[15px]", on ? "font-medium text-ink" : "text-ink-2")}>{c}</span>
              {n !== undefined && <span className="num text-[13px] text-muted">{n}</span>}
            </button>
          );
        })}
      </div>
      <div className="space-y-2 rounded-lg border border-line bg-surface p-3">
        <p className="text-[15px] font-medium">من يصله في هذه الفئات</p>
        <Segmented<Who> label="من يصله في هذه الفئات" value={who} onChange={onWho} options={WHO_OPTIONS} />
        <p className="text-[13px] leading-5 text-muted">
          {who === "noAnswer" ? (
            <>
              من لم يضغط تأكيدًا ولا اعتذارًا بعد.
              {chosen.length > 0 && dash && (
                <>
                  {" "}
                  لن تصل إلى <span className="num font-semibold text-ink-2">{sum((c) => c.total - c.noAnswer)}</span> ممن ردّوا.
                </>
              )}
            </>
          ) : who === "notDeclined" ? (
            <>
              كل من في الفئات ما عدا من اعتذر عن الحضور.
              {chosen.length > 0 && dash && (
                <>
                  {" "}
                  المعتذرون في اختيارك: <span className="num font-semibold text-ink-2">{sum((c) => c.declined)}</span>.
                </>
              )}
            </>
          ) : (
            "كل من في الفئات المختارة، ومنهم من اعتذر."
          )}
        </p>
      </div>
    </div>
  );
}

function Tick({ on }: { on: boolean }) {
  return (
    <span
      className={cx("flex size-5 shrink-0 items-center justify-center rounded-md border-2", on ? "border-pine bg-pine text-on-pine" : "border-line-strong")}
      aria-hidden
    >
      {on && <Check className="size-3.5" strokeWidth={3} />}
    </span>
  );
}

/** The final button's words, with correct Arabic number agreement. */
function sendLabel(p: CampaignPreview, scheduledAt?: number): string {
  if (scheduledAt) return p.testModeLimited ? "جدولة تجربة" : `جدولة الإرسال إلى ${guestsText(p.count)}`;
  return p.testModeLimited ? "إرسال إلى أرقام التجربة" : `إرسال إلى ${guestsText(p.count)}`;
}

function Radio({ on }: { on: boolean }) {
  return (
    <span className={cx("flex size-5 shrink-0 items-center justify-center rounded-full border-2", on ? "border-pine" : "border-line-strong")} aria-hidden>
      {on && <span className="size-2.5 rounded-full bg-pine" />}
    </span>
  );
}

function TemplateOption({ t, selected, onSelect }: { t: Template; selected: boolean; onSelect: () => void }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onSelect}
      className={cx(
        "flex w-full items-start gap-3 rounded-xl border px-3.5 py-3 text-start transition-colors",
        selected ? "border-pine bg-pine-soft/50" : "border-line hover:bg-paper",
      )}
    >
      <span className="mt-1">
        <Radio on={selected} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-semibold">{templateTitle(t)} · {t.language === "ar" ? "العربية" : "English"}</span>
        <span className="mt-0.5 line-clamp-2 text-[14px] leading-7 text-ink-2">
          <BodyWithName body={t.bodyText} />
        </span>
        {t.buttons.length > 0 && (
          <span className="mt-1 block text-[13px] text-muted">أزرار: {t.buttons.map((x) => x.text).join("، ")}</span>
        )}
      </span>
    </button>
  );
}

/* ---------------- Past campaigns ---------------- */

export function CampaignProgress({ c }: { c: Campaign }) {
  const done = c.counts.sent + c.counts.delivered + c.counts.read;
  return (
    <span className="inline-flex flex-wrap gap-x-3 text-[13px] text-muted">
      <span className="whitespace-nowrap">
        أُرسلت <span className="font-semibold text-ink tabular-nums">{done}</span> من <span className="tabular-nums">{c.counts.total}</span>
      </span>
      {c.counts.accepted > 0 && <span>بانتظار الإرسال {c.counts.accepted}</span>}
      {c.counts.held > 0 && <span className="text-warn">قيد المراجعة {c.counts.held}</span>}
      {c.counts.failed > 0 && (
        <span className="whitespace-nowrap text-no">
          فشلت <span className="tabular-nums">{c.counts.failed}</span>
        </span>
      )}
      {c.counts.uncertain > 0 && (
        <span className="whitespace-nowrap text-warn">
          غير مؤكدة <span className="tabular-nums">{c.counts.uncertain}</span>
        </span>
      )}
    </span>
  );
}

function PastCampaigns() {
  const campaigns = useBackend().useCampaigns();
  return (
    <section className="mt-8">
      <h2 className="section-title mb-2">الحملات</h2>
      {campaigns === undefined ? (
        <ListSkeleton rows={2} />
      ) : campaigns.length === 0 ? (
        <p className="rounded-card border border-dashed border-line-strong px-4 py-6 text-center text-[14px] text-muted">
          لم تُرسل أي حملة بعد.
        </p>
      ) : (
        <ul className="workspace-list">
          {campaigns.map((c) => (
            <li key={c._id}>
              <Link to={`/send/${c._id}`} className="flex items-center gap-3 px-4 py-3.5 hover:bg-paper">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-pine-soft text-pine">
                  <Users className="size-5" aria-hidden />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="[overflow-wrap:anywhere] text-[15px] font-semibold">{campaignTitle(c)}</span>
                    <span className="text-[13px] text-muted">{audienceText(c.audience)}</span>
                  </span>
                  <span className="mt-1 flex flex-wrap items-center gap-2">
                    <Badge tone={CAMPAIGN_STATUS_TONE[c.status]} dot>
                      {campaignState(c, CAMPAIGN_STATUS_LABEL[c.status])}
                    </Badge>
                    {c.testMode && <span className="rounded-full border border-line-strong px-2 py-0.5 text-sm text-ink-2">تجربة</span>}
                    <span className="basis-full"><CampaignProgress c={c} /></span>
                  </span>
                </span>
                <span className="max-w-[25%] shrink-0 text-xs text-muted">{formatStamp(c.status === "queued" ? c.scheduledAt ?? c.createdAt : c.createdAt)}</span>
                <ChevronLeft className="size-5 shrink-0 text-muted" aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/* ---------------- Test send ---------------- */

function TestSendSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const b = useBackend();
  const templates = b.useTemplates();
  const settings = b.useSettings();
  const { testSend } = b.useCampaignActions();
  const { run, busy, report } = useRun();
  const approved = templates?.filter((t) => t.status === "APPROVED") ?? [];
  const [templateId, setTemplateId] = useState<string>("");
  const [name, setName] = useState("أبو محمد");
  const tpl = approved.find((t) => t._id === templateId) ?? approved.find((t) => !templateBlockedReason(t));

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="إرسال تجريبي"
      footer={
        <Button
          className="w-full"
          disabled={!tpl || !name.trim()}
          busy={busy === "test"}
          icon={<SendIcon className="size-[18px]" />}
          onClick={async () => {
            if (!tpl) return;
            try {
              const r = await run("test", () => testSend(tpl._id, name.trim()));
              report(r, "أُرسلت الرسالة التجريبية");
              if (r.status === "sent" || r.status === "held" || r.status === "accepted") onClose();
            } catch {
              /* toast shown */
            }
          }}
        >
          أرسل إلى رقم التجربة
        </Button>
      }
    >
      <div className="space-y-4">
        <p className="text-[14px] leading-6 text-ink-2">
          تذهب الرسالة إلى أرقام التجربة فقط
          {settings?.testRecipientMasked && (
            <>
              {" "}
              (<span className="num">{settings.testRecipientMasked}</span>)
            </>
          )}
          ، ولا تُحسب في الحملات.
        </p>
        {approved.length === 0 ? (
          <p className="rounded-xl bg-sunk px-3.5 py-3 text-[14px] text-ink-2">لا يوجد قالب معتمد بعد.</p>
        ) : (
          <>
            <Field label="القالب">
              {(id) => (
                <select id={id} className="field" value={tpl?._id} onChange={(e) => setTemplateId(e.target.value)}>
                  {approved.map((t) => (
                    <option key={t._id} value={t._id} disabled={!!templateBlockedReason(t)}>
                      {templateTitle(t)} · {t.language === "ar" ? "العربية" : "English"}
                      {templateBlockedReason(t) ? ` (غير متاح الآن: ${templateBlockedReason(t)})` : ""}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <Field label="الاسم في الرسالة">
              {(id) => <input id={id} className="field" value={name} onChange={(e) => setName(e.target.value)} />}
            </Field>
            {tpl && (
              <ChatBackdrop>
                <TemplateBubble t={tpl} name={name || "اسم الضيف"} />
              </ChatBackdrop>
            )}
          </>
        )}
      </div>
    </Sheet>
  );
}
