// Stored ticks: what the guest list, dashboard and chat list show for the latest messages, kept on the
// guest and conversation rows so those live queries never read message history.
//
// Every value here is recomputed from the messages of ONE phone after a write that can change it
// (syncPhoneTicks). A row without a stored value (or a guest tick computed for another number) is
// computed on the fly by the same functions, so the result never depends on the stored copy being there.
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

export type InvitationDelivery = "none" | "sending" | "sent" | "delivered" | "read" | "failed" | "uncertain";

type Newest = { id: Id<"messages">; at: number };
export type InviteTick = {
  phone: string;
  delivery: InvitationDelivery;
  liveDelivered: boolean;
  latestId?: Id<"messages">;
  liveId?: Id<"messages">;
  newest?: Newest;
};
export type ConversationTick = { direction?: "in" | "out"; status?: Doc<"messages">["status"]; messageId?: Id<"messages">; newest?: Newest };

const newestOf = (newestFirst: Doc<"messages">[]): Newest | undefined =>
  newestFirst[0] ? { id: newestFirst[0]._id, at: newestFirst[0].createdAt } : undefined;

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
  const rows = await ctx.db
    .query("templates")
    .withIndex("by_purpose", (q) => q.eq("purpose", "invitation"))
    .collect();
  return new Set<string>(rows.map((t) => t._id));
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
  const tick: InviteTick = { phone, delivery: deliveryOf(latest?.status), liveDelivered: live?.status === "delivered" || live?.status === "read" };
  if (latest) tick.latestId = latest._id;
  if (live) tick.liveId = live._id;
  // Only outgoing templates can move this tick: the newest of them is what it was computed from.
  const newest = newestOf(newestFirst.filter((m) => m.direction === "out" && !!m.templateId));
  if (newest) tick.newest = newest;
  return tick;
}

/**
 * The chat-list ticks from a conversation's messages, newest first. Pure. WhatsApp's way: ticks before a
 * message we sent; a line that says "reacted with…" carries none; a reaction that was taken off or did not
 * go out is skipped, since the line shows the message before it.
 */
export function conversationTickFrom(newestFirst: Doc<"messages">[]): ConversationTick {
  const top = newestFirst[0];
  const reacted = top?.kind === "reaction" && top.body !== "" && top.status !== "failed" && top.status !== "blocked";
  const last = reacted ? undefined : newestFirst.slice(0, CHAT_LINE).find((m) => m.kind !== "reaction");
  const tick: ConversationTick = {};
  if (last) {
    tick.direction = last.direction;
    tick.status = last.status;
    tick.messageId = last._id;
  }
  const newest = newestOf(newestFirst);
  if (newest) tick.newest = newest;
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

/** Was this message among the ones the stored tick was computed from? */
function covered(newest: Newest | undefined, m: Doc<"messages">) {
  return !!newest && (newest.id === m._id || m.createdAt < newest.at);
}

/**
 * After a status update of ONE message (`before` = the message as it was; `next` = its new status):
 * move the stored ticks from that message alone, without reading the number's history. Whenever the
 * stored ticks cannot prove the answer (no ids yet, a newer message, a reaction, a status that leaves
 * or enters what the ticks count), it falls back to syncPhoneTicks.
 */
export async function syncTicksForStatus(
  ctx: MutationCtx,
  before: Doc<"messages">,
  next: Doc<"messages">["status"],
  opts: { guests: boolean },
) {
  const full = () => syncPhoneTicks(ctx, before.phone, { guests: opts.guests });
  if (before.kind === "reaction" || next === "blocked" || next === "received" || before.status === "blocked") return await full();
  const conv = await ctx.db
    .query("conversations")
    .withIndex("by_phone", (q) => q.eq("phone", before.phone))
    .unique();
  const patches: Array<() => Promise<void>> = [];
  if (conv) {
    const t = conv.tick;
    if (!t || !covered(t.newest, before)) return await full();
    if (t.messageId === before._id && t.status !== next) {
      const tick = { ...t, status: next };
      patches.push(() => ctx.db.patch(conv._id, { tick }));
    }
  }
  if (opts.guests) {
    const guests = await ctx.db
      .query("guests")
      .withIndex("by_phone", (q) => q.eq("phone", before.phone))
      .collect();
    for (const g of guests) {
      const t = g.inviteTick;
      if (!t || t.phone !== g.phone || !covered(t.newest, before)) return await full();
      // Not counted before (not live) and counted now, or the other way: compute again.
      if (LIVE_STATUSES.has(before.status) !== LIVE_STATUSES.has(next)) return await full();
      const tick = { ...t };
      if (t.latestId === before._id) tick.delivery = deliveryOf(next);
      if (t.liveId === before._id) tick.liveDelivered = next === "delivered" || next === "read";
      if (!sameTick(t, tick)) patches.push(() => ctx.db.patch(g._id, { inviteTick: tick }));
    }
  }
  for (const p of patches) await p();
}
