import { query } from "./_generated/server";
import { guestInviteTick, invitationTemplateIds } from "./lib/ticks";
import { requireStaff } from "./lib/access";
import { dashboardStats } from "./lib/listViews";
import type { Id } from "./_generated/dataModel";
import { isTestModeOn } from "./lib/sendGuard";
import { accountState } from "./settings";
import { listAssignees } from "./lib/assignees";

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

    const owners = await listAssignees(ctx);
    const stats = dashboardStats(
      guests.map((g) => ({ ...g, liveDelivered: delivered.get(g._id) ?? false })),
      owners.map((a) => ({ _id: a._id as string, name: a.name })),
    );
    // Only the chats with unread messages are read (index by_unread), not the whole inbox.
    const unreadConversations = (
      await ctx.db
        .query("conversations")
        .withIndex("by_unread", (q) => q.gt("unreadCount", 0))
        .collect()
    ).length;
    const settings = await ctx.db.query("settings").first();
    return {
      ...stats,
      byAssignee: stats.byAssignee.map((x) => ({ ...x, assigneeId: x.assigneeId as Id<"assignees"> })),
      unreadConversations,
      testMode: isTestModeOn(settings?.testMode),
      account: await accountState(ctx),
    };
  },
});
