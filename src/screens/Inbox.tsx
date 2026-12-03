import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  ArrowRight,
  Ban,
  Camera,
  ChevronDown,
  CircleAlert,
  CircleHelp,
  Clock,
  FileText,
  FlaskConical,
  Headphones,
  Info,
  Lock,
  MapPin,
  MessagesSquare,
  Mic,
  MoreVertical,
  Paperclip,
  Search,
  SendHorizontal,
  Sticker,
  Tag,
  Trash2,
  User,
  Video,
  X,
  type LucideIcon,
} from "lucide-react";
import { useBackend, useSession } from "../backend/context";
import { Button, ConfirmSheet, EmptyState, ErrorNote, FadeRow, Sheet, Spinner } from "../components/ui";
import { sendProblem, useRun, useToast } from "../components/toast";
import { BodyWithName, BubbleButtons, BubbleTail, ChatBackdrop, MessageText, WaBubble } from "../components/WaBubble";
import { MessageTimeline } from "../components/MessageTimeline";
import { isVisual, MessageMedia, sizeText, WaAvatar } from "../components/MessageMedia";
import { classifyUpload } from "../../convex/lib/media";
import { InboxOnlyHeader } from "../components/AppShell";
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

/** A filter pill as in WhatsApp's chat list: grey, and pale green when chosen. */
function WaChip({ active, onClick, count, children }: { active: boolean; onClick: () => void; count?: number; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cx(
        "inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-[14.5px] whitespace-nowrap transition-colors",
        active ? "bg-wa-chip font-medium text-wa-chip-ink" : "bg-wa-field text-[#54656f] hover:bg-[#e7eaed]",
      )}
    >
      {children}
      {count !== undefined && <span className="num">{count}</span>}
    </button>
  );
}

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
    <div className="wa h-full bg-white lg:grid lg:grid-cols-[minmax(340px,400px)_minmax(0,1fr)] xl:grid-cols-[440px_minmax(0,1fr)]">
      <div className={cx("flex h-full min-h-0 flex-col bg-white lg:border-e lg:border-wa-line", id && "hidden lg:flex")}>
        <header className="flex min-h-14 shrink-0 items-center px-4 pt-2 lg:min-h-[60px] lg:pt-0">
          <h1 className="text-[26px] leading-9 font-bold lg:text-[22px]">المحادثات</h1>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto pb-24 lg:pb-0">
          <div className="px-4 pt-1 lg:px-3">
            <div className="relative">
              <Search className="pointer-events-none absolute start-3.5 top-1/2 size-[18px] -translate-y-1/2 text-wa-2" aria-hidden />
              <input
                type="search"
                className="h-10 w-full rounded-full bg-wa-field ps-11 pe-4 text-[16px] text-wa-ink outline-none placeholder:text-wa-2 focus:bg-white focus:ring-2 focus:ring-wa lg:text-[15px]"
                placeholder="ابحث بالاسم أو الرقم"
                aria-label="بحث في المحادثات"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <div className="mt-2.5 mb-1.5" role="toolbar" aria-label="تصفية المحادثات">
              <FadeRow>
                <WaChip active={filter.kind === "all"} onClick={() => setFilter({ kind: "all" })}>
                  الكل
                </WaChip>
                <WaChip active={filter.kind === "unread"} onClick={() => setFilter({ kind: "unread" })} count={filters?.unread || undefined}>
                  غير مقروءة
                </WaChip>
                {filters?.mine !== undefined && (
                  <WaChip active={filter.kind === "mine"} onClick={() => setFilter({ kind: "mine" })} count={filters.mine}>
                    ضيوفي
                  </WaChip>
                )}
                {filters?.categories.map((x) => {
                  const f: InboxFilter = { kind: "category", category: x.category };
                  return (
                    <WaChip key={x.category} active={sameFilter(filter, f)} onClick={() => setFilter(f)} count={x.count}>
                      {x.category}
                    </WaChip>
                  );
                })}
                {filters?.assignees?.map((x) => {
                  const f: InboxFilter = { kind: "assignee", assigneeId: x.assigneeId };
                  return (
                    <WaChip key={x.assigneeId} active={sameFilter(filter, f)} onClick={() => setFilter(f)} count={x.count}>
                      {x.name}
                    </WaChip>
                  );
                })}
              </FadeRow>
            </div>
          </div>
          {conversations === undefined ? (
            <RowsSkeleton />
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
            <ul>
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
      </div>

      <div className={cx("h-full min-h-0", !id && "hidden lg:block")}>
        {id ? (
          everything === undefined ? (
            <div className="wa-wallpaper flex h-full items-center justify-center">
              <Spinner className="size-7 text-wa-2" />
            </div>
          ) : current ? (
            <ChatView key={current._id} c={current} onDelete={isAdmin ? () => setToDelete(current) : undefined} />
          ) : (
            <div className="flex h-full flex-col bg-[#f7f5f3] lg:items-center lg:justify-center">
              {/* on phones the chat route hides the inbox-only header; this screen keeps it */}
              {isInbox && <InboxOnlyHeader className="lg:hidden" />}
              <div className="flex flex-1 items-center justify-center">
                <EmptyState
                  icon={<MessagesSquare className="size-6" />}
                  title="المحادثة غير موجودة"
                  action={
                    <Link to="/inbox" className="font-medium text-wa-deep">
                      كل المحادثات
                    </Link>
                  }
                />
              </div>
            </div>
          )
        ) : (
          <div className="flex h-full flex-col items-center justify-center bg-[#f7f5f3] px-8 text-center">
            <span className="flex size-24 items-center justify-center rounded-full bg-white text-wa shadow-sm">
              <MessagesSquare className="size-11" strokeWidth={1.4} aria-hidden />
            </span>
            <p className="mt-6 text-[28px] leading-10 font-light text-[#41525d]">محادثات الضيوف</p>
            <p className="mt-2 max-w-md text-[15px] leading-6 text-wa-2">اختر محادثة من القائمة لقراءة رسائلها والرد عليها.</p>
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

function RowsSkeleton() {
  return (
    <div aria-busy="true" aria-label="جارٍ التحميل">
      {Array.from({ length: 7 }, (_, i) => (
        <div key={i} className="flex items-center gap-3 px-3 py-3">
          <div className="skeleton size-12 !rounded-full" />
          <div className="flex-1 space-y-2.5">
            <div className="skeleton h-4" style={{ width: `${45 + ((i * 17) % 35)}%` }} />
            <div className="skeleton h-3 w-2/3" />
          </div>
        </div>
      ))}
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
        className="absolute inset-y-0 left-0 flex flex-col items-center justify-center gap-0.5 bg-[#ea0038] text-[12px] font-semibold text-white"
        style={{ width: SWIPE_WIDTH }}
      >
        <Trash2 className="size-5" aria-hidden />
        حذف
      </button>
      <div
        className={cx("relative bg-white", !dragging && "transition-transform duration-200")}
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

/* ---------------- Ticks ---------------- */

type OutState = "queued" | "dispatching" | "sent" | "delivered" | "read" | "failed" | "blocked" | "uncertain";
const isOutState = (s: Message["status"] | undefined): s is OutState => !!s && s !== "received";

/** WhatsApp's marks: one grey tick sent, two grey delivered, two blue read; a clock while waiting. */
function Ticks({ state, className, onDark }: { state: OutState; className?: string; onDark?: boolean }) {
  const grey = onDark ? "text-white" : "text-wa-3";
  if (state === "queued" || state === "dispatching") return <Clock className={cx("size-[13px] shrink-0", grey, className)} aria-label={STATE_LABEL[state]} />;
  if (state === "failed") return <CircleAlert className={cx("size-[14px] shrink-0 text-[#ea0038]", className)} aria-label={STATE_LABEL.failed} />;
  if (state === "blocked") return <Ban className={cx("size-[13px] shrink-0 text-[#56605b]", className)} aria-label={STATE_LABEL.blocked} />;
  if (state === "uncertain") return <CircleHelp className={cx("size-[14px] shrink-0 text-warn", className)} aria-label={STATE_LABEL.uncertain} />;
  return (
    <svg
      viewBox="0 0 16 11"
      width="16"
      height="11"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      role="img"
      aria-label={STATE_LABEL[state]}
      className={cx("shrink-0", state === "read" ? "text-wa-tick" : grey, className)}
    >
      {state === "sent" ? (
        <path d="M3.4 5.6 6.8 9.3 13 1.7" />
      ) : (
        <>
          <path d="M0.9 5.6 4.3 9.3 10.5 1.7" />
          <path d="M7.6 8.2 8.7 9.3 14.9 1.7" />
        </>
      )}
    </svg>
  );
}

/* ---------------- Chat list ---------------- */

const PREVIEW_ICON: Record<string, LucideIcon> = {
  "صورة": Camera,
  "فيديو": Video,
  "رسالة صوتية": Mic,
  "مقطع صوتي": Headphones,
  "مستند": FileText,
  "ملصق": Sticker,
  "موقع": MapPin,
  "جهة اتصال": User,
};

/** The stored preview marks a file as "[صورة] caption": WhatsApp shows a small icon and the caption (or the kind). */
function previewParts(text: string | undefined): { Icon?: LucideIcon; text: string } {
  const m = /^\[([^\]]+)\]\s*(.*)$/.exec(text ?? "");
  if (!m || !PREVIEW_ICON[m[1]]) return { text: text ?? "" };
  return { Icon: PREVIEW_ICON[m[1]], text: m[2] || m[1] };
}

/** A row like WhatsApp's chat list: picture, name, time, the last message with its ticks, unread count. */
function ConversationRow({ c, active, showOwner }: { c: Conversation; active: boolean; showOwner: boolean }) {
  const unread = c.unreadCount > 0;
  const { Icon, text } = previewParts(c.lastPreview);
  return (
    <Link
      to={`/inbox/${c._id}`}
      aria-current={active ? "page" : undefined}
      className={cx("flex items-stretch ps-3", active ? "lg:bg-wa-field" : "hover:bg-wa-hover")}
    >
      <span className="flex shrink-0 items-center pe-3">
        <WaAvatar className="size-[50px]" />
      </span>
      <span className="flex min-h-[74px] min-w-0 flex-1 flex-col justify-center border-b border-wa-line py-2.5 pe-4">
        <span className="flex items-baseline gap-2">
          <span className="flex min-w-0 flex-1 items-center gap-1.5">
            <span className={cx("min-w-0 truncate text-[17px] leading-6 lg:text-[16px]", unread && "font-semibold")}>{titleOf(c)}</span>
            {!c.guestId && <span className="shrink-0 rounded bg-wa-field px-1.5 text-[11px] leading-[18px] text-[#54656f]">ليس ضيفًا</span>}
            {c.guestIsTest && <span className="shrink-0 rounded bg-brass-soft px-1.5 text-[11px] leading-[18px] text-[#6b4e12]">تجربة</span>}
          </span>
          <span className={cx("shrink-0 text-[12px] leading-4", unread ? "font-medium text-wa" : "text-wa-2")}>
            {c.lastMessageAt ? formatStamp(c.lastMessageAt) : ""}
          </span>
        </span>
        <span className="mt-0.5 flex items-center gap-2">
          <span className={cx("flex min-w-0 flex-1 items-center gap-1 text-[14.5px] leading-5", unread ? "text-[#3b4a54]" : "text-wa-2")}>
            {c.lastDirection === "out" && isOutState(c.lastStatus) && <Ticks state={c.lastStatus} />}
            {Icon && <Icon className="size-4 shrink-0" aria-hidden />}
            <span className="truncate">{text || " "}</span>
          </span>
          {unread && (
            <span
              className="min-w-5 shrink-0 rounded-full bg-wa px-1.5 text-center text-[12px] leading-5 font-semibold text-white tabular-nums"
              aria-label={`${c.unreadCount} غير مقروءة`}
            >
              {c.unreadCount}
            </span>
          )}
        </span>
        {showOwner && c.assigneeName && (
          <span className="mt-0.5 flex items-center gap-1 text-[12px] leading-4 text-wa-3">
            <Tag className="size-3 shrink-0" aria-hidden />
            <span className="truncate">{c.assigneeName}</span>
          </span>
        )}
      </span>
    </Link>
  );
}

/* ---------------- Chat ---------------- */

const weekdayFmt = new Intl.DateTimeFormat("ar-SA-u-nu-latn-ca-gregory", { weekday: "long" });
const fullDateFmt = new Intl.DateTimeFormat("ar-SA-u-nu-latn-ca-gregory", { day: "numeric", month: "long", year: "numeric" });
const startOfDay = (ts: number) => {
  const d = new Date(ts);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};
/** The day chip, as WhatsApp words it: today, yesterday, the weekday for the past week, then the date. */
function dayLabel(ts: number, now: number): string {
  const days = Math.round((startOfDay(now) - startOfDay(ts)) / 86_400_000);
  if (days <= 0) return "اليوم";
  if (days === 1) return "أمس";
  if (days < 7) return weekdayFmt.format(ts);
  return fullDateFmt.format(ts);
}

/** Arabic display name of the sender; never an email. */
function senderName(m: Message): string | undefined {
  if (m.sentByName) return m.sentByName;
  if (m.sentByEmail === "auto-reply") return "رد تلقائي";
  return undefined;
}
/** Each sender keeps one colour, as names do in a WhatsApp group. */
const NAME_COLOURS = ["#0b7a5c", "#1f6fb2", "#a3408f", "#b05a12", "#6a4fb3", "#b23b55"];
function nameColour(name: string): string {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return NAME_COLOURS[h % NAME_COLOURS.length];
}

function Bubble({
  m,
  first,
  quoted,
  onInspect,
  onRetryMedia,
}: {
  m: Message;
  /** first of a run from the same sender: it carries the tail (and the sender's name) */
  first: boolean;
  /** the message a pressed button answers, shown as WhatsApp shows a reply */
  quoted?: Message;
  /** absent while the message is still leaving this screen: there is no history to show yet */
  onInspect?: () => void;
  onRetryMedia?: () => void;
}) {
  const out = m.direction === "out";
  const media = m.media;
  // a file, place or contact card has its own controls, so the bubble itself is not one big button
  const rich = !!(media || m.location || m.contacts?.length);
  const visual = isVisual(media);
  const sticker = media?.type === "sticker" && media.state === "done" && !!media.url;
  const blocked = m.status === "blocked";
  const bad = out && (m.status === "failed" || blocked || m.status === "uncertain");
  const name = out && first ? senderName(m) : undefined;
  const inspect = out && onInspect
    ? {
        role: "button" as const,
        tabIndex: 0,
        onClick: onInspect,
        title: "عرض حالة الرسالة",
        onKeyDown: (e: React.KeyboardEvent) => {
          if (e.key !== "Enter" && e.key !== " ") return;
          e.preventDefault();
          onInspect();
        },
      }
    : {};
  const canInspect = out && !!onInspect;

  const meta = (where: "float" | "row" | "overlay") => (
    <span
      dir="rtl"
      className={cx(
        "inline-flex h-[15px] items-center gap-[3px] text-[11px] leading-[15px] font-normal whitespace-nowrap select-none",
        where === "float" && "float-left mt-[7px] mr-3 -mb-[3px]",
        where === "overlay" ? "absolute bottom-1 left-1.5 text-white" : "text-wa-2",
        canInspect && rich && "cursor-pointer",
      )}
      {...(rich ? inspect : {})}
    >
      <span>{formatTime(m.createdAt)}</span>
      {out && isOutState(m.status) && (
        <>
          <Ticks state={m.status} onDark={where === "overlay"} />
          {/* a state WhatsApp has no tick for is also said in words */}
          {bad && (
            <span className={cx("font-semibold", m.status === "failed" ? "text-[#c4002c]" : m.status === "uncertain" ? "text-warn" : "text-ink-2")}>
              {STATE_LABEL[m.status]}
            </span>
          )}
        </>
      )}
    </span>
  );

  const width = "max-w-[82%] lg:max-w-[65%]";
  const textSize = "text-[16px] leading-[22px] lg:text-[15px] lg:leading-[21px]";
  const mutedButtons = m.status === "failed" || blocked;

  if (sticker) {
    return (
      <div className={cx("flex flex-col", out ? "items-end" : "items-start")}>
        <img src={media!.url} alt="ملصق" loading="lazy" className="size-36 object-contain" />
        <span className="mt-0.5 rounded-full bg-white/90 px-2 py-0.5 shadow-sm">{meta("row")}</span>
      </div>
    );
  }

  return (
    <div className={cx("flex flex-col", out ? "items-end" : "items-start")}>
      <div
        className={cx(
          "relative flow-root rounded-lg text-start",
          width,
          !out
            ? "bg-bubble-in shadow-[0_1px_0.5px_rgba(11,20,26,0.13)]"
            : blocked
              ? "border border-dashed border-[#9aa39e] bg-[#eef0ee]"
              : "bg-bubble-out shadow-[0_1px_0.5px_rgba(11,20,26,0.13)]",
          first && !blocked && (out ? "rounded-tl-none" : "rounded-tr-none"),
          visual ? "w-[330px] p-[3px]" : rich ? "p-1.5" : "px-[9px] pt-1.5 pb-2",
          m.status === "failed" && "ring-1 ring-[#ea0038]/45",
          m.status === "uncertain" && "ring-1 ring-st-uncertain/70",
          canInspect && !rich && "cursor-pointer",
        )}
        {...(!rich ? inspect : {})}
      >
        {first && !blocked && <BubbleTail side={out ? "out" : "in"} />}
        {name && (
          <span
            className={cx("block text-[12.5px] leading-[18px] font-medium", rich && "px-1.5 pb-0.5")}
            style={{ color: name === "رد تلقائي" ? "#667781" : nameColour(name) }}
          >
            {name}
          </span>
        )}
        {quoted && (
          <span className="mb-1 block overflow-hidden rounded-md border-r-4 border-[#06cf9c] bg-[#111b21]/[0.06] px-2.5 py-1.5">
            <span className="block text-[12.5px] leading-[18px] font-medium text-[#049a74]">أنت</span>
            <span className="line-clamp-2 block text-[13.5px] leading-[19px] text-wa-2">{quoted.body}</span>
          </span>
        )}
        {rich ? (
          <MessageMedia m={m} onRetry={onRetryMedia} meta={meta} />
        ) : m.kind === "media" ? (
          <span className={cx("block text-wa-2 italic", textSize)}>
            {m.body || "مرفق (صورة أو ملف)"}
            {meta("float")}
          </span>
        ) : m.body ? (
          <span dir="auto" className={cx("block [overflow-wrap:anywhere]", textSize, blocked && "text-ink-2")}>
            <MessageText body={m.body} after={meta("float")} />
          </span>
        ) : (
          <span className={cx("block text-wa-2", textSize)}>
            رسالة غير مدعومة
            {meta("float")}
          </span>
        )}
        {m.buttons && m.buttons.length > 0 && (
          // a record of the quick replies the guest saw (WhatsApp shows them the same way to the sender)
          <BubbleButtons buttons={m.buttons} muted={mutedButtons} />
        )}
      </div>
      {bad && (
        <ErrorNote
          className={cx("mt-1 w-full", width)}
          tone={m.status === "failed" ? "no" : m.status === "uncertain" ? "warn" : "wait"}
          arabic={m.errorArabic ?? arabicError(m.errorCode, m.errorMessage, blocked ? "blocked" : m.status === "uncertain" ? "uncertain" : "failed")}
          code={m.errorCode}
          raw={m.errorMessage}
        />
      )}
    </div>
  );
}

type Row = { kind: "unread"; key: string; count: number } | { kind: "msg"; key: string; m: Message; first: boolean; quoted?: Message; leaving?: boolean };

/** A message the user has just sent, shown at once (with a clock) while it travels to the server. */
type Outgoing = {
  key: string;
  body: string;
  file?: { name: string; size: number; type: "image" | "video" | "audio" | "document"; url: string };
  at: number;
  /** the server's messages that were already there, so its copy of this one can be told apart */
  known: Set<string>;
};
const sameOutgoing = (m: Message, o: Outgoing) =>
  m.direction === "out" && !o.known.has(m._id) && (o.file ? !!m.media : m.kind === "text" && m.body === o.body);
/** Which outgoing messages the server has not shown yet; each server message answers for one of them at most. */
function stillLeaving(list: Message[], outgoing: Outgoing[]): Outgoing[] {
  const taken = new Set<string>();
  return outgoing.filter((o) => {
    const hit = list.find((m) => !taken.has(m._id) && sameOutgoing(m, o));
    if (hit) taken.add(hit._id);
    return !hit;
  });
}
type Day = { key: string; label: string; rows: Row[] };

function ChatView({ c, onDelete }: { c: Conversation; onDelete?: () => void }) {
  const b = useBackend();
  const { isInbox, email } = useSession();
  const messages = b.useMessages(c._id);
  const { markRead, sendText, sendMedia, retryMedia } = b.useInboxActions();
  const { run } = useRun();
  const toast = useToast();
  const nav = useNavigate();
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const fileKind = file ? classifyUpload(file.type, file.size) : null;
  const isImage = !!fileKind?.ok && fileKind.type === "image";
  const thumb = useMemo(() => (file && isImage ? URL.createObjectURL(file) : null), [file, isImage]);
  useEffect(
    () => () => {
      if (thumb) URL.revokeObjectURL(thumb);
    },
    [thumb],
  );
  const pickFile = (f: File | undefined) => {
    if (!f) return;
    const k = classifyUpload(f.type, f.size);
    if (!k.ok) return toast.error(k.reason);
    setFile(f);
  };
  const [tplOpen, setTplOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [inspect, setInspect] = useState<Message | null>(null);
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

  // how many were unread when the chat was opened: WhatsApp marks where they start
  const unreadAtOpen = useRef(c.unreadCount);
  const unreadFrom = useRef<string | null | undefined>(undefined);
  const [unreadShown, setUnreadShown] = useState(true);
  if (messages && unreadFrom.current === undefined) {
    const ins = messages.filter((m) => m.direction === "in");
    unreadFrom.current = unreadAtOpen.current > 0 ? (ins[Math.max(0, ins.length - unreadAtOpen.current)]?._id ?? null) : null;
  }

  useEffect(() => {
    if (c.unreadCount > 0) markRead(c._id).catch(() => {});
  }, [c._id, c.unreadCount, markRead]);

  /*
   * Sending, the WhatsApp way: the box clears and the bubble is there at once with a clock; the ticks
   * follow as the server reports them. Sends go out one after the other, in the order they were typed.
   */
  const [outgoing, setOutgoing] = useState<Outgoing[]>([]);
  const latest = useRef<Message[]>([]);
  latest.current = messages ?? [];
  const line = useRef<Promise<void>>(Promise.resolve());
  const seq = useRef(0);
  const urls = useRef(new Set<string>());
  useEffect(() => {
    const all = urls.current;
    return () => all.forEach((u) => URL.revokeObjectURL(u));
  }, []);
  const leaving = useMemo(() => stillLeaving(messages ?? [], outgoing), [messages, outgoing]);
  // the name the server shows over this account's messages, so the bubble does not change when its copy arrives
  const myName = useMemo(() => [...(messages ?? [])].reverse().find((m) => m.direction === "out" && m.sentByEmail === email)?.sentByName, [messages, email]);
  const shown = useMemo<Message[]>(
    () => [
      ...(messages ?? []),
      ...leaving.map(
        (o): Message => ({
          _id: o.key,
          direction: "out",
          kind: o.file ? "media" : "text",
          body: o.body,
          media: o.file ? { type: o.file.type, state: "done", url: o.file.url, filename: o.file.name, size: o.file.size, caption: o.body || undefined } : undefined,
          status: "queued",
          sentByName: myName,
          createdAt: o.at,
        }),
      ),
    ],
    [messages, leaving, myName],
  );
  const leavingKeys = useMemo(() => new Set(leaving.map((o) => o.key)), [leaving]);

  const today = startOfDay(now);
  const days = useMemo(() => {
    const out: Day[] = [];
    const list = shown;
    let prev: Message | undefined;
    list.forEach((m, i) => {
      const day = startOfDay(m.createdAt);
      const newDay = !prev || startOfDay(prev.createdAt) !== day;
      if (newDay) out.push({ key: `d${day}`, label: dayLabel(m.createdAt, today), rows: [] });
      const rows = out[out.length - 1].rows;
      const unreadHere = unreadShown && unreadFrom.current === m._id;
      if (unreadHere) rows.push({ kind: "unread", key: "unread", count: unreadAtOpen.current });
      const first = newDay || unreadHere || !prev || prev.direction !== m.direction || (m.direction === "out" && senderName(prev) !== senderName(m));
      let quoted: Message | undefined;
      if (m.direction === "in" && m.kind === "button") {
        for (let j = i - 1; j >= 0 && !quoted; j--) if (list[j].direction === "out" && list[j].buttons?.includes(m.body)) quoted = list[j];
      }
      rows.push({ kind: "msg", key: m._id, m, first, quoted, leaving: leavingKeys.has(m._id) });
      prev = m;
    });
    return out;
  }, [shown, leavingKeys, unreadShown, today]);

  /* Scrolling: open at the unread mark (or the end), then stay at the end while new content arrives unless the reader has scrolled up. */
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const unreadMark = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const placed = useRef(false);
  const [away, setAway] = useState(false);
  const toEnd = (smooth?: boolean) => {
    const el = scroller.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  };
  const loaded = messages !== undefined;
  const lastId = shown[shown.length - 1]?._id;
  const lastOut = shown[shown.length - 1]?.direction === "out";
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !loaded) return;
    if (!placed.current) {
      placed.current = true;
      const mark = unreadMark.current;
      if (mark && mark.offsetTop - 72 < el.scrollHeight - el.clientHeight) {
        el.scrollTop = Math.max(0, mark.offsetTop - 72);
        stick.current = false;
        setAway(true);
      } else toEnd();
      return;
    }
    if (stick.current || lastOut) toEnd();
  }, [lastId, lastOut, loaded]);
  useEffect(() => {
    if (typeof ResizeObserver === "undefined") return;
    // pictures that finish loading, or the keyboard opening, must not push the latest message out of view
    const ro = new ResizeObserver(() => {
      if (stick.current) toEnd();
    });
    if (content.current) ro.observe(content.current);
    if (scroller.current) ro.observe(scroller.current);
    return () => ro.disconnect();
  }, [loaded]);

  // the reply box grows with its text
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 132)}px`;
    el.style.overflowY = el.scrollHeight > 132 ? "auto" : "hidden";
  }, [text, open]);

  const send = () => {
    const t = text.trim();
    const f = file;
    const kind = f ? classifyUpload(f.type, f.size) : null;
    if (f ? !kind?.ok : !t) return;
    const o: Outgoing = { key: `leaving-${++seq.current}`, body: t, at: Date.now(), known: new Set(latest.current.map((m) => m._id)) };
    if (f && kind?.ok) {
      const url = URL.createObjectURL(f);
      urls.current.add(url);
      o.file = { name: f.name, size: f.size, type: kind.type, url };
    }
    const drop = () => setOutgoing((xs) => xs.filter((x) => x.key !== o.key));
    setOutgoing((xs) => [...xs, o]);
    setText("");
    setFile(null);
    setUnreadShown(false);
    stick.current = true;
    line.current = line.current.then(async () => {
      try {
        const r = await (f ? sendMedia(c._id, f, t || undefined) : sendText(c._id, t));
        // the message is stored either way: a failed or blocked one says so on its own bubble, and here
        const problem = sendProblem(r);
        if (problem) toast.error(new ConvexError(problem));
        // the server's copy normally arrives first and replaces this one; if it is slow, do not wait for ever
        if (latest.current.some((m) => m.direction === "out" && !o.known.has(m._id))) drop();
        else window.setTimeout(drop, 4000);
      } catch (e) {
        // refused before anything was stored: nothing was sent, so hand the words back to be sent again
        const stored = latest.current.some((m) => sameOutgoing(m, o));
        drop();
        toast.error(e);
        if (!stored) {
          setText((cur) => cur || t);
          if (f) setFile((cur) => cur ?? f);
        }
      }
    });
  };
  // tapping send must not close the phone keyboard: the reply box keeps the focus it had
  const typing = useRef(false);

  // under the name, where WhatsApp says "online" or "last seen": whether a free reply is possible now
  const windowText = testBlocked
    ? "الإرسال متوقف في وضع التجربة"
    : open
      ? `متاح للرد · باقٍ ${hoursText(windowHoursLeft(c.lastInboundAt!, now))}`
      : canTemplate
        ? "نافذة الرد مغلقة · قالب فقط"
        : "نافذة الرد مغلقة";
  const iconButton = "inline-flex size-[46px] shrink-0 items-center justify-center rounded-full text-[#54656f] hover:text-wa-ink disabled:opacity-35";
  const shadow = "shadow-[0_1px_0.5px_rgba(11,20,26,0.13)]";

  return (
    <div className="wa-wallpaper flex h-full flex-col">
      <header className="relative z-20 flex min-h-[58px] shrink-0 items-center gap-1 border-b border-wa-line bg-white ps-1 pe-1 lg:min-h-[60px] lg:ps-4">
        <button
          type="button"
          onClick={() => nav("/inbox")}
          className="inline-flex h-11 w-9 shrink-0 items-center justify-center rounded-full text-wa-ink lg:hidden"
          aria-label="العودة إلى المحادثات"
        >
          <ArrowRight className="size-6" />
        </button>
        <button type="button" onClick={() => setInfoOpen(true)} className="flex min-w-0 flex-1 items-center gap-2.5 py-1.5 text-start" title="معلومات المحادثة">
          <WaAvatar className="size-10" />
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-center gap-1.5">
              {/* a long name wraps to a second line: the family name at its end is what tells guests apart */}
              <span className="line-clamp-2 text-[16.5px] leading-[21px] font-medium [overflow-wrap:anywhere]">{titleOf(c)}</span>
              {c.guestIsTest && <span className="shrink-0 rounded bg-brass-soft px-1.5 text-[11px] leading-[18px] text-[#6b4e12]">تجربة</span>}
            </span>
            <span className="block truncate text-[12.5px] leading-[18px] text-wa-2">
              <span className={cx(open && !testBlocked && "text-wa-deep")}>{windowText}</span>
              <span aria-hidden> · </span>
              <span className="num">{toLocalPhone(c.phone)}</span>
            </span>
          </span>
        </button>
        <button
          type="button"
          onClick={() => setMenuOpen((v) => !v)}
          className={iconButton}
          aria-label="خيارات المحادثة"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
        >
          <MoreVertical className="size-[22px]" />
        </button>
        {menuOpen && (
          <>
            <button type="button" className="fixed inset-0 z-30 cursor-default" aria-label="إغلاق القائمة" onClick={() => setMenuOpen(false)} />
            <div
              role="menu"
              className="anim-pop absolute end-2 top-[52px] z-40 min-w-52 origin-top-left rounded-xl bg-white py-2 shadow-[0_2px_5px_rgba(11,20,26,0.26),0_2px_10px_rgba(11,20,26,0.16)]"
            >
              <MenuItem
                icon={<Info className="size-5" />}
                onClick={() => {
                  setMenuOpen(false);
                  setInfoOpen(true);
                }}
              >
                معلومات المحادثة
              </MenuItem>
              {canTemplate && (
                <MenuItem
                  icon={<FileText className="size-5" />}
                  disabled={testBlocked}
                  onClick={() => {
                    setMenuOpen(false);
                    setTplOpen(true);
                  }}
                >
                  إرسال قالب
                </MenuItem>
              )}
              {onDelete && (
                <MenuItem
                  icon={<Trash2 className="size-5" />}
                  danger
                  onClick={() => {
                    setMenuOpen(false);
                    onDelete();
                  }}
                >
                  حذف المحادثة
                </MenuItem>
              )}
            </div>
          </>
        )}
      </header>

      <div className="relative min-h-0 flex-1">
        <div
          ref={scroller}
          className="h-full overflow-y-auto"
          onScroll={(e) => {
            const el = e.currentTarget;
            const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
            stick.current = gap < 80;
            setAway(gap > 220);
          }}
        >
          {messages === undefined ? (
            <div className="flex h-full items-center justify-center">
              <Spinner className="size-6 text-wa-2" />
            </div>
          ) : messages.length === 0 ? (
            <p className={cx("mx-auto mt-10 w-fit rounded-lg bg-white/95 px-3 py-1.5 text-center text-[13px] text-wa-2", shadow)}>لا رسائل في هذه المحادثة بعد.</p>
          ) : (
            <div ref={content} className="px-[18px] pt-1 pb-2 lg:px-[6%]">
              {days.map((d) => (
                <section key={d.key}>
                  <p className={cx("sticky top-1.5 z-10 mx-auto my-3 w-fit rounded-lg bg-white/95 px-3 py-[5px] text-[12.5px] leading-[17px] text-[#54656f]", shadow)}>
                    {d.label}
                  </p>
                  {d.rows.map((it) =>
                    it.kind === "unread" ? (
                      <div key={it.key} ref={unreadMark} className="-mx-[18px] my-3 bg-white/55 py-1.5 text-center lg:-mx-[6.82%]">
                        <span className={cx("inline-block rounded-full bg-white px-4 py-1 text-[12.5px] leading-[17px] text-[#54656f]", shadow)}>{unreadText(it.count)}</span>
                      </div>
                    ) : (
                      <div key={it.key} className={it.first ? "mt-3" : "mt-0.5"}>
                        <Bubble
                          m={it.m}
                          first={it.first}
                          quoted={it.quoted}
                          onInspect={it.leaving ? undefined : () => setInspect(it.m)}
                          onRetryMedia={() => void run("retryMedia", () => retryMedia(it.m._id)).catch(() => {})}
                        />
                      </div>
                    ),
                  )}
                </section>
              ))}
            </div>
          )}
        </div>
        {away && (
          <button
            type="button"
            onClick={() => toEnd(true)}
            className="absolute bottom-3 left-3 flex size-10 items-center justify-center rounded-full bg-white text-[#54656f] shadow-[0_1px_1px_rgba(11,20,26,0.06),0_2px_5px_rgba(11,20,26,0.2)] lg:left-5"
            aria-label="الانتقال إلى آخر رسالة"
          >
            <ChevronDown className="size-6" />
          </button>
        )}
      </div>

      <div className="pb-safe shrink-0">
        {testBlocked && open && (
          <p role="status" className="mx-2 mb-1.5 flex items-start gap-2 rounded-xl bg-brass-soft px-3 py-2 text-[13px] leading-5 font-medium text-[#5e430f] shadow-sm lg:mx-4">
            <FlaskConical className="mt-0.5 size-4 shrink-0 text-brass" aria-hidden />
            وضع التجربة مفعّل: الإرسال إلى هذا الرقم متوقف.
          </p>
        )}
        {open && file && (
          <div className={cx("mx-1.5 mb-1.5 flex items-center gap-2.5 rounded-2xl bg-white py-2 ps-2.5 pe-1 lg:mx-4", shadow)}>
            {thumb ? (
              <img src={thumb} alt="" className="size-11 shrink-0 rounded-lg object-cover" />
            ) : (
              <span className="flex size-11 shrink-0 items-center justify-center rounded-lg bg-wa-field text-wa-2">
                <FileText className="size-6" strokeWidth={1.5} aria-hidden />
              </span>
            )}
            <span className="min-w-0 flex-1">
              <span dir="auto" className="block truncate text-[14.5px] leading-5 font-medium">
                {file.name}
              </span>
              <span className="block text-[12px] leading-[18px] text-wa-2">
                {fileKind?.ok ? { image: "يُرسل صورة", video: "يُرسل فيديو", audio: "يُرسل مقطعًا صوتيًا", document: "يُرسل ملفًا" }[fileKind.type] : ""}
                {" · "}
                {sizeText(file.size)}
              </span>
            </span>
            <button type="button" onClick={() => setFile(null)} className={iconButton} aria-label="إزالة الملف">
              <X className="size-5" />
            </button>
          </div>
        )}
        {open ? (
          <div className="flex items-end gap-1.5 px-1.5 pb-1.5 lg:px-4 lg:pb-3">
            <input
              ref={picker}
              type="file"
              className="hidden"
              onChange={(e) => {
                pickFile(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
            <div className={cx("flex min-h-[46px] min-w-0 flex-1 items-end rounded-[23px] bg-white", shadow)}>
              {canTemplate && (
                <button type="button" disabled={testBlocked} onClick={() => setTplOpen(true)} className={iconButton} aria-label="إرسال قالب" title="إرسال قالب">
                  <FileText className="size-[22px]" strokeWidth={1.8} />
                </button>
              )}
              <textarea
                ref={input}
                rows={1}
                disabled={testBlocked}
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && window.matchMedia("(min-width: 1024px)").matches) {
                    e.preventDefault();
                    send();
                  }
                }}
                placeholder={
                  testBlocked
                    ? "الرد متوقف في وضع التجربة"
                    : file
                      ? fileKind?.ok && fileKind.type === "audio"
                        ? "المقطع الصوتي يُرسل بلا نص"
                        : "أضف وصفًا (اختياري)"
                      : "اكتب رسالة"
                }
                aria-label="نص الرد"
                className={cx(
                  "min-w-0 flex-1 resize-none bg-transparent py-[11px] text-[16px] leading-6 text-wa-ink outline-none placeholder:text-wa-3 disabled:cursor-not-allowed",
                  !canTemplate && "ps-4",
                )}
              />
              <button
                type="button"
                disabled={testBlocked}
                onClick={() => picker.current?.click()}
                className={iconButton}
                aria-label="إرفاق ملف"
                title="إرفاق صورة أو فيديو أو ملف"
              >
                <Paperclip className="size-[22px]" strokeWidth={1.8} />
              </button>
            </div>
            <button
              type="button"
              onPointerDown={() => {
                typing.current = document.activeElement === input.current;
              }}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                send();
                if (typing.current) input.current?.focus();
              }}
              disabled={testBlocked || (!text.trim() && !file)}
              className={cx(
                "inline-flex size-[46px] shrink-0 items-center justify-center rounded-full text-white",
                shadow,
                testBlocked ? "bg-[#a9b4ba]" : "bg-wa",
              )}
              aria-label="إرسال"
            >
              <SendHorizontal className="size-[22px] -scale-x-100 fill-current" strokeWidth={1.2} />
            </button>
          </div>
        ) : testBlocked ? (
          // window closed AND test mode: one notice, no template offer beside a button that would not work
          <p role="status" className="mx-2 mb-2 flex items-start gap-2 rounded-xl bg-brass-soft px-3 py-2.5 text-[14px] leading-6 text-[#5e430f] shadow-sm lg:mx-4">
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
          // where WhatsApp says "you can't send messages here": why, and the one thing that works
          <div className="border-t border-wa-line bg-white px-4 py-3 text-center">
            <p className="mx-auto max-w-lg text-[13.5px] leading-[21px] text-wa-2">
              <Lock className="me-1 mb-0.5 inline size-3.5" aria-hidden />
              {(c.lastInboundAt
                ? "مرّ أكثر من 24 ساعة على آخر رسالة من هذا الرقم، فلا يسمح واتساب بالرد الحر."
                : "لم يكتب هذا الرقم بعد، فلا يسمح واتساب بالرد الحر.") + (canTemplate ? " يمكنك إرسال قالب معتمد." : " إرسال القوالب للمنظّم فقط.")}
            </p>
            {canTemplate && (
              <button
                type="button"
                onClick={() => setTplOpen(true)}
                className="mt-2.5 inline-flex min-h-10 items-center gap-2 rounded-full bg-wa px-5 text-[15px] font-medium text-white hover:bg-[#189a57]"
              >
                <FileText className="size-[18px]" aria-hidden />
                إرسال قالب
              </button>
            )}
          </div>
        )}
      </div>

      {canTemplate && <SendTemplateSheet open={tplOpen} onClose={() => setTplOpen(false)} c={c} />}
      <ChatInfoSheet open={infoOpen} onClose={() => setInfoOpen(false)} c={c} windowText={windowText} onDelete={onDelete} />
      <MessageTimeline open={!!inspect} messageId={inspect?._id} onClose={() => setInspect(null)} />
    </div>
  );
}

function unreadText(n: number): string {
  if (n === 1) return "رسالة واحدة غير مقروءة";
  if (n === 2) return "رسالتان غير مقروءتين";
  return `${n} ${n <= 10 ? "رسائل" : "رسالة"} غير مقروءة`;
}

function MenuItem({
  icon,
  children,
  onClick,
  danger,
  disabled,
}: {
  icon: ReactNode;
  children: ReactNode;
  onClick: () => void;
  danger?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={onClick}
      className={cx(
        "flex min-h-11 w-full items-center gap-3 px-4 text-start text-[15px] hover:bg-wa-hover disabled:opacity-40",
        danger ? "text-[#c4002c]" : "text-wa-ink",
      )}
    >
      <span className={danger ? "" : "text-[#54656f]"}>{icon}</span>
      {children}
    </button>
  );
}

/** What WhatsApp shows when the name at the top is tapped: who this is, and what can be done with the chat. */
function ChatInfoSheet({
  open,
  onClose,
  c,
  windowText,
  onDelete,
}: {
  open: boolean;
  onClose: () => void;
  c: Conversation;
  windowText: string;
  onDelete?: () => void;
}) {
  const rows: Array<[string, ReactNode]> = [["حالة الرد", windowText]];
  if (c.guestCategory) rows.push(["الفئة", c.guestCategory]);
  if (c.assigneeName) rows.push(["المسؤول", c.assigneeName]);
  if (c.profileName && c.profileName !== titleOf(c)) rows.push(["الاسم في واتساب", <span dir="auto">{c.profileName}</span>]);
  return (
    <Sheet open={open} onClose={onClose} title="معلومات المحادثة">
      <div className="wa">
        <div className="flex flex-col items-center pb-4 text-center">
          <WaAvatar className="size-24" />
          <p className="mt-3 text-[21px] leading-8 font-medium [overflow-wrap:anywhere]">{titleOf(c)}</p>
          <p className="num text-[16px] leading-6 text-wa-2">{toLocalPhone(c.phone)}</p>
          {(c.guestIsTest || !c.guestId) && (
            <p className="mt-1.5 flex flex-wrap justify-center gap-1.5">
              {c.guestIsTest && <span className="rounded bg-brass-soft px-2 text-[12px] leading-6 text-[#6b4e12]">تجربة</span>}
              {!c.guestId && <span className="rounded bg-wa-field px-2 text-[12px] leading-6 text-[#54656f]">ليس في قائمة الضيوف</span>}
            </p>
          )}
        </div>
        <dl className="divide-y divide-wa-line border-y border-wa-line">
          {rows.map(([k, v]) => (
            <div key={k} className="flex items-baseline justify-between gap-4 py-3">
              <dt className="shrink-0 text-[14px] text-wa-2">{k}</dt>
              <dd className="min-w-0 text-end text-[15px] [overflow-wrap:anywhere]">{v}</dd>
            </div>
          ))}
        </dl>
        {onDelete && (
          <button
            type="button"
            onClick={() => {
              onClose();
              onDelete();
            }}
            className="mt-2 flex min-h-12 w-full items-center gap-3 rounded-lg px-1 text-[15.5px] text-[#c4002c] hover:bg-[#fdecef]"
          >
            <Trash2 className="size-5" aria-hidden />
            حذف المحادثة
          </button>
        )}
      </div>
    </Sheet>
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
  const { busy } = useRun();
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
      // the new bubble in the chat is the confirmation; only a problem needs words
      const problem = sendProblem(r);
      if (problem) toast.error(new ConvexError(problem));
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
