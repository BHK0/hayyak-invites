import { forwardRef, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ArrowRight, Lock, Plus, Send, Trash2, UserRound, X } from "lucide-react";
import { useBackend, useSession } from "../backend/context";
import { Button, ConfirmSheet, EmptyState, Field, IconButton, Panel, Segmented, Spinner } from "../components/ui";
import { useRun } from "../components/toast";
import { ChatBackdrop, WaBubble } from "../components/WaBubble";
import { NAME_TOKEN } from "../lib/format";
import { BUTTON_ACTION_LABEL, PURPOSE_LABEL } from "../lib/labels";
import type { ButtonAction, MetaCategory, Template, TemplateInput, TemplatePurpose } from "../lib/types";
import { CategoryChangeNote, TemplateMeta } from "./Templates";

const BLANK: TemplateInput = {
  name: "",
  metaCategory: "UTILITY",
  purpose: "invitation",
  bodyText: "",
  exampleName: "أبو محمد",
  buttons: [],
};

export function TemplateEditor() {
  const { id } = useParams();
  const templates = useBackend().useTemplates();
  if (templates === undefined)
    return (
      <div className="flex justify-center py-20">
        <Spinner className="size-7" />
      </div>
    );
  const t = id === "new" ? null : templates.find((x) => x._id === id);
  if (t === undefined)
    return (
      <EmptyState
        icon={<X className="size-6" />}
        title="القالب غير موجود"
        text="ربما حُذف."
        action={<Link to="/templates" className="font-medium text-pine">العودة إلى القوالب</Link>}
      />
    );
  return <Editor key={t?._id ?? "new"} t={t} />;
}

function Editor({ t }: { t: Template | null }) {
  const b = useBackend();
  const { isAdmin } = useSession();
  const actions = b.useTemplateActions();
  const nav = useNavigate();
  const { run, busy } = useRun();
  const [form, setForm] = useState<TemplateInput>(() =>
    t
      ? { id: t._id, name: t.name, metaCategory: t.metaCategory, purpose: t.purpose, bodyText: t.bodyText, exampleName: t.exampleName, buttons: t.buttons }
      : BLANK,
  );
  const [touched, setTouched] = useState(false);
  const [ask, setAsk] = useState<null | "submit" | "delete">(null);
  const body = useRef<HTMLTextAreaElement>(null);

  const editable = isAdmin && (!t || t.status === "draft" || t.status === "REJECTED");
  const set = <K extends keyof TemplateInput>(k: K, v: TemplateInput[K]) => setForm((f) => ({ ...f, [k]: v }));
  const nameErr = touched && !/^[a-z0-9_]{1,512}$/.test(form.name) ? "حروف إنجليزية صغيرة وأرقام و _ فقط، مثل party_invite." : null;
  const bodyErr = touched && !form.bodyText.trim() ? "اكتب نص الرسالة." : null;
  const btnErr = touched && form.buttons.some((x) => !x.text.trim()) ? "اكتب نص كل زر أو احذفه." : null;
  const valid = /^[a-z0-9_]{1,512}$/.test(form.name) && form.bodyText.trim() && !form.buttons.some((x) => !x.text.trim());

  const insertName = () => {
    const el = body.current;
    const v = form.bodyText;
    const start = el?.selectionStart ?? v.length;
    const end = el?.selectionEnd ?? v.length;
    const next = v.slice(0, start) + NAME_TOKEN + v.slice(end);
    set("bodyText", next);
    requestAnimationFrame(() => {
      el?.focus();
      const pos = start + NAME_TOKEN.length;
      el?.setSelectionRange(pos, pos);
    });
  };

  const save = async (): Promise<string | null> => {
    setTouched(true);
    if (!valid) return null;
    try {
      const id = await run("save", () => actions.save({ ...form, buttons: form.buttons.map((x) => ({ ...x, text: x.text.trim() })) }), "حُفظت المسودة");
      if (!t) nav(`/templates/${id}`, { replace: true });
      return id;
    } catch {
      return null;
    }
  };

  const nameCount = form.bodyText.split(NAME_TOKEN).length - 1;

  return (
    <>
      <div className="flex items-center gap-2 pt-4 pb-3 lg:pt-7">
        <Link to="/templates" className="-ms-2 inline-flex size-11 items-center justify-center rounded-xl text-ink-2 hover:bg-sunk" aria-label="العودة إلى القوالب">
          <ArrowRight className="size-5" />
        </Link>
        <h1 className="min-w-0 flex-1 truncate text-[22px] font-bold">{t ? PURPOSE_LABEL[t.purpose] : "قالب جديد"}</h1>
        {t && isAdmin && (
          <IconButton label="حذف القالب" tone="danger" onClick={() => setAsk("delete")}>
            <Trash2 className="size-5" />
          </IconButton>
        )}
      </div>

      {t && (
        <div className="mb-4 space-y-2">
          <TemplateMeta t={t} />
          {t.status === "REJECTED" && t.rejectedReason && (
            <p className="rounded-lg bg-no-soft px-3 py-2 text-[14px] leading-6 text-no">
              رفضته Meta: {t.rejectedReason}. عدّل النص ثم أرسله من جديد.
            </p>
          )}
          <CategoryChangeNote t={t} />
        </div>
      )}

      {!editable && (
        <p className="mb-4 flex items-start gap-2 rounded-xl bg-sunk px-3.5 py-3 text-[14px] leading-6 text-ink-2">
          <Lock className="mt-1 size-4 shrink-0" aria-hidden />
          {isAdmin
            ? "أُرسل القالب إلى Meta، فلا يمكن تعديله. لتغيير النص أنشئ قالبًا جديدًا."
            : "عرض فقط. تعديل القوالب للمشرف."}
        </p>
      )}

      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,360px)]">
        <fieldset disabled={!editable} className="space-y-4">
          <Panel className="space-y-4 p-4">
            <Field label="نص الرسالة" error={bodyErr}>
              {(id) => (
                <>
                  <TokenTextarea
                    id={id}
                    ref={body}
                    value={form.bodyText}
                    onChange={(v) => set("bodyText", v)}
                    placeholder="السلام عليكم، يسعدنا دعوتكم…"
                  />
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <Button size="sm" variant="secondary" icon={<UserRound className="size-[18px] text-brass" />} onClick={insertName}>
                      إدراج اسم الضيف
                    </Button>
                    <span className="text-[13px] text-muted">
                      {nameCount === 0 ? (
                        "لم يُدرج اسم الضيف بعد"
                      ) : (
                        <>
                          المظلَّل <span className="rounded bg-brass-soft px-1 text-ink-2 ring-1 ring-brass/40" dir="ltr">{NAME_TOKEN}</span> يُستبدل باسم كل ضيف
                        </>
                      )}
                    </span>
                  </div>
                </>
              )}
            </Field>
            <Field label="اسم للمعاينة" hint="يُعرض في المعاينة ويُرسل إلى Meta مثالًا عند المراجعة.">
              {(id) => <input id={id} className="field" value={form.exampleName} onChange={(e) => set("exampleName", e.target.value)} />}
            </Field>
          </Panel>

          <div className="space-y-2 lg:hidden">
            <p className="section-title px-1">كما يراها الضيف</p>
            <ChatBackdrop>
              <WaBubble body={form.bodyText} name={form.exampleName || "اسم الضيف"} buttons={form.buttons.map((x) => x.text)} />
            </ChatBackdrop>
          </div>

          <Panel className="space-y-3 p-4">
            <div className="flex items-center justify-between">
              <p className="section-title">أزرار الرد السريع</p>
              <span className="text-[13px] text-muted">اختياري، حتى 3</span>
            </div>
            {form.buttons.length === 0 && <p className="text-[14px] text-muted">بلا أزرار. يمكن للضيف الرد بالكتابة.</p>}
            {form.buttons.map((btn, i) => (
              <div key={i} className="rounded-xl border border-line p-3">
                <div className="flex items-center gap-2">
                  <input
                    className="field min-w-0 flex-1"
                    aria-label={`نص الزر ${i + 1}`}
                    placeholder="نص الزر"
                    maxLength={25}
                    value={btn.text}
                    onChange={(e) => set("buttons", form.buttons.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))}
                  />
                  <IconButton label="حذف الزر" onClick={() => set("buttons", form.buttons.filter((_, j) => j !== i))}>
                    <X className="size-5" />
                  </IconButton>
                </div>
                <div className="mt-2">
                  <Segmented<ButtonAction>
                    label="ماذا يسجّل الزر"
                    value={btn.action}
                    onChange={(v) => set("buttons", form.buttons.map((x, j) => (j === i ? { ...x, action: v } : x)))}
                    options={(["confirm", "decline", "none"] as const).map((a) => ({ value: a, label: BUTTON_ACTION_LABEL[a] }))}
                  />
                </div>
              </div>
            ))}
            {btnErr && <p className="text-[13px] text-no">{btnErr}</p>}
            {form.buttons.length < 3 && (
              <Button size="sm" variant="ghost" icon={<Plus className="size-[18px]" />} onClick={() => set("buttons", [...form.buttons, { text: "", action: "none" }])}>
                إضافة زر
              </Button>
            )}
          </Panel>

          <Panel className="space-y-4 p-4">
            <Field label="الغرض">
              {(id) => (
                <select id={id} className="field" value={form.purpose} onChange={(e) => set("purpose", e.target.value as TemplatePurpose)}>
                  {(Object.keys(PURPOSE_LABEL) as TemplatePurpose[]).map((p) => (
                    <option key={p} value={p}>
                      {PURPOSE_LABEL[p]}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <div>
              <p className="label">فئة Meta</p>
              <Segmented<MetaCategory>
                label="فئة Meta"
                value={form.metaCategory}
                onChange={(v) => set("metaCategory", v)}
                options={[
                  { value: "UTILITY", label: "خدمي" },
                  { value: "MARKETING", label: "تسويقي" },
                ]}
              />
              <p className="hint">قد تغيّر Meta الفئة عند المراجعة، ويتغيّر معها السعر.</p>
            </div>
            <Field label="الاسم عند Meta" error={nameErr} hint="بالإنجليزية، ولا يتغيّر بعد الإرسال.">
              {(id) => (
                <input
                  id={id}
                  className="field"
                  dir="ltr"
                  placeholder="party_invite"
                  value={form.name}
                  onChange={(e) => set("name", e.target.value.toLowerCase().replace(/\s+/g, "_"))}
                  autoComplete="off"
                  autoCapitalize="off"
                  spellCheck={false}
                />
              )}
            </Field>
          </Panel>
        </fieldset>

        <div className="space-y-3 lg:sticky lg:top-14">
          <p className="section-title hidden lg:block">كما يراها الضيف</p>
          <ChatBackdrop className="hidden min-h-48 lg:block">
            <WaBubble body={form.bodyText} name={form.exampleName || "اسم الضيف"} buttons={form.buttons.map((x) => x.text)} />
          </ChatBackdrop>
          {editable && (
            <div className="flex flex-col gap-2 pt-1">
              <Button variant="secondary" busy={busy === "save"} onClick={save}>
                حفظ المسودة
              </Button>
              <Button
                icon={<Send className="size-[18px]" />}
                onClick={() => {
                  setTouched(true);
                  if (valid) setAsk("submit");
                }}
              >
                إرسال إلى Meta للمراجعة
              </Button>
            </div>
          )}
        </div>
      </div>

      <ConfirmSheet
        open={ask === "submit"}
        onClose={() => setAsk(null)}
        title="إرسال القالب للمراجعة؟"
        confirmLabel="إرسال إلى Meta"
        text={
          <>
            <p>يُحفظ القالب ثم يُرسل إلى Meta. تستغرق المراجعة عادة من دقائق إلى ساعات، وتظهر النتيجة هنا.</p>
            <p className="mt-2">لا يمكن تعديل النص بعد الإرسال.</p>
          </>
        }
        onConfirm={async () => {
          const id = await save();
          if (!id) throw new Error("not saved");
          await run("submit", () => actions.submit(id), "أُرسل القالب إلى Meta");
        }}
      />
      {t && (
        <ConfirmSheet
          open={ask === "delete"}
          onClose={() => setAsk(null)}
          title="حذف القالب؟"
          danger
          confirmLabel="حذف القالب"
          text={t.status === "draft" ? "تُحذف المسودة من التطبيق." : "يُحذف القالب من التطبيق. الحملات السابقة تبقى كما هي."}
          onConfirm={async () => {
            await run("delete", () => actions.remove(t._id), "حُذف القالب");
            nav("/templates", { replace: true });
          }}
        />
      )}
    </>
  );
}

/**
 * A textarea that highlights every {{1}} (the guest-name variable) in place.
 * A mirror layer behind the transparent textarea draws the highlight with the same metrics.
 */
const TokenTextarea = forwardRef<
  HTMLTextAreaElement,
  { id: string; value: string; onChange: (v: string) => void; placeholder?: string }
>(function TokenTextarea({ id, value, onChange, placeholder }, ref) {
  const mirror = useRef<HTMLDivElement>(null);
  const parts = value.split(NAME_TOKEN);
  return (
    <div className="relative rounded-xl bg-surface">
      <div
        ref={mirror}
        aria-hidden
        className="pointer-events-none absolute inset-0 overflow-hidden rounded-xl border border-transparent px-3.5 py-3 text-[16px] leading-7 whitespace-pre-wrap text-transparent [overflow-wrap:break-word]"
      >
        {parts.map((p, i) => (
          <span key={i}>
            {p}
            {i < parts.length - 1 && <mark className="rounded bg-brass-soft text-transparent ring-1 ring-brass/50">{NAME_TOKEN}</mark>}
          </span>
        ))}
        {"\n"}
      </div>
      <textarea
        id={id}
        ref={ref}
        rows={7}
        className="field relative !bg-transparent [overflow-wrap:break-word]"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onScroll={(e) => {
          if (mirror.current) mirror.current.scrollTop = e.currentTarget.scrollTop;
        }}
        placeholder={placeholder}
      />
    </div>
  );
});
