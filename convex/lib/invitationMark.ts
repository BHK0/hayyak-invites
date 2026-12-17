// Keeps a guest's "invitation sent" mark (guests.invitationSentAt, sheet column «تم الإرسال») true to
// what WhatsApp finally said. The mark is set when Meta accepts an invitation; if Meta later reports
// that message as failed and no other real invitation reached (or may have reached) the guest, the
// mark is cleared. A later "delivered" for the same message puts it back.
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

/**
 * The guest's template messages of one purpose: those to the guest's number and those recorded for the
 * guest at any number (every template message carries its purpose; indexes, not the whole history).
 */
export async function purposeMessages(ctx: QueryCtx, guest: Doc<"guests">, purpose: Doc<"templates">["purpose"]) {
  const byPhone = await ctx.db
    .query("messages")
    .withIndex("by_phone_purpose", (q) => q.eq("phone", guest.phone).eq("templatePurpose", purpose))
    .collect();
  const byGuest = await ctx.db
    .query("messages")
    .withIndex("by_guest_purpose", (q) => q.eq("guestId", guest._id).eq("templatePurpose", purpose))
    .collect();
  const seen = new Set(byPhone.map((m) => m._id));
  return [...byPhone, ...byGuest.filter((m) => !seen.has(m._id))];
}

const COUNTS = new Set(["dispatching", "uncertain", "sent", "delivered", "read"]);

/** Returns true when the mark changed. A mark with no invitation message behind it (sheet import) is left alone. */
export async function refreshInvitationMark(ctx: MutationCtx, guest: Doc<"guests">, now: number): Promise<boolean> {
  if (guest.isTest || guest.invitationSentManually) return false;
  let invitations = 0;
  let live: number | undefined;
  for (const m of await purposeMessages(ctx, guest, "invitation")) {
    if (m.direction !== "out" || !m.templateId || m.isTest) continue;
    if (m.isTest === undefined && m.campaignId && (await ctx.db.get(m.campaignId))?.testMode) continue;
    invitations++;
    if (COUNTS.has(m.status)) live = Math.min(live ?? Infinity, m.dispatchAt ?? m.createdAt);
  }
  if (invitations === 0) return false;
  if (live === undefined && guest.invitationSentAt !== undefined) {
    await ctx.db.patch(guest._id, { invitationSentAt: undefined, updatedAt: now });
    return true;
  }
  if (live !== undefined && guest.invitationSentAt === undefined) {
    await ctx.db.patch(guest._id, { invitationSentAt: live, updatedAt: now });
    return true;
  }
  return false;
}
