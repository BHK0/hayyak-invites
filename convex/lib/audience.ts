// Pure audience selection for campaigns.
export type AudienceKind = "all" | "category" | "notSent" | "noAnswer" | "invitedNoAnswer" | "confirmed" | "declined" | "test" | "failed";
export type Audience = {
  kind: AudienceKind;
  /** kind "category", older campaigns: the one category */
  category?: string;
  /** kind "category": the chosen categories (one or more) */
  categories?: string[];
  /** kind "category": leave out the guests who answered that they will not come */
  excludeDeclined?: boolean;
  /** kind "category": only the guests who have not answered yet (neither confirmed nor declined) */
  onlyNoAnswer?: boolean;
  campaignId?: string;
};
export type AudienceGuest = {
  category: string;
  rsvp: "none" | "confirmed" | "declined";
  invitationSentAt?: number;
  isTest: boolean;
};

/** The categories of a "category" audience, whichever way it was stored. */
export function audienceCategories(a: Pick<Audience, "category" | "categories">): string[] {
  if (a.categories?.length) return [...new Set(a.categories)];
  return a.category ? [a.category] : [];
}

export function matchesAudience(g: AudienceGuest, a: Audience): boolean {
  switch (a.kind) {
    case "all":
      return true;
    case "category":
      return (
        audienceCategories(a).includes(g.category) &&
        !(a.excludeDeclined && g.rsvp === "declined") &&
        !(a.onlyNoAnswer && g.rsvp !== "none")
      );
    case "notSent":
      return g.invitationSentAt === undefined;
    case "noAnswer":
      return g.rsvp === "none";
    case "invitedNoAnswer":
      return g.invitationSentAt !== undefined && g.rsvp === "none";
    case "confirmed":
      return g.rsvp === "confirmed";
    case "declined":
      return g.rsvp === "declined";
    case "failed":
      // Chosen from campaign rows, not from the guest alone (campaigns.selectRecipients).
      return false;
    case "test":
      // Not a group of real guests: in test mode the recipients are the test numbers whatever the group.
      return false;
  }
}
