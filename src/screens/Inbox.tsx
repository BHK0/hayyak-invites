import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  ArrowRight,
  Ban,
  Camera,
  Check,
  CheckCheck,
  ChevronDown,
  CircleAlert,
  CircleHelp,
  Clock,
  Copy,
  ExternalLink,
  FileText,
  FlaskConical,
  Forward,
  Headphones,
  Info,
  List,
  Lock,
  MapPin,
  MessagesSquare,
  Mic,
  MoreVertical,
  Paperclip,
  Reply,
  Search,
  SendHorizontal,
  Smile,
  Sticker,
  Tag,
  Trash2,
  User,
  Video,
  X,
  type LucideIcon,
} from "lucide-react";
import { useBackend, useSession } from "../backend/context";
import { Button, ConfirmSheet, EmptyState, ErrorNote, FadeRow, Sheet, Spinner, Switch } from "../components/ui";
import { ChatAttachments } from "../components/ChatAttachments";
import { useVoiceRecorder } from "../components/VoiceRecorder";
import { personalize } from "../../convex/lib/templates";
import { sendProblem, useRun, useToast } from "../components/toast";
import { BodyWithName, BubbleButtons, BubbleTail, ChatBackdrop, MessageText, TemplateBubble } from "../components/WaBubble";
import { MessageTimeline } from "../components/MessageTimeline";
import { AudioPlayer, isVisual, MessageMedia, sizeText, WaAvatar } from "../components/MessageMedia";
import {
  EmojiGrid,
  isEmojiOnly,
  MessageActions,
  Quote,
  quoteOf,
  ReactionPill,
  ReplyBar,
  useMessageGestures,
  type ActionItem,
} from "../components/MessageActions";
import { RsvpChoice } from "../components/RsvpChoice";
import { canCaption, classifyUpload, MAX_CAPTION, specialMediaError, type OutMediaType, type SpecialMedia } from "../../convex/lib/media";
import { InboxOnlyHeader } from "../components/AppShell";
import { cx, formatStamp, formatTime, toLocalPhone, windowHoursLeft, windowOpen } from "../lib/format";
import { hoursText } from "../lib/arabic";
import { ConvexError } from "convex/values";
import { errorText } from "../lib/errors";
import { STATE_LABEL, templateBlocked, templateBlockedReason, templateTitle } from "../lib/labels";
import { arabicError } from "../lib/metaErrors";
import type { Conversation, InboxFilter, Message, QuotedMessage, Rsvp } from "../lib/types";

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
        active ? "bg-wa-chip font-medium text-wa-chip-ink" : "bg-wa-field text-wa-icon hover:bg-wa-field-hover",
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
    <div className="wa h-full bg-wa-panel lg:grid lg:grid-cols-[minmax(340px,400px)_minmax(0,1fr)] xl:grid-cols-[440px_minmax(0,1fr)]">
      <div className={cx("flex h-full min-h-0 flex-col bg-wa-panel lg:border-e lg:border-wa-line", id && "hidden lg:flex")}>
        <header className="flex min-h-14 shrink-0 items-center px-4 pt-2 lg:min-h-[60px] lg:pt-0">
          <h1 className="text-[26px] leading-9 font-bold lg:text-[22px]">المحادثات</h1>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto pb-24 lg:pb-0">
          <div className="px-4 pt-1 lg:px-3">
            <div className="relative">
              <Search className="pointer-events-none absolute start-3.5 top-1/2 size-[18px] -translate-y-1/2 text-wa-2" aria-hidden />
              <input
                type="search"
                className="h-10 w-full rounded-full bg-wa-field ps-11 pe-4 text-[16px] text-wa-ink outline-none placeholder:text-wa-2 focus:bg-wa-panel focus:ring-2 focus:ring-wa lg:text-[15px]"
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
            <div className="flex h-full flex-col bg-wa-backdrop lg:items-center lg:justify-center">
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
          <div className="flex h-full flex-col items-center justify-center bg-wa-backdrop px-8 text-center">
            <span className="flex size-24 items-center justify-center rounded-full bg-wa-panel text-wa shadow-sm">
              <MessagesSquare className="size-11" strokeWidth={1.4} aria-hidden />
            </span>
            <p className="mt-6 text-[28px] leading-10 font-light text-wa-ink-2">محادثات الضيوف</p>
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
        className={cx("relative bg-wa-panel", !dragging && "transition-transform duration-200")}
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

type OutState = "queued" | "dispatching" | "accepted" | "held" | "sent" | "delivered" | "read" | "failed" | "blocked" | "uncertain";
const isOutState = (s: Message["status"] | undefined): s is OutState => !!s && s !== "received";

/** WhatsApp's marks: one grey tick sent, two grey delivered, two blue read; a clock while waiting. */
function Ticks({ state, className, onDark }: { state: OutState; className?: string; onDark?: boolean }) {
  const grey = onDark ? "text-white" : "text-wa-ink-2";
  if (state === "held" || state === "accepted" || state === "queued" || state === "dispatching") return <Clock className={cx("size-[13px] shrink-0", grey, className)} aria-label={STATE_LABEL[state]} />;
  if (state === "failed") return <CircleAlert className={cx("size-[14px] shrink-0 text-wa-danger", className)} aria-label={STATE_LABEL.failed} />;
  if (state === "blocked") return <Ban className={cx("size-[13px] shrink-0 text-wa-3", className)} aria-label={STATE_LABEL.blocked} />;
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
            {!c.guestId && <span className="shrink-0 rounded bg-wa-field px-1.5 text-[11px] leading-[18px] text-wa-icon">ليس ضيفًا</span>}
            {c.guestIsTest && <span className="shrink-0 rounded bg-brass-soft px-1.5 text-[11px] leading-[18px] text-brass-ink">تجربة</span>}
          </span>
          <span className={cx("shrink-0 text-[12px] leading-4", unread ? "font-medium text-wa" : "text-wa-2")}>
            {c.lastMessageAt ? formatStamp(c.lastMessageAt) : ""}
          </span>
        </span>
        <span className="mt-0.5 flex items-center gap-2">
          <span className={cx("flex min-w-0 flex-1 items-center gap-1 text-[14.5px] leading-5", unread ? "text-wa-ink-2" : "text-wa-2")}>
            {c.lastDirection === "out" && isOutState(c.lastStatus) && <Ticks state={c.lastStatus} />}
            {Icon && <Icon className="size-4 shrink-0" aria-hidden />}
            <span className="truncate">{text || " "}</span>
          </span>
          {unread && (
            <span
              className="min-w-5 shrink-0 rounded-full bg-wa px-1.5 text-center text-[12px] leading-5 font-semibold text-on-wa tabular-nums"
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
const NAME_COLOURS = [0, 1, 2, 3, 4, 5].map((i) => `var(--color-wa-name-${i})`);
function nameColour(name: string): string {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return NAME_COLOURS[h % NAME_COLOURS.length];
}

function Bubble({
  m,
  first,
  quoted,
  guestName,
  onQuote,
  onRetryMedia,
  tools,
  pill,
}: {
  m: Message;
  /** first of a run from the same sender: it carries the tail (and the sender's name) */
  first: boolean;
  /** the message this one answers: a quoted reply, or the template a pressed button belongs to */
  quoted?: QuotedMessage;
  /** who the guest's own quoted messages are from */
  guestName: string;
  /** go to the quoted message */
  onQuote?: () => void;
  onRetryMedia?: () => void;
  /** the controls shown on hover, and the emoji on this message: both sit against the bubble */
  tools?: ReactNode;
  pill?: ReactNode;
}) {
  const out = m.direction === "out";
  const media = m.media;
  // a file, place or contact card has its own controls
  const rich = !!(media || m.location || m.contacts?.length);
  const visual = isVisual(media);
  const sticker = media?.type === "sticker" && media.state === "done" && !!media.url;
  const blocked = m.status === "blocked";
  const bad = out && (m.status === "failed" || blocked || m.status === "uncertain");
  const name = out && first ? senderName(m) : undefined;
  // one to three emoji alone are shown large, as WhatsApp does
  const big = !rich && m.kind === "text" && isEmojiOnly(m.body);

  const meta = (where: "float" | "row" | "overlay") => (
    <span
      dir="rtl"
      className={cx(
        "inline-flex h-4 items-center gap-1 text-xs leading-4 font-medium whitespace-nowrap tabular-nums select-none",
        where === "float" && "float-left mt-[7px] mr-3 -mb-[3px]",
        where === "overlay" ? "absolute bottom-1 left-1.5 text-white" : "text-wa-ink-2",
      )}
    >
      <span>{formatTime(m.createdAt)}</span>
      {out && isOutState(m.status) && (
        <>
          <Ticks state={m.status} onDark={where === "overlay"} />
          {m.status === "held" && <span>{STATE_LABEL.held}</span>}
          {/* a state WhatsApp has no tick for is also said in words */}
          {bad && (
            <span className={cx("font-semibold", m.status === "failed" ? "text-wa-danger" : m.status === "uncertain" ? "text-warn" : "text-ink-2")}>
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
        <div data-bubble className="relative">
          <img src={media!.url} alt="ملصق" loading="lazy" className="size-36 object-contain" />
          {tools}
          {pill}
        </div>
        <span className="mt-0.5 rounded-full bg-wa-pill/90 px-2 py-0.5 shadow-sm">{meta("row")}</span>
      </div>
    );
  }

  return (
    <div className={cx("flex flex-col", out ? "items-end" : "items-start")}>
      <div
        data-bubble
        className={cx(
          "relative flow-root rounded-lg text-start",
          // On the green bubble, nested controls (including media and quotes)
          // need stronger contrast than links on the neutral chat background.
          out && !blocked && "[--color-wa-link:#005f85] [--color-wa-2:#375746] [--color-wa-tick:#00678a] dark:[--color-wa-link:#a6e7ff] dark:[--color-wa-2:#cfebe4] dark:[--color-wa-tick:#94e5ff]",
          width,
          !out
            ? "bg-bubble-in shadow-[0_1px_0.5px_rgba(11,20,26,0.13)]"
            : blocked
              ? "border border-dashed border-wa-held-line bg-wa-held"
              : "bg-bubble-out shadow-[0_1px_0.5px_rgba(11,20,26,0.13)]",
          first && !blocked && (out ? "rounded-tl-none" : "rounded-tr-none"),
          visual ? "w-[330px] p-[3px]" : rich ? "p-1.5" : "px-[9px] pt-1.5 pb-2",
          m.status === "failed" && "ring-1 ring-wa-danger/45",
          m.status === "uncertain" && "ring-1 ring-st-uncertain/70",
        )}
      >
        {first && !blocked && <BubbleTail side={out ? "out" : "in"} />}
        {name && (
          <span
            className={cx("block text-[13.5px] leading-5 font-semibold", rich && "px-1.5 pb-0.5")}
            style={{ color: name === "رد تلقائي" ? "var(--color-wa-2)" : `color-mix(in srgb, ${nameColour(name)} 45%, var(--color-wa-ink))` }}
          >
            {name}
          </span>
        )}
        {m.forwarded && (
          <span className={cx("mb-0.5 flex items-center gap-1 text-[12.5px] leading-[18px] text-wa-2 italic", rich && "px-1.5")}>
            <Forward className="size-3.5 -scale-x-100" aria-hidden />
            محوّلة
          </span>
        )}
        {quoted && <Quote q={quoted} name={guestName} onClick={onQuote}
          className={cx("[--color-wa-2:var(--color-wa-ink-2)] [&_.text-wa-2]:text-sm", rich ? "mb-1.5" : "mb-1")} />}
        {rich ? (
          <MessageMedia m={m} onRetry={onRetryMedia} meta={meta} />
        ) : m.kind === "media" ? (
          <span className={cx("block text-wa-2 italic", textSize)}>
            {m.body || "مرفق (صورة أو ملف)"}
            {meta("float")}
          </span>
        ) : big ? (
          <>
            <span dir="auto" className="block text-[40px] leading-[50px]">
              {m.body.trim()}
            </span>
            <span className="flex justify-end">{meta("row")}</span>
          </>
        ) : m.body ? (
          <>
            {m.headerText && (
              <span dir="auto" className={cx("mb-1 block font-bold [overflow-wrap:anywhere]", textSize, blocked && "text-ink-2")}>
                {m.headerText}
              </span>
            )}
            <span dir="auto" className={cx("block [overflow-wrap:anywhere]", textSize, blocked && "text-ink-2")}>
              <MessageText body={m.body} after={m.footer ? undefined : meta("float")} />
            </span>
            {m.footer && (
              <span dir="auto" className="mt-1 block text-sm leading-5 text-wa-ink-2 [overflow-wrap:anywhere]">
                {m.footer}
                {meta("float")}
              </span>
            )}
          </>
        ) : (
          <span className={cx("block text-wa-2", textSize)}>
            رسالة غير مدعومة
            {meta("float")}
          </span>
        )}
        {m.listLabel && m.buttons ? (
          <details className={cx("group/choices clear-both -mb-1 min-w-[195px] pt-2", mutedButtons && "opacity-50 grayscale")}>
            <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 border-t border-wa-rule-strong px-2 text-[15px] font-semibold text-wa-link [&::-webkit-details-marker]:hidden">
              <List className="size-[18px] shrink-0" />
              <span className="flex-1 group-open/choices:hidden">{m.listLabel}</span>
              <span className="hidden flex-1 group-open/choices:block">إخفاء الخيارات</span>
              <ChevronDown className="size-[18px] shrink-0 group-open/choices:rotate-180" />
            </summary>
            <ol className="divide-y divide-wa-rule border-t border-wa-rule text-[15px]">
              {m.buttons.map((choice, i) => (
                <li key={choice} className="flex min-h-11 items-center gap-3 px-2 py-2 [overflow-wrap:anywhere]">
                  <span className="text-[13px] font-medium text-wa-ink-2 tabular-nums">{i + 1}</span>{choice}
                </li>
              ))}
            </ol>
          </details>
        ) : m.linkUrl && m.buttons ? (
          <div className="clear-both -mb-1 pt-2">
            <a href={m.linkUrl} target="_blank" rel="noreferrer" className="flex min-h-11 items-center justify-center gap-2 border-t border-wa-rule px-2 text-[15px] font-medium text-wa-link">
              <ExternalLink className="size-4 shrink-0" /> {m.buttons[0]}
            </a>
          </div>
        ) : m.buttons && m.buttons.length > 0 && (
          // a record of the buttons the guest saw (WhatsApp shows them the same way to the sender)
          <BubbleButtons buttons={m.buttons} types={m.buttonTypes} muted={mutedButtons} />
        )}
        {tools}
        {pill}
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

/**
 * One message in the chat with everything WhatsApp lets you do to it: hold it (or right-click, or the
 * arrow that shows on hover) for the emoji bar and the menu, drag it sideways or double-click to answer.
 */
function MessageRow({
  it,
  guestName,
  flash,
  selected,
  canReply,
  canReact,
  ours,
  onReply,
  onActions,
  onPill,
  onQuote,
  onRetryMedia,
}: {
  it: Extract<Row, { kind: "msg" }>;
  guestName: string;
  /** just jumped to from a quote: it lights up for a moment */
  flash: boolean;
  /** its emoji bar and menu are open: the row is tinted, as a selected message is in WhatsApp */
  selected: boolean;
  canReply: boolean;
  canReact: boolean;
  /** our emoji on it, counting one still on its way */
  ours?: string;
  onReply: () => void;
  onActions: (rect: DOMRect, mode: "all" | "react") => void;
  onPill: () => void;
  onQuote?: () => void;
  onRetryMedia: () => void;
}) {
  const m = it.m;
  const out = m.direction === "out";
  const live = !it.leaving;
  const row = useRef<HTMLDivElement>(null);
  const open = (mode: "all" | "react") => {
    const el = row.current?.querySelector("[data-bubble]");
    if (el) onActions(el.getBoundingClientRect(), mode);
  };
  const { dx, dragging, handlers } = useMessageGestures({ onHold: live ? () => open("all") : undefined, onSwipe: canReply ? onReply : undefined });
  const theirs = m.reactions?.theirs;
  const marked = !!(theirs || ours);
  const visual = isVisual(m.media);
  const hover = "hidden lg:flex lg:opacity-0 lg:group-hover/msg:opacity-100 lg:focus-visible:opacity-100";
  return (
    <div
      ref={row}
      data-mid={m._id}
      className={cx(
        "group/msg wa-msg relative -mx-[18px] px-[18px] lg:-mx-[6.82%] lg:px-[6.82%]",
        it.first ? "pt-3" : it.m.kind === "template" ? "pt-2" : "pt-1",
        marked && "pb-[22px]",
        flash && "wa-flash",
        selected && "bg-wa-deep/14",
      )}
      style={{ touchAction: "pan-y" }}
      {...handlers}
      onContextMenu={(e) => {
        if (!live) return;
        e.preventDefault();
        open("all");
      }}
      onDoubleClick={() => {
        if (!canReply || !window.matchMedia("(pointer: fine)").matches) return;
        window.getSelection()?.removeAllRanges();
        onReply();
      }}
    >
      {canReply && dx !== 0 && (
        <span
          className={cx(
            "pointer-events-none absolute top-1/2 flex size-8 items-center justify-center rounded-full bg-wa-pill/90 text-wa-icon shadow-sm",
            dx > 0 ? "left-3" : "right-3",
          )}
          style={{ opacity: Math.min(1, Math.abs(dx) / 50), transform: `translateY(-50%) scale(${0.6 + Math.min(0.4, Math.abs(dx) / 125)})` }}
          aria-hidden
        >
          <Reply className="size-[18px]" />
        </span>
      )}
      <div className={cx(!dragging && "transition-transform duration-200")} style={dx ? { transform: `translateX(${dx}px)` } : undefined}>
        <Bubble
          m={m}
          first={it.first}
          quoted={it.quoted}
          guestName={guestName}
          onQuote={onQuote}
          onRetryMedia={onRetryMedia}
          tools={
            live && (
              <>
                <button
                  type="button"
                  onClick={() => open("all")}
                  aria-label="خيارات الرسالة"
                  title="خيارات الرسالة"
                  className={cx(
                    "absolute top-[3px] left-[3px] z-[2] size-[26px] items-center justify-center rounded-full",
                    hover,
                    visual
                      ? "bg-black/35 text-white"
                      : out
                        ? "bg-bubble-out text-wa-3 shadow-[0_0_5px_5px_var(--color-bubble-out)]"
                        : "bg-bubble-in text-wa-3 shadow-[0_0_5px_5px_var(--color-bubble-in)]",
                  )}
                >
                  <ChevronDown className="size-5" />
                </button>
                {canReact && (
                  <button
                    type="button"
                    onClick={() => open("react")}
                    aria-label="تفاعل برمز"
                    title="تفاعل"
                    className={cx(
                      "absolute top-1/2 z-[2] size-7 -translate-y-1/2 items-center justify-center rounded-full bg-[#0b141a]/20 text-white hover:bg-[#0b141a]/35",
                      hover,
                      out ? "-right-9" : "-left-9",
                    )}
                  >
                    <Smile className="size-[18px]" />
                  </button>
                )}
              </>
            )
          }
          pill={marked && <ReactionPill reactions={{ theirs, ours }} side={out ? "out" : "in"} onClick={onPill} />}
        />
      </div>
    </div>
  );
}

type Row = { kind: "unread"; key: string; count: number } | { kind: "msg"; key: string; m: Message; first: boolean; quoted?: QuotedMessage; leaving?: boolean };

/** A message the user has just sent, shown at once (with a clock) while it travels to the server. */
type Outgoing = {
  key: string;
  body: string;
  file?: { name: string; size: number; type: OutMediaType; url: string };
  at: number;
  /** the message it answers, shown quoted at once */
  quoted?: QuotedMessage;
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
  const { isInbox, isAdmin, email } = useSession();
  const messages = b.useMessages(c._id);
  const { markRead, sendText, sendMedia, sendChat, shareActivity, setBlocked, retryMedia, react, setGuestRsvp } = b.useInboxActions();
  const { run } = useRun();
  const toast = useToast();
  const nav = useNavigate();
  const [text, setText] = useState("");
  const [attachment, setAttachment] = useState<{ file: File; as?: SpecialMedia } | null>(null);
  const file = attachment?.file;
  const [attachmentsOpen, setAttachmentsOpen] = useState(false);
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const [blockConfirm, setBlockConfirm] = useState<boolean | null>(null);
  const [previewUrl, setPreviewUrl] = useState(true);
  const picker = useRef<HTMLInputElement>(null);
  const stickerPicker = useRef<HTMLInputElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const fileKind = file ? classifyUpload(file.type, file.size, attachment?.as) : null;
  const noCaption = !!fileKind?.ok && !canCaption(fileKind.type);
  const needsPreview = !!fileKind?.ok && (fileKind.type === "image" || !!attachment?.as);
  const thumb = useMemo(() => (file && needsPreview ? URL.createObjectURL(file) : null), [file, needsPreview]);
  useEffect(
    () => () => {
      if (thumb) URL.revokeObjectURL(thumb);
    },
    [thumb],
  );
  const pickFile = async (f: File | undefined, as?: SpecialMedia) => {
    if (!f) return;
    const k = classifyUpload(f.type, f.size, as);
    if (!k.ok) return toast.error(new Error(k.reason));
    if (as) {
      const issue = await specialMediaError(f, as);
      if (issue) return toast.error(new Error(issue));
    }
    setAttachment({ file: f, as });
  };
  const [tplOpen, setTplOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [inspect, setInspect] = useState<Message | null>(null);
  // the message being answered, the one whose emoji bar and menu are open, and the ones behind the two sheets
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [acting, setActing] = useState<{ m: Message; rect: DOMRect; mode: "all" | "react" } | null>(null);
  const [emojiFor, setEmojiFor] = useState<Message | null>(null);
  const [reactionsOf, setReactionsOf] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [emojiBox, setEmojiBox] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  const blocked = !!c.blockedAt;
  const open = !blocked && windowOpen(c.lastInboundAt, now);
  // An inbox account can reply within its scope. Templates are for organisers.
  const canTemplate = !isInbox && !blocked;
  // in test mode nothing reaches a number other than the test number: say so where they would type
  const filters = b.useInboxFilters();
  const testBlocked = !!filters?.testMode && !c.guestIsTest && !c.isTestNumber;
  const canSend = open && !testBlocked;
  const voice = useVoiceRecorder((f) => void pickFile(f, "voice"), canSend);
  const empty = !text.trim() && !file;
  const activityKey = "hayyak.activity." + email;
  const [activity, setActivity] = useState(() => {
    try { return localStorage.getItem(activityKey) ?? "off"; } catch { return "off"; }
  });
  const chooseActivity = (mode: "off" | "read" | "typing") => {
    setActivity(mode);
    try { localStorage.setItem(activityKey, mode); } catch { /* Applies to this view only. */ }
  };
  const inbound = messages?.findLast((m) => m.direction === "in" && m.onWhatsApp);
  const lastShared = useRef<string | null>(null);
  const lastTyping = useRef(0);
  const showTyping = () => {
    if (activity !== "typing" || !inbound || !canSend || Date.now() - lastTyping.current < 22_000) return;
    lastTyping.current = Date.now();
    void shareActivity(inbound._id, true).catch(() => {});
  };

  // how many were unread when the chat was opened: WhatsApp marks where they start
  const unreadAtOpen = useRef(c.unreadCount);
  const unreadFrom = useRef<string | null | undefined>(undefined);
  const [unreadShown, setUnreadShown] = useState(true);
  if (messages && unreadFrom.current === undefined) {
    const ins = messages.filter((m) => m.direction === "in");
    unreadFrom.current = unreadAtOpen.current > 0 ? (ins[Math.max(0, ins.length - unreadAtOpen.current)]?._id ?? null) : null;
  }

  useEffect(() => {
    if (!messages) return;
    const read = () => {
      if (document.visibilityState !== "visible") return;
      if (c.unreadCount > 0) void markRead(c._id).catch(() => {});
      if (!blocked && !testBlocked && (activity === "read" || activity === "typing") && inbound &&
        lastShared.current !== inbound._id && Date.now() - inbound.createdAt < 30 * 86400_000) {
        lastShared.current = inbound._id;
        void shareActivity(inbound._id, false).catch(() => {});
      }
    };
    read();
    document.addEventListener("visibilitychange", read);
    return () => document.removeEventListener("visibilitychange", read);
  }, [c._id, c.unreadCount, markRead, messages, inbound, blocked, testBlocked, shareActivity, activity]);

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
          quoted: o.quoted,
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
      let quoted = m.quoted;
      if (!quoted && m.direction === "in" && m.kind === "button") {
        // an older button press, stored before the app kept what each message answers
        for (let j = i - 1; j >= 0 && !quoted; j--) if (list[j].direction === "out" && list[j].buttons?.includes(m.body)) quoted = quoteOf(list[j]);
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
    const t = noCaption ? "" : text.trim();
    const f = file;
    const kind = fileKind;
    if (!canSend || (f ? !kind?.ok : !t)) return;
    if (f && t.length > MAX_CAPTION) return toast.error(new Error(`الوصف أطول من ${MAX_CAPTION} حرفًا`));
    const rt = replyTo;
    const o: Outgoing = {
      key: `leaving-${++seq.current}`,
      body: t,
      at: Date.now(),
      quoted: rt ? quoteOf(rt) : undefined,
      known: new Set(latest.current.map((m) => m._id)),
    };
    if (f && kind?.ok) {
      const url = URL.createObjectURL(f);
      urls.current.add(url);
      o.file = { name: f.name, size: f.size, type: kind.type, url };
    }
    const drop = () => {
      if (o.file && urls.current.delete(o.file.url)) URL.revokeObjectURL(o.file.url);
      setOutgoing((xs) => xs.filter((x) => x.key !== o.key));
    };
    setOutgoing((xs) => [...xs, o]);
    if (!noCaption) setText("");
    setAttachment(null);
    setPreviewUrl(true);
    setReplyTo(null);
    setEmojiBox(false);
    setUnreadShown(false);
    stick.current = true;
    line.current = line.current.then(async () => {
      try {
        const r = await (f ? sendMedia(c._id, f, t || undefined, rt?._id, attachment?.as) : sendText(c._id, t, rt?._id, previewUrl));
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
          if (attachment) setAttachment((cur) => cur ?? attachment);
          if (rt) setReplyTo((cur) => cur ?? rt);
        }
      }
    });
  };
  // tapping send must not close the phone keyboard: the reply box keeps the focus it had
  const typing = useRef(false);

  // free replies and reactions go out only inside the 24-hour window (and not to a real number in test mode)
  const guestName = titleOf(c);
  const preferredName = c.guestGreetingName?.trim();
  const startReply = (m: Message) => {
    setActing(null);
    setReplyTo(m);
    input.current?.focus();
  };
  const jumpTo = (id: string) => {
    const el = content.current?.querySelector(`[data-mid="${CSS.escape(id)}"]`);
    if (!el) return toast.error(new ConvexError("الرسالة الأصلية أقدم من الرسائل المعروضة هنا"));
    stick.current = false;
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    setFlash(id);
    window.setTimeout(() => setFlash((cur) => (cur === id ? null : cur)), 1700);
  };

  /*
   * Reactions, the WhatsApp way: the emoji is on the message at once and goes to the guest behind it;
   * the same emoji again takes it off. `mine` holds the ones the server has not confirmed yet.
   */
  const [mine, setMine] = useState<Record<string, string>>({});
  const oursOf = (m: Message) => (m._id in mine ? mine[m._id] : (m.reactions?.ours ?? ""));
  useEffect(() => {
    setMine((cur) => {
      const waiting = Object.entries(cur).filter(([id, e]) => (messages?.find((m) => m._id === id)?.reactions?.ours ?? "") !== e);
      return waiting.length === Object.keys(cur).length ? cur : Object.fromEntries(waiting);
    });
  }, [messages]);
  const reactTo = (m: Message, emoji: string) => {
    const next = oursOf(m) === emoji ? "" : emoji;
    setMine((cur) => ({ ...cur, [m._id]: next }));
    const forget = () =>
      setMine((cur) => {
        if (cur[m._id] !== next) return cur;
        const { [m._id]: _gone, ...rest } = cur;
        return rest;
      });
    react(m._id, next)
      .then((r) => {
        if (r.status === "sent" || r.status === "accepted" || r.status === "held") return window.setTimeout(forget, 4000);
        forget();
        const why = r.errorArabic ?? (r.errorMessage && /[\u0600-\u06FF]/.test(r.errorMessage) ? r.errorMessage : undefined);
        toast.error(new ConvexError(why ? `لم يُرسل التفاعل: ${why}` : "لم يُرسل التفاعل"));
      })
      .catch((e) => {
        forget();
        toast.error(e);
      });
  };
  const canReactTo = (m: Message) => canSend && m.direction === "in" && !!m.onWhatsApp;
  const canReplyTo = (m: Message) => canSend && !!m.onWhatsApp;

  // the guest's answer, recorded by hand when they say it in words rather than with the button
  const [rsvpNow, setRsvpNow] = useState<Rsvp | null>(null);
  const rsvp: Rsvp = rsvpNow ?? c.guestRsvp ?? "none";
  const recordRsvp = (v: Rsvp) => {
    if (v === rsvp) return;
    setRsvpNow(v);
    run("rsvp", () => setGuestRsvp(c._id, v), v === "confirmed" ? "سُجّل تأكيد الحضور" : v === "declined" ? "سُجّل الاعتذار" : "أُلغي الرد المسجَّل")
      .catch(() => {})
      .finally(() => setRsvpNow(null));
  };

  const copy = (words: string) => {
    navigator.clipboard?.writeText(words).then(
      () => toast.ok("نُسخ النص"),
      () => toast.error(new ConvexError("تعذّر النسخ")),
    );
  };
  const itemsFor = (m: Message): ActionItem[] => {
    const items: ActionItem[] = [];
    const close = () => setActing(null);
    if (canReplyTo(m)) items.push({ key: "reply", icon: <Reply className="size-5" />, label: "رد", onClick: () => startReply(m) });
    const words = m.media ? (m.media.caption ?? "") : m.location || m.contacts?.length ? "" : m.body;
    if (words)
      items.push({
        key: "copy",
        icon: <Copy className="size-5" />,
        label: "نسخ",
        onClick: () => {
          close();
          copy(words);
        },
      });
    if (m.direction === "out")
      items.push({
        key: "info",
        icon: <Info className="size-5" />,
        label: "معلومات الرسالة",
        onClick: () => {
          close();
          setInspect(m);
        },
      });
    if (m.direction === "in" && c.guestId) {
      // the guest said it in this message: record the answer from here
      items.push({
        key: "yes",
        divider: items.length > 0,
        tone: "ok",
        icon: <Check className="size-5" />,
        label: rsvp === "confirmed" ? "مسجَّل: تأكيد الحضور" : "تسجيل تأكيد الحضور",
        disabled: rsvp === "confirmed",
        onClick: () => {
          close();
          recordRsvp("confirmed");
        },
      });
      items.push({
        key: "no",
        tone: "no",
        icon: <X className="size-5" />,
        label: rsvp === "declined" ? "مسجَّل: اعتذار" : "تسجيل اعتذار",
        disabled: rsvp === "declined",
        onClick: () => {
          close();
          recordRsvp("declined");
        },
      });
    }
    return items;
  };
  const openActions = (m: Message, rect: DOMRect, mode: "all" | "react") => {
    if (mode === "react" ? !canReactTo(m) : !canReactTo(m) && itemsFor(m).length === 0) return;
    setMenuOpen(false);
    setActing({ m, rect, mode });
  };
  const insertEmoji = (e: string) => {
    const el = input.current;
    const a = el?.selectionStart ?? text.length;
    const z = el?.selectionEnd ?? a;
    setText(text.slice(0, a) + e + text.slice(z));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(a + e.length, a + e.length);
    });
  };
  const reacted = reactionsOf ? shown.find((m) => m._id === reactionsOf) : undefined;

  // under the name, where WhatsApp says "online" or "last seen": whether a free reply is possible now
  const windowText = blocked ? "جهة الاتصال محظورة" : testBlocked
    ? "الإرسال متوقف في وضع التجربة"
    : open
      ? `تبقّى للردّ ${hoursText(windowHoursLeft(c.lastInboundAt!, now))}`
      : canTemplate
        ? "نافذة الرد مغلقة · قالب فقط"
        : "نافذة الرد مغلقة";
  const iconButton = "inline-flex size-[46px] shrink-0 items-center justify-center rounded-full text-wa-icon hover:text-wa-ink disabled:opacity-35";
  const shadow = "shadow-[0_1px_0.5px_rgba(11,20,26,0.13)]";

  return (
    <div className="wa-wallpaper flex h-full flex-col">
      <header className="relative z-20 flex min-h-[58px] shrink-0 items-center gap-1 border-b border-wa-line bg-wa-header ps-1 pe-1 lg:min-h-[60px] lg:ps-4">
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
              <span className="line-clamp-2 text-[17px] leading-6 font-semibold [overflow-wrap:anywhere]">
                {guestName}
                {preferredName && preferredName !== guestName && <span className="text-[15px] font-medium text-wa-ink-2"> ({preferredName})</span>}
              </span>
              {c.guestIsTest && <span className="shrink-0 rounded bg-brass-soft px-1.5 text-[11px] leading-[18px] text-brass-ink">تجربة</span>}
              {rsvp === "confirmed" && <span className="shrink-0 rounded bg-wa-chip px-1.5 text-xs leading-5 font-semibold text-wa-chip-ink">أكّد</span>}
              {rsvp === "declined" && <span className="shrink-0 rounded bg-wa-danger-soft px-1.5 text-xs leading-5 font-semibold text-wa-danger">اعتذر</span>}
            </span>
            <span className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[13px] leading-5 text-wa-ink-2">
              <span className={cx("font-medium", canSend && "text-wa-chip-ink")}>{windowText}</span>
              {!c.phone.startsWith("bsuid:") && <bdi dir="ltr" className="num tabular-nums">{toLocalPhone(c.phone)}</bdi>}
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
              className="anim-pop absolute end-2 top-[52px] z-40 min-w-52 origin-top-left rounded-xl bg-wa-menu py-2 shadow-[0_2px_5px_rgba(11,20,26,0.26),0_2px_10px_rgba(11,20,26,0.16)]"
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
              {c.guestId && (
                <>
                  <MenuItem
                    icon={<Check className="size-5" />}
                    disabled={rsvp === "confirmed"}
                    onClick={() => {
                      setMenuOpen(false);
                      recordRsvp("confirmed");
                    }}
                  >
                    {rsvp === "confirmed" ? "مسجَّل: تأكيد الحضور" : "تسجيل تأكيد الحضور"}
                  </MenuItem>
                  <MenuItem
                    icon={<X className="size-5" />}
                    disabled={rsvp === "declined"}
                    onClick={() => {
                      setMenuOpen(false);
                      recordRsvp("declined");
                    }}
                  >
                    {rsvp === "declined" ? "مسجَّل: اعتذار" : "تسجيل اعتذار"}
                  </MenuItem>
                </>
              )}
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
              <MenuItem
                icon={<CheckCheck className="size-5" />}
                onClick={() => {
                  setMenuOpen(false);
                  setPrivacyOpen(true);
                }}
              >
                خصوصية القراءة والكتابة
              </MenuItem>
              {isAdmin && (blocked || open) && (
                <MenuItem
                  icon={<Ban className="size-5" />}
                  disabled={testBlocked}
                  danger={!blocked}
                  onClick={() => {
                    setMenuOpen(false);
                    setBlockConfirm(!blocked);
                  }}
                >
                  {blocked ? "إلغاء حظر جهة الاتصال" : "حظر جهة الاتصال"}
                </MenuItem>
              )}
              {onDelete && !blocked && (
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
            <p className={cx("mx-auto mt-10 w-fit rounded-lg bg-wa-pill/95 px-3 py-1.5 text-center text-[13px] text-wa-2", shadow)}>لا رسائل في هذه المحادثة بعد.</p>
          ) : (
            <div ref={content} className="px-[18px] pt-1 pb-2 lg:px-[6%]">
              {days.map((d) => (
                <section key={d.key}>
                  <p className={cx("mx-auto my-3 w-fit rounded-lg bg-wa-pill px-3 py-[5px] text-[13px] leading-[18px] font-medium text-wa-ink-2", shadow)}>
                    {d.label}
                  </p>
                  {d.rows.map((it) =>
                    it.kind === "unread" ? (
                      <div key={it.key} ref={unreadMark} className="-mx-[18px] my-3 bg-wa-pill/55 py-1.5 text-center lg:-mx-[6.82%]">
                        <span className={cx("inline-block rounded-full bg-wa-pill px-4 py-1 text-[12.5px] leading-[17px] text-wa-icon", shadow)}>{unreadText(it.count)}</span>
                      </div>
                    ) : (
                      <MessageRow
                        key={it.key}
                        it={it}
                        guestName={guestName}
                        flash={flash === it.m._id}
                        selected={acting?.m._id === it.m._id}
                        canReply={!it.leaving && canReplyTo(it.m)}
                        canReact={!it.leaving && canReactTo(it.m)}
                        ours={oursOf(it.m) || undefined}
                        onReply={() => startReply(it.m)}
                        onActions={(rect, mode) => openActions(it.m, rect, mode)}
                        onPill={() => setReactionsOf(it.m._id)}
                        onQuote={it.quoted && !it.leaving ? () => jumpTo(it.quoted!._id) : undefined}
                        onRetryMedia={() => void run("retryMedia", () => retryMedia(it.m._id)).catch(() => {})}
                      />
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
            className="absolute bottom-3 left-3 flex size-10 items-center justify-center rounded-full bg-wa-menu text-wa-icon shadow-[0_1px_1px_rgba(11,20,26,0.06),0_2px_5px_rgba(11,20,26,0.2)] lg:left-5"
            aria-label="الانتقال إلى آخر رسالة"
          >
            <ChevronDown className="size-6" />
          </button>
        )}
      </div>

      <div className="pb-safe relative shrink-0">
        {emojiBox && open && (
          <>
            <button type="button" className="fixed inset-0 z-30 cursor-default" aria-label="إغلاق الرموز" onClick={() => setEmojiBox(false)} />
            <div className="anim-pop absolute start-4 bottom-full z-40 mb-2 max-h-[340px] w-[372px] overflow-y-auto rounded-2xl bg-wa-menu p-3 shadow-[0_2px_5px_rgba(11,20,26,0.26),0_2px_10px_rgba(11,20,26,0.16)]">
              <EmojiGrid onPick={insertEmoji} />
            </div>
          </>
        )}
        {testBlocked && open && (
          <p role="status" className="mx-2 mb-1.5 flex items-start gap-2 rounded-xl bg-brass-soft px-3 py-2 text-[13px] leading-5 font-medium text-brass-ink shadow-sm lg:mx-4">
            <FlaskConical className="mt-0.5 size-4 shrink-0 text-brass" aria-hidden />
            وضع التجربة مفعّل: الإرسال إلى هذا الرقم متوقف.
          </p>
        )}
        {canSend && !file && /https?:\/\/\S+/i.test(text) && (
          <label className="mx-2 mb-1.5 flex w-fit items-center gap-2 rounded-xl bg-wa-composer px-3 py-2 text-[13px] text-wa-2 shadow-sm lg:mx-4">
            <input type="checkbox" className="size-4 accent-wa" checked={previewUrl} onChange={(e) => setPreviewUrl(e.target.checked)} />
            إظهار معاينة الرابط في واتساب
          </label>
        )}
        {open && file && (
          <div className={cx("mx-1.5 mb-1.5 flex items-center gap-2.5 rounded-2xl bg-wa-composer py-2 ps-2.5 pe-1 lg:mx-4", shadow)}>
            {thumb && attachment?.as === "voice" ? (
              <span className="min-w-0 flex-1">
                <AudioPlayer key={thumb} src={thumb} mime={file.type} voice label="التسجيل" />
              </span>
            ) : (
              <>
                {thumb ? (
                  <img src={thumb} alt="" className="size-11 shrink-0 rounded-lg object-contain" />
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
                    {fileKind?.ok ? { image: "يُرسل صورة", video: "يُرسل فيديو", audio: "يُرسل مقطعًا صوتيًا", document: "يُرسل ملفًا", voice: "رسالة صوتية", sticker: "يُرسل ملصقًا" }[fileKind.type] : ""}
                    {" · "}
                    {sizeText(file.size)}
                  </span>
                </span>
              </>
            )}
            <button type="button" onClick={() => setAttachment(null)} className={iconButton} aria-label="إزالة الملف">
              <X className="size-5" />
            </button>
          </div>
        )}
        {blocked ? (
          <div className="flex items-center justify-center gap-3 border-t border-wa-line bg-wa-header px-4 py-3 text-sm text-wa-2">
            <Ban className="size-4" /> جهة الاتصال محظورة على واتساب
            {isAdmin && <button type="button" disabled={testBlocked} onClick={() => setBlockConfirm(false)} className="font-semibold text-wa-deep disabled:opacity-40">إلغاء الحظر</button>}
          </div>
        ) : open ? voice.bar || (
          <div className="flex items-end gap-1.5 px-1.5 pb-1.5 lg:px-4 lg:pb-3">
            <input ref={stickerPicker} type="file" className="hidden" accept="image/webp,.webp"
              onChange={(e) => {
                void pickFile(e.target.files?.[0], "sticker");
                e.target.value = "";
              }} />
            <input
              ref={picker}
              type="file"
              className="hidden"
              onChange={(e) => {
                void pickFile(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
            <div className={cx("min-w-0 flex-1 rounded-[23px] bg-wa-composer", shadow)}>
              {replyTo && <ReplyBar q={quoteOf(replyTo)} name={guestName} onCancel={() => setReplyTo(null)} />}
              <div className="flex min-h-[46px] items-end">
              <button
                type="button"
                disabled={testBlocked}
                onClick={() => setEmojiBox((v) => !v)}
                className="hidden size-[46px] shrink-0 items-center justify-center rounded-full text-wa-icon hover:text-wa-ink disabled:opacity-35 lg:inline-flex"
                aria-label="رموز تعبيرية"
                aria-expanded={emojiBox}
                title="رموز تعبيرية"
              >
                <Smile className="size-[23px]" strokeWidth={1.8} />
              </button>
              {canTemplate && (
                <button type="button" disabled={testBlocked} onClick={() => setTplOpen(true)} className={iconButton} aria-label="إرسال قالب" title="إرسال قالب">
                  <FileText className="size-[22px]" strokeWidth={1.8} />
                </button>
              )}
              <textarea
                ref={input}
                rows={1}
                disabled={testBlocked || noCaption}
                value={noCaption ? "" : text}
                onChange={(e) => {
                  setText(e.target.value);
                  if (e.target.value.trim()) showTyping();
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && window.matchMedia("(min-width: 1024px)").matches) {
                    e.preventDefault();
                    send();
                  }
                  if (e.key === "Escape" && (replyTo || emojiBox)) {
                    e.preventDefault();
                    setReplyTo(null);
                    setEmojiBox(false);
                  }
                }}
                placeholder={
                  testBlocked
                    ? "الرد متوقف في وضع التجربة"
                    : file
                      ? noCaption
                        ? "يُرسل بلا وصف"
                        : "أضف وصفًا (اختياري)"
                      : "اكتب رسالة"
                }
                aria-label="نص الرد"
                className={cx(
                  "min-w-0 flex-1 resize-none bg-transparent py-[11px] text-[16px] leading-6 text-wa-ink outline-none placeholder:text-wa-3 disabled:cursor-not-allowed",
                  !canTemplate && "ps-4 lg:ps-0",
                )}
              />
              <button
                type="button"
                disabled={testBlocked}
                onClick={() => setAttachmentsOpen(true)}
                className={iconButton}
                aria-label="إرفاق أو إرسال رسالة تفاعلية"
                title="إرفاق أو إرسال رسالة تفاعلية"
              >
                <Paperclip className="size-[22px]" strokeWidth={1.8} />
              </button>
              </div>
            </div>
            <button
              type="button"
              onPointerDown={() => {
                typing.current = document.activeElement === input.current;
              }}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                if (empty) {
                  setEmojiBox(false);
                  return void voice.start();
                }
                send();
                if (typing.current) input.current?.focus();
              }}
              disabled={testBlocked}
              className={cx(
                "inline-flex size-[46px] shrink-0 items-center justify-center rounded-full",
                shadow,
                testBlocked ? "bg-wa-disabled text-white" : "bg-wa text-on-wa",
              )}
              aria-label={empty ? "تسجيل رسالة صوتية" : "إرسال"}
              title={empty ? "تسجيل رسالة صوتية" : "إرسال"}
            >
              {empty ? <Mic className="size-[23px]" /> : <SendHorizontal className="size-[22px] -scale-x-100 fill-current" strokeWidth={1.2} />}
            </button>
          </div>
        ) : testBlocked ? (
          // window closed AND test mode: one notice, no template offer beside a button that would not work
          <p role="status" className="mx-2 mb-2 flex items-start gap-2 rounded-xl bg-brass-soft px-3 py-2.5 text-[14px] leading-6 text-brass-ink shadow-sm lg:mx-4">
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
          <div className="border-t border-wa-line bg-wa-header px-4 py-3 text-center">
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
                className="mt-2.5 inline-flex min-h-10 items-center gap-2 rounded-full bg-wa px-5 text-[15px] font-medium text-on-wa hover:bg-wa/90"
              >
                <FileText className="size-[18px]" aria-hidden />
                إرسال قالب
              </button>
            )}
          </div>
        )}
      </div>

      {attachmentsOpen && canSend && (
        <ChatAttachments
          name={guestName}
          onClose={() => setAttachmentsOpen(false)}
          onFile={(sticker) => (sticker ? stickerPicker : picker).current?.click()}
          onSend={async (chat) => {
            await line.current;
            const result = await sendChat(c._id, chat, replyTo?._id);
            const problem = sendProblem(result);
            if (problem) toast.error(new ConvexError(problem));
            setReplyTo(null);
            setUnreadShown(false);
          }}
        />
      )}
      <Sheet open={privacyOpen} title="خصوصية القراءة والكتابة" onClose={() => setPrivacyOpen(false)}>
        <div className="space-y-3">
          <p className="text-[15px] leading-6 text-ink-2">اختر ما يراه الضيوف عند ردّك من هذا المتصفح. يسري اختيارك على جميع المحادثات.</p>
          <div className="flex min-h-14 items-center justify-between gap-3">
            <span className="text-base font-semibold">إظهار علامتَي القراءة للضيف
              <span className="mt-1 block text-sm font-medium text-ink-2">{activity !== "off" ? "مفعّل" : "متوقف"}</span>
            </span>
            <Switch label="إظهار علامتَي القراءة للضيف" checked={activity !== "off"} onChange={(v) => chooseActivity(v ? "read" : "off")} />
          </div>
          <div className="flex min-h-14 items-center justify-between gap-3 border-t border-line pt-3">
            <span><span className="block text-base font-semibold">إظهار مؤشر الكتابة عند الرد</span>
              <span className="mt-1 block text-sm font-medium leading-6 text-ink-2">{activity === "typing" ? "مفعّل" : activity === "off" ? "متوقف · يتطلب تفعيل إشعار القراءة أولًا" : "متوقف"}</span>
            </span>
            <Switch label="إظهار مؤشر الكتابة عند الرد" checked={activity === "typing"} disabled={activity === "off"} onChange={(v) => chooseActivity(v ? "typing" : "read")} />
          </div>
        </div>
      </Sheet>
      {isAdmin && blockConfirm !== null && (
        <ConfirmSheet
          open
          onClose={() => setBlockConfirm(null)}
          title={blockConfirm ? "حظر جهة الاتصال؟" : "إلغاء الحظر؟"}
          confirmLabel={blockConfirm ? "حظر" : "إلغاء الحظر"}
          danger={blockConfirm}
          text={blockConfirm ? `بعد الحظر لن تتمكّنوا من تبادل الرسائل مع ${guestName} عبر رقم واتساب هذا.` : `سيتمكّن ${guestName} من مراسلتكم على واتساب مجددًا.`}
          onConfirm={async () => {
            await run("block", () => setBlocked(c._id, blockConfirm), blockConfirm ? "حُظرت جهة الاتصال" : "أُلغي الحظر");
            setBlockConfirm(null);
          }}
        />
      )}
      {canTemplate && tplOpen && <SendTemplateSheet open onClose={() => setTplOpen(false)} c={c} />}
      <ChatInfoSheet open={infoOpen} onClose={() => setInfoOpen(false)} c={c} windowText={windowText} onDelete={onDelete} rsvp={rsvp} onRsvp={recordRsvp} />
      <MessageTimeline open={!!inspect} messageId={inspect?._id} onClose={() => setInspect(null)} />
      {acting && (
        <MessageActions
          rect={acting.rect}
          side={acting.m.direction}
          reactions={
            canReactTo(acting.m)
              ? {
                  current: oursOf(acting.m) || undefined,
                  onPick: (e) => {
                    setActing(null);
                    reactTo(acting.m, e);
                  },
                  onMore: () => {
                    setEmojiFor(acting.m);
                    setActing(null);
                  },
                }
              : undefined
          }
          items={acting.mode === "react" ? [] : itemsFor(acting.m)}
          onClose={() => setActing(null)}
        />
      )}
      <Sheet open={!!emojiFor} onClose={() => setEmojiFor(null)} title="تفاعل برمز">
        <div className="wa">
          <EmojiGrid
            current={emojiFor ? oursOf(emojiFor) || undefined : undefined}
            onPick={(e) => {
              const m = emojiFor;
              setEmojiFor(null);
              if (m) reactTo(m, e);
            }}
          />
        </div>
      </Sheet>
      <Sheet open={!!reacted} onClose={() => setReactionsOf(null)} title="التفاعلات">
        {reacted && (
          <ul className="wa divide-y divide-wa-line">
            {reacted.reactions?.theirs && (
              <li className="flex items-center gap-3 py-2.5">
                <WaAvatar className="size-10" />
                <span className="min-w-0 flex-1 truncate text-[16px]">{guestName}</span>
                <span className="text-[26px] leading-none">{reacted.reactions.theirs}</span>
              </li>
            )}
            {oursOf(reacted) && (
              <li>
                <button
                  type="button"
                  disabled={!canReactTo(reacted)}
                  onClick={() => {
                    setReactionsOf(null);
                    reactTo(reacted, oursOf(reacted));
                  }}
                  className="flex w-full items-center gap-3 py-2.5 text-start"
                >
                  <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-wa-chip text-[13px] font-semibold text-wa-chip-ink">أنت</span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[16px]">أنت</span>
                    {canReactTo(reacted) && <span className="block text-[13px] text-wa-2">اضغط للإزالة</span>}
                  </span>
                  <span className="text-[26px] leading-none">{oursOf(reacted)}</span>
                </button>
              </li>
            )}
          </ul>
        )}
      </Sheet>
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
        danger ? "text-wa-danger" : "text-wa-ink",
      )}
    >
      <span className={danger ? "" : "text-wa-icon"}>{icon}</span>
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
  rsvp,
  onRsvp,
}: {
  open: boolean;
  onClose: () => void;
  c: Conversation;
  windowText: string;
  onDelete?: () => void;
  rsvp: Rsvp;
  onRsvp: (v: Rsvp) => void;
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
              {c.guestIsTest && <span className="rounded bg-brass-soft px-2 text-[12px] leading-6 text-brass-ink">تجربة</span>}
              {!c.guestId && <span className="rounded bg-wa-field px-2 text-[12px] leading-6 text-wa-icon">ليس في قائمة الضيوف</span>}
            </p>
          )}
        </div>
        {c.guestId && (
          <div className="mb-4 rounded-2xl bg-wa-field p-3.5">
            <p className="mb-2.5 flex items-baseline justify-between gap-3 text-[14.5px] font-medium text-wa-ink-2">
              <span>رد الضيف</span>
              <span className={cx("text-[13.5px]", rsvp === "confirmed" ? "text-wa-ok" : rsvp === "declined" ? "text-wa-danger" : "font-normal text-wa-2")}>
                {rsvp === "confirmed" ? "أكّد الحضور" : rsvp === "declined" ? "اعتذر" : "لم يردّ بعد"}
              </span>
            </p>
            <RsvpChoice value={rsvp} onChange={onRsvp} />
            <p className="mt-2 text-[12.5px] leading-5 text-wa-2">سجّل الرد من هنا إن أبلغكم به الضيف كتابةً أو صوتًا أو مباشرةً، لا بزر الرسالة.</p>
          </div>
        )}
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
            className="mt-2 flex min-h-12 w-full items-center gap-3 rounded-lg px-1 text-[15.5px] text-wa-danger hover:bg-wa-danger-soft"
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
  const guests = b.useGuests({});
  const guest = guests?.find((g) => g._id === c.guestId && g.phone === c.phone);
  const name = guest?.greetingName?.trim() || guest?.name || (tpl?.language.startsWith("en") ? "Guest" : "ضيفنا الكريم");
  const preview = tpl && personalize(tpl, name, guest);
  const unavailable = !guests || !tpl || !!templateBlockedReason(tpl) || !!preview?.missing.length;

  const doSend = async (confirmDuplicate: boolean) => {
    if (!tpl || unavailable) return;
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
          <Button className="w-full" disabled={unavailable} busy={sending || busy === "tpl"} onClick={() => void doSend(false)}>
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
                    <span className="block text-[15px] font-semibold">{templateTitle(t)} · <bdi>{t.language === "ar" ? "العربية" : t.language === "en" ? "English" : t.language}</bdi></span>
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
            {tpl && guests && preview && (
              <>
                {!!preview.missing.length && <p role="alert" className="text-sm text-no">أكمل بيانات الضيف قبل الإرسال — {preview.missing.join("، ")}</p>}
                <ChatBackdrop>
                  <TemplateBubble t={tpl} name={name} body={preview.body} />
                </ChatBackdrop>
                {preview.urls.map((url, i) => <p key={i} dir="ltr" className="text-sm break-all text-pine">{url}</p>)}
              </>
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
