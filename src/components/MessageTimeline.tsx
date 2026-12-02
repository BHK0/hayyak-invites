import { Ban, Check, CheckCheck, Clock, Eye, HelpCircle, Send, XCircle } from "lucide-react";
import { useBackend } from "../backend/context";
import { formatDateTime, cx } from "../lib/format";
import { Sheet, Spinner } from "./ui";

const EVENT: Record<string, { label: string; icon: typeof Check; tone: string }> = {
  queued: { label: "في الطابور", icon: Clock, tone: "text-wait bg-wait-soft" },
  sending: { label: "جارٍ الإرسال", icon: Clock, tone: "text-wait bg-wait-soft" },
  api_accepted: { label: "قبلتها Meta", icon: Send, tone: "text-info bg-info-soft" },
  api_error: { label: "رفضتها Meta", icon: XCircle, tone: "text-no bg-no-soft" },
  api_uncertain: { label: "انقطع الاتصال: لا نعرف إن وصلت Meta", icon: HelpCircle, tone: "text-odd bg-odd-soft" },
  played: { label: "شُغّلت", icon: Eye, tone: "text-ok bg-ok-soft" },
  sent: { label: "أُرسلت", icon: Check, tone: "text-info bg-info-soft" },
  delivered: { label: "وصلت إلى جوال الضيف", icon: CheckCheck, tone: "text-info bg-info-soft" },
  read: { label: "قُرئت", icon: Eye, tone: "text-ok bg-ok-soft" },
  failed: { label: "فشلت", icon: XCircle, tone: "text-no bg-no-soft" },
  blocked: { label: "حُجبت قبل الإرسال", icon: Ban, tone: "text-warn bg-warn-soft" },
};

const SEND_STATE: Record<string, string> = {
  held_for_quality_assessment: "أوقفتها Meta مؤقتًا لتقييم الجودة قبل التسليم",
  paused: "أوقفت Meta تسليم هذا القالب مؤقتًا",
};

/** Full status history of one outgoing message, from queue to read or failure. */
export function MessageTimeline({
  open,
  messageId,
  title,
  onClose,
}: {
  open: boolean;
  messageId: string | undefined;
  title?: string;
  onClose: () => void;
}) {
  const events = useBackend().useMessageEvents(open ? messageId : undefined);
  return (
    <Sheet open={open} onClose={onClose} title={title ?? "حالة الرسالة"}>
      {!messageId ? (
        <p className="py-6 text-center text-[15px] text-muted">لم تُرسل إلى Meta بعد، فلا يوجد سجل لها.</p>
      ) : events === undefined ? (
        <div className="flex justify-center py-10">
          <Spinner />
        </div>
      ) : events.length === 0 ? (
        <p className="py-6 text-center text-[15px] text-muted">لم تُرسل بعد. ما زالت في الطابور.</p>
      ) : (
        <ol className="relative space-y-0 pb-2">
          {events.map((e, i) => {
            const meta = EVENT[e.status] ?? { label: e.status, icon: Clock, tone: "text-wait bg-wait-soft" };
            const Icon = meta.icon;
            const last = i === events.length - 1;
            return (
              <li key={i} className="relative flex gap-3 pb-5">
                {!last && <span className="absolute start-[19px] top-10 bottom-0 w-px bg-line-strong" aria-hidden />}
                <span className={cx("relative flex size-10 shrink-0 items-center justify-center rounded-full", meta.tone)}>
                  <Icon className="size-[18px]" aria-hidden />
                </span>
                <div className="min-w-0 flex-1 pt-1.5">
                  <p className="text-[15px] font-semibold">{meta.label}</p>
                  <p className="text-[13px] text-muted">{formatDateTime(e.at)}</p>
                  {e.sendState && e.sendState !== "accepted" && (
                    <p className="mt-1 text-[13px] leading-5 text-warn">{SEND_STATE[e.sendState] ?? e.sendState}</p>
                  )}
                  {(e.errorCode !== undefined || e.errorMessage || e.errorTitle) && (
                    <div className="mt-2 rounded-lg bg-no-soft px-3 py-2 text-[13px] leading-5 text-no">
                      {e.errorCode !== undefined && (
                        <p className="font-semibold">
                          رمز الخطأ <span className="num">{e.errorCode}</span>
                        </p>
                      )}
                      {[e.errorTitle, e.errorMessage, e.errorDetails]
                        .filter((x, j, a): x is string => !!x && a.indexOf(x) === j)
                        .map((x) => (
                          <p key={x} dir="auto" className="[overflow-wrap:anywhere]">
                            {x}
                          </p>
                        ))}
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </Sheet>
  );
}
