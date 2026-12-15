// The parts of a template around its body: the header (text, picture, video, PDF or place), the footer,
// and every kind of button WhatsApp offers (quick reply, link, call, copy code).
import { useRef, useState, type ReactNode } from "react";
import { Copy, ExternalLink, FileText, ImageIcon, MapPin, Phone, Plus, Reply, Type, UserRound, Video, X } from "lucide-react";
import { Button, Field, IconButton, Panel, Segmented, Spinner } from "../components/ui";
import { useBackend } from "../backend/context";
import { sizeText } from "../components/MessageMedia";
import { COPY_CODE_LABEL } from "../components/WaBubble";
import { cx, NAME_TOKEN } from "../lib/format";
import { BUTTON_ACTION_LABEL } from "../lib/labels";
import { FOOTER_MAX, HEADER_MEDIA, HEADER_TEXT_MAX, MAX_BUTTONS, MAX_URL_BUTTONS } from "../../convex/lib/templates";
import type { ButtonAction, ButtonType, HeaderFormat, MetaCategory, TemplateButton, TemplateHeader } from "../lib/types";

/** The guest-name variable as the editor shows it (non-breaking space: the token never splits). */
export const EDIT_TOKEN = "«اسم الضيف»";
export const toEditor = (text: string) => text.split(NAME_TOKEN).join(EDIT_TOKEN);
export const fromEditor = (text: string) => text.split(EDIT_TOKEN).join(NAME_TOKEN);
const chars = (s: string) => [...s].length;

export const HEADER_LABEL: Record<HeaderFormat | "NONE", string> = {
  NONE: "بدون",
  TEXT: "نص",
  IMAGE: "صورة",
  VIDEO: "فيديو",
  DOCUMENT: "ملف PDF",
  LOCATION: "موقع",
};
const HEADER_ICON: Record<HeaderFormat, typeof Type> = { TEXT: Type, IMAGE: ImageIcon, VIDEO: Video, DOCUMENT: FileText, LOCATION: MapPin };

export const BUTTON_TYPE_LABEL: Record<ButtonType, string> = {
  QUICK_REPLY: "رد سريع",
  URL: "فتح رابط",
  PHONE_NUMBER: "اتصال",
  COPY_CODE: "نسخ رمز",
};
export const BUTTON_TYPE_ICON: Record<ButtonType, typeof Reply> = { QUICK_REPLY: Reply, URL: ExternalLink, PHONE_NUMBER: Phone, COPY_CODE: Copy };
export const buttonKind = (b: Pick<TemplateButton, "type">): ButtonType => b.type ?? "QUICK_REPLY";

/** "24.7136, 46.6753", or a Google Maps link that carries the coordinates. Null when none can be read. */
export function parseCoords(text: string): { latitude: number; longitude: number } | null {
  let t = text.trim();
  try {
    t = decodeURIComponent(t);
  } catch {
    // keep it as typed
  }
  const num = "(-?\\d{1,3}(?:\\.\\d+)?)";
  const m =
    t.match(new RegExp(`@${num},\\s*${num}`)) ??
    t.match(new RegExp(`[?&](?:q|query|ll|destination|center)=${num},\\s*${num}`)) ??
    t.match(new RegExp(`^${num}\\s*[,،]\\s*${num}$`));
  if (!m) return null;
  const latitude = Number(m[1]);
  const longitude = Number(m[2]);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  return { latitude, longitude };
}

function Counter({ value, max }: { value: string; max: number }) {
  const n = chars(value);
  return <span className={cx("num text-[12px]", n > max ? "font-semibold text-no" : "text-muted")}>{`${n}/${max}`}</span>;
}

/* ---------------- Header ---------------- */

const MEDIA_ACCEPT: Record<"IMAGE" | "VIDEO" | "DOCUMENT", string> = {
  IMAGE: "image/jpeg,image/png",
  VIDEO: "video/mp4,video/3gpp",
  DOCUMENT: "application/pdf",
};
const MEDIA_HINT: Record<"IMAGE" | "VIDEO" | "DOCUMENT", string> = {
  IMAGE: "JPG أو PNG، حتى 5 م.ب. تظهر أعلى الرسالة بعرضها كاملًا.",
  VIDEO: "MP4، حتى 16 م.ب.",
  DOCUMENT: "PDF، حتى 20 م.ب. يصل الضيف ملفًا يفتحه أو يحفظه.",
};

/**
 * Choose what sits above the body. Switching kinds keeps what was entered for each kind, so trying
 * «صورة» and going back to «نص» loses nothing.
 */
export function HeaderEditor({
  header,
  headerUrl,
  onChange,
}: {
  header: TemplateHeader | undefined;
  headerUrl: string | null | undefined;
  onChange: (h: TemplateHeader | undefined, url?: string | null) => void;
}) {
  const kept = useRef<Partial<Record<HeaderFormat, { h: TemplateHeader; url?: string | null }>>>({});
  const format = header?.format ?? "NONE";
  const pick = (f: HeaderFormat | "NONE") => {
    if (header) kept.current[header.format] = { h: header, url: headerUrl };
    if (f === "NONE") return onChange(undefined, null);
    const back = kept.current[f];
    onChange(back?.h ?? { format: f }, back?.url ?? null);
  };
  return (
    <Panel className="space-y-3 p-4">
      <div className="flex items-center justify-between gap-2">
        <p className="section-title">أعلى الرسالة</p>
        <span className="text-[13px] text-muted">اختياري</span>
      </div>
      <div role="radiogroup" aria-label="ما يظهر أعلى الرسالة" className="grid grid-cols-3 gap-1.5 sm:grid-cols-6">
        {(["NONE", "TEXT", "IMAGE", "VIDEO", "DOCUMENT", "LOCATION"] as const).map((f) => {
          const Icon = f === "NONE" ? X : HEADER_ICON[f];
          const on = format === f;
          return (
            <button
              key={f}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => pick(f)}
              className={cx(
                "flex min-h-11 items-center justify-center gap-1.5 rounded-lg border px-2 text-[14px] transition-colors",
                on ? "border-pine bg-pine font-semibold text-white" : "border-line-strong bg-surface text-ink-2 hover:bg-sunk",
              )}
            >
              <Icon className="size-4 shrink-0" aria-hidden />
              {HEADER_LABEL[f]}
            </button>
          );
        })}
      </div>
      {header?.format === "TEXT" && <TextHeader header={header} onChange={(h) => onChange(h, null)} />}
      {(header?.format === "IMAGE" || header?.format === "VIDEO" || header?.format === "DOCUMENT") && (
        <MediaHeader header={header as TemplateHeader & { format: "IMAGE" | "VIDEO" | "DOCUMENT" }} url={headerUrl} onChange={onChange} />
      )}
      {header?.format === "LOCATION" && <LocationHeader header={header} onChange={(h) => onChange(h, null)} />}
      {format === "NONE" && <p className="text-[14px] text-muted">الرسالة تبدأ بنصها مباشرة.</p>}
    </Panel>
  );
}

function TextHeader({ header, onChange }: { header: TemplateHeader; onChange: (h: TemplateHeader) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const text = header.text ?? "";
  const hasName = text.includes(NAME_TOKEN);
  const insertName = () => {
    const el = input.current;
    const v = toEditor(text);
    const start = el?.selectionStart ?? v.length;
    const end = el?.selectionEnd ?? v.length;
    onChange({ ...header, text: fromEditor(v.slice(0, start) + EDIT_TOKEN + v.slice(end)) });
    requestAnimationFrame(() => {
      el?.focus();
      const pos = start + EDIT_TOKEN.length;
      el?.setSelectionRange(pos, pos);
    });
  };
  return (
    <Field label="نص أعلى الرسالة" hint="سطر واحد بخط عريض فوق النص.">
      {(id) => (
        <>
          <input
            id={id}
            ref={input}
            className="field font-semibold"
            placeholder="مثل: دعوة حفل التقاعد"
            value={toEditor(text)}
            onChange={(e) => onChange({ ...header, text: fromEditor(e.target.value.replace(/\n/g, " ")) })}
            autoComplete="off"
          />
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            {!hasName ? (
              <Button size="sm" variant="ghost" icon={<UserRound className="size-[18px] text-brass" />} onClick={insertName}>
                إدراج اسم الضيف
              </Button>
            ) : (
              <span className="text-[13px] text-muted">يصير «اسم الضيف» اسمَ كل ضيف.</span>
            )}
            <Counter value={text} max={HEADER_TEXT_MAX} />
          </div>
        </>
      )}
    </Field>
  );
}

function MediaHeader({
  header,
  url,
  onChange,
}: {
  header: TemplateHeader & { format: "IMAGE" | "VIDEO" | "DOCUMENT" };
  url: string | null | undefined;
  onChange: (h: TemplateHeader, url?: string | null) => void;
}) {
  const { uploadHeaderFile } = useBackend().useTemplateActions();
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rule = HEADER_MEDIA[header.format];
  const what = header.format === "IMAGE" ? "صورة" : header.format === "VIDEO" ? "فيديو" : "ملف PDF";
  const choose = async (f: File | undefined) => {
    if (!f) return;
    setError(null);
    if (!rule.mimes.includes(f.type)) {
      setError(header.format === "IMAGE" ? "اختر صورة JPG أو PNG." : header.format === "VIDEO" ? "اختر فيديو MP4." : "اختر ملف PDF.");
      return;
    }
    if (f.size > rule.maxBytes) {
      setError(`الملف أكبر من ${Math.round(rule.maxBytes / 1024 / 1024)} م.ب.`);
      return;
    }
    setBusy(true);
    try {
      const up = await uploadHeaderFile(f);
      onChange({ format: header.format, storageId: up.storageId, mime: f.type, size: f.size, filename: f.name }, up.url);
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "تعذّر رفع الملف؛ حاول مرة أخرى.");
    } finally {
      setBusy(false);
    }
  };
  const has = !!header.storageId;
  return (
    <div>
      <input
        ref={file}
        type="file"
        accept={MEDIA_ACCEPT[header.format]}
        className="hidden"
        onChange={(e) => {
          void choose(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      {has ? (
        <div className="flex items-center gap-3 rounded-xl border border-line p-2.5">
          {header.format === "IMAGE" && url ? (
            <img src={url} alt="" className="size-14 shrink-0 rounded-lg bg-sunk object-cover" />
          ) : (
            <span className="flex size-14 shrink-0 items-center justify-center rounded-lg bg-sunk text-ink-2">
              {header.format === "VIDEO" ? <Video className="size-6" aria-hidden /> : header.format === "DOCUMENT" ? <FileText className="size-6" aria-hidden /> : <ImageIcon className="size-6" aria-hidden />}
            </span>
          )}
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[14px] font-medium" dir="auto">
              {header.filename || what}
            </span>
            <span className="block text-[13px] text-muted">{sizeText(header.size)}</span>
          </span>
          <Button size="sm" variant="secondary" busy={busy} onClick={() => file.current?.click()}>
            تغيير
          </Button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => file.current?.click()}
          disabled={busy}
          className="flex min-h-24 w-full flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-dashed border-line-strong bg-sunk/50 px-3 py-4 text-[15px] font-medium text-pine hover:bg-pine-soft"
        >
          {busy ? <Spinner className="size-6" /> : <Plus className="size-6" aria-hidden />}
          {busy ? "جارٍ الرفع…" : `اختيار ${what}`}
        </button>
      )}
      {error ? <p className="mt-1 text-[13px] text-no">{error}</p> : <p className="hint">{MEDIA_HINT[header.format]} يُرسل نفس الملف مع كل رسالة.</p>}
    </div>
  );
}

function LocationHeader({ header, onChange }: { header: TemplateHeader; onChange: (h: TemplateHeader) => void }) {
  const l = header.location;
  const [coords, setCoords] = useState(l ? `${l.latitude}, ${l.longitude}` : "");
  const parsed = parseCoords(coords);
  const set = (patch: Partial<NonNullable<TemplateHeader["location"]>>) =>
    onChange({ ...header, location: { latitude: l?.latitude ?? NaN, longitude: l?.longitude ?? NaN, name: l?.name, address: l?.address, ...patch } });
  return (
    <div className="space-y-3">
      <Field
        label="الإحداثيات أو رابط خرائط Google"
        error={coords.trim() && !parsed ? "لم أجد إحداثيات هنا. في خرائط Google اضغط مطولًا على المكان وانسخ الرقمين." : null}
        hint={parsed ? `${parsed.latitude.toFixed(5)}، ${parsed.longitude.toFixed(5)}` : "مثل: 24.7136, 46.6753"}
      >
        {(id) => (
          <input
            id={id}
            className="field"
            dir="ltr"
            inputMode="text"
            placeholder="24.7136, 46.6753"
            value={coords}
            onChange={(e) => {
              setCoords(e.target.value);
              const p = parseCoords(e.target.value);
              set(p ?? { latitude: NaN, longitude: NaN });
            }}
            autoComplete="off"
          />
        )}
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="اسم المكان" hint="اختياري.">
          {(id) => <input id={id} className="field" placeholder="قاعة الفرح" value={l?.name ?? ""} onChange={(e) => set({ name: e.target.value })} />}
        </Field>
        <Field label="العنوان" hint="اختياري.">
          {(id) => <input id={id} className="field" placeholder="حي النخيل، الرياض" value={l?.address ?? ""} onChange={(e) => set({ address: e.target.value })} />}
        </Field>
      </div>
    </div>
  );
}

/* ---------------- Footer ---------------- */

export function FooterField({ value, onChange }: { value: string | undefined; onChange: (v: string | undefined) => void }) {
  return (
    <Panel className="p-4">
      <Field label="التذييل" hint={<span className="flex justify-between gap-2"><span>اختياري. سطر صغير رمادي أسفل النص، بلا متغيّرات.</span><Counter value={value ?? ""} max={FOOTER_MAX} /></span>}>
        {(id) => (
          <input
            id={id}
            className="field"
            placeholder="مثل: للاستفسار اتصل على 0500000000"
            value={value ?? ""}
            onChange={(e) => onChange(e.target.value.replace(/\n/g, " ") || undefined)}
            autoComplete="off"
          />
        )}
      </Field>
    </Panel>
  );
}

/* ---------------- Buttons ---------------- */

const LIMIT: Record<ButtonType, number> = { QUICK_REPLY: MAX_BUTTONS, URL: MAX_URL_BUTTONS, PHONE_NUMBER: 1, COPY_CODE: 1 };

/** Quick replies stay together at the top (WhatsApp's rule); the other kinds follow in the order added. */
export function ButtonsEditor({
  buttons,
  category,
  onChange,
  error,
}: {
  buttons: TemplateButton[];
  category: MetaCategory;
  onChange: (b: TemplateButton[]) => void;
  error?: string | null;
}) {
  const count = (k: ButtonType) => buttons.filter((b) => buttonKind(b) === k).length;
  const full = buttons.length >= MAX_BUTTONS;
  const add = (type: ButtonType) => {
    if (type === "QUICK_REPLY") {
      const at = buttons.filter((b) => buttonKind(b) === "QUICK_REPLY").length;
      onChange([...buttons.slice(0, at), { text: "", action: "none" }, ...buttons.slice(at)]);
    } else {
      onChange([...buttons, { text: "", action: "none", type }]);
    }
  };
  const put = (i: number, patch: Partial<TemplateButton>) => onChange(buttons.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  return (
    <Panel className="space-y-3 p-4">
      <div className="flex items-center justify-between">
        <p className="section-title">الأزرار</p>
        <span className="num text-[13px] text-muted">{`اختياري، ${buttons.length} من ${MAX_BUTTONS}`}</span>
      </div>
      {buttons.length === 0 && <p className="text-[14px] text-muted">بلا أزرار. يمكن للضيف الرد بالكتابة.</p>}
      {buttons.map((btn, i) => {
        const kind = buttonKind(btn);
        const Icon = BUTTON_TYPE_ICON[kind];
        return (
          <div key={i} className="rounded-xl border border-line p-3">
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-ink-2">
                <Icon className="size-4 text-[#027eb5]" aria-hidden />
                {BUTTON_TYPE_LABEL[kind]}
              </span>
              <IconButton label="حذف الزر" className="-my-2 -me-2" onClick={() => onChange(buttons.filter((_, j) => j !== i))}>
                <X className="size-5" />
              </IconButton>
            </div>
            {kind === "COPY_CODE" ? (
              <Field label="الرمز الذي ينسخه الضيف" hint={`حروف إنجليزية وأرقام، حتى 15. نص الزر يكتبه واتساب: «${COPY_CODE_LABEL}».`}>
                {(id) => (
                  <input
                    id={id}
                    className="field uppercase"
                    dir="ltr"
                    maxLength={15}
                    placeholder="VIP2026"
                    value={btn.code ?? ""}
                    onChange={(e) => put(i, { code: e.target.value.replace(/[^A-Za-z0-9]/g, "") })}
                    autoComplete="off"
                    autoCapitalize="characters"
                    spellCheck={false}
                  />
                )}
              </Field>
            ) : (
              <div className="space-y-2">
                <input
                  className="field"
                  aria-label={`نص الزر ${i + 1}`}
                  placeholder={kind === "URL" ? "مثل: موقع القاعة" : kind === "PHONE_NUMBER" ? "مثل: اتصل بنا" : "نص الزر"}
                  maxLength={25}
                  value={btn.text}
                  onChange={(e) => put(i, { text: e.target.value })}
                />
                {kind === "QUICK_REPLY" && (
                  <Segmented<ButtonAction>
                    label="ماذا يسجّل الزر"
                    value={btn.action}
                    onChange={(v) => put(i, { action: v })}
                    options={(["confirm", "decline", "none"] as const).map((a) => ({ value: a, label: BUTTON_ACTION_LABEL[a] }))}
                  />
                )}
                {kind === "URL" && (
                  <input
                    className="field"
                    dir="ltr"
                    type="url"
                    inputMode="url"
                    aria-label="الرابط"
                    placeholder="https://"
                    value={btn.url ?? ""}
                    onChange={(e) => put(i, { url: e.target.value.trim() })}
                    autoComplete="off"
                    autoCapitalize="off"
                    spellCheck={false}
                  />
                )}
                {kind === "PHONE_NUMBER" && (
                  <input
                    className="field"
                    dir="ltr"
                    type="tel"
                    inputMode="tel"
                    aria-label="رقم الاتصال مع رمز الدولة"
                    placeholder="+966 5x xxx xxxx"
                    value={btn.phone ?? ""}
                    onChange={(e) => put(i, { phone: e.target.value })}
                    autoComplete="off"
                  />
                )}
              </div>
            )}
          </div>
        );
      })}
      {error && <p className="text-[13px] text-no">{error}</p>}
      {!full && (
        <div className="flex flex-wrap gap-1.5">
          {(["QUICK_REPLY", "URL", "PHONE_NUMBER", "COPY_CODE"] as const).map((k) => {
            const blocked = count(k) >= LIMIT[k] || (k === "COPY_CODE" && category !== "MARKETING");
            if (blocked) return null;
            const Icon = BUTTON_TYPE_ICON[k];
            return (
              <Button key={k} size="sm" variant="ghost" icon={<Plus className="size-[18px]" />} onClick={() => add(k)}>
                <span className="inline-flex items-center gap-1">
                  <Icon className="size-4" aria-hidden />
                  {BUTTON_TYPE_LABEL[k]}
                </span>
              </Button>
            );
          })}
        </div>
      )}
      <p className="hint">
        {category !== "MARKETING" && "زر نسخ الرمز للقوالب التسويقية فقط. "}
        إذا زادت الأزرار عن ثلاثة يعرض واتساب زرين ثم «عرض كل الخيارات».
      </p>
    </Panel>
  );
}

/* ---------------- Read-only ---------------- */

/** What a sent template has above its body, in words (the preview shows it). */
export function HeaderSummary({ header }: { header: TemplateHeader }): ReactNode {
  const Icon = HEADER_ICON[header.format];
  const l = header.location;
  return (
    <span className="flex items-start gap-2 text-[15px]">
      <Icon className="mt-1 size-4 shrink-0 text-[#027eb5]" aria-hidden />
      <span className="min-w-0">
        <span className="font-medium">{HEADER_LABEL[header.format]}</span>
        {header.format === "TEXT" && header.text && (
          <span className="ms-1.5 text-ink-2">«{header.text.split(NAME_TOKEN).join("اسم الضيف")}»</span>
        )}
        {header.filename && (
          <span className="ms-1.5 text-ink-2" dir="auto">
            {header.filename}
          </span>
        )}
        {l && (
          <a
            className="ms-1.5 text-pine underline decoration-dotted underline-offset-4"
            href={`https://www.google.com/maps?q=${l.latitude},${l.longitude}`}
            target="_blank"
            rel="noreferrer"
          >
            {l.name || `${l.latitude}, ${l.longitude}`}
          </a>
        )}
      </span>
    </span>
  );
}

/** What a button does, in a few words, for the read-only view and the confirm sheet. */
export function buttonTarget(b: Pick<TemplateButton, "type" | "url" | "phone" | "code">): string | null {
  const k = buttonKind(b);
  if (k === "URL") return b.url ?? null;
  if (k === "PHONE_NUMBER") return b.phone ?? null;
  if (k === "COPY_CODE") return b.code ?? null;
  return null;
}
