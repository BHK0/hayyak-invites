import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { internal } from "./_generated/api";
import { invitationTemplateIds, syncPhoneTicks } from "./lib/ticks";

const BATCH = 25;

/**
 * Recompute every stored tick (lib/ticks.ts), a batch per run: conversations, then guests.
 * Scheduled when a template's purpose changes; run by hand once after deploying the stored ticks:
 *   npx convex run ticks:backfill '{}'
 */
export const backfill = internalMutation({
  args: { phase: v.optional(v.union(v.literal("conversations"), v.literal("guests"))), cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, { phase = "conversations", cursor = null }) => {
    const invitation = await invitationTemplateIds(ctx);
    const page =
      phase === "conversations"
        ? await ctx.db.query("conversations").paginate({ cursor, numItems: BATCH })
        : await ctx.db.query("guests").paginate({ cursor, numItems: BATCH });
    for (const row of page.page) await syncPhoneTicks(ctx, row.phone, { invitation });
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.ticks.backfill, { phase, cursor: page.continueCursor });
    } else if (phase === "conversations") {
      await ctx.scheduler.runAfter(0, internal.ticks.backfill, { phase: "guests", cursor: null });
    }
    return { phase, rows: page.page.length, done: page.isDone };
  },
});
