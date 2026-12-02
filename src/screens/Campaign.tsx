import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowRight, ChevronLeft, Pause, Play, RotateCcw, X } from "lucide-react";
import { useBackend, useSession } from "../backend/context";
import { Badge, Button, ConfirmSheet, EmptyState, ListSkeleton, Panel, Spinner, StackBar } from "../components/ui";
import { useRun } from "../components/toast";
import { MessageTimeline } from "../components/MessageTimeline";
import { cx, formatDateTime, toLocalPhone } from "../lib/format";
import {
  CAMPAIGN_STATUS_LABEL,
  CAMPAIGN_STATUS_TONE,
  PURPOSE_LABEL,
  RECIPIENT_STATUS_LABEL,
  RECIPIENT_STATUS_TONE,
  TONE_DOT,
} from "../lib/labels";
import type { Recipient, RecipientStatus } from "../lib/types";
import { audienceText } from "./Send";

const TILE_ORDER: RecipientStatus[] = ["queued", "sent", "delivered", "read", "failed", "blocked", "sending"];
const BAR_CLASS: Record<RecipientStatus, string> = {
  read: "bg-ok",
  delivered: "bg-info",
  sent: "bg-info/60",
  failed: "bg-no",
  blocked: "bg-warn",
  sending: "bg-odd",
  queued: "bg-line-strong",
};

export function CampaignScreen() {
  const { id } = useParams();
  const b = useBackend();
  const { isAdmin } = useSession();
  const c = b.useCampaign(id);
  const [filter, setFilter] = useState<RecipientStatus | undefined>(undefined);
  const recipients = b.useRecipients(id, filter);
  const actions = b.useCampaignActions();
  const { act, run, busy } = useRun();
  const [ask, setAsk] = useState<null | "uncertain">(null);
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
        action={<Link to="/send" className="font-medium text-pine">العودة إلى الإرسال</Link>}
      />
    );

  const k = c.counts;
  const uncertain = c.uncertain ?? 0;
  const processed = k.total - k.queued - k.sending;
  const pct = k.total ? Math.round((processed / k.total) * 100) : 0;

  return (
    <>
      <div className="flex items-center gap-2 pt-4 pb-3 lg:pt-7">
        <Link to="/send" className="-ms-2 inline-flex size-11 items-center justify-center rounded-xl text-ink-2 hover:bg-sunk" aria-label="العودة إلى الإرسال">
          <ArrowRight className="size-5" />
        </Link>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-[22px] font-bold">{PURPOSE_LABEL[c.purpose]}</h1>
          <p className="truncate text-[13px] text-muted">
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
            <p className="mt-3 text-[30px] leading-10 font-bold">
              <span className="num">{pct}%</span>
            </p>
            <p className="text-[14px] text-muted">
              عولج <span className="num text-ink">{processed}</span> من <span className="num">{k.total}</span>
            </p>
            <StackBar
              className="mt-3 h-3"
              total={k.total}
              parts={TILE_ORDER.filter((s) => s !== "queued").map((s) => ({ value: k[s], className: BAR_CLASS[s] }))}
            />
            {c.status === "paused" && c.pausedReason && (
              <p className="mt-3 rounded-lg bg-warn-soft px-3 py-2 text-[14px] leading-6 text-warn">{c.pausedReason}</p>
            )}
            {isAdmin && (
              <div className="mt-4 flex flex-wrap gap-2">
                {c.status === "running" || c.status === "queued" ? (
                  <Button variant="secondary" size="sm" busy={busy === "pause"} icon={<Pause className="size-[18px]" />} onClick={() => act("pause", () => actions.pause(c._id), "أُوقف الإرسال مؤقتًا")}>
                    إيقاف مؤقت
                  </Button>
                ) : c.status === "paused" ? (
                  <Button size="sm" busy={busy === "resume"} icon={<Play className="size-[18px]" />} onClick={() => act("resume", () => actions.resume(c._id), "استُؤنف الإرسال")}>
                    استئناف
                  </Button>
                ) : null}
                {k.failed > 0 && (
                  <Button variant="secondary" size="sm" busy={busy === "retry"} icon={<RotateCcw className="size-[18px]" />} onClick={() => act("retry", () => actions.retryFailed(c._id), "أُعيدت الفاشلة إلى الطابور")}>
                    إعادة الفاشلة
                    <span className="num rounded-full bg-no-soft px-2 text-[12px] leading-5 text-no">{k.failed}</span>
                  </Button>
                )}
                {uncertain > 0 && (
                  <Button variant="secondary" size="sm" onClick={() => setAsk("uncertain")}>
                    تعليم غير المؤكد فاشلًا
                  </Button>
                )}
              </div>
            )}
          </Panel>

          <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-3 xl:grid-cols-4">
            {TILE_ORDER.filter((s) => k[s] > 0 || !["sending", "blocked"].includes(s)).map((s) => (
              <button
                key={s}
                type="button"
                aria-pressed={filter === s}
                onClick={() => setFilter(filter === s ? undefined : s)}
                className={cx(
                  "flex min-h-16 min-w-0 flex-col items-start justify-center rounded-xl border px-2.5 py-2 text-start transition-colors",
                  filter === s ? "border-pine bg-pine-soft" : "border-line bg-surface hover:border-line-strong",
                )}
              >
                <span className="flex max-w-full items-center gap-1.5 text-[13px] whitespace-nowrap text-ink-2">
                  <span className={cx("size-2 shrink-0 rounded-full", TONE_DOT[RECIPIENT_STATUS_TONE[s]])} aria-hidden />
                  {RECIPIENT_STATUS_LABEL[s]}
                </span>
                <span className="num text-[20px] leading-7 font-bold">{k[s]}</span>
              </button>
            ))}
          </div>
          {uncertain > 0 && (
            <p className="rounded-lg bg-odd-soft px-3 py-2 text-[13px] leading-5 text-odd">
              <span className="num font-semibold">{uncertain}</span> غير مؤكدة: بدأ إرسالها ولم يصل رد من Meta. لا تُعاد تلقائيًا
              حتى لا تصل مرتين. تجدها تحت «جارٍ الإرسال».
            </p>
          )}
        </div>

        <section>
          <div className="mb-2 flex items-center justify-between">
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
            <p className="rounded-card border border-dashed border-line-strong px-4 py-6 text-center text-[14px] text-muted">لا أحد في هذه الحالة.</p>
          ) : (
            <ul className="divide-y divide-line overflow-hidden rounded-card border border-line bg-surface">
              {recipients.map((r) => (
                <li key={r._id}>
                  <button type="button" onClick={() => setTimeline(r)} className="flex w-full items-start gap-3 px-4 py-3 text-start hover:bg-paper">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[15px] font-medium">{r.name}</span>
                      <span className="num block text-start text-[13px] text-muted">{toLocalPhone(r.phone)}</span>
                      {r.errorMessage && (
                        <span dir="auto" className="mt-1 block text-[13px] leading-5 text-no [overflow-wrap:anywhere]">
                          {r.errorCode !== undefined && <span className="num font-semibold">{r.errorCode}: </span>}
                          {r.errorMessage}
                        </span>
                      )}
                    </span>
                    {r.uncertain ? (
                      <Badge tone="odd" dot>
                        غير مؤكد
                      </Badge>
                    ) : (
                      <Badge tone={RECIPIENT_STATUS_TONE[r.status]} dot>
                        {RECIPIENT_STATUS_LABEL[r.status]}
                      </Badge>
                    )}
                    <ChevronLeft className="mt-0.5 size-5 shrink-0 text-muted" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <MessageTimeline open={!!timeline} messageId={timeline?.messageId} title={timeline?.name} onClose={() => setTimeline(null)} />
      <ConfirmSheet
        open={ask === "uncertain"}
        onClose={() => setAsk(null)}
        title="تعليم غير المؤكد فاشلًا؟"
        confirmLabel="تعليمها فاشلة"
        text={
          <>
            <p>
              <span className="num">{uncertain}</span> رسالة بدأ إرسالها ولم يصل تأكيد من Meta. ربما وصلت فعلًا.
            </p>
            <p className="mt-2">إن علّمتها فاشلة يمكنك إعادة إرسالها، وقد تصل بعض الضيوف مرتين.</p>
          </>
        }
        onConfirm={() => run("uncertain", () => actions.markUncertainFailed(c._id), "عُلّمت فاشلة")}
      />
    </>
  );
}
