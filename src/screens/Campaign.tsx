import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowRight, ChevronLeft, HelpCircle, Pause, Play, RotateCcw, X } from "lucide-react";
import { useBackend, useSession } from "../backend/context";
import { Badge, Button, ConfirmSheet, EmptyState, ErrorNote, ListSkeleton, Panel, Spinner } from "../components/ui";
import { useRun, useToast } from "../components/toast";
import { StateIcon, StatePill } from "../components/status";
import { MessageTimeline } from "../components/MessageTimeline";
import { guestsText, messagesText } from "../lib/arabic";
import { cx, formatDateTime, toLocalPhone } from "../lib/format";
import { CAMPAIGN_STATUS_LABEL, CAMPAIGN_STATUS_TONE, PIPELINE, PURPOSE_LABEL, RECIPIENT_STATUS_LABEL, STATUS_BG } from "../lib/labels";
import { arabicError } from "../lib/metaErrors";
import type { Campaign, Recipient, RecipientStatus } from "../lib/types";
import { audienceText } from "./Send";

export const RESEND_PHRASE = "إعادة الإرسال";

/** "رسالة واحدة" / "رسالتان" / "3 رسائل" for the not-retried line */
const notResent = (n: number) => messagesText(n);

export function campaignTitle(c: Pick<Campaign, "templateTitle" | "purpose">) {
  return c.templateTitle ?? PURPOSE_LABEL[c.purpose];
}

export function CampaignScreen() {
  const { id } = useParams();
  const b = useBackend();
  const { isAdmin } = useSession();
  const c = b.useCampaign(id);
  const settings = b.useSettings();
  const [filter, setFilter] = useState<RecipientStatus | undefined>(undefined);
  const recipients = b.useRecipients(id, filter);
  const actions = b.useCampaignActions();
  const { act, run, busy } = useRun();
  const toast = useToast();
  const [askResend, setAskResend] = useState(false);
  const [askResume, setAskResume] = useState(false);
  const [timeline, setTimeline] = useState<Recipient | null>(null);

  if (c === undefined)
    return (
      <div className="flex justify-center py-20">
        <Spinner className="size-7" />
      </div>
    );
  if (c === null)
    return (
      <EmptyState
        icon={<X className="size-6" />}
        title="الحملة غير موجودة"
        action={
          <Link to="/send" className="font-medium text-pine">
            العودة إلى الإرسال
          </Link>
        }
      />
    );

  const k = c.counts;
  const processed = k.total - k.queued - k.sending;
  const running = c.status === "running" || c.status === "queued";
  // only definite failures without a WhatsApp id can be retried; the button names that exact number
  const retryable = c.retryableFailed ?? k.failed;
  const notRetried = [
    c.failedClosedNoResend ? `لا تُعاد ${notResent(c.failedClosedNoResend)}: أُغلقت دون إعادة إرسال.` : "",
    c.failedDuplicateBlocked ? `لا تُعاد ${notResent(c.failedDuplicateBlocked)}: سبق إرسالها إلى الرقم نفسه في حملة أخرى.` : "",
  ].filter(Boolean);
  // the server refuses to resume or retry a real campaign while test mode is on
  const lockedByTestMode = !!settings?.testMode && !c.testMode;
  const resumeLabel = `استئناف الإرسال (${k.queued} في الانتظار)`;
  const resume = () => act("resume", () => actions.resume(c._id), "استُؤنف الإرسال");
  const retry = () =>
    run("retry", () => actions.retryFailed(c._id))
      .then((r) => {
        const n = r.requeued;
        const base = n ? `أُعيدت ${messagesText(n)} إلى قائمة الانتظار` : "لا رسائل يمكن إعادتها";
        // retrying never starts sending by itself: only "استئناف" does
        toast.ok(n && c.status !== "running" ? `${base}، الحملة ما زالت متوقفة. اضغط «استئناف» لإرسالها.` : base);
      })
      .catch(() => {});

  return (
    <>
      <div className="flex items-center gap-2 pt-4 pb-3 lg:pt-7">
        <Link
          to="/send"
          className="-ms-2 inline-flex size-11 shrink-0 items-center justify-center rounded-xl text-ink-2 hover:bg-sunk"
          aria-label="العودة إلى الإرسال"
        >
          <ArrowRight className="size-5" />
        </Link>
        <div className="min-w-0 flex-1">
          <h1 className="text-[22px] leading-8 font-bold">{campaignTitle(c)}</h1>
          <p className="text-[13px] text-muted">
            {audienceText(c.audience)}، {formatDateTime(c.createdAt)}
          </p>
        </div>
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
        <div className="space-y-4">
          <Panel className="p-4">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={CAMPAIGN_STATUS_TONE[c.status]} dot>
                {CAMPAIGN_STATUS_LABEL[c.status]}
              </Badge>
              {c.testMode && <Badge tone="brass">أُنشئت في وضع التجربة</Badge>}
              {c.status === "running" && <Spinner className="size-4" />}
            </div>
            <p className="mt-3 text-[20px] leading-8 font-semibold">
              تمت معالجة <span className="num">{processed}</span> من <span className="num">{k.total}</span>
            </p>
            <div
              className="mt-3 flex h-3 w-full overflow-hidden rounded-full bg-st-queued"
              role="img"
              aria-label={PIPELINE.filter((s) => k[s] > 0)
                .map((s) => `${RECIPIENT_STATUS_LABEL[s]} ${k[s]}`)
                .join("، ")}
            >
              {k.total > 0 &&
                PIPELINE.filter((s) => s !== "queued" && k[s] > 0).map((s) => (
                  <div key={s} className={STATUS_BG[s]} style={{ width: `${(k[s] / k.total) * 100}%` }} />
                ))}
            </div>
            {c.status === "paused" && c.pausedReason && (
              <p className="mt-3 text-[14px] leading-6 text-warn">سبب الإيقاف: {c.pausedReason}</p>
            )}
            {isAdmin && lockedByTestMode && (c.status === "paused" || retryable > 0) && (
              <p className="mt-4 rounded-lg bg-brass-soft px-3 py-2.5 text-[14px] leading-6 text-[#5e430f]">
                وضع التجربة مفعّل، فلا يمكن استئناف هذه الحملة الحقيقية ولا إعادة إرسال رسائلها. أوقف وضع التجربة أولًا من الإعدادات.
              </p>
            )}
            {isAdmin && !lockedByTestMode && (running || c.status === "paused" || retryable > 0) && (
              <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
                {running ? (
                  <Button
                    variant="secondary"
                    className="w-full sm:w-auto"
                    busy={busy === "pause"}
                    icon={<Pause className="size-[18px]" />}
                    onClick={() => act("pause", () => actions.pause(c._id), "أُوقف الإرسال مؤقتًا")}
                  >
                    إيقاف مؤقت
                  </Button>
                ) : c.status === "paused" ? (
                  <Button
                    className="w-full sm:w-auto"
                    busy={busy === "resume"}
                    icon={<Play className="size-[18px]" />}
                    // a live campaign reaches real guests: confirm first
                    onClick={() => (c.testMode ? resume() : setAskResume(true))}
                  >
                    {resumeLabel}
                  </Button>
                ) : null}
                {retryable > 0 && (
                  <Button
                    variant="secondary"
                    className="w-full sm:w-auto"
                    busy={busy === "retry"}
                    icon={<RotateCcw className="size-[18px]" />}
                    onClick={retry}
                  >
                    إعادة إرسال الفاشلة ({messagesText(retryable)})
                  </Button>
                )}
              </div>
            )}
            {isAdmin && notRetried.length > 0 && (
              // explains why "failed" and the retry count differ
              <ul className="mt-3 space-y-1 text-[13px] leading-5 text-muted">
                {notRetried.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            )}
          </Panel>

          <div className="grid grid-cols-4 gap-1.5 sm:gap-2" aria-label="الأعداد حسب الحالة">
            {PIPELINE.map((s) => (
              <button
                key={s}
                type="button"
                aria-pressed={filter === s}
                onClick={() => setFilter(filter === s ? undefined : s)}
                className={cx(
                  "flex min-h-16 min-w-0 flex-col items-start justify-center rounded-xl border px-2 py-2 text-start transition-colors",
                  filter === s ? "border-pine bg-pine-soft" : "border-line bg-surface hover:border-line-strong",
                )}
              >
                <span className="flex max-w-full items-center gap-1 text-[12px] leading-4 text-ink-2">
                  <span className={cx("size-2 shrink-0 rounded-full", STATUS_BG[s])} aria-hidden />
                  <span className="truncate">{RECIPIENT_STATUS_LABEL[s]}</span>
                </span>
                <span className="mt-1 flex items-center gap-1">
                  <span className={cx("text-[19px] leading-6 font-bold tabular-nums", k[s] === 0 && "text-muted/60")}>{k[s]}</span>
                  <StateIcon state={s} className="size-4" />
                </span>
              </button>
            ))}
          </div>

          {k.uncertain > 0 && (
            <section className="rounded-card border border-st-uncertain/50 bg-warn-soft/60 p-4" aria-labelledby="uncertain-title">
              <div className="flex items-start gap-3">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-st-uncertain/20 text-warn">
                  <HelpCircle className="size-5" aria-hidden />
                </span>
                <div className="min-w-0 flex-1">
                  <h2 id="uncertain-title" className="text-[16px] font-bold text-ink">
                    نتيجة الإرسال غير معروفة: <span className="num">{k.uncertain}</span>
                  </h2>
                  <p className="mt-1 text-[14px] leading-6 text-ink-2">
                    أُرسلت هذه الرسائل إلى واتساب لكن الرد لم يصلنا، فربما وصلت إلى الضيوف وربما لا. لا يعيد التطبيق إرسالها
                    تلقائيًا حتى لا تصل مرتين. اسأل أحدهم إن أمكن، ثم اختر.
                  </p>
                </div>
              </div>
              {isAdmin ? (
                <div className="mt-3 flex flex-col gap-2">
                  <Button
                    variant="secondary"
                    className="w-full"
                    busy={busy === "noresend"}
                    onClick={() =>
                      run("noresend", () => actions.resolveUncertain({ campaignId: c._id }, "failed_no_resend"))
                        .then((r) => toast.ok(`أُغلقت ${messagesText(r.resolved)} دون إعادة إرسال`))
                        .catch(() => {})
                    }
                  >
                    إغلاق دون إعادة إرسال ({messagesText(k.uncertain)})
                  </Button>
                  <Button variant="danger" className="w-full" onClick={() => setAskResend(true)}>
                    أعد الإرسال مع احتمال التكرار ({messagesText(k.uncertain)})
                  </Button>
                </div>
              ) : (
                <p className="mt-3 text-[13px] text-muted">القرار فيها للمشرف.</p>
              )}
            </section>
          )}
        </div>

        <section>
          <div className="mb-2 flex min-h-11 items-center justify-between">
            <h2 className="section-title">
              المستلمون{filter && <span className="font-normal text-muted">: {RECIPIENT_STATUS_LABEL[filter]}</span>}
            </h2>
            {filter && (
              <Button variant="ghost" size="sm" onClick={() => setFilter(undefined)}>
                عرض الكل
              </Button>
            )}
          </div>
          {recipients === undefined ? (
            <ListSkeleton rows={5} />
          ) : recipients.length === 0 ? (
            <p className="rounded-card border border-dashed border-line-strong px-4 py-6 text-center text-[14px] text-muted">
              لا أحد في هذه الحالة.
            </p>
          ) : (
            <ul className="divide-y divide-line overflow-hidden rounded-card border border-line bg-surface">
              {recipients.map((r) => (
                <li key={r._id} className="px-4 py-3">
                  <button type="button" onClick={() => setTimeline(r)} className="flex w-full items-center gap-3 text-start">
                    {/* the number sits under the name, on the same edge */}
                    <span className="min-w-0 flex-1 text-start">
                      <span className="block text-[15px] leading-6 font-medium [overflow-wrap:anywhere]">{r.name}</span>
                      <span className="block text-[13px] text-muted tabular-nums">{toLocalPhone(r.phone)}</span>
                    </span>
                    {r.closedUncertain ? (
                      <StatePill state="uncertain" label="النتيجة غير معروفة" />
                    ) : (
                      <StatePill state={r.status} />
                    )}
                    <ChevronLeft className="size-5 shrink-0 text-muted" aria-hidden />
                  </button>
                  {r.closedUncertain ? (
                    <p className="mt-2 rounded-lg bg-sunk px-3 py-2 text-[13px] leading-5 text-ink-2">
                      لم يُعرف إن وصلت، وأُغلقت دون إعادة إرسال.
                    </p>
                  ) : (r.status === "failed" || r.status === "blocked" || r.status === "uncertain") && (
                    <ErrorNote
                      className="mt-2"
                      tone={r.status === "failed" ? "no" : r.status === "uncertain" ? "warn" : "wait"}
                      arabic={r.errorArabic ?? arabicError(r.errorCode, r.errorMessage, r.status)}
                      code={r.errorCode}
                      raw={r.errorMessage}
                    />
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <MessageTimeline
        open={!!timeline}
        messageId={timeline?.messageId}
        title={timeline?.name}
        subtitle={timeline ? toLocalPhone(timeline.phone) : undefined}
        onClose={() => setTimeline(null)}
      />
      <ConfirmSheet
        open={askResume}
        onClose={() => setAskResume(false)}
        title="استئناف الإرسال للضيوف؟"
        confirmLabel={resumeLabel}
        text={`تُرسل ${messagesText(k.queued)} في الانتظار إلى ضيوف حقيقيين. ما يصل إلى واتساب لا يُسترجع.`}
        onConfirm={() => run("resume", () => actions.resume(c._id), "استُؤنف الإرسال")}
      />
      <ConfirmSheet
        open={askResend}
        onClose={() => setAskResend(false)}
        title="إعادة الإرسال مع احتمال التكرار؟"
        danger
        phrase={RESEND_PHRASE}
        confirmLabel={`أعد الإرسال إلى ${guestsText(k.uncertain)}`}
        text={
          <div className="space-y-2">
            <p className="rounded-xl bg-no-soft px-3 py-2.5 font-medium text-no">
              من وصلته الرسالة في المرة الأولى ستصله مرة ثانية.
            </p>
            <p>لا يُعاد الإرسال إلى رقم وصلته هذه الرسالة من حملة أخرى.</p>
          </div>
        }
        onConfirm={(typed) => run("resend", () => actions.resolveUncertain({ campaignId: c._id }, "resend", typed), "أُعيدت إلى الانتظار للإرسال")}
      />
    </>
  );
}
