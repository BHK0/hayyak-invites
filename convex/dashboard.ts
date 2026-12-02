import { query } from "./_generated/server";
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

    // Latest non-test invitation message per phone.
    const invitationTemplates = new Set((await ctx.db.query("templates").collect()).filter((t) => t.purpose === "invitation").map((t) => t._id as string));
    const latestByPhone = new Map<string, { at: number; status: string }>();
    if (invitationTemplates.size) {
      for (const status of ["sent", "delivered", "read", "failed", "uncertain", "dispatching", "queued"] as const) {
        const rows = await ctx.db
          .query("messages")
          .withIndex("by_status", (q) => q.eq("status", status))
          .collect();
        for (const m of rows) {
          if (m.direction !== "out" || m.isTest || !m.templateId || !invitationTemplates.has(m.templateId)) continue;
          const prev = latestByPhone.get(m.phone);
          if (!prev || m.createdAt > prev.at) latestByPhone.set(m.phone, { at: m.createdAt, status: m.status });
        }
      }
    }

    const totals = empty();
    const byCat = new Map<string, CountSet>(CATEGORIES.map((c) => [c, empty()]));
    const owners = await listAssignees(ctx);
    const byOwner = new Map<string, CountSet>(owners.map((a) => [a._id as string, empty()]));
    const unassigned = empty();
    for (const g of guests) {
      if (!byCat.has(g.category)) byCat.set(g.category, empty());
      const latest = latestByPhone.get(g.phone)?.status;
      const ownerSet = g.assigneeId && byOwner.has(g.assigneeId) ? byOwner.get(g.assigneeId)! : unassigned;
      for (const s of [totals, byCat.get(g.category)!, ownerSet]) {
        s.total++;
        if (g.invitationSentAt !== undefined) {
          s.sent++;
          s.invitationAccepted++;
        }
        if (latest === "delivered" || latest === "read") s.invitationDelivered++;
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
      byAssignee: owners.map((a) => ({ assigneeId: a._id, name: a.name, ...byOwner.get(a._id)! })),
      unassigned,
      unreadConversations: conversations.filter((c) => c.unreadCount > 0).length,
      testMode: isTestModeOn(settings?.testMode),
      account: await accountState(ctx),
    };
  },
});
