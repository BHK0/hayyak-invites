// One-off repairs the lead runs from the CLI. Internal only.
import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { refreshInvitationMark } from "./lib/invitationMark";
import { refreshSentMarks } from "./lib/sentMarks";
import { markMirrorDirty } from "./lib/store";

/**
 * Clear `invitationSentAt` on guests whose ONLY accepted invitation messages were test sends
 * (a test-mode campaign, a single test send, or a message flagged isTest). A guest with no accepted
 * invitation message at all (e.g. the value came from the sheet import) is NOT touched, and nothing
 * but `invitationSentAt` is ever written. Run with {"dryRun": true} first.
 *   npx convex run maintenance:clearTestInvitations '{"dryRun":true}'
 */
export const clearTestInvitations = internalMutation({
  args: { dryRun: v.optional(v.boolean()) },
  handler: async (ctx, { dryRun }) => {
    const invitationTemplates = new Set(
      (await ctx.db.query("templates").collect()).filter((t) => t.purpose === "invitation").map((t) => t._id as string),
    );
    const campaigns = new Map<Id<"campaigns">, Doc<"campaigns"> | null>();
    const isTestMessage = async (m: Doc<"messages">) => {
      if (m.isTest) return true;
      if (m.campaignId) {
        if (!campaigns.has(m.campaignId)) campaigns.set(m.campaignId, await ctx.db.get(m.campaignId));
        return campaigns.get(m.campaignId)?.testMode === true;
      }
      return false; // a manual message without the flag cannot be proven to be a test
    };
    const accepted = (m: Doc<"messages">) =>
      m.status === "sent" || m.status === "delivered" || m.status === "read" || (m.status === "failed" && !!m.waMessageId);

    let cleared = 0;
    let keptReal = 0;
    let keptNoMessages = 0;
    for (const g of await ctx.db.query("guests").collect()) {
      if (g.invitationSentAt === undefined) continue;
      const msgs = (
        await ctx.db
          .query("messages")
          .withIndex("by_phone", (q) => q.eq("phone", g.phone))
          .collect()
      ).filter((m) => m.direction === "out" && m.templateId && invitationTemplates.has(m.templateId) && accepted(m));
      if (msgs.length === 0) {
        keptNoMessages++;
        continue;
      }
      let allTest = true;
      for (const m of msgs) if (!(await isTestMessage(m))) allTest = false;
      if (!allTest) {
        keptReal++;
        continue;
      }
      if (!dryRun) await ctx.db.patch(g._id, { invitationSentAt: undefined });
      cleared++;
    }
    return { dryRun: !!dryRun, cleared, keptReal, keptNoMessages };
  },
});

/**
 * Bring every guest's "invitation sent" mark in line with what WhatsApp finally reported
 * (cleared when all real invitations to the guest failed). The sheet follows through the mirror.
 *   npx convex run maintenance:refreshInvitationMarks '{"dryRun":true}'
 */
export const refreshInvitationMarks = internalMutation({
  args: { dryRun: v.boolean() },
  handler: async (ctx, { dryRun }) => {
    const now = Date.now();
    let cleared = 0;
    let set = 0;
    for (const g of await ctx.db.query("guests").collect()) {
      const before = g.invitationSentAt;
      if (!(await refreshInvitationMark(ctx, g, now))) continue;
      if (before !== undefined) cleared++;
      else set++;
      // a dry run only counts: put the value back
      if (dryRun) await ctx.db.patch(g._id, { invitationSentAt: before, updatedAt: g.updatedAt });
    }
    if (!dryRun && cleared + set > 0) await markMirrorDirty(ctx);
    return { dryRun, cleared, set };
  },
});

/**
 * Bring every guest's marks for the two later message types («تم إرسال التأكيد», «تم إرسال التذكير»)
 * in line with what WhatsApp reported. The sheet follows through the mirror.
 *   npx convex run maintenance:refreshSentMarksAll
 */
export const refreshSentMarksAll = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    let changed = 0;
    for (const g of await ctx.db.query("guests").collect()) if (await refreshSentMarks(ctx, g, now)) changed++;
    if (changed > 0) await markMirrorDirty(ctx);
    return { changed };
  },
});
