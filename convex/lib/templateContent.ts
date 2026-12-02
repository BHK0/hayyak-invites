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

/** Hash of what a campaign reviewed: body text + ordered button labels + their actions. */
export function contentHash(t: Pick<Doc<"templates">, "bodyText" | "buttons">): string {
  return stableHash(normalizeBody(t.bodyText) + "\u0000" + JSON.stringify(t.buttons.map((b) => [b.text, b.action])));
}
export function bodyHash(t: Pick<Doc<"templates">, "bodyText">): string {
  return stableHash(normalizeBody(t.bodyText));
}
export function buttonsHash(t: Pick<Doc<"templates">, "buttons">): string {
  return stableHash(JSON.stringify(t.buttons.map((b) => [b.text, b.action])));
}

/** What a campaign stores when its content is reviewed (start / acceptTemplateChange). */
export function reviewSnapshot(t: Doc<"templates">) {
  return {
    templateRevision: t.contentRevision ?? 0,
    templateApprovalRevision: t.approvalRevision ?? 0,
    templateContentHash: contentHash(t),
    templateBodyHash: bodyHash(t),
    templateButtonsHash: buttonsHash(t),
  };
}

/** May this template be sent at all right now (any kind of send)? */
export function templateSendable(t: Doc<"templates"> | null): boolean {
  return !!t && t.status === "APPROVED" && !t.buttonsPending;
}

/**
 * Does the template still match what this campaign reviewed? Strict: a campaign without stored review
 * data (created before this code) is NOT considered reviewed and needs an admin's acceptance.
 */
export function templateStillReviewed(
  c: Pick<Doc<"campaigns">, "templateRevision" | "templateContentHash" | "templateApprovalRevision">,
  t: Doc<"templates"> | null,
): boolean {
  if (!templateSendable(t)) return false;
  if (c.templateContentHash === undefined || c.templateApprovalRevision === undefined) return false;
  if ((t!.contentRevision ?? 0) !== (c.templateRevision ?? 0)) return false;
  if ((t!.approvalRevision ?? 0) !== c.templateApprovalRevision) return false;
  return c.templateContentHash === contentHash(t!);
}

/** What differs from the reviewed version. */
export function changeCause(c: Doc<"campaigns">, t: Doc<"templates">): ("content" | "buttons" | "approval")[] {
  if (c.templateBodyHash === undefined || c.templateButtonsHash === undefined || c.templateApprovalRevision === undefined) {
    return ["content", "buttons", "approval"];
  }
  const cause: ("content" | "buttons" | "approval")[] = [];
  if (c.templateBodyHash !== bodyHash(t)) cause.push("content");
  if (c.templateButtonsHash !== buttonsHash(t) || t.buttonsPending) cause.push("buttons");
  if (c.templateApprovalRevision !== (t.approvalRevision ?? 0) || t.status !== "APPROVED") cause.push("approval");
  if (cause.length === 0 && (t.contentRevision ?? 0) !== (c.templateRevision ?? 0)) cause.push("content");
  return cause;
}

export const TEMPLATE_CHANGED_REASON = "تغيّر نص القالب أو حالته بعد المراجعة؛ راجع القالب ثم اقبل التغيير أو أنشئ إرسالًا جديدًا";
export const TEMPLATE_UNCONFIRMED = "تغيّرت أزرار القالب لدى واتساب ولم يؤكدها المشرف بعد؛ لا يمكن الإرسال به الآن";

/**
 * Reconcile Meta's ordered quick-reply labels with ours. `labels === null` means Meta's components
 * could not be read (or carry buttons we do not support): treated as a difference (block and ask).
 * Never keeps a positional mapping across a label change.
 */
export async function adoptMetaButtons(
  ctx: MutationCtx,
  t: Doc<"templates">,
  labels: string[] | null,
  observedAt: number,
): Promise<"same" | "changed" | "unreadable" | "stale"> {
  if (observedAt < (t.contentObservedAt ?? 0)) return "stale";
  const now = Date.now();
  if (labels !== null && labels.length === t.buttons.length && labels.every((l, i) => l.trim() === t.buttons[i].text.trim())) {
    // Same labels: an earlier block is lifted by a successful read.
    if (t.buttonsPending) await ctx.db.patch(t._id, { buttonsPending: null, contentObservedAt: observedAt });
    return "same";
  }
  const already = !!t.buttonsPending && JSON.stringify(t.buttonsPending.labels) === JSON.stringify(labels);
  if (already) return labels === null ? "unreadable" : "changed";
  await ctx.db.patch(t._id, {
    buttonsPending: { labels, reason: labels === null ? "unreadable" : "changed" },
    contentRevision: (t.contentRevision ?? 0) + 1,
    contentRevisionAt: now,
    contentObservedAt: Math.max(observedAt, t.contentObservedAt ?? 0),
    contentChangedAt: now,
    contentChangeAcknowledgedAt: undefined,
    updatedAt: now,
  });
  await ctx.db.insert("auditLog", {
    at: now,
    actorEmail: "meta",
    action: "template.content",
    detail: `${t.title ?? t.name}: ${labels === null ? "تعذّرت قراءة أزرار القالب" : "تغيّرت أزرار القالب"}؛ الإرسال موقوف حتى يؤكدها المشرف`,
  });
  return labels === null ? "unreadable" : "changed";
}

// ---------------- approval status ----------------

const RESTRICTIVENESS: Record<string, number> = { APPROVED: 0, draft: 1, PENDING: 1, PAUSED: 2, REJECTED: 3, DISABLED: 4 };
export function moreRestrictive<S extends string>(a: S, b: S): S {
  return (RESTRICTIVENESS[b] ?? 5) > (RESTRICTIVENESS[a] ?? 5) ? b : a;
}

/**
 * Apply an observed status. An observation older than the latest applied one is ignored. Same second
 * (provider timestamps have second precision) between different sources: keep the more restrictive
 * status and ask for one re-fetch. Every effective change advances approvalRevision.
 */
export async function applyTemplateStatus(
  ctx: MutationCtx,
  t: Doc<"templates">,
  next: Doc<"templates">["status"],
  observedAt: number,
  source: "webhook" | "refresh" | "submit",
  extra: Partial<Doc<"templates">> = {},
): Promise<{ applied: boolean; status: Doc<"templates">["status"]; refetch: boolean }> {
  const last = t.statusEventAt ?? 0;
  const sameSecond =
    t.statusEventSource !== undefined && t.statusEventSource !== source && Math.floor(observedAt / 1000) === Math.floor(last / 1000);
  let status = next;
  let refetch = false;
  if (sameSecond) {
    status = moreRestrictive(t.status, next);
    refetch = true;
  } else if (observedAt < last) {
    return { applied: false, status: t.status, refetch: false };
  }
  const patch: Partial<Doc<"templates">> = { ...extra, status, statusEventAt: Math.max(observedAt, last), statusEventSource: source };
  if (status !== t.status) patch.approvalRevision = (t.approvalRevision ?? 0) + 1;
  await ctx.db.patch(t._id, patch);
  return { applied: true, status, refetch };
}
