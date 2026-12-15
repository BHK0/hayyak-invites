import { query } from "./_generated/server";
import { guestInviteTick, invitationTemplateIds } from "./lib/ticks";
import { requireStaff } from "./lib/access";
import { CATEGORIES } from "./lib/categories";
import { isTestModeOn } from "./lib/sendGuard";
import { accountState } from "./settings";
import { listAssignees } from "./lib/assignees";

type CountSet = {
  total: number;
  /** Same as invitationAccepted (kept for compatibility). */
  sent: number;
  /** WhatsApp accepted an invitation for this guest (invitationSentAt set). */
  invitationAccepted: number;
  /** The guest's latest invitation message reached the phone (delivered or read). */
  invitationDelivered: number;
  confirmed: number;
  declined: number;
  noAnswer: number;
};
const empty = (): CountSet => ({ total: 0, sent: 0, invitationAccepted: 0, invitationDelivered: 0, confirmed: 0, declined: 0, noAnswer: 0 });

export const get = query({
  args: {},
  handler: async (ctx) => {
    await requireStaff(ctx);
    const guests = (await ctx.db.query("guests").collect()).filter((g) => !g.isTest);

    // The latest real invitation's delivery per guest: stored on the guest (lib/ticks.ts), so this live
    // query never reads message history.
    let inv: Promise<Set<string>> | undefined;
    const invitation = () => (inv ??= invitationTemplateIds(ctx));
    const delivered = new Map<string, boolean>();
    for (const g of guests) delivered.set(g._id, (await guestInviteTick(ctx, g, invitation)).liveDelivered);

    const totals = empty();
    const byCat = new Map<string, CountSet>(CATEGORIES.map((c) => [c, empty()]));
    const owners = await listAssignees(ctx);
    const byOwner = new Map<string, CountSet>(owners.map((a) => [a._id as string, empty()]));
    const unassigned = empty();
    for (const g of guests) {
      if (!byCat.has(g.category)) byCat.set(g.category, empty());
      const ownerSet = g.assigneeId && byOwner.has(g.assigneeId) ? byOwner.get(g.assigneeId)! : unassigned;
      for (const s of [totals, byCat.get(g.category)!, ownerSet]) {
        s.total++;
        if (g.invitationSentAt !== undefined) {
          s.sent++;
          s.invitationAccepted++;
        }
        if (delivered.get(g._id)) s.invitationDelivered++;
        if (g.rsvp === "confirmed") s.confirmed++;
        else if (g.rsvp === "declined") s.declined++;
        else s.noAnswer++;
      }
    }
    // Only the chats with unread messages are read (index by_unread), not the whole inbox.
    const unreadConversations = (
      await ctx.db
        .query("conversations")
        .withIndex("by_unread", (q) => q.gt("unreadCount", 0))
        .collect()
    ).length;
    const settings = await ctx.db.query("settings").first();
    return {
      totals,
      byCategory: [...byCat.entries()].map(([category, c]) => ({ category, ...c })),
      byAssignee: owners.map((a) => ({ assigneeId: a._id, name: a.name, ...byOwner.get(a._id)! })),
      unassigned,
      unreadConversations,
      testMode: isTestModeOn(settings?.testMode),
      account: await accountState(ctx),
    };
  },
});
