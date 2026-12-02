// What the organiser sees is what Meta sends. When Meta reports an approved body that differs
// from ours (components webhook, templates.refresh, cron), we ADOPT Meta's text as `bodyText`,
// keep the old text in `bodyHistory`, and flag the change until an admin acknowledges it.
//
// Ordering between refresh and webhook:
//   contentObservedAt  the latest observation applied (webhook: Meta's provider time; refresh: the time
//                      the refresh STARTED its Graph request). An older observation is history only.
//   contentRevision    +1 each time the body actually changes; contentRevisionAt = our clock at that moment.
// A refresh whose start is older than the latest revision discards its body for that template (statuses
// still apply) and schedules one re-fetch (see templates.applyMetaStatuses).
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { stableHash } from "./hash";

export function normalizeBody(text: string): string {
  return text.replace(/\r\n/g, "\n").trim();
}

export type AdoptResult = "adopted" | "same" | "stale" | "empty";

export async function adoptMetaBody(
  ctx: MutationCtx,
  t: Doc<"templates">,
  metaBody: string | undefined,
  source: "webhook" | "refresh",
  observedAt: number,
): Promise<AdoptResult> {
  if (!metaBody || !metaBody.trim()) return "empty";
  if (observedAt < (t.contentObservedAt ?? 0)) return "stale";
  const next = normalizeBody(metaBody);
  if (next === normalizeBody(t.bodyText)) {
    await ctx.db.patch(t._id, { contentObservedAt: observedAt, metaBodyText: next });
    return "same";
  }
  const now = Date.now();
  await ctx.db.patch(t._id, {
    bodyText: next,
    metaBodyText: next,
    bodyHistory: [...(t.bodyHistory ?? []), { bodyText: t.bodyText, replacedAt: now, source }].slice(-20),
    contentChangedAt: now,
    contentChangeAcknowledgedAt: undefined,
    contentRevision: (t.contentRevision ?? 0) + 1,
    contentRevisionAt: now,
    contentObservedAt: observedAt,
    updatedAt: now,
  });
  await ctx.db.insert("auditLog", {
    at: now,
    actorEmail: "meta",
    action: "template.content",
    detail: `${t.title ?? t.name}: اعتُمد نص واتساب الحالي بدلاً من النص المحفوظ`,
  });
  return "adopted";
}

/** Hash of what a campaign reviewed: body text and buttons. */
export function contentHash(t: Pick<Doc<"templates">, "bodyText" | "buttons">): string {
  return stableHash(normalizeBody(t.bodyText) + "\u0000" + JSON.stringify(t.buttons));
}

/** Does the template still match what this campaign reviewed, and is it still APPROVED? */
export function templateStillReviewed(
  c: Pick<Doc<"campaigns">, "templateRevision" | "templateContentHash">,
  t: Doc<"templates"> | null,
): boolean {
  if (!t || t.status !== "APPROVED") return false;
  if ((t.contentRevision ?? 0) !== (c.templateRevision ?? 0)) return false;
  return c.templateContentHash === undefined || c.templateContentHash === contentHash(t);
}

export const TEMPLATE_CHANGED_REASON = "تغيّر نص القالب أو حالته بعد المراجعة؛ راجع القالب ثم اقبل التغيير أو أنشئ إرسالًا جديدًا";
