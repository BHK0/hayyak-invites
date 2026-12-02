import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  ArrowRight,
  Ban,
  Check,
  CheckCheck,
  Clock,
  FileText,
  Lock,
  MessagesSquare,
  Reply,
  Search,
  SendHorizontal,
  XCircle,
} from "lucide-react";
import { useBackend } from "../backend/context";
import { Avatar, Badge, Button, EmptyState, ListSkeleton, Sheet, Spinner } from "../components/ui";
import { useRun } from "../components/toast";
import { ChatBackdrop, WaBubble } from "../components/WaBubble";
import { MessageTimeline } from "../components/MessageTimeline";
import { cx, formatStamp, formatTime, toLocalPhone, windowHoursLeft, windowOpen } from "../lib/format";
import { PURPOSE_LABEL } from "../lib/labels";
import type { Conversation, Message } from "../lib/types";

const titleOf = (c: Conversation) => c.guestName ?? c.profileName ?? toLocalPhone(c.phone);

export function InboxScreen() {
  const { id } = useParams();
  const [search, setSearch] = useState("");
  const conversations = useBackend().useConversations(search.trim() || undefined);
  const current = conversations?.find((c) => c._id === id);

  return (
    <div className="h-full lg:grid lg:grid-cols-[340px_minmax(0,1fr)] lg:gap-4">
      <div className={cx("h-full min-h-0 overflow-y-auto px-4 pb-24 lg:rounded-card lg:border lg:border-line lg:bg-surface lg:px-0 lg:pb-0", id && "hidden lg:block")}>
        <div className="lg:px-4">
          <header className="pt-5 pb-3 lg:pt-4">
            <h1 className="text-[24px] leading-9 font-bold lg:text-[20px]">المحادثات</h1>
          </header>
          <div className="relative mb-3">
            <Search className="pointer-events-none absolute start-3.5 top-1/2 size-5 -translate-y-1/2 text-muted" aria-hidden />
            <input
              type="search"
              className="field ps-11"
              placeholder="ابحث بالاسم أو الرقم"
              aria-label="بحث في المحادثات"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <p className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1 px-1 text-[12px] text-muted">
            <span className="flex items-center gap-1.5">
              <span className="size-2 rounded-full bg-ok" aria-hidden />
              يمكن الرد بحرية
            </span>
            <span className="flex items-center gap-1.5">
              <Lock className="size-3.5" aria-hidden />
              مضى 24 ساعة: قالب فقط
            </span>
          </p>
        </div>
        {conversations === undefined ? (
          <ListSkeleton rows={6} />
        ) : conversations.length === 0 ? (
          <EmptyState
            icon={<MessagesSquare className="size-6" />}
            title={search ? "لا نتائج" : "لا توجد محادثات بعد"}
            text={search ? "لا محادثة تطابق البحث." : "تظهر هنا ردود الضيوف وأي رسالة تصل إلى رقم الحساب."}
          />
        ) : (
          <ul className="divide-y divide-line overflow-hidden rounded-card border border-line bg-surface lg:rounded-none lg:border-x-0 lg:border-b-0">
            {conversations.map((c) => (
              <li key={c._id}>
                <ConversationRow c={c} active={c._id === id} />
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className={cx("h-full min-h-0", !id && "hidden lg:block")}>
        {id ? (
          conversations === undefined ? (
            <div className="flex h-full items-center justify-center">
              <Spinner className="size-7" />
            </div>
          ) : current ? (
            <ChatView key={current._id} c={current} />
          ) : (
            <div className="flex h-full items-center justify-center lg:rounded-card lg:border lg:border-line lg:bg-surface">
              <EmptyState icon={<MessagesSquare className="size-6" />} title="المحادثة غير موجودة" action={<Link to="/inbox" className="font-medium text-pine">كل المحادثات</Link>} />
            </div>
          )
        ) : (
          <div className="flex h-full items-center justify-center rounded-card border border-dashed border-line-strong">
            <p className="text-[15px] text-muted">اختر محادثة لعرضها</p>
          </div>
        )}
      </div>
    </div>
  );
}

function ConversationRow({ c, active }: { c: Conversation; active: boolean }) {
  const open = windowOpen(c.lastInboundAt);
  return (
    <Link
      to={`/inbox/${c._id}`}
      aria-current={active ? "page" : undefined}
      className={cx("flex items-center gap-3 px-4 py-3", active ? "bg-pine-soft" : "hover:bg-paper")}
    >
      <Avatar name={titleOf(c)} />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className={cx("min-w-0 truncate text-[15px]", c.unreadCount ? "font-bold" : "font-medium")}>{titleOf(c)}</span>
          {!c.guestId && <Badge tone="wait" className="text-[11px] leading-5">ليس ضيفًا</Badge>}
          {c.guestIsTest && <Badge tone="brass" className="text-[11px] leading-5">تجربة</Badge>}
        </span>
        <span className={cx("block truncate text-[14px]", c.unreadCount ? "text-ink" : "text-muted")}>{c.lastPreview ?? " "}</span>
      </span>
      <span className="flex shrink-0 flex-col items-end gap-1">
        <span className={cx("text-[12px]", c.unreadCount ? "font-semibold text-pine" : "text-muted")}>
          {c.lastMessageAt ? formatStamp(c.lastMessageAt) : ""}
        </span>
        <span className="flex items-center gap-1.5">
          {open ? (
            <span className="size-2 rounded-full bg-ok" title="يمكن الرد الآن" aria-label="نافذة الرد مفتوحة" />
          ) : (
            <Lock className="size-3.5 text-muted/70" aria-label="نافذة الرد مغلقة" />
          )}
          {c.unreadCount > 0 && (
            <span className="num min-w-5 rounded-full bg-pine px-1.5 text-center text-[12px] leading-5 font-semibold text-white">
              {c.unreadCount}
            </span>
          )}
        </span>
      </span>
    </Link>
  );
}

/* ---------------- Chat ---------------- */

const dayFmt = new Intl.DateTimeFormat("ar-SA-u-nu-latn-ca-gregory", { weekday: "long", day: "numeric", month: "long" });

function Ticks({ m }: { m: Message }) {
  switch (m.status) {
    case "queued":
      return <Clock className="size-3.5 text-[#667781]" aria-label="في الطابور" />;
    case "sent":
      return <Check className="size-4 text-[#667781]" aria-label="أُرسلت" />;
    case "delivered":
      return <CheckCheck className="size-4 text-[#667781]" aria-label="وصلت" />;
    case "read":
      return <CheckCheck className="size-4 text-[#1a8fd6]" aria-label="قُرئت" />;
    case "failed":
      return <XCircle className="size-4 text-no" aria-label="فشلت" />;
    case "blocked":
      return <Ban className="size-4 text-warn" aria-label="محجوبة" />;
    default:
      return null;
  }
}

function Bubble({ m, onInspect }: { m: Message; onInspect: () => void }) {
  const out = m.direction === "out";
  const bad = m.status === "failed" || m.status === "blocked";
  const inner = (
    <>
      {m.kind === "template" && (
        <span className="mb-1 flex items-center gap-1 text-[12px] font-medium text-pine">
          <FileText className="size-3.5" aria-hidden />
          قالب
        </span>
      )}
      {m.kind === "button" && (
        <span className="mb-0.5 flex items-center gap-1 text-[12px] font-medium text-[#027eb5]">
          <Reply className="size-3.5" aria-hidden />
          ضغط زر
        </span>
      )}
      {m.kind === "media" ? (
        <span className="text-[15px] text-muted italic">مرفق (صورة أو ملف)</span>
      ) : (
        <span className="block text-[15px] leading-7 whitespace-pre-wrap text-[#111b21] [overflow-wrap:anywhere]" dir="auto">
          {m.body || <span className="text-muted">رسالة غير مدعومة</span>}
        </span>
      )}
      <span className="mt-0.5 flex items-center justify-end gap-1 text-[11px] text-[#667781]">
        {out && m.sentByEmail && m.sentByEmail !== "auto-reply" && <span className="truncate" dir="ltr">{m.sentByEmail.split("@")[0]}</span>}
        {out && m.sentByEmail === "auto-reply" && <span>رد تلقائي</span>}
        <span className="num">{formatTime(m.createdAt)}</span>
        {out && <Ticks m={m} />}
      </span>
    </>
  );
  const bubbleClass = cx(
    "block max-w-[85%] rounded-2xl px-3 pt-1.5 pb-1 text-start shadow-[0_1px_0.5px_rgba(0,0,0,0.13)] sm:max-w-[70%]",
    out ? "rounded-se-sm bg-bubble-out" : "rounded-ss-sm bg-bubble-in",
    bad && "ring-1 ring-no/40",
  );
  return (
    <div className={cx("flex flex-col", out ? "items-end" : "items-start")}>
      {out ? (
        <button type="button" onClick={onInspect} className={bubbleClass} aria-label="عرض حالة الرسالة">
          {inner}
        </button>
      ) : (
        <div className={bubbleClass}>{inner}</div>
      )}
      {m.buttons && m.buttons.length > 0 && (
        <div className="mt-0.5 w-full max-w-[85%] space-y-0.5 sm:max-w-[70%]">
          {m.buttons.map((b, i) => (
            <div key={i} className="flex min-h-9 items-center justify-center gap-1.5 rounded-xl bg-bubble-in/80 px-3 text-[14px] font-medium text-[#027eb5]">
              <Reply className="size-3.5" aria-hidden />
              <span className="truncate">{b}</span>
            </div>
          ))}
        </div>
      )}
      {bad && (
        <button
          type="button"
          onClick={onInspect}
          className={cx("mt-1 max-w-[85%] text-start text-[12px] leading-5 sm:max-w-[70%]", m.status === "failed" ? "text-no" : "text-warn")}
        >
          <span className="block font-semibold">{m.status === "failed" ? "لم تصل" : "حُجبت ولم تُرسل"}، اضغط للتفاصيل</span>
          {m.errorMessage && (
            <span className="block [overflow-wrap:anywhere]" dir="auto">
              {m.errorMessage}
            </span>
          )}
        </button>
      )}
    </div>
  );
}

function ChatView({ c }: { c: Conversation }) {
  const b = useBackend();
  const messages = b.useMessages(c._id);
  const { markRead, sendText } = b.useInboxActions();
  const { run, busy, report } = useRun();
  const nav = useNavigate();
  const [text, setText] = useState("");
  const [tplOpen, setTplOpen] = useState(false);
  const [inspect, setInspect] = useState<Message | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  const open = windowOpen(c.lastInboundAt, now);

  useEffect(() => {
    if (c.unreadCount > 0) markRead(c._id).catch(() => {});
  }, [c._id, c.unreadCount, markRead]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages?.length]);

  const grouped = useMemo(() => {
    const out: Array<{ day: string; items: Message[] }> = [];
    for (const m of messages ?? []) {
      const day = dayFmt.format(m.createdAt);
      if (out.length && out[out.length - 1].day === day) out[out.length - 1].items.push(m);
      else out.push({ day, items: [m] });
    }
    return out;
  }, [messages]);

  const send = async () => {
    const t = text.trim();
    if (!t) return;
    try {
      const r = await run("send", () => sendText(c._id, t));
      // the message is stored either way (blocked/failed show in the chat), so never resend by accident
      setText("");
      report(r, "أُرسل الرد");
    } catch {
      /* toast shown */
    }
  };

  return (
    <div className="flex h-full flex-col bg-chat lg:overflow-hidden lg:rounded-card lg:border lg:border-line">
      <header className="flex items-center gap-2 border-b border-line bg-surface px-2 py-2 lg:px-4">
        <button type="button" onClick={() => nav("/inbox")} className="inline-flex size-11 shrink-0 items-center justify-center rounded-xl text-ink-2 hover:bg-sunk lg:hidden" aria-label="العودة إلى المحادثات">
          <ArrowRight className="size-5" />
        </button>
        <Avatar name={titleOf(c)} className="size-9 text-[14px]" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[16px] font-semibold">{titleOf(c)}</p>
          <p className="flex items-center gap-2 text-[12px] text-muted">
            <span className="num">{toLocalPhone(c.phone)}</span>
            {!c.guestId && <span>ليس في قائمة الضيوف</span>}
          </p>
        </div>
        <span className={cx("shrink-0 rounded-full px-2.5 text-[12px] leading-6 font-medium", open ? "bg-ok-soft text-ok" : "bg-sunk text-muted")}>
          {open ? `مفتوحة ${windowHoursLeft(c.lastInboundAt!, now)} س` : "النافذة مغلقة"}
        </span>
      </header>

      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto px-3 py-3 lg:px-6">
        {messages === undefined ? (
          <div className="flex h-full items-center justify-center">
            <Spinner className="size-6" />
          </div>
        ) : messages.length === 0 ? (
          <p className="mt-10 text-center text-[14px] text-muted">لا رسائل في هذه المحادثة بعد.</p>
        ) : (
          <div className="space-y-1.5">
            {grouped.map((g) => (
              <Fragment key={g.day}>
                <p className="sticky top-0 z-10 mx-auto my-3 w-fit rounded-lg bg-surface/90 px-3 py-0.5 text-[12px] text-ink-2 shadow-sm">{g.day}</p>
                {g.items.map((m) => (
                  <Bubble key={m._id} m={m} onInspect={() => setInspect(m)} />
                ))}
              </Fragment>
            ))}
          </div>
        )}
      </div>

      <div className="pb-safe border-t border-line bg-surface px-3 py-2.5 lg:px-4">
        {open ? (
          <div className="flex items-end gap-2">
            <button type="button" onClick={() => setTplOpen(true)} className="inline-flex size-11 shrink-0 items-center justify-center rounded-xl text-ink-2 hover:bg-sunk" aria-label="إرسال قالب" title="إرسال قالب">
              <FileText className="size-5" />
            </button>
            <textarea
              rows={1}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && window.matchMedia("(min-width: 1024px)").matches) {
                  e.preventDefault();
                  void send();
                }
              }}
              placeholder="اكتب ردًا"
              aria-label="نص الرد"
              className="field max-h-36 min-h-11 flex-1 resize-none py-2.5 leading-6 [field-sizing:content]"
            />
            <button
              type="button"
              onClick={send}
              disabled={!text.trim() || busy === "send"}
              className="inline-flex size-11 shrink-0 items-center justify-center rounded-full bg-pine text-white disabled:bg-pine/40"
              aria-label="إرسال"
            >
              {busy === "send" ? <Spinner className="size-5 text-white" /> : <SendHorizontal className="size-5 -scale-x-100" />}
            </button>
          </div>
        ) : (
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <p className="flex flex-1 items-start gap-2 text-[14px] leading-6 text-ink-2">
              <Lock className="mt-1 size-4 shrink-0 text-muted" aria-hidden />
              {c.lastInboundAt
                ? "مرّ أكثر من 24 ساعة على آخر رسالة من هذا الرقم، فلا يسمح واتساب بالرد الحر. يمكنك إرسال قالب معتمد."
                : "لم يكتب هذا الرقم بعد، فلا يسمح واتساب بالرد الحر. يمكنك إرسال قالب معتمد."}
            </p>
            <Button size="sm" icon={<FileText className="size-[18px]" />} onClick={() => setTplOpen(true)}>
              إرسال قالب
            </Button>
          </div>
        )}
      </div>

      <SendTemplateSheet open={tplOpen} onClose={() => setTplOpen(false)} c={c} />
      <MessageTimeline open={!!inspect} messageId={inspect?._id} onClose={() => setInspect(null)} />
    </div>
  );
}

function SendTemplateSheet({ open, onClose, c }: { open: boolean; onClose: () => void; c: Conversation }) {
  const b = useBackend();
  const templates = b.useTemplates();
  const { sendTemplate } = b.useInboxActions();
  const { run, busy, report } = useRun();
  const approved = templates?.filter((t) => t.status === "APPROVED");
  const [sel, setSel] = useState<string | null>(null);
  const tpl = approved?.find((t) => t._id === sel);
  const name = c.guestName ?? c.profileName ?? "";

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="إرسال قالب"
      footer={
        <Button
          className="w-full"
          disabled={!tpl}
          busy={busy === "tpl"}
          onClick={async () => {
            if (!tpl) return;
            try {
              const r = await run("tpl", () => sendTemplate(c._id, tpl._id));
              report(r, "أُرسل القالب");
              onClose();
            } catch {
              /* toast shown */
            }
          }}
        >
          إرسال إلى {titleOf(c)}
        </Button>
      }
    >
      {approved === undefined ? (
        <div className="flex justify-center py-8">
          <Spinner />
        </div>
      ) : approved.length === 0 ? (
        <p className="py-6 text-center text-[15px] text-muted">لا يوجد قالب معتمد بعد.</p>
      ) : (
        <div className="space-y-3">
          <div role="radiogroup" aria-label="القالب" className="space-y-2">
            {approved.map((t) => (
              <button
                key={t._id}
                type="button"
                role="radio"
                aria-checked={sel === t._id}
                onClick={() => setSel(t._id)}
                className={cx("w-full rounded-xl border px-3.5 py-3 text-start", sel === t._id ? "border-pine bg-pine-soft/50" : "border-line")}
              >
                <span className="block text-[15px] font-semibold">{PURPOSE_LABEL[t.purpose]}</span>
                <span className="block truncate text-[12px] text-muted" dir="ltr">
                  {t.name}
                </span>
              </button>
            ))}
          </div>
          {tpl && (
            <ChatBackdrop>
              <WaBubble body={tpl.bodyText} name={name || "اسم الضيف"} buttons={tpl.buttons.map((x) => x.text)} />
            </ChatBackdrop>
          )}
        </div>
      )}
    </Sheet>
  );
}
