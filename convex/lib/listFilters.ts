// Search and filter rules of the guest list and the chat list. Pure: the server queries and the web app
// use the same functions, so the app can subscribe to ONE unfiltered list and filter it as the user types
// (a new search no longer re-reads every row on the server).

/** Does a guest match the search box (name, greeting, notes, or 3+ digits of the number)? */
export function guestMatchesSearch(g: { name: string; greetingName?: string; notes?: string; phone: string }, search: string | undefined): boolean {
  const s = (search ?? "").trim();
  if (!s) return true;
  const digits = s.replace(/\D/g, "");
  return (
    g.name.includes(s) ||
    (g.greetingName ?? "").includes(s) ||
    (g.notes ?? "").includes(s) ||
    (digits.length >= 3 && (g.phone.includes(digits) || ("0" + g.phone.slice(3)).includes(digits)))
  );
}

export type GuestListFilter = { search?: string; category?: string; rsvp?: string; assigneeId?: string };

/** The guest list's filters on rows already in list order. */
export function filterGuests<G extends { name: string; greetingName?: string; notes?: string; phone: string; category: string; rsvp: string; isTest: boolean; assigneeId?: string }>(
  rows: G[],
  f: GuestListFilter,
): G[] {
  return rows.filter(
    (g) =>
      (!f.category || g.category === f.category) &&
      (!f.rsvp || g.rsvp === f.rsvp) &&
      // owner filters cover real guests only (test guests never have an owner)
      (!f.assigneeId || (!g.isTest && (f.assigneeId === "none" ? !g.assigneeId : g.assigneeId === f.assigneeId))) &&
      guestMatchesSearch(g, f.search),
  );
}

export type ChatListFilter =
  | { kind: "all" }
  | { kind: "unread" }
  | { kind: "mine" }
  | { kind: "category"; category: string }
  | { kind: "assignee"; assigneeId: string };

/** The chat list's chip filter and search box. `mine` is the caller's own owner (null when not linked). */
export function filterChats<C extends { guestName?: string; profileName?: string; lastPreview: string; phone: string; unreadCount: number; guestCategory?: string; assigneeId?: string }>(
  rows: C[],
  search: string | undefined,
  filter: ChatListFilter | undefined,
  mine: string | null,
): C[] {
  let out = rows;
  if (filter?.kind === "unread") out = out.filter((c) => c.unreadCount > 0);
  if (filter?.kind === "category") out = out.filter((c) => c.guestCategory === filter.category);
  if (filter?.kind === "mine") out = mine ? out.filter((c) => c.assigneeId === mine) : [];
  if (filter?.kind === "assignee") out = out.filter((c) => c.assigneeId === filter.assigneeId);
  const s = (search ?? "").trim();
  if (s) {
    const digits = s.replace(/\D/g, "");
    out = out.filter(
      (c) =>
        (c.guestName ?? "").includes(s) ||
        (c.profileName ?? "").includes(s) ||
        c.lastPreview.includes(s) ||
        (digits.length >= 3 && (c.phone.includes(digits) || ("0" + c.phone.slice(3)).includes(digits))),
    );
  }
  return out;
}
