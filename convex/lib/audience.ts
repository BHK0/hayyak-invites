// Pure audience selection for campaigns.
export type AudienceKind = "all" | "category" | "notSent" | "noAnswer" | "confirmed" | "declined" | "test" | "failed";
export type Audience = { kind: AudienceKind; category?: string; campaignId?: string };
export type AudienceGuest = {
  category: string;
  rsvp: "none" | "confirmed" | "declined";
  invitationSentAt?: number;
  isTest: boolean;
};

export function matchesAudience(g: AudienceGuest, a: Audience): boolean {
  switch (a.kind) {
    case "all":
      return true;
    case "category":
      return g.category === a.category;
    case "notSent":
      return g.invitationSentAt === undefined;
    case "noAnswer":
      return g.rsvp === "none";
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
