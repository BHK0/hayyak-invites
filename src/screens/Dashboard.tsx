import { Link } from "react-router-dom";
import { AlertTriangle, CalendarDays, ChevronLeft, FlaskConical, MessagesSquare, ShieldCheck, Users } from "lucide-react";
import { useBackend, useSession } from "../backend/context";
import { Panel, StackBar } from "../components/ui";
import { formatAgo } from "../lib/format";
import { guestsText } from "../lib/arabic";
import type { CountSet } from "../lib/types";

const EVENT_DAY = new Date(2026, 11, 18);

function daysLeft(): number {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.round((EVENT_DAY.getTime() - today.getTime()) / 86_400_000);
}

function countdownText(d: number): string {
  if (d > 10) return `بعد ${d} يومًا`;
  if (d > 2) return `بعد ${d} أيام`;
  if (d === 2) return "بعد يومين";
  if (d === 1) return "غدًا";
  if (d === 0) return "اليوم";
  return "انتهى الحفل";
}

function EventHeader() {
  return (
    <header className="event-surface relative isolate mt-4 mb-4 overflow-hidden rounded-card bg-rail px-4 py-5 text-white sm:px-8 sm:py-6 lg:mt-6">
      <CalendarDays className="pointer-events-none absolute -end-8 -bottom-10 size-48 -rotate-12 text-white/7 sm:end-0 sm:size-56" strokeWidth={0.75} aria-hidden />
      <h1 className="text-3xl leading-10 font-bold sm:text-4xl">حفل التقاعد</h1>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-rail-text">
        <time dateTime="2026-12-18" className="flex items-center gap-2">
          <CalendarDays className="size-4" aria-hidden />
          الجمعة 18 ديسمبر 2026
        </time>
        <span className="rounded-full bg-white/10 px-3 py-0.5 font-medium text-white">{countdownText(daysLeft())}</span>
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        <Link to="/inbox" className="inline-flex min-h-11 items-center gap-2 rounded-full bg-[#dff2e9] px-4 text-sm font-semibold text-[#102d25] hover:bg-white">
          <MessagesSquare className="size-4" aria-hidden />
          المحادثات
        </Link>
        <Link to="/guests" className="inline-flex min-h-11 items-center gap-2 rounded-full border border-white/25 px-4 text-sm font-medium text-white hover:bg-white/10">
          <Users className="size-4" aria-hidden />
          الضيوف
        </Link>
      </div>
    </header>
  );
}

function RsvpPanel({ c }: { c: CountSet }) {
  const delivered = Math.min(c.delivered ?? 0, c.sent);
  const items = [
    { label: "أكّدوا", value: c.confirmed, dot: "bg-ok", text: "text-ok", filter: "confirmed" },
    { label: "اعتذروا", value: c.declined, dot: "bg-no", text: "text-no", filter: "declined" },
    { label: "لم يردّوا", value: c.noAnswer, dot: "bg-st-sending", text: "text-ink", filter: "none" },
  ];
  return (
    <Panel className="p-5">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="section-title">ردود الضيوف</h2>
        <p className="text-[14px] text-muted">
          من <span className="num font-semibold text-ink">{c.total}</span> ضيفًا
        </p>
      </div>
      <StackBar
        className="mt-4 h-3"
        total={c.total}
        label={`أكّد ${c.confirmed}، اعتذر ${c.declined}، لم يردّ ${c.noAnswer}`}
        parts={[
          { value: c.confirmed, className: "bg-ok" },
          { value: c.declined, className: "bg-no" },
          { value: c.noAnswer, className: "bg-st-sending" },
        ]}
      />
      <ul className="mt-3 grid grid-cols-3 gap-1">
        {items.map((it) => (
          <li key={it.label} className="min-w-0">
            <Link to={`/guests?rsvp=${it.filter}`} className="flex flex-col items-start rounded-xl px-2 py-1 hover:bg-sunk">
              <span className={`num text-2xl leading-8 font-bold ${it.text}`}>{it.value}</span>
              <span className="flex items-center gap-1 text-sm text-ink-2">
                <span className={`size-2 shrink-0 rounded-full ${it.dot}`} aria-hidden />
                {it.label}
              </span>
            </Link>
          </li>
        ))}
      </ul>
      {/* "sent" = WhatsApp accepted it; "delivered" = it reached the phone. Two numbers, one bar. */}
      <div className="mt-5 space-y-1.5 border-t border-line pt-4 text-[14px]">
        <div className="flex items-baseline justify-between gap-3">
          <span className="flex items-center gap-1.5 text-ink-2">
            <span className="size-2 rounded-full bg-pine/35" aria-hidden />
            أُرسلت لهم الدعوة
          </span>
          <span className="text-muted">
            <span className="font-semibold text-ink tabular-nums">{c.sent}</span> من <span className="tabular-nums">{c.total}</span>
          </span>
        </div>
        <div className="flex items-baseline justify-between gap-3">
          <span className="flex items-center gap-1.5 text-ink-2">
            <span className="size-2 rounded-full bg-pine" aria-hidden />
            وصلتهم
          </span>
          <span className="text-muted">
            <span className="font-semibold text-ink tabular-nums">{delivered}</span> من <span className="tabular-nums">{c.total}</span>
          </span>
        </div>
        <StackBar
          className="mt-1"
          total={c.total}
          label={`أُرسلت ${c.sent}، وصلت ${delivered}، من ${c.total}`}
          parts={[
            { value: delivered, className: "bg-pine" },
            { value: c.sent - delivered, className: "bg-pine/35" },
          ]}
        />
      </div>
    </Panel>
  );
}

function CategoryPanel({ rows }: { rows: Array<CountSet & { category: string }> }) {
  return (
    <Panel>
      <div className="flex items-center justify-between px-5 pt-4 pb-2">
        <p className="section-title">حسب الفئة</p>
        <div className="flex gap-3 text-[12px] text-muted" aria-hidden>
          <span className="flex items-center gap-1">
            <span className="size-2 rounded-full bg-ok" />
            أكّد
          </span>
          <span className="flex items-center gap-1">
            <span className="size-2 rounded-full bg-no" />
            اعتذر
          </span>
        </div>
      </div>
      <ul className="divide-y divide-line">
        {rows.map((r) => (
          <li key={r.category}>
            <Link
              to={`/guests?category=${encodeURIComponent(r.category)}`}
              className="block px-5 py-3 hover:bg-paper"
            >
              <div className="flex items-baseline justify-between gap-3">
                <span className="min-w-0 truncate text-[15px] font-medium">{r.category}</span>
                <span className="shrink-0 text-[13px] text-muted">
                  أكّد <span className="font-semibold text-ok tabular-nums">{r.confirmed}</span> من{" "}
                  <span className="tabular-nums">{r.total}</span>
                  {r.total > 0 && r.sent < r.total && (
                    <span className="ms-2 text-warn">
                      بلا دعوة <span className="tabular-nums">{r.total - r.sent}</span>
                    </span>
                  )}
                </span>
              </div>
              <StackBar
                className="mt-2"
                total={r.total}
                parts={[
                  { value: r.confirmed, className: "bg-ok" },
                  { value: r.declined, className: "bg-no" },
                ]}
              />
            </Link>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

/** Per owner: how many guests, and how they answered. Same bars as the category card. */
function AssigneePanel({ rows }: { rows: Array<CountSet & { assigneeId: string; name: string }> }) {
  return (
    <Panel>
      <div className="flex items-center justify-between px-5 pt-4 pb-2">
        <p className="section-title">حسب المسؤول</p>
        <div className="flex gap-3 text-[12px] text-muted" aria-hidden>
          <span className="flex items-center gap-1">
            <span className="size-2 rounded-full bg-ok" />
            أكّد
          </span>
          <span className="flex items-center gap-1">
            <span className="size-2 rounded-full bg-no" />
            اعتذر
          </span>
        </div>
      </div>
      <ul className="divide-y divide-line">
        {rows.map((r) => (
          <li key={r.assigneeId} className="px-5 py-3">
            <div className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 truncate text-[15px] font-medium">{r.name}</span>
              <span className="shrink-0 text-[13px] text-muted tabular-nums">{guestsText(r.total)}</span>
            </div>
            <p className="mt-0.5 flex flex-wrap gap-x-3 text-[13px] text-muted">
              <span>
                أكّد <span className="font-semibold text-ok tabular-nums">{r.confirmed}</span>
              </span>
              <span>
                اعتذر <span className="font-semibold text-no tabular-nums">{r.declined}</span>
              </span>
              <span>
                لم يردّ <span className="font-semibold text-ink tabular-nums">{r.noAnswer}</span>
              </span>
            </p>
            <StackBar
              className="mt-2"
              total={r.total}
              parts={[
                { value: r.confirmed, className: "bg-ok" },
                { value: r.declined, className: "bg-no" },
              ]}
            />
          </li>
        ))}
      </ul>
    </Panel>
  );
}

function StatusRow({
  to,
  icon,
  title,
  sub,
  tone,
}: {
  to: string;
  icon: React.ReactNode;
  title: React.ReactNode;
  sub?: string;
  tone: string;
}) {
  return (
    <Link to={to} className="flex min-h-16 items-center gap-3 px-4 py-3 hover:bg-paper">
      <span className={`flex size-10 shrink-0 items-center justify-center rounded-xl ${tone}`}>{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-medium">{title}</span>
        {sub && <span className="block text-[13px] text-muted">{sub}</span>}
      </span>
      <ChevronLeft className="size-5 shrink-0 text-muted" aria-hidden />
    </Link>
  );
}

function DashboardSkeleton() {
  return (
    <div className="grid gap-4 lg:grid-cols-[1.1fr_1fr]" aria-busy="true" aria-label="جارٍ التحميل">
      <div className="skeleton h-64 rounded-card" />
      <div className="skeleton h-80 rounded-card" />
    </div>
  );
}

export function DashboardScreen() {
  const b = useBackend();
  const { isAdmin } = useSession();
  const d = b.useDashboard();
  const events = b.useAccountEvents(isAdmin);
  const latest = events?.[0];

  return (
    <>
      <EventHeader />
      {latest && latest.severity !== "info" && (
        <Link
          to="/settings#account"
          className="mb-4 flex items-start gap-3 rounded-card border border-warn/30 bg-warn-soft px-4 py-3 text-warn"
        >
          <AlertTriangle className="mt-0.5 size-5 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1">
            <span className="block text-[15px] font-semibold">{latest.title}</span>
            <span className="block text-[13px] text-warn/80">{formatAgo(latest.at)}، اضغط للتفاصيل</span>
          </span>
        </Link>
      )}
      {d === undefined ? (
        <DashboardSkeleton />
      ) : (
        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
          <div className="space-y-4">
            <RsvpPanel c={d.totals} />
            <Panel className="divide-y divide-line overflow-hidden">
              <StatusRow
                to="/inbox"
                tone={d.unreadConversations ? "bg-pine text-on-pine" : "bg-pine-soft text-pine"}
                icon={<MessagesSquare className="size-5" />}
                title={
                  d.unreadConversations ? (
                    <>
                      <span className="num">{d.unreadConversations}</span>{" "}
                      {d.unreadConversations === 1 ? "محادثة لم تُقرأ" : "محادثات لم تُقرأ"}
                    </>
                  ) : (
                    "لا رسائل جديدة"
                  )
                }
                sub="المحادثات"
              />
              {d.testMode ? (
                <StatusRow
                  to="/settings"
                  tone="bg-brass-soft text-brass"
                  icon={<FlaskConical className="size-5" />}
                  title="وضع التجربة مفعّل"
                  sub="الرسائل تذهب إلى أرقام التجربة فقط"
                />
              ) : (
                <StatusRow
                  to="/settings"
                  tone="bg-ok-soft text-ok"
                  icon={<ShieldCheck className="size-5" />}
                  title="الإرسال الفعلي مفعّل"
                  sub="الرسائل تصل إلى الضيوف"
                />
              )}
            </Panel>
            {d.byAssignee && d.byAssignee.length > 0 && <AssigneePanel rows={d.byAssignee} />}
          </div>
          <CategoryPanel rows={d.byCategory} />
        </div>
      )}
    </>
  );
}
