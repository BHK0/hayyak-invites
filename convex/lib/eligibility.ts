// THE duplicate rule. Used by campaigns.preview/start/retryFailed/resolveUncertain/get, by
// inbox.sendTemplate, and by whatsapp/send.ts (prepare and beginDispatch).
//
// It is built on ATTEMPTS (outbound message rows), not on the recipient row's current state: every
// outbound message records its templateId, the template's purpose, the phone, the guest when known
// and whether it was a test. Any earlier NON-TEST attempt for this phone (or, for invitations, this
// guest) and this template (for purpose "invitation": ANY invitation) counts:
//   sent      accepted by Meta and not reported failed (sent/delivered/read)
//   none      failed: Meta refused it, or accepted it and later reported it as not delivered
//             (a later "delivered" for the same message turns it back into delivered, so it counts again)
//   maybe     dispatching (handed to Meta) or uncertain — including uncertain rows closed as
//             "do not resend" (closing never changes the attempt) — whatever later attempts did
//   pending   a queued message, or a queued/claimed recipient row not yet handed to Meta
// A deleted template does not erase this: the purpose is stored on the attempt.
//
// Resend approval (campaigns.resolveUncertain "resend") waives the row's earlier uncertain attempts
// for exactly ONE new attempt of that row; once that attempt finishes the waiver is gone.
//
// Stage "plan" refuses on pending too; stage "dispatch" (prepare/beginDispatch) only on maybe/sent.
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";

export type PriorSend = "none" | "pending" | "maybe" | "sent";
export type Stage = "plan" | "dispatch";
export type DuplicateReason = "sent" | "pending" | "uncertain" | "other_invitation";

const HANDED_OVER = new Set(["dispatching", "uncertain", "sent", "delivered", "read"]);

/** How one attempt (outbound message) counts. Pure. */
export function messageCountsAs(m: Pick<Doc<"messages">, "status" | "waMessageId">): PriorSend {
  switch (m.status) {
    case "sent":
    case "delivered":
    case "read":
      return "sent";
    case "failed":
      // Meta's "failed" status means the message did not reach the phone: the guest can be sent to again.
      return "none";
    case "dispatching":
    case "uncertain":
      return "maybe";
    case "queued":
      return "pending";
    default:
      return "none";
  }
}

/** A recipient row only adds "pending" (queued, or claimed but not yet handed to Meta). Pure. */
export function rowPending(r: Pick<Doc<"campaignRecipients">, "status">, messageStatus?: string): boolean {
  if (r.status === "queued") return true;
  return r.status === "sending" && !(messageStatus && HANDED_OVER.has(messageStatus));
}

/** Kept for older callers/tests: how a recipient row alone would count. Pure. */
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
      return r.noResend ? "maybe" : "none";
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

const ORDER: PriorSend[] = ["none", "pending", "maybe", "sent"];

export type PriorResult = { prior: PriorSend; otherInvitation: boolean };

export async function priorSend(
  ctx: QueryCtx,
  args: {
    phone: string;
    template: Doc<"templates">;
    guest?: Doc<"guests"> | null;
    excludeRecipientId?: Id<"campaignRecipients">;
    excludeMessageId?: Id<"messages">;
    /** Earlier attempts waived by an active resend approval (only for that row's own next attempt). */
    waiveMessageIds?: Id<"messages">[];
    cache?: Map<Id<"campaigns">, Doc<"campaigns"> | null>;
  },
): Promise<PriorResult> {
  const invitation = args.template.purpose === "invitation";
  const cache = args.cache ?? new Map();
  const templates = new Map<string, Doc<"templates"> | null>();
  const purposeOf = async (m: Doc<"messages">) => {
    if (m.templatePurpose) return m.templatePurpose;
    if (!m.templateId) return undefined;
    if (!templates.has(m.templateId)) templates.set(m.templateId, await ctx.db.get(m.templateId));
    return templates.get(m.templateId)?.purpose;
  };
  const campaignOf = async (id: Id<"campaigns">) => {
    if (!cache.has(id)) cache.set(id, await ctx.db.get(id));
    return cache.get(id) ?? null;
  };
  let best: PriorResult = { prior: "none", otherInvitation: false };
  const consider = (p: PriorSend, other: boolean) => {
    if (ORDER.indexOf(p) > ORDER.indexOf(best.prior)) best = { prior: p, otherInvitation: other };
    else if (p !== "none" && p === best.prior && !other) best = { prior: p, otherInvitation: false };
  };

  // Attempts: by phone, and for invitations also by guest.
  const msgs = await ctx.db
    .query("messages")
    .withIndex("by_phone", (q) => q.eq("phone", args.phone))
    .collect();
  if (invitation && args.guest) {
    // The guest's attempts to OTHER numbers (those to this number were read just above).
    const g = args.guest._id;
    const other = [
      ...(await ctx.db
        .query("messages")
        .withIndex("by_guest_phone", (q) => q.eq("guestId", g).lt("phone", args.phone))
        .collect()),
      ...(await ctx.db
        .query("messages")
        .withIndex("by_guest_phone", (q) => q.eq("guestId", g).gt("phone", args.phone))
        .collect()),
    ];
    for (const m of other) if (!msgs.some((x) => x._id === m._id)) msgs.push(m);
  }
  const waived = new Set(args.waiveMessageIds ?? []);
  for (const m of msgs) {
    if (m._id === args.excludeMessageId || waived.has(m._id)) continue;
    if (m.direction !== "out" || !m.templateId || m.isTest) continue;
    if (m.campaignId) {
      const c = await campaignOf(m.campaignId);
      if (c?.testMode) continue; // older rows without the isTest flag
    }
    const sameTemplate = m.templateId === args.template._id;
    const matches = invitation ? (await purposeOf(m)) === "invitation" : sameTemplate;
    if (!matches) continue;
    consider(messageCountsAs(m), !sameTemplate);
  }

  // Pending recipient rows (queued, or claimed and not yet handed over) in non-test campaigns.
  const rows = await ctx.db
    .query("campaignRecipients")
    .withIndex("by_phone", (q) => q.eq("phone", args.phone))
    .collect();
  if (invitation && args.guest) {
    const g = args.guest._id;
    const other = [
      ...(await ctx.db
        .query("campaignRecipients")
        .withIndex("by_guest_phone", (q) => q.eq("guestId", g).lt("phone", args.phone))
        .collect()),
      ...(await ctx.db
        .query("campaignRecipients")
        .withIndex("by_guest_phone", (q) => q.eq("guestId", g).gt("phone", args.phone))
        .collect()),
    ];
    for (const r of other) if (!rows.some((x) => x._id === r._id)) rows.push(r);
  }
  for (const r of rows) {
    if (r._id === args.excludeRecipientId) continue;
    const c = await campaignOf(r.campaignId);
    if (!c || c.testMode) continue;
    const sameTemplate = c.templateId === args.template._id;
    if (!(invitation ? c.purpose === "invitation" : sameTemplate)) continue;
    const msgStatus = r.status === "sending" && r.messageId ? (await ctx.db.get(r.messageId))?.status : undefined;
    if (rowPending(r, msgStatus)) consider("pending", !sameTemplate);
    // Extra protection for rows whose attempts predate attempt records: the row's own state counts too.
    else consider(rowCountsAs(r, msgStatus), !sameTemplate);
  }
  return best;
}

export function alreadyInvited(
  template: Pick<Doc<"templates">, "purpose">,
  guest: Pick<Doc<"guests">, "isTest" | "invitationSentAt"> | null | undefined,
): boolean {
  return template.purpose === "invitation" && !!guest && !guest.isTest && guest.invitationSentAt !== undefined;
}

export type Eligibility =
  | { ok: true }
  | { ok: false; code: "duplicate" | "already_invited"; prior: PriorSend; reason: DuplicateReason };

export function reasonFor(prior: PriorSend, otherInvitation: boolean): DuplicateReason {
  if (otherInvitation) return "other_invitation";
  return prior === "sent" ? "sent" : prior === "pending" ? "pending" : "uncertain";
}

/** The waiver a recipient row may use for its own next attempt (resend approval). */
export function waiverFor(r: Doc<"campaignRecipients"> | null | undefined, attemptId?: string): Id<"messages">[] | undefined {
  if (!r?.resendWaiver?.length) return undefined;
  if (r.resendWaiverAttempt && r.resendWaiverAttempt !== attemptId) return undefined;
  return r.resendWaiver;
}

export async function sendEligibility(
  ctx: QueryCtx,
  args: {
    phone: string;
    template: Doc<"templates">;
    guest?: Doc<"guests"> | null;
    stage?: Stage;
    excludeRecipientId?: Id<"campaignRecipients">;
    excludeMessageId?: Id<"messages">;
    waiveMessageIds?: Id<"messages">[];
    cache?: Map<Id<"campaigns">, Doc<"campaigns"> | null>;
  },
): Promise<Eligibility> {
  if (alreadyInvited(args.template, args.guest)) return { ok: false, code: "already_invited", prior: "sent", reason: "other_invitation" };
  const { prior, otherInvitation } = await priorSend(ctx, args);
  const blocking = (args.stage ?? "plan") === "dispatch" ? prior === "maybe" || prior === "sent" : prior !== "none";
  return blocking ? { ok: false, code: "duplicate", prior, reason: reasonFor(prior, otherInvitation) } : { ok: true };
}
