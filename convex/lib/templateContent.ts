// Item: what the organiser sees is what Meta sends. When Meta reports an approved body that differs
// from ours (components webhook, templates.refresh, cron), we ADOPT Meta's text as `bodyText`,
// keep the old text in `bodyHistory`, and flag the change until an admin acknowledges it.
// Previews, stored message bodies and per-message rendering all read `bodyText`, so they always
// show Meta's current text. (Chosen over "block until acknowledged": it can never show one text
// and send another, and it does not stop a running campaign.)
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";

export function normalizeBody(text: string): string {
  return text.replace(/\r\n/g, "\n").trim();
}

/** Returns true when the template's body was replaced. */
export async function adoptMetaBody(
  ctx: MutationCtx,
  t: Doc<"templates">,
  metaBody: string | undefined,
  source: "webhook" | "refresh",
): Promise<boolean> {
  if (!metaBody || !metaBody.trim()) return false;
  const next = normalizeBody(metaBody);
  if (next === normalizeBody(t.bodyText)) return false;
  const now = Date.now();
  await ctx.db.patch(t._id, {
    bodyText: next,
    metaBodyText: next,
    bodyHistory: [...(t.bodyHistory ?? []), { bodyText: t.bodyText, replacedAt: now, source }].slice(-20),
    contentChangedAt: now,
    contentChangeAcknowledgedAt: undefined,
    updatedAt: now,
  });
  await ctx.db.insert("auditLog", {
    at: now,
    actorEmail: "meta",
    action: "template.content",
    detail: `${t.title ?? t.name}: اعتُمد نص واتساب الحالي بدلاً من النص المحفوظ`,
  });
  return true;
}
