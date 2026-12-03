import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ArrowRight, FileText, FlaskConical, Lock, MessagesSquare, Paperclip, Reply, Search, SendHorizontal, Trash2, X } from "lucide-react";
import { useBackend, useSession } from "../backend/context";
import { Avatar, Badge, Button, Chip, ConfirmSheet, EmptyState, ErrorNote, FadeRow, IconButton, ListSkeleton, Sheet, Spinner } from "../components/ui";
import { useRun, useToast } from "../components/toast";
import { BodyWithName, ChatBackdrop, MessageText, WaBubble } from "../components/WaBubble";
import { MessageTimeline } from "../components/MessageTimeline";
import { MessageMedia, sizeText } from "../components/MessageMedia";
import { classifyUpload } from "../../convex/lib/media";
import { InboxOnlyHeader } from "../components/AppShell";
import { StateIcon } from "../components/status";
import { cx, formatStamp, formatTime, toLocalPhone, windowHoursLeft, windowOpen } from "../lib/format";
import { hoursText } from "../lib/arabic";
import { ConvexError } from "convex/values";
import { errorText } from "../lib/errors";
import { STATE_LABEL, templateBlocked, templateBlockedReason, templateTitle } from "../lib/labels";
import { arabicError } from "../lib/metaErrors";
import type { Conversation, InboxFilter, Message } from "../lib/types";

const titleOf = (c: Conversation) => c.guestName ?? c.profileName ?? toLocalPhone(c.phone);
const filterKey = (f: InboxFilter) => (f.kind === "category" ? `c:${f.category}` : f.kind === "assignee" ? `a:${f.assigneeId}` : f.kind);
const sameFilter = (a: InboxFilter, b: InboxFilter) => filterKey(a) === filterKey(b);

export function InboxScreen() {
  const { id } = useParams();
  const b = useBackend();
  const { isInbox, isAdmin } = useSession();
  const nav = useNavigate();
  const { deleteConversation } = b.useInboxActions();
  const { run } = useRun();
  const [toDelete, setToDelete] = useState<Conversation | null>(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<InboxFilter>({ kind: "all" });
  const conversations = b.useConversations(search.trim() || undefined, filter);
  const filters = b.useInboxFilters();
  // the open chat is looked up in the unfiltered list, so a filter never hides the conversation you are in
  const everything = b.useConversations(undefined, { kind: "all" });
  const current = everything?.find((c) => c._id === id);
  const filtered = !!search.trim() || filter.kind !== "all";

  return (
    <div className="h-full lg:grid lg:grid-cols-[360px_minmax(0,1fr)] lg:gap-4">
      <div
        className={cx(
          "h-full min-h-0 overflow-y-auto px-4 pb-6 lg:rounded-card lg:border lg:border-line lg:bg-surface lg:px-0 lg:pb-0",
          id && "hidden lg:block",
        )}
      >
        <div className="lg:px-4">
          <header className="pt-5 pb-3 lg:pt-4">
            <h1 className="text-[24px] leading-9 font-bold lg:text-[20px]">المحادثات</h1>
          </header>
          <div className="relative">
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
          <div className="mt-2.5 mb-3" role="toolbar" aria-label="تصفية المحادثات">
            <FadeRow>
              <Chip active={filter.kind === "all"} onClick={() => setFilter({ kind: "all" })}>
                الكل
              </Chip>
              <Chip active={filter.kind === "unread"} onClick={() => setFilter({ kind: "unread" })} count={filters?.unread}>
                غير مقروءة
              </Chip>
              {filters?.mine !== undefined && (
                <Chip active={filter.kind === "mine"} onClick={() => setFilter({ kind: "mine" })} count={filters.mine}>
                  ضيوفي
                </Chip>
              )}
              {filters?.categories.map((x) => {
                const f: InboxFilter = { kind: "category", category: x.category };
                return (
                  <Chip key={x.category} active={sameFilter(filter, f)} onClick={() => setFilter(f)} count={x.count}>
                    {x.category}
                  </Chip>
                );
              })}
              {filters?.assignees?.map((x) => {
                const f: InboxFilter = { kind: "assignee", assigneeId: x.assigneeId };
                return (
                  <Chip key={x.assigneeId} active={sameFilter(filter, f)} onClick={() => setFilter(f)} count={x.count}>
                    {x.name}
                  </Chip>
                );
              })}
            </FadeRow>
          </div>
        </div>
        {conversations === undefined ? (
          <ListSkeleton rows={6} />
        ) : conversations.length === 0 ? (
          <EmptyState
            icon={<MessagesSquare className="size-6" />}
            title={filtered ? "لا نتائج" : "لا توجد محادثات بعد"}
            text={
              filter.kind === "unread"
                ? "قرأت كل الرسائل."
                : filtered
                  ? "لا محادثة تطابق البحث أو التصفية."
                  : "تظهر هنا ردود الضيوف وأي رسالة تصل إلى رقم الحساب."
            }
          />
        ) : (
          <ul className="divide-y divide-line overflow-hidden rounded-card border border-line bg-surface lg:rounded-none lg:border-x-0 lg:border-b-0">
            {conversations.map((c) => (
              <li key={c._id}>
                {isAdmin ? (
                  <SwipeToDelete onDelete={() => setToDelete(c)}>
                    <ConversationRow c={c} active={c._id === id} showOwner />
                  </SwipeToDelete>
                ) : (
                  <ConversationRow c={c} active={c._id === id} showOwner={!isInbox} />
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className={cx("h-full min-h-0", !id && "hidden lg:block")}>
        {id ? (
          everything === undefined ? (
            <div className="flex h-full items-center justify-center">
              <Spinner className="size-7" />
            </div>
          ) : current ? (
            <ChatView key={current._id} c={current} onDelete={isAdmin ? () => setToDelete(current) : undefined} />
          ) : (
            <div className="flex h-full flex-col lg:items-center lg:justify-center lg:rounded-card lg:border lg:border-line lg:bg-surface">
              {/* on phones the chat route hides the inbox-only header; this screen keeps it */}
              {isInbox && <InboxOnlyHeader className="lg:hidden" />}
              <div className="flex flex-1 items-center justify-center">
              <EmptyState
                icon={<MessagesSquare className="size-6" />}
                title="المحادثة غير موجودة"
                action={
                  <Link to="/inbox" className="font-medium text-pine">
                    كل المحادثات
                  </Link>
                }
              />
              </div>
            </div>
          )
        ) : (
          <div className="flex h-full items-center justify-center rounded-card border border-dashed border-line-strong">
            <p className="text-[15px] text-muted">اختر محادثة لعرضها</p>
          </div>
        )}
      </div>
      <ConfirmSheet
        open={!!toDelete}
        onClose={() => setToDelete(null)}
        title="حذف المحادثة؟"
        danger
        confirmLabel="حذف"
        text={
          <>
            تُحذف محادثة <span className="font-medium text-ink">{toDelete && titleOf(toDelete)}</span> ورسائلها من التطبيق نهائيًا. لا يُحذف شيء من
            واتساب نفسه.
          </>
        }
        onConfirm={async () => {
          if (!toDelete) return;
          await run("del", () => deleteConversation(toDelete._id), "حُذفت المحادثة");
          if (toDelete._id === id) nav("/inbox", { replace: true });
        }}
      />
    </div>
  );
}

const SWIPE_WIDTH = 84;

/** WhatsApp-style: drag the row sideways to uncover a delete button behind it (touch screens; admins only). */
function SwipeToDelete({ children, onDelete }: { children: React.ReactNode; onDelete: () => void }) {
  const [dx, setDx] = useState(0);
  const [dragging, setDragging] = useState(false);
  const start = useRef<{ x: number; y: number; base: number; axis: "x" | "y" | null } | null>(null);
  const moved = useRef(false);
  // the page is right-to-left: the button sits at the left edge and the row slides right to uncover it
  const clamp = (v: number) => Math.max(0, Math.min(SWIPE_WIDTH, v));

  return (
    <div className="relative overflow-hidden">
      <button
        type="button"
        tabIndex={dx > 0 ? 0 : -1}
        aria-hidden={dx === 0}
        onClick={() => {
          setDx(0);
          onDelete();
        }}
        className="absolute inset-y-0 left-0 flex flex-col items-center justify-center gap-0.5 bg-no text-[12px] font-semibold text-white"
        style={{ width: SWIPE_WIDTH }}
      >
        <Trash2 className="size-5" aria-hidden />
        حذف
      </button>
      <div
        className={cx("relative bg-surface", !dragging && "transition-transform duration-200")}
        style={{ transform: `translateX(${dx}px)`, touchAction: "pan-y" }}
        onTouchStart={(e) => {
          const t = e.touches[0];
          start.current = { x: t.clientX, y: t.clientY, base: dx, axis: null };
          moved.current = false;
        }}
        onTouchMove={(e) => {
          const s = start.current;
          if (!s) return;
          const t = e.touches[0];
          const mx = t.clientX - s.x;
          const my = t.clientY - s.y;
          if (!s.axis) {
            if (Math.abs(mx) < 8 && Math.abs(my) < 8) return;
            s.axis = Math.abs(mx) > Math.abs(my) ? "x" : "y";
          }
          if (s.axis !== "x") return;
          moved.current = true;
          setDragging(true);
          setDx(clamp(s.base + mx));
        }}
        onTouchEnd={() => {
          if (start.current?.axis === "x") setDx((v) => (v > SWIPE_WIDTH / 2 ? SWIPE_WIDTH : 0));
          start.current = null;
          setDragging(false);
        }}
        onClickCapture={(e) => {
          // a swipe is not a tap, and a tap on an open row only closes it
          if (moved.current || dx > 0) {
            e.preventDefault();
            e.stopPropagation();
            moved.current = false;
            setDx(0);
          }
        }}
      >
        {children}
      </div>
    </div>
  );
}

/** A row like WhatsApp's chat list: name, last message, time, unread count. (The reply window lives in the chat.) */
function ConversationRow({ c, active, showOwner }: { c: Conversation; active: boolean; showOwner: boolean }) {
  return (
    <Link
      to={`/inbox/${c._id}`}
      aria-current={active ? "page" : undefined}
      className={cx("flex items-center gap-3 px-4 py-3", active ? "bg-pine-soft" : "hover:bg-paper")}
    >
      <Avatar name={titleOf(c)} />
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className={cx("min-w-0 truncate text-[15px]", c.unreadCount ? "font-bold" : "font-medium")}>{titleOf(c)}</span>
          {!c.guestId && (
            <Badge tone="wait" className="shrink-0 text-[11px] leading-5">
              ليس ضيفًا
            </Badge>
          )}
          {c.guestIsTest && (
            <Badge tone="brass" className="shrink-0 text-[11px] leading-5">
              تجربة
            </Badge>
          )}
        </span>
        <span className={cx("block truncate text-[14px]", c.unreadCount ? "text-ink" : "text-muted")}>{c.lastPreview ?? " "}</span>
        {showOwner && c.assigneeName && <span className="block truncate text-[12px] text-muted">مسؤول: {c.assigneeName}</span>}
      </span>
      <span className="flex shrink-0 flex-col items-end gap-1">
        <span className={cx("text-[12px]", c.unreadCount ? "font-semibold text-pine" : "text-muted")}>
          {c.lastMessageAt ? formatStamp(c.lastMessageAt) : ""}
        </span>
        {c.unreadCount > 0 ? (
          <span
            className="min-w-5 rounded-full bg-pine px-1.5 text-center text-[12px] leading-5 font-semibold text-white tabular-nums"
            aria-label={`${c.unreadCount} غير مقروءة`}
          >
            {c.unreadCount}
          </span>
        ) : (
          <span className="h-5" aria-hidden />
        )}
      </span>
    </Link>
  );
}

/* ---------------- Chat ---------------- */

const dayFmt = new Intl.DateTimeFormat("ar-SA-u-nu-latn-ca-gregory", { weekday: "long", day: "numeric", month: "long" });

type OutState = "queued" | "dispatching" | "sent" | "delivered" | "read" | "failed" | "blocked" | "uncertain";
const isOutState = (s: Message["status"]): s is OutState => s !== "received";

function Bubble({ m, onInspect, latestOut, onRetryMedia }: { m: Message; onInspect: () => void; latestOut: boolean; onRetryMedia?: () => void }) {
  const out = m.direction === "out";
  // a file, place or contact card has its own controls, so the bubble itself is not one big button
  const rich = !!(m.media || m.location || m.contacts?.length);
  const blocked = m.status === "blocked";
  const bad = m.status === "failed" || blocked || m.status === "uncertain";
  const inner = (
    <>
      {m.kind === "template" && (
        <span className={cx("mb-1 flex items-center gap-1 text-[12px] font-medium", blocked ? "text-muted" : "text-pine")}>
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
      {rich ? (
        <MessageMedia m={m} onRetry={onRetryMedia} />
      ) : m.kind === "media" ? (
        <span className="text-[15px] text-muted italic">{m.body || "مرفق (صورة أو ملف)"}</span>
      ) : m.body ? (
        <span dir="auto" className={cx("block text-[15px] leading-7 [overflow-wrap:anywhere]", blocked ? "text-ink-2" : "text-[#111b21]")}>
          <MessageText body={m.body} />
        </span>
      ) : (
        <span className="text-[15px] text-muted">رسالة غير مدعومة</span>
      )}
      <span
        className={cx("mt-0.5 flex flex-wrap items-center justify-end gap-x-1.5 text-[12px] text-[#3e4c53]", out && rich && "cursor-pointer")}
        {...(out && rich ? { role: "button", tabIndex: 0, onClick: onInspect, "aria-label": "عرض حالة الرسالة" } : {})}
      >
        {out && senderName(m) && <span className="truncate">{senderName(m)}</span>}
        <span>{formatTime(m.createdAt)}</span>
        {out && isOutState(m.status) && (
          // every outgoing message says its state in words; ticks never carry the meaning alone
          <span
            className={cx(
              "inline-flex items-center gap-0.5",
              m.status === "failed" && "font-semibold text-no",
              m.status === "uncertain" && "font-semibold text-warn",
              blocked && "font-semibold text-ink-2",
              m.status === "read" && "text-[#0f6aa8]",
              latestOut && "font-semibold",
            )}
          >
            <StateIcon state={m.status} className="size-4" />
            {STATE_LABEL[m.status]}
          </span>
        )}
      </span>
    </>
  );
  const bubbleClass = cx(
    "block max-w-[85%] rounded-2xl px-3 pt-1.5 pb-1 text-start sm:max-w-[70%]",
    !out
      ? "rounded-ss-sm bg-bubble-in shadow-[0_1px_0.5px_rgba(0,0,0,0.13)]"
      : blocked
        ? "rounded-se-sm border border-dashed border-[#9aa39e] bg-[#eef0ee]"
        : "rounded-se-sm bg-bubble-out shadow-[0_1px_0.5px_rgba(0,0,0,0.13)]",
    m.status === "failed" && "ring-1 ring-no/40",
    m.status === "uncertain" && "ring-1 ring-st-uncertain/60",
  );
  const mutedButtons = m.status === "failed" || blocked;
  return (
    <div className={cx("flex flex-col", out ? "items-end" : "items-start")}>
      {out && !rich ? (
        <button type="button" onClick={onInspect} className={bubbleClass} aria-label="عرض حالة الرسالة">
          {inner}
        </button>
      ) : (
        <div className={bubbleClass}>{inner}</div>
      )}
      {m.buttons && m.buttons.length > 0 && (
        // a record of the quick replies the guest saw, not buttons for the organiser
        <div className={cx("mt-1 w-full max-w-[85%] sm:max-w-[70%]", mutedButtons && "opacity-50 grayscale")}>
          <p className="mb-1 text-[11px] leading-4 text-[#5b6a72]">{mutedButtons ? "أزرار لم تظهر للضيف" : "أزرار ظهرت للضيف"}</p>
          <ul className="flex flex-wrap justify-start gap-1.5">
            {m.buttons.map((x, i) => (
              <li
                key={i}
                className="inline-flex items-center gap-1 rounded-full border border-dashed border-[#9fb3bd] px-2.5 text-[13px] leading-6 text-[#3f6f8a] select-none"
              >
                <Reply className="size-3" aria-hidden />
                {x}
              </li>
            ))}
          </ul>
        </div>
      )}
      {bad && out && (
        <ErrorNote
          className="mt-1 w-full max-w-[85%] sm:max-w-[70%]"
          tone={m.status === "failed" ? "no" : m.status === "uncertain" ? "warn" : "wait"}
          arabic={
            m.errorArabic ??
            arabicError(m.errorCode, m.errorMessage, blocked ? "blocked" : m.status === "uncertain" ? "uncertain" : "failed")
          }
          code={m.errorCode}
          raw={m.errorMessage}
        />
      )}
    </div>
  );
}

/** Arabic display name of the sender; never an email. */
function senderName(m: Message): string | undefined {
  if (m.sentByName) return m.sentByName;
  if (m.sentByEmail === "auto-reply") return "رد تلقائي";
  return undefined;
}

function ChatView({ c, onDelete }: { c: Conversation; onDelete?: () => void }) {
  const b = useBackend();
  const { isInbox } = useSession();
  const messages = b.useMessages(c._id);
  const { markRead, sendText, sendMedia, retryMedia } = b.useInboxActions();
  const { run, busy, report } = useRun();
  const toast = useToast();
  const nav = useNavigate();
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const fileKind = file ? classifyUpload(file.type, file.size) : null;
  const pickFile = (f: File | undefined) => {
    if (!f) return;
    const k = classifyUpload(f.type, f.size);
    if (!k.ok) return toast.error(k.reason);
    setFile(f);
  };
  const [tplOpen, setTplOpen] = useState(false);
  const [inspect, setInspect] = useState<Message | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  const open = windowOpen(c.lastInboundAt, now);
  // a "محادثات فقط" account replies with text only; templates are for organisers
  const canTemplate = !isInbox;
  // in test mode nothing reaches a number other than the test number: say so where they would type
  const filters = b.useInboxFilters();
  const testBlocked = !!filters?.testMode && !c.guestIsTest && !c.isTestNumber;

  useEffect(() => {
    if (c.unreadCount > 0) markRead(c._id).catch(() => {});
  }, [c._id, c.unreadCount, markRead]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages?.length]);

  const latestOutId = useMemo(() => [...(messages ?? [])].reverse().find((m) => m.direction === "out")?._id, [messages]);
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
    if (file) {
      try {
        const r = await run("send", () => sendMedia(c._id, file, t || undefined));
        setFile(null);
        setText("");
        report(r, "أُرسل الملف");
      } catch {
        /* toast shown */
      }
      return;
    }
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
        <button
          type="button"
          onClick={() => nav("/inbox")}
          className="inline-flex size-11 shrink-0 items-center justify-center rounded-xl text-ink-2 hover:bg-sunk lg:hidden"
          aria-label="العودة إلى المحادثات"
        >
          <ArrowRight className="size-5" />
        </button>
        <Avatar name={titleOf(c)} className="size-9 text-[14px]" />
        <div className="min-w-0 flex-1">
          {/* long names wrap to two lines so similar names can be told apart at a glance */}
          <p className="line-clamp-2 text-[16px] leading-6 font-semibold [overflow-wrap:anywhere]" title={titleOf(c)}>
            {titleOf(c)}
          </p>
          <p className="flex flex-wrap items-center gap-x-2 text-[12px] text-muted">
            <span className="tabular-nums">{toLocalPhone(c.phone)}</span>
            {c.guestIsTest && (
              <Badge tone="brass" className="text-[11px] leading-5">
                تجربة
              </Badge>
            )}
            {c.guestCategory && <span>{c.guestCategory}</span>}
            {!c.guestId && <span>ليس في قائمة الضيوف</span>}
          </p>
        </div>
        <span
          className={cx(
            "max-w-[46%] shrink-0 rounded-lg px-2 py-0.5 text-center text-[12px] leading-5 font-medium",
            open && !testBlocked ? "bg-ok-soft text-ok" : "bg-sunk text-muted",
          )}
        >
          {testBlocked ? (
            <>
              <span className="block">{open ? "النافذة مفتوحة" : "النافذة مغلقة"}</span>
              <span className="block font-normal">الإرسال متوقف</span>
            </>
          ) : open ? (
            <>
              <span className="block">النافذة مفتوحة</span>
              <span className="block font-normal">باقٍ {hoursText(windowHoursLeft(c.lastInboundAt!, now))}</span>
            </>
          ) : (
            <>
              <span className="block">النافذة مغلقة</span>
              <span className="block font-normal">{canTemplate ? "قالب فقط" : "لا رد حر"}</span>
            </>
          )}
        </span>
        {onDelete && (
          <IconButton label="حذف المحادثة" tone="danger" onClick={onDelete} className="-me-1">
            <Trash2 className="size-5" />
          </IconButton>
        )}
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
            {grouped.map((g, gi) => (
              <Fragment key={`${g.day}-${gi}`}>
                <p className="mx-auto my-3 w-fit rounded-lg bg-surface/90 px-3 py-0.5 text-[12px] text-ink-2 shadow-sm">{g.day}</p>
                {g.items.map((m) => (
                  <Bubble
                    key={m._id}
                    m={m}
                    latestOut={m._id === latestOutId}
                    onInspect={() => setInspect(m)}
                    onRetryMedia={() => void run("retryMedia", () => retryMedia(m._id)).catch(() => {})}
                  />
                ))}
              </Fragment>
            ))}
          </div>
        )}
      </div>

      <div className="pb-safe border-t border-line bg-surface px-3 py-2.5 lg:px-4">
        {testBlocked && open && (
          <p
            role="status"
            className="mb-2 flex items-start gap-2 rounded-lg bg-brass-soft px-3 py-2 text-[13px] leading-5 font-medium text-[#5e430f]"
          >
            <FlaskConical className="mt-0.5 size-4 shrink-0 text-brass" aria-hidden />
            وضع التجربة مفعّل: الإرسال إلى هذا الرقم متوقف.
          </p>
        )}
        {open && file && (
          <div className="mb-2 flex items-center gap-2 rounded-xl border border-line bg-paper px-3 py-2">
            <Paperclip className="size-4 shrink-0 text-muted" aria-hidden />
            <span className="min-w-0 flex-1">
              <span dir="auto" className="block truncate text-[14px] font-medium">
                {file.name}
              </span>
              <span className="block text-[12px] text-muted">
                {fileKind?.ok ? { image: "يُرسل صورة", video: "يُرسل فيديو", audio: "يُرسل مقطعًا صوتيًا", document: "يُرسل ملفًا" }[fileKind.type] : ""}
                {" · "}
                {sizeText(file.size)}
              </span>
            </span>
            <IconButton label="إزالة الملف" onClick={() => setFile(null)}>
              <X className="size-5" />
            </IconButton>
          </div>
        )}
        {open ? (
          <div className="flex items-end gap-2">
            <input
              ref={picker}
              type="file"
              className="hidden"
              onChange={(e) => {
                pickFile(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
            <button
              type="button"
              disabled={testBlocked || busy === "send"}
              onClick={() => picker.current?.click()}
              className="inline-flex size-11 shrink-0 items-center justify-center rounded-xl text-ink-2 hover:bg-sunk disabled:opacity-35"
              aria-label="إرفاق ملف"
              title="إرفاق صورة أو فيديو أو ملف"
            >
              <Paperclip className="size-5" />
            </button>
            {canTemplate && (
              <button
                type="button"
                disabled={testBlocked}
                onClick={() => setTplOpen(true)}
                className="inline-flex size-11 shrink-0 items-center justify-center rounded-xl text-ink-2 hover:bg-sunk disabled:opacity-35"
                aria-label="إرسال قالب"
                title="إرسال قالب"
              >
                <FileText className="size-5" />
              </button>
            )}
            <textarea
              rows={1}
              disabled={testBlocked}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && window.matchMedia("(min-width: 1024px)").matches) {
                  e.preventDefault();
                  void send();
                }
              }}
              placeholder={testBlocked ? "الرد متوقف في وضع التجربة" : file ? (fileKind?.ok && fileKind.type === "audio" ? "المقطع الصوتي يُرسل بلا نص" : "أضف وصفًا (اختياري)") : "اكتب ردًا"}
              aria-label="نص الرد"
              className="field max-h-36 min-h-11 flex-1 resize-none py-2.5 leading-6 [field-sizing:content]"
            />
            <button
              type="button"
              onClick={send}
              disabled={testBlocked || (!text.trim() && !file) || busy === "send"}
              className={cx(
                "inline-flex size-11 shrink-0 items-center justify-center rounded-full bg-pine text-white",
                testBlocked ? "disabled:bg-line-strong" : "disabled:bg-pine/40",
              )}
              aria-label="إرسال"
            >
              {busy === "send" ? <Spinner className="size-5 text-white" /> : <SendHorizontal className="size-5 -scale-x-100" />}
            </button>
          </div>
        ) : testBlocked ? (
          // window closed AND test mode: one notice, no template offer beside a button that would not work
          <p
            role="status"
            className="flex items-start gap-2 rounded-lg bg-brass-soft px-3 py-2.5 text-[14px] leading-6 text-[#5e430f]"
          >
            <FlaskConical className="mt-1 size-4 shrink-0 text-brass" aria-hidden />
            <span>
              <span className="block font-medium">وضع التجربة مفعّل: الإرسال إلى هذا الرقم متوقف.</span>
              <span className="block text-[13px] leading-5">
                {canTemplate
                  ? "ونافذة الرد مغلقة، فبعد إيقاف وضع التجربة لا يُرسل إليه إلا قالب."
                  : "ونافذة الرد مغلقة، فبعد إيقاف وضع التجربة يرسل المنظّم له قالبًا إن لزم."}
              </span>
            </span>
          </p>
        ) : (
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <p className="flex flex-1 items-start gap-2 text-[14px] leading-6 text-ink-2">
              <Lock className="mt-1 size-4 shrink-0 text-muted" aria-hidden />
              {(c.lastInboundAt
                ? "مرّ أكثر من 24 ساعة على آخر رسالة من هذا الرقم، فلا يسمح واتساب بالرد الحر."
                : "لم يكتب هذا الرقم بعد، فلا يسمح واتساب بالرد الحر.") +
                (canTemplate ? " يمكنك إرسال قالب معتمد." : " إرسال القوالب للمنظّم فقط.")}
            </p>
            {canTemplate && (
              <Button size="sm" icon={<FileText className="size-[18px]" />} onClick={() => setTplOpen(true)}>
                إرسال قالب
              </Button>
            )}
          </div>
        )}
      </div>

      {canTemplate && <SendTemplateSheet open={tplOpen} onClose={() => setTplOpen(false)} c={c} />}
      <MessageTimeline open={!!inspect} messageId={inspect?._id} onClose={() => setInspect(null)} />
    </div>
  );
}

/** The server refuses a template already sent to this number unless asked to send it again. */
type DuplicateReason = "sent" | "pending" | "uncertain" | "other_invitation";
/** The server refuses a template already sent (or queued, or maybe sent) to this number; data carries the reason. */
function duplicateReason(e: unknown): DuplicateReason | null {
  if (e instanceof ConvexError && e.data && typeof e.data === "object" && (e.data as { code?: string }).code === "duplicate") {
    const r = (e.data as { reason?: string }).reason;
    return r === "pending" || r === "uncertain" || r === "other_invitation" ? r : "sent";
  }
  // older servers sent a plain Arabic string
  return /من قبل|ربما أُرسل/.test(errorText(e)) ? "sent" : null;
}
const INVITATION_DUPLICATE_TEXT: Record<DuplicateReason, string> = {
  sent: "سبق إرسال هذه الدعوة إلى هذا الرقم.",
  pending: "هذه الدعوة في قائمة الإرسال لهذا الرقم، ولم تُرسل بعد.",
  uncertain: "أُرسلت هذه الدعوة سابقًا ولم تُعرف نتيجتها؛ ربما وصلت.",
  other_invitation: "سبق إرسال دعوة أخرى إلى هذا الرقم.",
};
const DUPLICATE_TEXT: Record<DuplicateReason, string> = {
  sent: "سبق إرسال هذا القالب إلى هذا الرقم.",
  pending: "هذا القالب في قائمة الإرسال لهذا الرقم، ولم يُرسل بعد.",
  uncertain: "أُرسل هذا القالب سابقًا ولم تُعرف نتيجته؛ ربما وصل.",
  other_invitation: "سبق إرسال دعوة أخرى إلى هذا الرقم.",
};

function SendTemplateSheet({ open, onClose, c }: { open: boolean; onClose: () => void; c: Conversation }) {
  const b = useBackend();
  const templates = b.useTemplates();
  const { sendTemplate } = b.useInboxActions();
  const { busy, report } = useRun();
  const { isAdmin } = useSession();
  const toast = useToast();
  const [sending, setSending] = useState(false);
  const [duplicate, setDuplicate] = useState<DuplicateReason | null>(null);
  const approved = templates?.filter((t) => t.status === "APPROVED");
  const [sel, setSel] = useState<string | null>(null);
  const tpl = approved?.find((t) => t._id === sel);
  const name = c.guestName ?? c.profileName ?? "";

  const doSend = async (confirmDuplicate: boolean) => {
    if (!tpl) return;
    setSending(true);
    try {
      const r = await sendTemplate(c._id, tpl._id, confirmDuplicate);
      report(r, "أُرسل القالب");
      setDuplicate(null);
      onClose();
    } catch (e) {
      const reason = confirmDuplicate ? null : duplicateReason(e);
      if (reason) setDuplicate(reason);
      else toast.error(e);
      if (confirmDuplicate) throw e;
    } finally {
      setSending(false);
    }
  };

  return (
    <>
      <Sheet
        open={open && !duplicate}
        onClose={onClose}
        title="إرسال قالب"
        footer={
          <Button className="w-full" disabled={!tpl} busy={sending || busy === "tpl"} onClick={() => void doSend(false)}>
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
              {approved.map((t) => {
                const blocked = templateBlockedReason(t);
                return (
                  <button
                    key={t._id}
                    type="button"
                    role="radio"
                    aria-checked={sel === t._id}
                    disabled={!!blocked}
                    onClick={() => setSel(t._id)}
                    className={cx(
                      "w-full rounded-xl border px-3.5 py-3 text-start",
                      blocked ? "cursor-not-allowed border-line bg-sunk/50" : sel === t._id ? "border-pine bg-pine-soft/50" : "border-line",
                    )}
                  >
                    <span className="block text-[15px] font-semibold">{templateTitle(t)}</span>
                    <span className="mt-0.5 line-clamp-2 block text-[13px] leading-6 text-muted">
                      <BodyWithName body={t.bodyText} />
                    </span>
                    {blocked && (
                      <span className={cx("mt-1 block text-[13px] leading-5 font-medium", templateBlocked(t)?.tone === "warn" ? "text-warn" : "text-no")}>
                        غير متاح الآن: {blocked}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            {tpl && (
              <ChatBackdrop>
                <WaBubble body={tpl.bodyText} name={name || "اسم الضيف"} buttons={tpl.buttons.map((x) => x.text)} />
              </ChatBackdrop>
            )}
          </div>
        )}
      </Sheet>
      {duplicate && (isAdmin || tpl?.purpose !== "invitation") ? (
        <ConfirmSheet
          open
          onClose={() => setDuplicate(null)}
          title="إرسال القالب مرة أخرى؟"
          confirmLabel="نعم، أرسله مرة أخرى"
          text={`${DUPLICATE_TEXT[duplicate]} هل تريد إرساله مرة أخرى؟`}
          onConfirm={() => doSend(true)}
        />
      ) : (
        // an invitation may only be re-sent by an admin: explain, without the option
        <Sheet
          open={!!duplicate}
          onClose={() => setDuplicate(null)}
          title="لم تُرسل الدعوة"
          footer={
            <Button variant="secondary" className="w-full" onClick={() => setDuplicate(null)}>
              حسنًا
            </Button>
          }
        >
          <p className="text-[15px] leading-7 text-ink-2">
            {duplicate && INVITATION_DUPLICATE_TEXT[duplicate]} إعادة إرسال الدعوة للمشرف فقط.
          </p>
        </Sheet>
      )}
    </>
  );
}
