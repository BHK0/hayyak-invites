// The "sent" marks of the two later message types (template purposes "rsvp" and "reminder"), shown in
// the sheet as «تم إرسال التأكيد» and «تم إرسال التذكير». The invitation keeps its own mark and its
// own rules (invitationMark.ts, column «تم الإرسال»); nothing here touches it.
//
// A mark is set when WhatsApp accepts a message of that type for the guest. If WhatsApp later reports
// the message as failed and no other real message of the type reached (or may have reached) the guest,
// the mark is cleared, so the sheet shows who still needs it. A mark ticked by hand in the sheet
// (`…SentManually`) belongs to the sheet: the app never clears it, only an untick in the sheet does.
//
// `…SheetUntick` is set together with a clearing: the sheet may still show the app's own earlier tick,
// and the mirror must remove it instead of reading it as a tick made by hand.
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";

export const SENT_PURPOSES = ["rsvp", "reminder"] as const;
export type SentPurpose = (typeof SENT_PURPOSES)[number];

export const MARK = {
  rsvp: { at: "rsvpSentAt", manual: "rsvpSentManually", untick: "rsvpSheetUntick" },
  reminder: { at: "reminderSentAt", manual: "reminderSentManually", untick: "reminderSheetUntick" },
} as const;

export function isSentPurpose(p: string | undefined): p is SentPurpose {
  return p === "rsvp" || p === "reminder";
}

const COUNTS = new Set(["dispatching", "uncertain", "sent", "delivered", "read"]);

/** WhatsApp accepted a real message of this type for the guest. Returns true when the mark changed. */
export async function markAccepted(ctx: MutationCtx, guest: Doc<"guests">, purpose: SentPurpose, now: number): Promise<boolean> {
  const f = MARK[purpose];
  if (guest[f.at] !== undefined) return false;
  await ctx.db.patch(guest._id, { [f.at]: now, [f.untick]: undefined, updatedAt: now });
  return true;
}

/**
 * Bring both marks in line with what WhatsApp finally said about the guest's messages.
 * Returns true when a mark changed. A mark made by hand, or one with no message behind it, is left alone.
 */
export async function refreshSentMarks(ctx: MutationCtx, guest: Doc<"guests">, now: number): Promise<boolean> {
  if (guest.isTest) return false;
  const open = SENT_PURPOSES.filter((p) => !guest[MARK[p].manual]);
  if (open.length === 0) return false;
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
  const found: Record<SentPurpose, { count: number; live?: number }> = { rsvp: { count: 0 }, reminder: { count: 0 } };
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
    if (!isSentPurpose(purpose)) continue;
    const f = found[purpose];
    f.count++;
    if (COUNTS.has(m.status)) f.live = Math.min(f.live ?? Infinity, m.dispatchAt ?? m.createdAt);
  }
  const patch: Record<string, number | boolean | undefined> = {};
  for (const p of open) {
    const f = MARK[p];
    const { count, live } = found[p];
    if (count === 0) continue;
    if (live === undefined && guest[f.at] !== undefined) {
      patch[f.at] = undefined;
      patch[f.untick] = true;
    } else if (live !== undefined && guest[f.at] === undefined) {
      patch[f.at] = live;
      patch[f.untick] = undefined;
    }
  }
  if (Object.keys(patch).length === 0) return false;
  await ctx.db.patch(guest._id, { ...patch, updatedAt: now });
  return true;
}
