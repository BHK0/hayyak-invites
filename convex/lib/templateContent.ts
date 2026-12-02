// Template reconciliation with Meta — the STRICT, simple design ("when unsure, block and ask").
//
// Meta timestamps have one-second precision, so observations are compared at whole seconds.
//
// Webhooks never change a template's content. A components webhook either is strictly older (by at
// least one full second) than the last applied observation — history only — or it BLOCKS the template
// with buttonsPending.reason "verify" (time = our server clock) and schedules a read.
//
// A read (templates.refresh / cron / scheduled re-read) parses `components` once with readComponents():
//   unreadable  -> persist block "unreadable" first (admin confirms once a later read is readable).
//   readable    -> per current block:
//     verify      read at least 1 s after the block (our clock) and body + ordered labels exactly equal
//                 ours -> clear, nothing else changes (no revision bump: campaigns need no re-acceptance).
//                 Read too early -> keep the block, re-read. Anything different -> handled like "no block".
//     unreadable  -> becomes "changed" with the read labels (admin must confirm each action).
//     changed     -> labels refreshed to the latest read.
//     no block    -> body differs: adopt Meta's body (revision +1, content acknowledgement needed);
//                    labels differ: block "changed" (revision +1). Never a positional mapping.
// Clearing "changed"/"unreadable" happens ONLY through templates.acknowledgeContentChange.
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { stableHash } from "./hash";

export function normalizeBody(text: string): string {
  return text.replace(/\r\n/g, "\n").trim();
}

export const sec = (ms: number) => Math.floor(ms / 1000);

// ---------------- parsing ----------------

export type ReadComponents = { ok: true; body: string; labels: string[] } | { ok: false };

/**
 * The single tolerant parser for Meta's `components`: non-array, missing/empty BODY, unknown shapes and
 * unsupported button types all return { ok: false }. Never throws. Pure.
 */
export function readComponents(components: unknown): ReadComponents {
  try {
    if (!Array.isArray(components)) return { ok: false };
    let body: string | undefined;
    const labels: string[] = [];
    for (const c of components) {
      if (!c || typeof c !== "object") return { ok: false };
      const type = String((c as { type?: unknown }).type ?? "").toUpperCase();
      if (type === "BODY") {
        const text = (c as { text?: unknown }).text;
        if (typeof text !== "string" || !text.trim() || body !== undefined) return { ok: false };
        body = normalizeBody(text);
      } else if (type === "BUTTONS") {
        const buttons = (c as { buttons?: unknown }).buttons;
        if (!Array.isArray(buttons)) return { ok: false };
        for (const b of buttons) {
          const bt = String((b as { type?: unknown })?.type ?? "").toUpperCase();
          const text = (b as { text?: unknown })?.text;
          if (bt !== "QUICK_REPLY" || typeof text !== "string" || !text.trim()) return { ok: false };
          labels.push(text.trim());
        }
      } else if (type === "HEADER" || type === "FOOTER") {
        return { ok: false }; // our templates have neither: a difference we cannot represent
      } else {
        return { ok: false };
      }
    }
    if (body === undefined) return { ok: false };
    return { ok: true, body, labels };
  } catch {
    return { ok: false };
  }
}

// ---------------- hashes / review snapshot ----------------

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
    templateReviewedBody: t.bodyText,
    templateReviewedButtons: t.buttons,
  };
}

// ---------------- send blocking ----------------

/** Meta's text changed and the admin has not acknowledged it yet. */
export function contentAckPending(t: Pick<Doc<"templates">, "contentChangedAt" | "contentChangeAcknowledgedAt">): boolean {
  return t.contentChangedAt !== undefined && (t.contentChangeAcknowledgedAt ?? 0) < t.contentChangedAt;
}

export type SendBlockedReason = "buttons_changed" | "buttons_unreadable" | "verifying" | "content_ack" | null;

/** Why an (otherwise APPROVED) template cannot be sent now, or null. */
export function sendBlockedReason(t: Doc<"templates">): SendBlockedReason {
  const p = t.buttonsPending;
  if (p?.reason === "changed") return "buttons_changed";
  if (p?.reason === "unreadable") return "buttons_unreadable";
  if (p?.reason === "verify") return "verifying";
  if (contentAckPending(t)) return "content_ack";
  return null;
}

/** May this template be sent at all right now (any kind of send)? */
export function templateSendable(t: Doc<"templates"> | null): boolean {
  return !!t && t.status === "APPROVED" && sendBlockedReason(t) === null;
}

/**
 * Must an admin accept the template's current version for this campaign? True when the campaign predates
 * stored review data, the approval status is not APPROVED or was interrupted, the content revision/hash
 * moved, or the buttons need confirming. A template merely being VERIFIED does not need acceptance.
 */
export function needsAcceptance(c: Doc<"campaigns">, t: Doc<"templates"> | null): boolean {
  if (!t) return true;
  if (c.templateContentHash === undefined || c.templateApprovalRevision === undefined) return true;
  if (t.status !== "APPROVED") return true;
  if ((t.approvalRevision ?? 0) !== c.templateApprovalRevision) return true;
  if ((t.contentRevision ?? 0) !== (c.templateRevision ?? 0)) return true;
  if (contentHash(t) !== c.templateContentHash) return true;
  const r = sendBlockedReason(t);
  return r === "buttons_changed" || r === "buttons_unreadable" || r === "content_ack";
}

/** Can this campaign send with its template right now? */
export function templateStillReviewed(c: Doc<"campaigns">, t: Doc<"templates"> | null): boolean {
  return !needsAcceptance(c, t) && templateSendable(t);
}

/** What differs from the reviewed version. */
export function changeCause(c: Doc<"campaigns">, t: Doc<"templates">): ("content" | "buttons" | "approval")[] {
  if (c.templateBodyHash === undefined || c.templateButtonsHash === undefined || c.templateApprovalRevision === undefined) {
    return ["content", "buttons", "approval"];
  }
  const cause: ("content" | "buttons" | "approval")[] = [];
  if (c.templateBodyHash !== bodyHash(t)) cause.push("content");
  const r = sendBlockedReason(t);
  if (c.templateButtonsHash !== buttonsHash(t) || r === "buttons_changed" || r === "buttons_unreadable") cause.push("buttons");
  if (c.templateApprovalRevision !== (t.approvalRevision ?? 0) || t.status !== "APPROVED") cause.push("approval");
  if (cause.length === 0 && ((t.contentRevision ?? 0) !== (c.templateRevision ?? 0) || r === "content_ack")) cause.push("content");
  return cause;
}

export const TEMPLATE_CHANGED_REASON = "تغيّر نص القالب أو حالته بعد المراجعة؛ راجع القالب ثم اقبل التغيير أو أنشئ إرسالًا جديدًا";
export const TEMPLATE_VERIFYING_REASON = "القالب قيد التحقق من واتساب؛ ستُستأنف الحملة بعد انتهاء التحقق";
export const TEMPLATE_UNCONFIRMED = "تغيّر القالب لدى واتساب ولم يؤكده المشرف بعد، أو يجري التحقق منه؛ لا يمكن الإرسال به الآن";

// ---------------- webhooks ----------------

/**
 * A components webhook: strictly older (by a full second) than the last applied observation => "history"
 * (nothing changes). Otherwise the template is BLOCKED for verification (our server clock) and the caller
 * schedules a read. A "changed"/"unreadable" block is kept as it is (it is stricter).
 */
export async function blockForVerification(ctx: MutationCtx, t: Doc<"templates">, providerAt: number): Promise<"history" | "blocked"> {
  if (t.contentObservedAt !== undefined && sec(providerAt) < sec(t.contentObservedAt)) return "history";
  const now = Date.now();
  if (!t.buttonsPending) {
    await ctx.db.patch(t._id, { buttonsPending: { labels: null, reason: "verify", at: now }, updatedAt: now });
  }
  return "blocked";
}

// ---------------- reads ----------------

export type ReadResult = "cleared" | "same" | "too_early" | "blocked_unreadable" | "body_adopted" | "buttons_changed" | "stale";

/**
 * Apply one read of Meta's components for this template. `readAt` = OUR server clock when the read
 * started. Persists an "unreadable" block before anything else. Returns what happened and whether a
 * re-read should be scheduled.
 */
export async function applyRead(
  ctx: MutationCtx,
  t: Doc<"templates">,
  read: ReadComponents,
  readAt: number,
): Promise<{ result: ReadResult; reread: boolean }> {
  const now = Date.now();
  const p = t.buttonsPending ?? null;
  if (!read.ok) {
    if (p?.reason !== "unreadable") {
      await ctx.db.patch(t._id, {
        buttonsPending: { labels: null, reason: "unreadable", at: now },
        contentRevision: (t.contentRevision ?? 0) + 1,
        contentRevisionAt: now,
        updatedAt: now,
      });
      await logChange(ctx, t, "تعذّرت قراءة مكوّنات القالب من واتساب؛ الإرسال موقوف حتى يؤكده المشرف");
    }
    return { result: "blocked_unreadable", reread: false };
  }
  // A read that started before content last moved may carry older content: ignore it, read again.
  if ((t.contentRevisionAt ?? 0) > readAt) return { result: "stale", reread: true };
  if (p?.reason === "verify" && readAt < (p.at ?? 0) + 1000) return { result: "too_early", reread: true };

  const sameBody = read.body === normalizeBody(t.bodyText);
  const sameLabels = read.labels.length === t.buttons.length && read.labels.every((l, i) => l === t.buttons[i].text.trim());

  if (p?.reason === "verify" && sameBody && sameLabels) {
    // Nothing changed: lift the block, no revision bump, campaigns need no re-acceptance.
    await ctx.db.patch(t._id, { buttonsPending: null, contentObservedAt: readAt, metaBodyText: read.body });
    return { result: "cleared", reread: false };
  }

  let result: ReadResult = "same";
  let rev = t.contentRevision ?? 0;
  const patch: Partial<Doc<"templates">> = { contentObservedAt: readAt, metaBodyText: read.body };
  if (!sameBody) {
    rev++;
    Object.assign(patch, {
      bodyText: read.body,
      bodyHistory: [...(t.bodyHistory ?? []), { bodyText: t.bodyText, replacedAt: now, source: "refresh" }].slice(-20),
      contentChangedAt: now,
      contentChangeAcknowledgedAt: undefined,
    });
    result = "body_adopted";
    await logChange(ctx, t, "اعتُمد نص واتساب الحالي بدلاً من النص المحفوظ؛ يلزم إقرار المشرف");
  }
  const mustConfirmButtons = !sameLabels || p?.reason === "unreadable" || p?.reason === "changed";
  if (mustConfirmButtons) {
    const labelsMoved = JSON.stringify(p?.labels ?? null) !== JSON.stringify(read.labels);
    if (p?.reason !== "changed" || labelsMoved) {
      if (sameBody) rev++;
      patch.buttonsPending = { labels: read.labels, reason: "changed", at: now };
      result = "buttons_changed";
      await logChange(ctx, t, "أزرار القالب لدى واتساب تحتاج تأكيد المشرف قبل الإرسال");
    }
  } else if (p?.reason === "verify") {
    patch.buttonsPending = null; // only the body differed: the body is now pending acknowledgement instead
  }
  if (rev !== (t.contentRevision ?? 0)) Object.assign(patch, { contentRevision: rev, contentRevisionAt: now, updatedAt: now });
  await ctx.db.patch(t._id, patch);
  return { result, reread: false };
}

async function logChange(ctx: MutationCtx, t: Doc<"templates">, text: string) {
  await ctx.db.insert("auditLog", { at: Date.now(), actorEmail: "meta", action: "template.content", detail: `${t.title ?? t.name}: ${text}` });
}

// ---------------- approval status ----------------

const RESTRICTIVENESS: Record<string, number> = { APPROVED: 0, draft: 1, PENDING: 1, PAUSED: 2, REJECTED: 3, DISABLED: 4 };
export function moreRestrictive<S extends string>(a: S, b: S): S {
  return (RESTRICTIVENESS[b] ?? 5) > (RESTRICTIVENESS[a] ?? 5) ? b : a;
}

/**
 * Apply an observed status, compared at whole seconds. Strictly older (by a full second) => ignored.
 * Same second as the last applied observation, from ANY source => keep the more restrictive status and
 * ask for one verification read. Every effective change advances approvalRevision.
 */
export async function applyTemplateStatus(
  ctx: MutationCtx,
  t: Doc<"templates">,
  next: Doc<"templates">["status"],
  observedAt: number,
  source: "webhook" | "refresh" | "submit",
  extra: Partial<Doc<"templates">> = {},
): Promise<{ applied: boolean; status: Doc<"templates">["status"]; refetch: boolean }> {
  const last = t.statusEventAt;
  let status = next;
  let refetch = false;
  if (last !== undefined && sec(observedAt) < sec(last)) return { applied: false, status: t.status, refetch: false };
  if (last !== undefined && sec(observedAt) === sec(last)) {
    status = moreRestrictive(t.status, next);
    refetch = true;
  }
  const patch: Partial<Doc<"templates">> = { ...extra, status, statusEventAt: Math.max(observedAt, last ?? 0), statusEventSource: source };
  if (status !== t.status) patch.approvalRevision = (t.approvalRevision ?? 0) + 1;
  await ctx.db.patch(t._id, patch);
  return { applied: true, status, refetch };
}
