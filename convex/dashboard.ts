import { query } from "./_generated/server";
import { requireUser } from "./lib/access";
import { CATEGORIES } from "./lib/categories";
import { isTestModeOn } from "./lib/sendGuard";
import { accountState } from "./settings";

type CountSet = { total: number; sent: number; confirmed: number; declined: number; noAnswer: number };
const empty = (): CountSet => ({ total: 0, sent: 0, confirmed: 0, declined: 0, noAnswer: 0 });

export const get = query({
  args: {},
  handler: async (ctx) => {
    await requireUser(ctx);
    const guests = (await ctx.db.query("guests").collect()).filter((g) => !g.isTest);
    const totals = empty();
    const byCat = new Map<string, CountSet>(CATEGORIES.map((c) => [c, empty()]));
    for (const g of guests) {
      const sets = [totals];
      if (!byCat.has(g.category)) byCat.set(g.category, empty());
      sets.push(byCat.get(g.category)!);
      for (const s of sets) {
        s.total++;
        if (g.invitationSentAt !== undefined) s.sent++;
        if (g.rsvp === "confirmed") s.confirmed++;
        else if (g.rsvp === "declined") s.declined++;
        else s.noAnswer++;
      }
    }
    const conversations = await ctx.db.query("conversations").collect();
    const settings = await ctx.db.query("settings").first();
    return {
      totals,
      byCategory: [...byCat.entries()].map(([category, c]) => ({ category, ...c })),
      unreadConversations: conversations.filter((c) => c.unreadCount > 0).length,
      testMode: isTestModeOn(settings?.testMode),
      account: await accountState(ctx),
    };
  },
});
