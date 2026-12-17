// What the dashboard, the guest chips and the inbox chips show, computed from plain rows. Pure: the
// server queries and the web app (which keeps its own synced copy of the rows, see sync.ts) use the
// same functions, so the numbers are the same wherever they are computed.
import { CATEGORIES } from "./categories";

export type CountSet = {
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

type Owner = { _id: string; name: string };
type StatGuest = {
  _id: string;
  isTest: boolean;
  category: string;
  assigneeId?: string;
  invitationSentAt?: number;
  rsvp?: string;
  /** The latest real invitation is delivered or read. */
  liveDelivered: boolean;
};

/** The dashboard's counts (test guests left out). */
export function dashboardStats(all: StatGuest[], owners: Owner[]) {
  const guests = all.filter((g) => !g.isTest);
  const totals = empty();
  const byCat = new Map<string, CountSet>(CATEGORIES.map((c) => [c, empty()]));
  const byOwner = new Map<string, CountSet>(owners.map((a) => [a._id, empty()]));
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
      if (g.liveDelivered) s.invitationDelivered++;
      if (g.rsvp === "confirmed") s.confirmed++;
      else if (g.rsvp === "declined") s.declined++;
      else s.noAnswer++;
    }
  }
  return {
    totals,
    byCategory: [...byCat.entries()].map(([category, c]) => ({ category, ...c })),
    byAssignee: owners.map((a) => ({ assigneeId: a._id, name: a.name, ...byOwner.get(a._id)! })),
    unassigned,
  };
}

/** The guest list's chip counts for the rows a search leaves (test guests counted apart). */
export function guestCounts(rows: Array<{ isTest: boolean; category: string; assigneeId?: string }>, owners: Owner[]) {
  const real = rows.filter((g) => !g.isTest);
  return {
    total: real.length,
    byCategory: CATEGORIES.map((category) => ({ category, count: real.filter((g) => g.category === category).length })),
    byAssignee: owners.map((a) => ({ assigneeId: a._id, name: a.name, count: real.filter((g) => g.assigneeId === a._id).length })),
    unassigned: real.filter((g) => !g.assigneeId).length,
    testGuests: rows.length - real.length,
  };
}

export type InboxChip = {
  kind: "all" | "unread" | "mine" | "category" | "assignee";
  category?: string;
  assigneeId?: string;
  name?: string;
  count: number;
};

/**
 * WhatsApp-style chips: all, unread, [mine: staff linked to an owner], each category with at least one
 * conversation (fixed order), [admin: every OTHER owner]. Inbox accounts get all, unread and categories.
 */
export function inboxChips(
  rows: Array<{ unreadCount: number; guestCategory?: string; assigneeId?: string }>,
  me: { role: string; mine: { id: string; name: string } | null },
  owners: Owner[],
): InboxChip[] {
  const chips: InboxChip[] = [
    { kind: "all", count: rows.length },
    { kind: "unread", count: rows.filter((c) => c.unreadCount > 0).length },
  ];
  const staff = me.role !== "inbox";
  if (staff && me.mine) {
    const mine = me.mine;
    chips.push({ kind: "mine", assigneeId: mine.id, name: mine.name, count: rows.filter((c) => c.assigneeId === mine.id).length });
  }
  for (const category of CATEGORIES) {
    const n = rows.filter((c) => c.guestCategory === category).length;
    if (n > 0) chips.push({ kind: "category", category, count: n });
  }
  if (me.role === "admin") {
    for (const a of owners) {
      if (me.mine && a._id === me.mine.id) continue;
      chips.push({ kind: "assignee", assigneeId: a._id, name: a.name, count: rows.filter((c) => c.assigneeId === a._id).length });
    }
  }
  return chips;
}
