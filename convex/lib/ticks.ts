// Stored ticks: what the guest list, dashboard and chat list show for the latest messages, kept on the
// guest and conversation rows so those live queries never read message history.
//
// Every value here is recomputed from the messages of ONE phone after a write that can change it
// (syncPhoneTicks). A row without a stored value (or a guest tick computed for another number) is
// computed on the fly by the same functions, so the result never depends on the stored copy being there.
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

export type InvitationDelivery = "none" | "sending" | "sent" | "delivered" | "read" | "failed" | "uncertain";

export type InviteTick = { phone: string; delivery: InvitationDelivery; liveDelivered: boolean };
export type ConversationTick = { direction?: "in" | "out"; status?: Doc<"messages">["status"] };

/** Map a message status to the guest list's invitation delivery state. Pure. */
export function deliveryOf(status: Doc<"messages">["status"] | undefined): InvitationDelivery {
  switch (status) {
    case undefined:
    case "blocked":
    case "received":
      return "none";
    case "queued":
    case "dispatching":
      return "sending";
    default:
      return status;
  }
}

/** The dashboard counts the latest real invitation in one of these states. */
const LIVE_STATUSES = new Set<string>(["sent", "delivered", "read", "failed", "uncertain", "dispatching", "queued"]);
/** How far back the guest list looked for the latest invitation. */
const HISTORY = 50;
/** How far back the chat list looked for its last line. */
const CHAT_LINE = 8;

export async function invitationTemplateIds(ctx: QueryCtx): Promise<Set<string>> {
  return new Set<string>((await ctx.db.query("templates").collect()).filter((t) => t.purpose === "invitation").map((t) => t._id));
}

async function latestMessages(ctx: QueryCtx, phone: string, n: number) {
  return await ctx.db
    .query("messages")
    .withIndex("by_phone", (q) => q.eq("phone", phone))
    .order("desc")
    .take(n);
}

/** Invitation delivery from a number's messages, newest first. Pure. */
export function inviteTickFrom(phone: string, newestFirst: Doc<"messages">[], invitation: Set<string>): InviteTick {
  const isInvitation = (m: Doc<"messages">) => m.direction === "out" && !!m.templateId && invitation.has(m.templateId);
  // Guest list: the latest invitation that was not blocked (test sends included, as before).
  const latest = newestFirst.find((m) => isInvitation(m) && m.status !== "blocked");
  // Dashboard: the latest real (non-test) invitation in a live state.
  const live = newestFirst.find((m) => isInvitation(m) && !m.isTest && LIVE_STATUSES.has(m.status));
  return { phone, delivery: deliveryOf(latest?.status), liveDelivered: live?.status === "delivered" || live?.status === "read" };
}

/**
 * The chat-list ticks from a conversation's messages, newest first. Pure. WhatsApp's way: ticks before a
 * message we sent; a line that says "reacted with…" carries none; a reaction that was taken off or did not
 * go out is skipped, since the line shows the message before it.
 */
export function conversationTickFrom(newestFirst: Doc<"messages">[]): ConversationTick {
  const newest = newestFirst[0];
  const reacted = newest?.kind === "reaction" && newest.body !== "" && newest.status !== "failed" && newest.status !== "blocked";
  const last = reacted ? undefined : newestFirst.slice(0, CHAT_LINE).find((m) => m.kind !== "reaction");
  const tick: ConversationTick = {};
  if (last) {
    tick.direction = last.direction;
    tick.status = last.status;
  }
  return tick;
}

/** A guest's invitation tick: the stored one when it is for the guest's current number, else computed. */
export async function guestInviteTick(ctx: QueryCtx, g: Doc<"guests">, invitation: () => Promise<Set<string>>): Promise<InviteTick> {
  if (g.inviteTick && g.inviteTick.phone === g.phone) return g.inviteTick;
  const inv = await invitation();
  if (inv.size === 0) return { phone: g.phone, delivery: "none", liveDelivered: false };
  return inviteTickFrom(g.phone, await latestMessages(ctx, g.phone, HISTORY), inv);
}

/** A conversation's chat-list tick: stored, else computed. */
export async function conversationTick(ctx: QueryCtx, c: Doc<"conversations">): Promise<ConversationTick> {
  if (c.tick) return c.tick;
  const rows = await ctx.db
    .query("messages")
    .withIndex("by_conversation", (q) => q.eq("conversationId", c._id))
    .order("desc")
    .take(CHAT_LINE);
  return conversationTickFrom(rows);
}

const sameTick = (a: object | undefined, b: object) => JSON.stringify(a ?? null) === JSON.stringify(b);

/**
 * Recompute and store the ticks of one number's conversation and guest(s). Call after a message write.
 * `guests: false` (a message that is not an outgoing template: an incoming message, a chat text, a file,
 * a reaction) only updates the chat line: such a message cannot change the invitation tick.
 */
export async function syncPhoneTicks(ctx: MutationCtx, phone: string, opts: { guests?: boolean; invitation?: Set<string> } = {}) {
  const conv = await ctx.db
    .query("conversations")
    .withIndex("by_phone", (q) => q.eq("phone", phone))
    .unique();
  if (opts.guests === false) {
    if (!conv) return;
    const rows = await ctx.db
      .query("messages")
      .withIndex("by_conversation", (q) => q.eq("conversationId", conv._id))
      .order("desc")
      .take(CHAT_LINE);
    const tick = conversationTickFrom(rows);
    if (!sameTick(conv.tick, tick)) await ctx.db.patch(conv._id, { tick });
    return;
  }
  const rows = await latestMessages(ctx, phone, HISTORY);
  if (conv) {
    const tick = conversationTickFrom(rows.filter((m) => m.conversationId === conv._id));
    if (!sameTick(conv.tick, tick)) await ctx.db.patch(conv._id, { tick });
  }
  const guests = await ctx.db
    .query("guests")
    .withIndex("by_phone", (q) => q.eq("phone", phone))
    .collect();
  if (guests.length === 0) return;
  const tick = inviteTickFrom(phone, rows, opts.invitation ?? (await invitationTemplateIds(ctx)));
  for (const g of guests) if (!sameTick(g.inviteTick, tick)) await ctx.db.patch(g._id, { inviteTick: tick });
}
