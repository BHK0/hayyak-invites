import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import {
  CalendarDays,
  Check,
  CheckCheck,
  ChevronDown,
  Clock,
  HelpCircle,
  Mail,
  MessageCircle,
  Plus,
  Search,
  Trash2,
  UserRound,
  X,
  XCircle,
} from "lucide-react";
import { useBackend, useSession } from "../backend/context";
import {
  AutoTextarea,
  Avatar,
  Badge,
  Button,
  Chip,
  ConfirmSheet,
  EmptyState,
  Field,
  ListSkeleton,
  PageHeader,
  Segmented,
  Sheet,
} from "../components/ui";
import { useRun } from "../components/toast";
import { CATEGORIES } from "../lib/categories";
import { guestsText } from "../lib/arabic";
import { cx, toIntlPhone, toLocalPhone } from "../lib/format";
import { RSVP_LABEL, RSVP_TONE, STATE_LABEL } from "../lib/labels";
import { STATE_PILL, StateIcon } from "../components/status";
import { RsvpChoice, rsvpNote } from "../components/RsvpChoice";
import type { Guest, GuestInput, InviteDelivery, Rsvp } from "../lib/types";
import { INVITE_FIELDS, type InviteDetails } from "../../convex/lib/templates";

type RsvpFilter = "all" | Rsvp;
const RSVP_FILTERS: Array<{ value: RsvpFilter; label: string }> = [
  { value: "all", label: "الكل" },
  { value: "confirmed", label: "أكّد" },
  { value: "declined", label: "اعتذر" },
  { value: "none", label: "لم يردّ" },
];

export function GuestsScreen() {
  const b = useBackend();
  const [params, setParams] = useSearchParams();
  const category = params.get("category") ?? undefined;
  const [search, setSearch] = useState("");
  const rsvpParam = params.get("rsvp");
  const rsvp = RSVP_FILTERS.find(({ value }) => value === rsvpParam)?.value ?? "all";
  const [owner, setOwner] = useState<string | undefined>(undefined);
  const [pickOwner, setPickOwner] = useState(false);
  const [editing, setEditing] = useState<Guest | "new" | null>(null);
  // owner names and counts come with the guest counts, which every staff role may read
  const owners = b.useGuestCounts({})?.byAssignee?.map((o) => ({ _id: o.assigneeId, name: o.name, guestCount: o.count }));
  const ownerName = owners?.find((o) => o._id === owner)?.name;

  const guests = b.useGuests({
    search: search.trim() || undefined,
    category,
    rsvp: rsvp === "all" ? undefined : rsvp,
    assigneeId: owner,
  });
  // one counting convention everywhere: the test guest is never counted, only mentioned
  const totals = b.useGuestCounts({});
  const counts = b.useGuestCounts({ search: search.trim() || undefined, rsvp: rsvp === "all" ? undefined : rsvp });
  const countOf = (c: string) => counts?.byCategory.find((x) => x.category === c)?.count ?? 0;
  const [pickCategory, setPickCategory] = useState(false);

  const setCategory = (c?: string) => {
    const next = new URLSearchParams(params);
    if (c) next.set("category", c);
    else next.delete("category");
    setParams(next, { replace: true });
  };
  const setRsvp = (value: RsvpFilter) => {
    const next = new URLSearchParams(params);
    if (value === "all") next.delete("rsvp");
    else next.set("rsvp", value);
    setParams(next, { replace: true });
  };
  const clearFilters = () => {
    const next = new URLSearchParams(params);
    next.delete("category");
    next.delete("rsvp");
    setParams(next, { replace: true });
    setSearch("");
    setOwner(undefined);
  };
  const filtered = !!(search.trim() || category || rsvp !== "all" || owner);

  return (
    <>
      <PageHeader
        title="الضيوف"
        sub={totals ? `${guestsText(totals.total)}${totals.testGuests ? " + رقم التجربة" : ""}` : " "}
        actions={
          <Button icon={<Plus className="size-5" />} onClick={() => setEditing("new")}>
            إضافة ضيف
          </Button>
        }
      />

      <div className="space-y-3 rounded-card border border-line bg-surface p-3 sm:p-4">
        <div className="relative">
          <Search className="pointer-events-none absolute start-3.5 top-1/2 size-5 -translate-y-1/2 text-muted" aria-hidden />
          <input
            type="search"
            className="workspace-search"
            placeholder="ابحث بالاسم أو الرقم"
            aria-label="بحث"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div className="grid grid-cols-2 items-center gap-2 md:grid-cols-[minmax(0,1fr)_auto] lg:gap-y-3">
          <button
            type="button"
            onClick={() => setPickCategory(true)}
            className={cx(
              "inline-flex min-h-11 min-w-0 items-center justify-between gap-1 rounded-full border px-3.5 text-sm font-medium md:hidden",
              category ? "border-transparent bg-pine-soft text-pine-ink" : "border-line-strong bg-surface text-ink",
            )}
            aria-haspopup="dialog"
          >
            <span className="truncate">{category ?? "كل الفئات"}</span>
            <ChevronDown className="size-4 shrink-0" aria-hidden />
          </button>
          <div className="col-span-full hidden min-w-0 flex-wrap gap-2 md:flex">
            <Chip active={!category} onClick={() => setCategory(undefined)} count={counts?.total}>
              كل الفئات
            </Chip>
            {CATEGORIES.map((c) => (
              <Chip key={c} active={category === c} onClick={() => setCategory(c)} count={countOf(c)}>
                {c}
              </Chip>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setPickOwner(true)}
            aria-haspopup="dialog"
            className={cx(
              "inline-flex min-h-11 min-w-0 items-center justify-between gap-1 rounded-full border px-3.5 text-sm font-medium md:col-start-2 md:row-start-2 md:max-w-48",
              owner ? "border-transparent bg-pine-soft text-pine-ink" : "border-line-strong bg-surface text-ink",
            )}
          >
            <span className="truncate">{ownerName ?? "المسؤول"}</span>
            <ChevronDown className="size-4 shrink-0" aria-hidden />
          </button>
          <div className="col-span-full row-start-2 min-w-0 md:col-span-1 md:col-start-1 lg:max-w-md">
            <Segmented label="الرد" value={rsvp} onChange={setRsvp} options={RSVP_FILTERS} />
          </div>
        </div>
      </div>

      <div className="mt-4">
        {filtered && !!guests?.length && (
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 ps-1">
            <p className="text-sm text-muted" role="status">{guestsText(guests.length)}</p>
            <Button size="sm" variant="ghost" onClick={clearFilters} icon={<X className="size-4" />}>
              مسح التصفية
            </Button>
          </div>
        )}
        {guests === undefined ? (
          <ListSkeleton />
        ) : guests.length === 0 ? (
          filtered ? (
            <EmptyState
              icon={<Search className="size-6" />}
              title="لا نتائج"
              text="لا يوجد ضيف يطابق البحث أو التصفية."
              action={
                <Button
                  variant="secondary"
                  icon={<X className="size-4" />}
                  onClick={clearFilters}
                >
                  مسح التصفية
                </Button>
              }
            />
          ) : (
            <EmptyState
              icon={<UserRound className="size-6" />}
              title="لا يوجد ضيوف بعد"
              text="أضف أول ضيف، أو استورد القائمة من جدول البيانات في الإعدادات."
              action={
                <Button icon={<Plus className="size-5" />} onClick={() => setEditing("new")}>
                  إضافة ضيف
                </Button>
              }
            />
          )
        ) : (
          <ul className="workspace-list">
            {guests.map((g) => (
              <li key={g._id}>
                <GuestRow guest={g} onOpen={() => setEditing(g)} />
              </li>
            ))}
          </ul>
        )}
      </div>

      <Sheet open={pickOwner} onClose={() => setPickOwner(false)} title="المسؤول">
        <div role="radiogroup" aria-label="المسؤول" className="divide-y divide-line">
          {[undefined, ...(owners ?? [])].map((o) => (
            <button
              key={o?._id ?? "all"}
              type="button"
              role="radio"
              aria-checked={owner === o?._id}
              onClick={() => {
                setOwner(o?._id);
                setPickOwner(false);
              }}
              className="flex min-h-12 w-full items-center justify-between gap-3 py-2 text-start"
            >
              <span className={cx("text-[16px]", owner === o?._id && "font-semibold text-pine")}>{o?.name ?? "كل المسؤولين"}</span>
              <span className="flex items-center gap-2">
                {o && <span className="text-[14px] text-muted tabular-nums">{o.guestCount}</span>}
                {owner === o?._id && <Check className="size-5 text-pine" aria-hidden />}
              </span>
            </button>
          ))}
        </div>
      </Sheet>

      <Sheet open={pickCategory} onClose={() => setPickCategory(false)} title="الفئات">
        <div role="radiogroup" aria-label="الفئة" className="divide-y divide-line">
          {[undefined, ...CATEGORIES].map((c) => (
            <button
              key={c ?? "all"}
              type="button"
              role="radio"
              aria-checked={category === c}
              onClick={() => {
                setCategory(c);
                setPickCategory(false);
              }}
              className="flex min-h-12 w-full items-center justify-between gap-3 py-2 text-start"
            >
              <span className={cx("text-[16px]", category === c && "font-semibold text-pine")}>{c ?? "كل الفئات"}</span>
              <span className="flex items-center gap-2">
                <span className="num text-[14px] text-muted">{c ? countOf(c) : counts?.total}</span>
                {category === c && <Check className="size-5 text-pine" aria-hidden />}
              </span>
            </button>
          ))}
        </div>
      </Sheet>

      <GuestSheet
        key={editing === "new" ? "new" : (editing?._id ?? "none")}
        guest={editing}
        defaultCategory={category}
        onClose={() => setEditing(null)}
      />
    </>
  );
}

function GuestRow({ guest: g, onOpen }: { guest: Guest; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} className="flex min-h-18 w-full items-center gap-3 px-3 py-3 text-start hover:bg-paper sm:px-4">
      <Avatar name={g.name} className="size-11" />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className="line-clamp-2 text-[16px] leading-6 font-medium [overflow-wrap:anywhere]">{g.name}</span>
          {g.isTest && <Badge tone="brass">تجربة</Badge>}
        </span>
        <span className="mt-0.5 flex min-w-0 flex-wrap gap-x-3 text-[13px] text-muted">
          <span className="min-w-0 truncate">{g.category}</span>
          {g.assigneeName && <span className="min-w-0 truncate">مسؤول: {g.assigneeName}</span>}
        </span>
      </span>
      {/* reply on top, invitation below: both states read in one place */}
      <span className="flex shrink-0 flex-col items-end gap-1">
        <Badge tone={RSVP_TONE[g.rsvp]} dot>
          {RSVP_LABEL[g.rsvp]}
        </Badge>
        <DeliveryMark state={g.delivery ?? (g.invitationSentAt ? "sent" : "none")} />
      </span>
    </button>
  );
}

/** Where the invitation got to: the same tick marks and words as the chat and the campaign. */
function DeliveryMark({ state }: { state: InviteDelivery }) {
  return (
    <span
      className={cx(
        "inline-flex shrink-0 items-center gap-1 rounded-full px-2 text-[12px] leading-6 font-medium whitespace-nowrap",
        STATE_PILL[state],
      )}
    >
      <StateIcon state={state} className="size-3.5" />
      {state === "none" ? "لم تُرسل الدعوة" : `الدعوة ${STATE_LABEL[state]}`}
    </span>
  );
}

const EMPTY: GuestInput = { name: "", phone: "", category: CATEGORIES[0], greetingName: "", notes: "", rsvp: "none" };
const INVITE_EXAMPLES = { date: "الخميس، 24 ديسمبر", time: "8 مساءً", table: "12", partySize: "3", linkCode: "VIP-204" };

/** Keep custom Arabic wording editable even after choosing a date or time from the phone. */
function InvitePicker({ kind, onPick }: { kind: "date" | "time"; onPick(text: string): void }) {
  const Icon = kind === "date" ? CalendarDays : Clock;
  return (
    <span className="absolute inset-y-0 end-0 grid w-12 place-items-center rounded-xl text-pine focus-within:ring-2">
      <Icon className="size-[18px]" aria-hidden />
      <input type={kind} aria-label={`اختيار ${INVITE_FIELDS[kind]}`}
        className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
        onClick={(e) => e.currentTarget.showPicker?.()}
        onChange={(e) => {
          const value = e.currentTarget.value;
          if (!value) return;
          const isDate = kind === "date";
          const chosen = new Date(isDate ? value + "T12:00" : "2000-01-01T" + value);
          onPick(new Intl.DateTimeFormat("ar-SA-u-ca-gregory-nu-latn", isDate
            ? { weekday: "long", day: "numeric", month: "long", year: "numeric" }
            : { hour: "numeric", minute: "2-digit", hour12: true }).format(chosen));
        }} />
    </span>
  );
}

function GuestSheet({
  guest,
  defaultCategory,
  onClose,
}: {
  guest: Guest | "new" | null;
  defaultCategory?: string;
  onClose: () => void;
}) {
  const b = useBackend();
  const owners = b.useGuestCounts({})?.byAssignee;
  const { isAdmin } = useSession();
  const actions = b.useGuestActions();
  const nav = useNavigate();
  const { run, busy } = useRun();
  const isNew = guest === "new";
  const g = guest && guest !== "new" ? guest : null;
  const [form, setForm] = useState<GuestInput>(() =>
    g
      ? {
          name: g.name,
          phone: g.phone,
          category: g.category,
          assigneeId: g.assigneeId ?? null,
          greetingName: g.greetingName ?? "",
          inviteDetails: g.inviteDetails,
          notes: g.notes ?? "",
          rsvp: g.rsvp,
        }
      : { ...EMPTY, category: defaultCategory ?? EMPTY.category },
  );
  const [phoneText, setPhoneText] = useState(g ? toLocalPhone(g.phone) : "");
  const [touched, setTouched] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [rsvpNow, setRsvpNow] = useState<Rsvp>(g?.rsvp ?? "none");
  useEffect(() => setRsvpNow(g?.rsvp ?? "none"), [g?.rsvp]);

  const phone = toIntlPhone(phoneText);
  const nameErr = touched && !form.name.trim() ? "اكتب اسم الضيف." : null;
  const phoneErr = touched && !phone ? "اكتب رقم جوال سعودي بالشكل 05XXXXXXXX." : null;
  const set = <K extends keyof GuestInput>(k: K, v: GuestInput[K]) => setForm((f) => ({ ...f, [k]: v }));

  const save = async () => {
    setTouched(true);
    if (!form.name.trim() || !phone) return;
    const input: GuestInput = {
      ...form,
      // "تلقائي" on a new guest: send nothing, the server picks the owner
      assigneeId: form.assigneeId || (g ? form.assigneeId : undefined),
      name: form.name.trim(),
      phone,
      greetingName: form.greetingName?.trim() || undefined,
      notes: form.notes?.trim() || undefined,
    };
    try {
      if (g) await run("save", () => actions.update(g._id, input), "حُفظت بيانات الضيف");
      else await run("save", () => actions.create(input), "أُضيف الضيف");
      onClose();
    } catch {
      /* toast shown */
    }
  };

  return (
    <Sheet
      open={!!guest}
      onClose={onClose}
      title={isNew ? "ضيف جديد" : "بيانات الضيف"}
      subtitle={g && <span className="block truncate font-medium text-ink-2">{g.name} · <bdi>{toLocalPhone(g.phone)}</bdi></span>}
      footer={
        <div className="flex gap-2">
          <Button className="flex-1" busy={busy === "save"} onClick={save}>
            {isNew ? "إضافة الضيف" : "حفظ التغييرات"}
          </Button>
          <Button variant="secondary" onClick={onClose}>
            إلغاء
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        {g && (
          <div className="rounded-xl bg-paper p-3.5">
            <p className="mb-2.5 flex items-baseline justify-between gap-3 text-[14px] font-medium text-ink-2">
              <span>رد الضيف</span>
              <Badge tone={RSVP_TONE[rsvpNow]} dot>
                {RSVP_LABEL[rsvpNow]}
              </Badge>
            </p>
            {/* for an answer given in words, by voice or in person rather than with the button in the message */}
            <RsvpChoice
              value={rsvpNow}
              disabled={busy === "rsvp"}
              onChange={(v) => {
                const prev = rsvpNow;
                setRsvpNow(v);
                run("rsvp", () => actions.setRsvp(g._id, v), v === "confirmed" ? "سُجّل تأكيد الحضور" : v === "declined" ? "سُجّل الاعتذار" : "أُلغي الرد المسجَّل").catch(() =>
                  setRsvpNow(prev),
                );
              }}
            />
            <p className="hint">{rsvpNote(g.rsvpAt, g.rsvpSource)}</p>
          </div>
        )}

        <Field label="الاسم" error={nameErr}>
          {(id) => (
            <AutoTextarea
              id={id}
              className="py-2.5 leading-7"
              value={form.name}
              // a name is one line: Enter does not add a new line
              onChange={(e) => set("name", e.target.value.replace(/\n/g, " "))}
              onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
              autoComplete="off"
            />
          )}
        </Field>
        <Field label="رقم الجوال" error={phoneErr} hint="مثل 0512345678">
          {(id) => (
            <input
              id={id}
              className="field num text-end"
              inputMode="tel"
              dir="ltr"
              placeholder="05XXXXXXXX"
              value={phoneText}
              onChange={(e) => setPhoneText(e.target.value)}
              autoComplete="off"
            />
          )}
        </Field>
        <Field
          label="المسؤول"
          hint={
            isNew
              ? "من يتابع هذا الضيف. «تلقائي» يختار له مسؤولًا عند الحفظ."
              : "من يتابع هذا الضيف. صاحب البريد المربوط بالمسؤول يرى محادثته."
          }
        >
          {(id) => (
            <select
              id={id}
              className="field"
              value={form.assigneeId ?? ""}
              onChange={(e) => set("assigneeId", e.target.value || null)}
            >
              {/* every real guest has an owner: a new one may leave it to the server, an existing one cannot be unowned */}
              {isNew && <option value="">تلقائي</option>}
              {g?.isTest && <option value="">بلا مسؤول</option>}
              {owners?.map((o) => (
                <option key={o.assigneeId} value={o.assigneeId}>
                  {o.name}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label="الفئة">
          {(id) => (
            <select id={id} className="field" value={form.category} onChange={(e) => set("category", e.target.value)}>
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label="الاسم في الرسالة" hint="يظهر في نص الدعوة مكان اسم الضيف، مثل «أبو محمد».">
          {(id) => (
            <input
              id={id}
              className="field"
              placeholder="اتركه فارغًا لاستخدام الاسم كما هو"
              value={form.greetingName ?? ""}
              onChange={(e) => set("greetingName", e.target.value)}
              autoComplete="off"
            />
          )}
        </Field>
        <details className="group rounded-xl border border-line px-3">
          <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between py-3 text-base font-semibold text-pine-ink [&::-webkit-details-marker]:hidden">تفاصيل الدعوة والرابط الخاص<ChevronDown className="size-5 group-open:rotate-180" aria-hidden /></summary>
          <div className="grid grid-cols-2 gap-3 pb-4">
            {(Object.keys(INVITE_FIELDS) as (keyof InviteDetails)[]).map((key) => (
              <div key={key} className={cx("min-w-0", key !== "table" && key !== "partySize" && "col-span-2")}>
                <Field label={INVITE_FIELDS[key]} hint={key === "linkCode" ? "اختر رمزًا فريدًا يُضاف إلى نهاية رابط الدعوة." : undefined}>
                  {(id) => (
                    <div className="relative">
                      <input id={id} className={cx("field text-ink placeholder:text-[15px] placeholder:text-muted/85", (key === "date" || key === "time") && "pe-12")}
                        dir={key === "linkCode" && form.inviteDetails?.linkCode ? "ltr" : "rtl"} maxLength={128} placeholder={`مثال ${INVITE_EXAMPLES[key]}`}
                        inputMode={key === "partySize" ? "numeric" : "text"}
                        value={form.inviteDetails?.[key] ?? ""} autoComplete="off"
                        onChange={(e) => set("inviteDetails", { ...form.inviteDetails, [key]: e.target.value })} />
                      {(key === "date" || key === "time") && <InvitePicker kind={key} onPick={(value) => set("inviteDetails", { ...form.inviteDetails, [key]: value })} />}
                    </div>
                  )}
                </Field>
              </div>
            ))}
          </div>
        </details>
        {g?.flowAnswers && (
          <details className="group rounded-xl border border-line px-3">
            <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between py-3 text-base font-semibold text-pine-ink [&::-webkit-details-marker]:hidden">آخر رد على نموذج واتساب<ChevronDown className="size-5 group-open:rotate-180" aria-hidden /></summary>
            <dl className="space-y-2 pb-3 text-sm">
              {Object.entries(JSON.parse(g.flowAnswers) as Record<string, unknown>).map(([key, value]) => (
                <div key={key} className="flex flex-wrap justify-between gap-2 [overflow-wrap:anywhere]">
                  <dt className="text-muted">{new Map([["rsvp", "الحضور"], ["attendance", "الحضور"], ["companions", "عدد المرافقين"], ["names", "أسماء المرافقين"], ["transport", "النقل"], ["notes", "ملاحظات"]]).get(key) ?? key}</dt>
                  <dd dir="auto">{value === "confirmed" ? "تأكيد" : value === "declined" ? "اعتذار" : typeof value === "string" ? value : JSON.stringify(value)}</dd>
                </div>
              ))}
            </dl>
          </details>
        )}
        <Field label="ملاحظات">
          {(id) => <textarea id={id} rows={2} className="field" value={form.notes ?? ""} onChange={(e) => set("notes", e.target.value)} />}
        </Field>

        {isNew && (
          <div>
            <p className="label">الرد</p>
            <Segmented<Rsvp>
              label="الرد"
              value={form.rsvp}
              onChange={(v) => set("rsvp", v)}
              options={[
                { value: "none", label: "لم يردّ" },
                { value: "confirmed", label: "أكّد" },
                { value: "declined", label: "اعتذر" },
              ]}
            />
          </div>
        )}

        {g && (
          <div className="flex flex-wrap gap-2 border-t border-line pt-4 pb-2">
            {g.conversationId ? (
              <Link
                to={`/inbox/${g.conversationId}`}
                className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-pine-soft px-3.5 text-[15px] font-semibold text-pine-ink ring-1 ring-pine/50 ring-inset hover:bg-sunk"
              >
                <MessageCircle className="size-[18px]" aria-hidden />
                فتح المحادثة
              </Link>
            ) : (
              <Button
                size="sm"
                variant="secondary"
                className="!rounded-xl"
                busy={busy === "openChat"}
                icon={<MessageCircle className="size-[18px]" />}
                onClick={async () => {
                  try {
                    const id = await run("openChat", () => actions.openConversation(g._id));
                    nav(`/inbox/${id}`);
                  } catch {
                    /* toast shown */
                  }
                }}
              >
                بدء محادثة لإرسال قالب
              </Button>
            )}
            {isAdmin && !g.isTest && (
              <button
                type="button"
                className="ms-auto inline-flex min-h-11 items-center gap-2 rounded-xl px-3.5 text-sm font-medium text-no hover:bg-no-soft"
                onClick={() => setConfirmDelete(true)}
              >
                <Trash2 className="size-[17px] text-no" aria-hidden />
                حذف الضيف
              </button>
            )}
          </div>
        )}
      </div>

      {g && (
        <ConfirmSheet
          open={confirmDelete}
          onClose={() => setConfirmDelete(false)}
          title="حذف الضيف؟"
          danger
          confirmLabel="حذف نهائيًا"
          text={
            <>
              سيُحذف <strong className="text-ink">{g.name}</strong> من القائمة ولن تصله رسائل جديدة. تبقى محادثته في صفحة
              المحادثات.
            </>
          }
          onConfirm={async () => {
            await run("delete", () => actions.remove(g._id), "حُذف الضيف");
            onClose();
          }}
        />
      )}
    </Sheet>
  );
}
