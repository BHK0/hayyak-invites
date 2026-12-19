import { Link } from "react-router-dom";
import { AlertTriangle, ChevronLeft, Download, FileText, Loader2, OctagonAlert, Plus, RefreshCw } from "lucide-react";
import { useBackend, useSession } from "../backend/context";
import { Badge, Button, EmptyState, ListSkeleton, PageHeader } from "../components/ui";
import { useRun, useToast } from "../components/toast";
import { toEditor } from "./TemplateParts";
import { BodyWithName } from "../components/WaBubble";
import { formatAgo, formatDate } from "../lib/format";
import { TEMPLATE_STATUS_LABEL, TEMPLATE_STATUS_TONE, templateBlocked, templateTitle, type Tone } from "../lib/labels";
import { cx } from "../lib/format";
import type { Template } from "../lib/types";

export const META_CATEGORY_LABEL: Record<string, string> = {
  UTILITY: "خدمي",
  MARKETING: "تسويقي",
  AUTHENTICATION: "مصادقة",
};
const catLabel = (c: string) => META_CATEGORY_LABEL[c] ?? c;

export const QUALITY: Record<string, { label: string; tone: Tone }> = {
  GREEN: { label: "جودة عالية", tone: "ok" },
  YELLOW: { label: "جودة متوسطة", tone: "warn" },
  RED: { label: "جودة منخفضة", tone: "no" },
};

const META_RAW: Record<string, string> = {
  FLAGGED: "عليه ملاحظة جودة",
  IN_APPEAL: "قيد الاعتراض",
  LOCKED: "مقفل",
  PENDING_DELETION: "قيد الحذف",
  LIMIT_EXCEEDED: "تجاوز الحد",
};

const REJECT_REASON: Record<string, string> = {
  INVALID_FORMAT: "صيغة النص لا تطابق شروط واتساب",
  TAG_CONTENT_MISMATCH: "النص لا يناسب الفئة المختارة",
  INCORRECT_CATEGORY: "الفئة المختارة غير مناسبة للنص",
  PROMOTIONAL: "عُدّ النص ترويجيًا",
  ABUSIVE_CONTENT: "النص مخالف لسياسات واتساب",
  SCAM: "اشتُبه بأن النص احتيالي",
  NONE: "لم تذكر واتساب سببًا",
};
export function rejectReasonArabic(raw: string): string {
  const key = Object.keys(REJECT_REASON).find((k) => raw.toUpperCase().startsWith(k));
  if (key) return REJECT_REASON[key];
  return /[؀-ۿ]/.test(raw) ? raw : "رفضته واتساب. راجع التفاصيل التقنية.";
}

/** What WhatsApp bills today: the effective category, else the completed change, else the requested one. */
export function effectiveCategory(t: Template): string {
  if (t.effectiveCategory) return t.effectiveCategory;
  if (t.categoryChange && !t.categoryChange.pending) return t.categoryChange.to;
  if (t.categoryChange?.pending && t.categoryChange.from) return t.categoryChange.from;
  return t.metaCategory;
}

export function TemplateMeta({ t }: { t: Template }) {
  const q = t.quality ? QUALITY[t.quality] : undefined;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Badge tone={TEMPLATE_STATUS_TONE[t.status]} dot>
        {TEMPLATE_STATUS_LABEL[t.status]}
      </Badge>
      <Badge tone="pine">{catLabel(effectiveCategory(t))}</Badge>
      <Badge tone="wait">{t.language === "ar" ? "عربي" : t.language}</Badge>
      {q && t.status !== "draft" && <Badge tone={q.tone}>{q.label}</Badge>}
      {t.metaStatusRaw && META_RAW[t.metaStatusRaw] && <Badge tone="warn">{META_RAW[t.metaStatusRaw]}</Badge>}
    </div>
  );
}

/** An approved template that cannot be sent right now says so, plainly, above everything else. */
export function BlockedLine({ t, className }: { t: Template; className?: string }) {
  const b = templateBlocked(t);
  if (!b) return null;
  return (
    <p
      className={cx(
        "flex items-start gap-1.5 text-[14px] leading-5 font-semibold",
        b.tone === "no" ? "text-no" : "text-warn",
        className,
      )}
    >
      {b.tone === "no" ? <OctagonAlert className="mt-px size-4 shrink-0" aria-hidden /> : <Loader2 className="mt-px size-4 shrink-0 animate-spin" aria-hidden />}
      {b.text}
    </p>
  );
}

export function CategoryChangeNote({ t }: { t: Template }) {
  const cc = t.categoryChange;
  if (!cc) return null;
  const text = cc.pending
    ? `ستتغير فئته إلى ${catLabel(cc.to)}${cc.effectiveAt ? ` في ${formatDate(cc.effectiveAt)}` : " قريبًا"}، ويتغيّر معها سعر الرسالة.`
    : `غيّرتها واتساب${cc.from ? ` من ${catLabel(cc.from)}` : ""} إلى ${catLabel(cc.to)}${cc.at ? ` (${formatAgo(cc.at)})` : ""}، ويتغيّر بذلك سعر الرسالة.`;
  return (
    <p className="flex items-start gap-2 rounded-lg bg-warn-soft px-3 py-2 text-[13px] leading-5 text-warn">
      <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span>{text}</span>
    </p>
  );
}

export function TemplatesScreen() {
  const b = useBackend();
  const { isAdmin } = useSession();
  const templates = b.useTemplates();
  const { refresh, importFromManager } = b.useTemplateActions();
  const toast = useToast();
  const { act, busy } = useRun();
  const lastSync = templates?.reduce((m, t) => Math.max(m, t.lastSyncedAt ?? 0), 0);

  return (
    <>
      <PageHeader
        title="القوالب"
        sub={lastSync ? `حُدّثت الحالات ${formatAgo(lastSync)}` : "رسائل تعتمدها واتساب قبل الإرسال"}
        actions={
          isAdmin && (
            <>
              <Button variant="secondary" size="sm" icon={<Download className="size-[18px]" />} aria-label="استيراد من مدير واتساب"
                busy={busy === "import"} onClick={() => act("import", async () => {
                  const result = await importFromManager();
                  toast.ok(`استُورد ${result.imported} للمراجعة. تم تجاوز ${result.skipped} من القوالب الموجودة أو غير المتوافقة.`);
                })}>
                <span className="hidden sm:inline">استيراد من واتساب</span>
              </Button>
              <Button
                variant="secondary"
                size="sm"
                busy={busy === "refresh"}
                icon={<RefreshCw className="size-[18px]" />}
                onClick={() => act("refresh", refresh, "حُدّثت حالات القوالب")}
                aria-label="تحديث الحالات"
              >
                <span className="hidden sm:inline">تحديث الحالات</span>
              </Button>
              <Link
                to="/templates/new"
                className="inline-flex min-h-11 items-center gap-2 rounded-full bg-pine px-4 text-sm font-medium text-on-pine hover:bg-pine-deep"
              >
                <Plus className="size-5" aria-hidden />
                قالب جديد
              </Link>
            </>
          )
        }
      />
      {templates === undefined ? (
        <ListSkeleton rows={4} />
      ) : templates.length === 0 ? (
        <EmptyState
          icon={<FileText className="size-6" />}
          title="لا توجد قوالب"
          text="القالب نص تعتمده واتساب قبل أن تُرسل به الدعوات."
          action={
            isAdmin && (
              <Link to="/templates/new" className="inline-flex min-h-12 items-center rounded-full bg-pine px-5 font-medium text-on-pine">
                إنشاء قالب
              </Link>
            )
          }
        />
      ) : (
        <ul className="workspace-list">
          {templates.map((t) => (
            <li key={t._id}>
              <Link to={`/templates/${t._id}`} className="flex items-start gap-3 px-3 py-4 hover:bg-paper sm:px-4">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-pine-soft text-pine" aria-hidden>
                  <FileText className="size-5" />
                </span>
                <div className="min-w-0 flex-1 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                    <p className="text-base leading-6 font-semibold [overflow-wrap:anywhere]">{templateTitle(t)}</p>
                    <TemplateMeta t={t} />
                  </div>
                  <p className="line-clamp-2 text-sm leading-6 text-muted [overflow-wrap:anywhere]">
                    <BodyWithName body={toEditor(t.bodyText)} />
                  </p>
                  {t.status === "REJECTED" && t.rejectedReason && (
                    <p className="text-[13px] leading-5 text-no">سبب الرفض: {rejectReasonArabic(t.rejectedReason)}</p>
                  )}
                  <BlockedLine t={t} />
                  <CategoryChangeNote t={t} />
                </div>
                <ChevronLeft className="mt-0.5 size-5 shrink-0 text-muted" aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
