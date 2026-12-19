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

const HANDED_OVER = new Set(["dispatching", "uncertain", "held", "accepted", "sent", "delivered", "read"]);

/** How one attempt (outbound message) counts. Pure. */
export function messageCountsAs(m: Pick<Doc<"messages">, "status" | "waMessageId">): PriorSend {
  switch (m.status) {
    case "accepted":
    case "held":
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
    case "accepted":
    case "held":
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

/**
 * The attempts that can matter, read through indexes: for an invitation every invitation of this number
 * (and of the guest at other numbers); otherwise this template's attempts to this number. Every template
 * message carries its purpose (send.ts writes it), so nothing else of the number's history is read.
 */
async function attemptsFor(ctx: QueryCtx, phone: string, template: Doc<"templates">, guest: Doc<"guests"> | null | undefined) {
  if (template.purpose !== "invitation") {
    return await ctx.db
      .query("messages")
      .withIndex("by_phone_template", (q) => q.eq("phone", phone).eq("templateId", template._id))
      .collect();
  }
  const out = await ctx.db
    .query("messages")
    .withIndex("by_phone_purpose", (q) => q.eq("phone", phone).eq("templatePurpose", "invitation"))
    .collect();
  if (guest) {
    // The guest's invitations to OTHER numbers (those to this number were read just above).
    const g = guest._id;
    out.push(
      ...(await ctx.db
        .query("messages")
        .withIndex("by_guest_purpose", (q) => q.eq("guestId", g).eq("templatePurpose", "invitation").lt("phone", phone))
        .collect()),
      ...(await ctx.db
        .query("messages")
        .withIndex("by_guest_purpose", (q) => q.eq("guestId", g).eq("templatePurpose", "invitation").gt("phone", phone))
        .collect()),
    );
  }
  return out;
}

/**
 * The recipient rows that can matter: rows of this template (an invitation: of any invitation), plus older
 * rows that do not carry their campaign's template yet (resolved through the campaign by the caller).
 */
async function rowsFor(ctx: QueryCtx, phone: string, template: Doc<"templates">, guest: Doc<"guests"> | null | undefined) {
  if (template.purpose !== "invitation") {
    const rows = [];
    for (const t of [template._id, undefined]) {
      rows.push(
        ...(await ctx.db
          .query("campaignRecipients")
          .withIndex("by_phone_template", (q) => q.eq("phone", phone).eq("templateId", t))
          .collect()),
      );
    }
    return rows;
  }
  const rows = [];
  for (const p of ["invitation", undefined] as const) {
    rows.push(
      ...(await ctx.db
        .query("campaignRecipients")
        .withIndex("by_phone_purpose", (q) => q.eq("phone", phone).eq("purpose", p))
        .collect()),
    );
    if (guest) {
      const g = guest._id;
      rows.push(
        ...(await ctx.db
          .query("campaignRecipients")
          .withIndex("by_guest_purpose", (q) => q.eq("guestId", g).eq("purpose", p).lt("phone", phone))
          .collect()),
        ...(await ctx.db
          .query("campaignRecipients")
          .withIndex("by_guest_purpose", (q) => q.eq("guestId", g).eq("purpose", p).gt("phone", phone))
          .collect()),
      );
    }
  }
  return rows;
}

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
  const waived = new Set(args.waiveMessageIds ?? []);
  const attempts = await attemptsFor(ctx, args.phone, args.template, args.guest);
  const aliases = await ctx.db.query("whatsappIdentities").withIndex("by_history", q => q.eq("historyFor", args.phone)).collect();
  for (const alias of aliases) attempts.push(...await attemptsFor(ctx, alias.key, args.template, null));
  for (const m of attempts) {
    if (m._id === args.excludeMessageId || waived.has(m._id)) continue;
    if (m.direction !== "out" || !m.templateId || m.isTest) continue;
    // Rows from before the isTest flag: the campaign says whether it was a test.
    if (m.isTest === undefined && m.campaignId && (await campaignOf(m.campaignId))?.testMode) continue;
    consider(messageCountsAs(m), m.templateId !== args.template._id);
  }

  // Pending recipient rows (queued, or claimed and not yet handed over) in non-test campaigns.
  for (const r of await rowsFor(ctx, args.phone, args.template, args.guest)) {
    if (r._id === args.excludeRecipientId) continue;
    const c = r.templateId !== undefined ? { templateId: r.templateId, purpose: r.purpose, testMode: r.testCampaign } : await campaignOf(r.campaignId);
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
