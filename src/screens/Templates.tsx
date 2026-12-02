import { Link } from "react-router-dom";
import { AlertTriangle, ChevronLeft, FileText, Plus, RefreshCw } from "lucide-react";
import { useBackend, useSession } from "../backend/context";
import { Badge, Button, EmptyState, ListSkeleton, PageHeader } from "../components/ui";
import { useRun } from "../components/toast";
import { formatAgo, formatDateTime } from "../lib/format";
import { PURPOSE_LABEL, TEMPLATE_STATUS_LABEL, TEMPLATE_STATUS_TONE, type Tone } from "../lib/labels";
import type { Template } from "../lib/types";

export const META_CATEGORY_LABEL: Record<string, string> = {
  UTILITY: "خدمي",
  MARKETING: "تسويقي",
  AUTHENTICATION: "مصادقة",
};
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

export function TemplateMeta({ t }: { t: Template }) {
  const q = t.quality ? QUALITY[t.quality] : undefined;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Badge tone={TEMPLATE_STATUS_TONE[t.status]} dot>
        {TEMPLATE_STATUS_LABEL[t.status]}
      </Badge>
      <Badge tone="pine">{META_CATEGORY_LABEL[t.metaCategory] ?? t.metaCategory}</Badge>
      {q && t.status !== "draft" && <Badge tone={q.tone}>{q.label}</Badge>}
      {t.metaStatusRaw && META_RAW[t.metaStatusRaw] && <Badge tone="warn">{META_RAW[t.metaStatusRaw]}</Badge>}
    </div>
  );
}

export function CategoryChangeNote({ t }: { t: Template }) {
  if (!t.categoryChange) return null;
  const cc = t.categoryChange;
  const from = cc.from ? (META_CATEGORY_LABEL[cc.from] ?? cc.from) : undefined;
  const to = META_CATEGORY_LABEL[cc.to] ?? cc.to;
  return (
    <p className="flex items-start gap-2 rounded-lg bg-warn-soft px-3 py-2 text-[13px] leading-5 text-warn">
      <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span>
        {cc.pending ? "ستغيّر" : "غيّرت"} Meta فئة القالب{from ? ` من ${from}` : ""} إلى {to}
        {cc.pending && cc.effectiveAt ? ` ابتداءً من ${formatDateTime(cc.effectiveAt)}` : cc.at ? ` (${formatAgo(cc.at)})` : ""}. يتغيّر
        بذلك سعر الرسالة.
      </span>
    </p>
  );
}

export function TemplatesScreen() {
  const b = useBackend();
  const { isAdmin } = useSession();
  const templates = b.useTemplates();
  const { refresh } = b.useTemplateActions();
  const { act, busy } = useRun();
  const lastSync = templates?.reduce((m, t) => Math.max(m, t.lastSyncedAt ?? 0), 0);

  return (
    <>
      <PageHeader
        title="القوالب"
        sub={lastSync ? `آخر تحديث من Meta ${formatAgo(lastSync)}` : "رسائل واتساب المعتمدة من Meta"}
        actions={
          isAdmin && (
            <>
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
                className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-pine px-3.5 text-[14px] font-medium text-white hover:bg-pine-deep"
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
          text="القالب نص تعتمده Meta قبل أن تُرسل به الدعوات."
          action={
            isAdmin && (
              <Link to="/templates/new" className="inline-flex min-h-12 items-center rounded-xl bg-pine px-5 font-medium text-white">
                إنشاء قالب
              </Link>
            )
          }
        />
      ) : (
        <ul className="divide-y divide-line overflow-hidden rounded-card border border-line bg-surface">
          {templates.map((t) => (
            <li key={t._id}>
              <Link to={`/templates/${t._id}`} className="flex items-center gap-3 px-4 py-3.5 hover:bg-paper">
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <span className="text-[16px] font-semibold">{PURPOSE_LABEL[t.purpose]}</span>
                    <span className="min-w-0 truncate text-[13px] text-muted" dir="ltr">
                      {t.name}
                    </span>
                  </div>
                  <p className="line-clamp-2 text-[14px] leading-6 text-ink-2">{t.bodyText.replaceAll("{{1}}", "«اسم الضيف»")}</p>
                  <TemplateMeta t={t} />
                  {t.status === "REJECTED" && t.rejectedReason && (
                    <p className="text-[13px] leading-5 text-no">سبب الرفض: {t.rejectedReason}</p>
                  )}
                  <CategoryChangeNote t={t} />
                </div>
                <ChevronLeft className="size-5 shrink-0 text-muted" aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
