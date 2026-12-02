import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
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
import { cx, formatDateTime, toIntlPhone, toLocalPhone } from "../lib/format";
import { RSVP_LABEL, RSVP_TONE } from "../lib/labels";
import type { Guest, GuestInput, InviteDelivery, Rsvp } from "../lib/types";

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
  const [rsvp, setRsvp] = useState<RsvpFilter>("all");
  const [editing, setEditing] = useState<Guest | "new" | null>(null);

  const guests = b.useGuests({
    search: search.trim() || undefined,
    category,
    rsvp: rsvp === "all" ? undefined : rsvp,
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
  const filtered = !!(search.trim() || category || rsvp !== "all");

  return (
    <>
      <PageHeader
        title="الضيوف"
        sub={totals ? `${guestsText(totals.total)}${totals.testGuests ? " + رقم التجربة" : ""}` : " "}
        actions={
          <Button icon={<Plus className="size-5" />} onClick={() => setEditing("new")}>
            إضافة
          </Button>
        }
      />

      <div className="space-y-3">
        <div className="relative">
          <Search className="pointer-events-none absolute start-3.5 top-1/2 size-5 -translate-y-1/2 text-muted" aria-hidden />
          <input
            type="search"
            className="field ps-11"
            placeholder="ابحث بالاسم أو الرقم"
            aria-label="بحث"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setPickCategory(true)}
            className={cx(
              "inline-flex min-h-11 shrink-0 items-center gap-1 rounded-full border px-3.5 text-[14px] font-medium lg:hidden",
              category ? "border-pine bg-pine text-white" : "border-line-strong bg-surface text-ink",
            )}
            aria-haspopup="dialog"
          >
            الفئات
            <ChevronDown className="size-4" aria-hidden />
          </button>
          {/* the fade on the far edge shows the row scrolls */}
          <div className="-me-4 min-w-0 flex-1 overflow-x-auto pe-4 [mask-image:linear-gradient(to_right,transparent_0,black_40px)] [scrollbar-width:none] lg:me-0 lg:pe-0 lg:[mask-image:none]">
            <div className="flex w-max gap-2 pb-1 lg:w-auto lg:flex-wrap">
              <Chip active={!category} onClick={() => setCategory(undefined)} count={counts?.total}>
                كل الفئات
              </Chip>
              {CATEGORIES.map((c) => (
                <Chip key={c} active={category === c} onClick={() => setCategory(c)} count={countOf(c)}>
                  {c}
                </Chip>
              ))}
            </div>
          </div>
        </div>
        <div className="lg:max-w-md">
          <Segmented label="الرد" value={rsvp} onChange={setRsvp} options={RSVP_FILTERS} />
        </div>
      </div>

      <div className="mt-4">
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
                  onClick={() => {
                    setSearch("");
                    setRsvp("all");
                    setCategory(undefined);
                  }}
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
          <ul className="divide-y divide-line overflow-hidden rounded-card border border-line bg-surface">
            {guests.map((g) => (
              <li key={g._id}>
                <GuestRow guest={g} onOpen={() => setEditing(g)} />
              </li>
            ))}
          </ul>
        )}
      </div>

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
    <button type="button" onClick={onOpen} className="flex w-full items-center gap-3 px-4 py-3 text-start hover:bg-paper">
      <Avatar name={g.name} />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className="line-clamp-2 text-[16px] leading-6 font-medium [overflow-wrap:anywhere]">{g.name}</span>
          {g.isTest && <Badge tone="brass">تجربة</Badge>}
        </span>
        <span className="mt-0.5 block truncate text-[13px] text-muted">{g.category}</span>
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

const DELIVERY: Record<InviteDelivery, { label: string; icon: typeof Mail; className: string }> = {
  none: { label: "لم تُرسل الدعوة", icon: Mail, className: "text-muted" },
  sending: { label: "جارٍ الإرسال", icon: Clock, className: "text-ink-2" },
  sent: { label: "أُرسلت", icon: Check, className: "text-ink-2" },
  delivered: { label: "وصلت", icon: CheckCheck, className: "text-ink-2" },
  read: { label: "قُرئت", icon: CheckCheck, className: "text-st-read" },
  failed: { label: "لم تصل", icon: XCircle, className: "text-no" },
  uncertain: { label: "غير مؤكدة", icon: HelpCircle, className: "text-warn" },
};

/** Where the invitation got to, as an icon and a word. */
function DeliveryMark({ state }: { state: InviteDelivery }) {
  const d = DELIVERY[state];
  const Icon = d.icon;
  return (
    <span className={cx("inline-flex shrink-0 items-center gap-1 text-[12px] font-medium whitespace-nowrap", d.className)}>
      <Icon className="size-3.5" aria-hidden />
      <span>{state === "none" ? d.label : `الدعوة ${d.label}`}</span>
    </span>
  );
}

const EMPTY: GuestInput = { name: "", phone: "", category: CATEGORIES[0], greetingName: "", notes: "", rsvp: "none" };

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
  const { isAdmin } = useSession();
  const actions = b.useGuestActions();
  const { run, busy } = useRun();
  const isNew = guest === "new";
  const g = guest && guest !== "new" ? guest : null;
  const [form, setForm] = useState<GuestInput>(() =>
    g
      ? { name: g.name, phone: g.phone, category: g.category, greetingName: g.greetingName ?? "", notes: g.notes ?? "", rsvp: g.rsvp }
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
            <p className="mb-2 text-[13px] font-medium text-ink-2">الرد (تعديل يدوي)</p>
            <Segmented<Rsvp>
              label="الرد"
              value={rsvpNow}
              onChange={(v) => {
                const prev = rsvpNow;
                setRsvpNow(v);
                run("rsvp", () => actions.setRsvp(g._id, v), "سُجّل الرد").catch(() =>
                  setRsvpNow(prev),
                );
              }}
              options={[
                { value: "confirmed", label: "أكّد" },
                { value: "declined", label: "اعتذر" },
                { value: "none", label: "لم يردّ" },
              ]}
            />
            <p className="hint">
              {g.rsvpAt
                ? `آخر تحديث ${formatDateTime(g.rsvpAt)}${g.rsvpSource === "button" ? " من زر في واتساب" : g.rsvpSource === "manual" ? " يدويًا" : g.rsvpSource === "import" ? " من جدول البيانات" : ""}`
                : "لم يُسجَّل رد بعد."}
            </p>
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
          <div className="flex flex-wrap gap-2 border-t border-line pt-4">
            {g.conversationId ? (
              <Link
                to={`/inbox/${g.conversationId}`}
                className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-line-strong px-3.5 text-[14px] font-medium text-pine hover:bg-pine-soft"
              >
                <MessageCircle className="size-[18px]" aria-hidden />
                فتح المحادثة
              </Link>
            ) : (
              <p className="flex min-h-11 items-center text-[14px] text-muted">لا توجد محادثة مع هذا الرقم بعد.</p>
            )}
            {isAdmin && !g.isTest && (
              <Button
                size="sm"
                variant="danger"
                className="ms-auto"
                icon={<Trash2 className="size-[18px]" />}
                onClick={() => setConfirmDelete(true)}
              >
                حذف الضيف
              </Button>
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
