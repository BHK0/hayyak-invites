// Keeps a guest's "invitation sent" mark (guests.invitationSentAt, sheet column «تم الإرسال») true to
// what WhatsApp finally said. The mark is set when Meta accepts an invitation; if Meta later reports
// that message as failed and no other real invitation reached (or may have reached) the guest, the
// mark is cleared. A later "delivered" for the same message puts it back.
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";

const COUNTS = new Set(["dispatching", "uncertain", "sent", "delivered", "read"]);

/** Returns true when the mark changed. A mark with no invitation message behind it (sheet import) is left alone. */
export async function refreshInvitationMark(ctx: MutationCtx, guest: Doc<"guests">, now: number): Promise<boolean> {
  if (guest.isTest || guest.invitationSentManually) return false;
  const byPhone = await ctx.db
    .query("messages")
    .withIndex("by_phone", (q) => q.eq("phone", guest.phone))
    .collect();
  const byGuest = await ctx.db
    .query("messages")
    .withIndex("by_guest", (q) => q.eq("guestId", guest._id))
    .collect();
  const seen = new Set<string>();
  const purposes = new Map<string, string | undefined>();
  let invitations = 0;
  let live: number | undefined;
  for (const m of [...byPhone, ...byGuest]) {
    if (seen.has(m._id)) continue;
    seen.add(m._id);
    if (m.direction !== "out" || !m.templateId || m.isTest) continue;
    if (m.campaignId && (await ctx.db.get(m.campaignId))?.testMode) continue;
    let purpose: string | undefined = m.templatePurpose;
    if (!purpose) {
      if (!purposes.has(m.templateId)) purposes.set(m.templateId, (await ctx.db.get(m.templateId))?.purpose);
      purpose = purposes.get(m.templateId);
    }
    if (purpose !== "invitation") continue;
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
