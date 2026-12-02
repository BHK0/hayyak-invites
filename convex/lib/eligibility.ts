// THE duplicate rule, used by campaigns.preview/start/retryFailed/resolveUncertain and by
// whatsapp/send.ts (prepare and beginDispatch): a phone that this template has reached, may have
// reached (uncertain / currently sending) or is queued for in another non-test campaign is not sent
// again. For purpose "invitation", a (non-test) guest whose invitation was already sent by any
// template is skipped too.
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";

export type PriorSend = "none" | "pending" | "maybe" | "sent";

/** How a single earlier recipient row counts. Pure, for tests. */
export function rowCountsAs(r: Pick<Doc<"campaignRecipients">, "status" | "waMessageId">): PriorSend {
  switch (r.status) {
    case "sent":
    case "delivered":
    case "read":
      return "sent";
    case "failed":
      return r.waMessageId ? "sent" : "none"; // accepted by Meta, then failed to deliver
    case "uncertain":
    case "sending":
      return "maybe";
    case "queued":
      return "pending";
    case "blocked":
      return "none";
  }
}

const ORDER: PriorSend[] = ["none", "pending", "maybe", "sent"];

export async function priorSendForPhone(
  ctx: QueryCtx,
  phone: string,
  templateId: Id<"templates">,
  excludeRecipientId?: Id<"campaignRecipients">,
  cache: Map<Id<"campaigns">, Doc<"campaigns"> | null> = new Map(),
): Promise<PriorSend> {
  const rows = await ctx.db
    .query("campaignRecipients")
    .withIndex("by_phone", (q) => q.eq("phone", phone))
    .collect();
  let worst: PriorSend = "none";
  for (const r of rows) {
    if (r._id === excludeRecipientId) continue;
    if (!cache.has(r.campaignId)) cache.set(r.campaignId, await ctx.db.get(r.campaignId));
    const c = cache.get(r.campaignId);
    if (!c || c.testMode || c.templateId !== templateId) continue;
    const s = rowCountsAs(r);
    if (ORDER.indexOf(s) > ORDER.indexOf(worst)) worst = s;
  }
  return worst;
}

export function alreadyInvited(
  template: Pick<Doc<"templates">, "purpose">,
  guest: Pick<Doc<"guests">, "isTest" | "invitationSentAt"> | null | undefined,
): boolean {
  return template.purpose === "invitation" && !!guest && !guest.isTest && guest.invitationSentAt !== undefined;
}

export type Eligibility = { ok: true } | { ok: false; code: "duplicate" | "already_invited" };

export async function sendEligibility(
  ctx: QueryCtx,
  args: {
    phone: string;
    template: Doc<"templates">;
    guest?: Doc<"guests"> | null;
    excludeRecipientId?: Id<"campaignRecipients">;
    cache?: Map<Id<"campaigns">, Doc<"campaigns"> | null>;
  },
): Promise<Eligibility> {
  if (alreadyInvited(args.template, args.guest)) return { ok: false, code: "already_invited" };
  const prior = await priorSendForPhone(ctx, args.phone, args.template._id, args.excludeRecipientId, args.cache);
  return prior === "none" ? { ok: true } : { ok: false, code: "duplicate" };
}
