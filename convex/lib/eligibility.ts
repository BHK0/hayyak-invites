// THE duplicate rule. Used by campaigns.preview/start/retryFailed/resolveUncertain/get, by
// inbox.sendTemplate, and by whatsapp/send.ts (prepare and beginDispatch).
//
// A phone is not sent a template again when that template (for purpose "invitation": ANY
// invitation template) has reached it, may have reached it, or is about to:
//   sent      accepted by Meta (sent/delivered/read, or failed after Meta accepted it)
//   maybe     uncertain, closed as "failed, do not resend", or handed to Meta right now
//   pending   queued or claimed in another campaign, or a manual send not yet handed over
// Sources: recipient rows of NON-TEST campaigns, and manual (non-campaign, non-test) messages.
// For invitations, a non-test guest whose invitationSentAt is set counts as invited.
//
// Stage "plan" (preview, start, retry, resend, manual send) refuses on pending too. Stage
// "dispatch" (prepare/beginDispatch) refuses only on maybe/sent: beginDispatch marks the message
// `dispatching` atomically, so of two simultaneous sends to one guest exactly one gets through.
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";

export type PriorSend = "none" | "pending" | "maybe" | "sent";
export type Stage = "plan" | "dispatch";

const HANDED_OVER = new Set(["dispatching", "uncertain", "sent", "delivered", "read"]);

/** How one recipient row counts (its message status is needed for `sending`). Pure. */
export function rowCountsAs(
  r: Pick<Doc<"campaignRecipients">, "status" | "waMessageId" | "noResend">,
  messageStatus?: string,
): PriorSend {
  switch (r.status) {
    case "sent":
    case "delivered":
    case "read":
      return "sent";
    case "failed":
      if (r.waMessageId) return "sent"; // accepted by Meta, then failed to deliver
      return r.noResend ? "maybe" : "none"; // a closed uncertain row may have been sent
    case "uncertain":
      return "maybe";
    case "sending":
      return messageStatus && HANDED_OVER.has(messageStatus) ? "maybe" : "pending";
    case "queued":
      return "pending";
    case "blocked":
      return "none";
  }
}

/** How one manual (non-campaign) outbound template message counts. Pure. */
export function messageCountsAs(m: Pick<Doc<"messages">, "status" | "waMessageId">): PriorSend {
  switch (m.status) {
    case "sent":
    case "delivered":
    case "read":
      return "sent";
    case "failed":
      return m.waMessageId ? "sent" : "none";
    case "dispatching":
    case "uncertain":
      return "maybe";
    case "queued":
      return "pending";
    default:
      return "none";
  }
}

const ORDER: PriorSend[] = ["none", "pending", "maybe", "sent"];
const worse = (a: PriorSend, b: PriorSend) => (ORDER.indexOf(b) > ORDER.indexOf(a) ? b : a);

/** Template ids that count together: the template itself, or every invitation template. */
export async function templateGroup(ctx: QueryCtx, template: Doc<"templates">): Promise<Set<string>> {
  if (template.purpose !== "invitation") return new Set([template._id]);
  return new Set((await ctx.db.query("templates").collect()).filter((t) => t.purpose === "invitation").map((t) => t._id));
}

export async function priorSend(
  ctx: QueryCtx,
  args: {
    phone: string;
    template: Doc<"templates">;
    guest?: Doc<"guests"> | null;
    excludeRecipientId?: Id<"campaignRecipients">;
    excludeMessageId?: Id<"messages">;
    cache?: Map<Id<"campaigns">, Doc<"campaigns"> | null>;
    group?: Set<string>;
  },
): Promise<PriorSend> {
  const group = args.group ?? (await templateGroup(ctx, args.template));
  const cache = args.cache ?? new Map();
  let result: PriorSend = "none";

  // Recipient rows by phone (and, for invitations, by guest too).
  const rows = await ctx.db
    .query("campaignRecipients")
    .withIndex("by_phone", (q) => q.eq("phone", args.phone))
    .collect();
  if (args.template.purpose === "invitation" && args.guest) {
    const byGuest = await ctx.db
      .query("campaignRecipients")
      .withIndex("by_guest", (q) => q.eq("guestId", args.guest!._id))
      .collect();
    for (const r of byGuest) if (!rows.some((x) => x._id === r._id)) rows.push(r);
  }
  for (const r of rows) {
    if (r._id === args.excludeRecipientId) continue;
    if (!cache.has(r.campaignId)) cache.set(r.campaignId, await ctx.db.get(r.campaignId));
    const c = cache.get(r.campaignId);
    if (!c || c.testMode || !group.has(c.templateId)) continue;
    const msgStatus = r.status === "sending" && r.messageId ? (await ctx.db.get(r.messageId))?.status : undefined;
    result = worse(result, rowCountsAs(r, msgStatus));
  }

  // Manual template sends (inbox.sendTemplate) to this phone.
  const msgs = await ctx.db
    .query("messages")
    .withIndex("by_phone", (q) => q.eq("phone", args.phone))
    .collect();
  for (const m of msgs) {
    if (m._id === args.excludeMessageId || m.direction !== "out" || m.campaignId || m.isTest) continue;
    if (!m.templateId || !group.has(m.templateId)) continue;
    result = worse(result, messageCountsAs(m));
  }
  return result;
}

export function alreadyInvited(
  template: Pick<Doc<"templates">, "purpose">,
  guest: Pick<Doc<"guests">, "isTest" | "invitationSentAt"> | null | undefined,
): boolean {
  return template.purpose === "invitation" && !!guest && !guest.isTest && guest.invitationSentAt !== undefined;
}

export type Eligibility = { ok: true } | { ok: false; code: "duplicate" | "already_invited"; prior: PriorSend };

export async function sendEligibility(
  ctx: QueryCtx,
  args: {
    phone: string;
    template: Doc<"templates">;
    guest?: Doc<"guests"> | null;
    stage?: Stage;
    excludeRecipientId?: Id<"campaignRecipients">;
    excludeMessageId?: Id<"messages">;
    cache?: Map<Id<"campaigns">, Doc<"campaigns"> | null>;
    group?: Set<string>;
  },
): Promise<Eligibility> {
  if (alreadyInvited(args.template, args.guest)) return { ok: false, code: "already_invited", prior: "sent" };
  const prior = await priorSend(ctx, args);
  const blocking = (args.stage ?? "plan") === "dispatch" ? prior === "maybe" || prior === "sent" : prior !== "none";
  return blocking ? { ok: false, code: "duplicate", prior } : { ok: true };
}
