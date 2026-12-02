// UI-side types. They follow the contract; the Convex adapter in
// src/backend/convexBackend.tsx maps the server's shapes onto these.

export type Role = "admin" | "member";
export type Rsvp = "none" | "confirmed" | "declined";
export type RsvpSource = "button" | "manual" | "import";

export type Me =
  | { status: "signedIn"; email: string; role: Role }
  | { status: "notAllowed"; email?: string }
  | { status: "signedOut" };

export interface Guest {
  _id: string;
  name: string;
  phone: string; // 9665XXXXXXXX
  category: string;
  greetingName?: string;
  notes?: string;
  rsvp: Rsvp;
  rsvpAt?: number;
  rsvpSource?: RsvpSource;
  invitationSentAt?: number;
  isTest: boolean;
  conversationId?: string;
}

export interface GuestInput {
  name: string;
  phone: string; // 9665XXXXXXXX
  category: string;
  greetingName?: string;
  notes?: string;
  rsvp: Rsvp;
}

export interface CountSet {
  total: number;
  sent: number;
  confirmed: number;
  declined: number;
  noAnswer: number;
}

export interface Dashboard {
  totals: CountSet;
  byCategory: Array<CountSet & { category: string }>;
  unreadConversations: number;
  testMode: boolean;
}

export type ButtonAction = "confirm" | "decline" | "none";
export type TemplatePurpose = "invitation" | "rsvp" | "reminder" | "custom";
export type TemplateStatus = "draft" | "PENDING" | "APPROVED" | "REJECTED" | "PAUSED" | "DISABLED";
export type MetaCategory = "MARKETING" | "UTILITY";

export interface TemplateButton {
  text: string;
  action: ButtonAction;
}

export interface Template {
  _id: string;
  name: string;
  language: string;
  metaCategory: MetaCategory;
  purpose: TemplatePurpose;
  bodyText: string;
  exampleName: string;
  buttons: TemplateButton[];
  status: TemplateStatus;
  rejectedReason?: string;
  lastSyncedAt?: number;
  /** Meta's quality rating, when it has one. */
  quality?: string; // GREEN / YELLOW / RED / UNKNOWN
  /** Set when Meta moves (or will move) the template to another category; it changes the price. */
  categoryChange?: { from?: string; to: string; at?: number; effectiveAt?: number; pending: boolean };
  /** Meta's raw status when it says more than `status` (FLAGGED, IN_APPEAL, LOCKED…). */
  metaStatusRaw?: string;
}

export interface TemplateInput {
  id?: string;
  name: string;
  metaCategory: MetaCategory;
  purpose: TemplatePurpose;
  bodyText: string;
  exampleName: string;
  buttons: TemplateButton[];
}

export type AudienceKind = "all" | "category" | "notSent" | "noAnswer" | "confirmed" | "declined";
export interface Audience {
  kind: AudienceKind;
  category?: string;
}

export type CampaignStatus = "queued" | "running" | "paused" | "done";
export type RecipientStatus =
  | "queued"
  | "sending"
  | "sent"
  | "delivered"
  | "read"
  | "failed"
  | "blocked";

export interface RecipientCounts {
  total: number;
  queued: number;
  sending: number;
  sent: number;
  delivered: number;
  read: number;
  failed: number;
  blocked: number;
}

export interface Campaign {
  _id: string;
  templateId: string;
  templateName: string;
  purpose: TemplatePurpose;
  audience: Audience;
  status: CampaignStatus;
  counts: RecipientCounts;
  createdBy: string;
  createdAt: number;
  testMode: boolean;
  pausedReason?: string;
  /** Recipients stuck in "sending" long enough to be uncertain. */
  uncertain?: number;
  skippedAlreadySent?: number;
}

export interface Recipient {
  _id: string;
  guestId: string;
  name: string;
  phone: string;
  status: RecipientStatus;
  /** In "sending" for too long: may or may not have reached Meta. */
  uncertain?: boolean;
  messageId?: string;
  errorCode?: string | number;
  errorMessage?: string;
  updatedAt?: number;
}

export interface CampaignPreview {
  count: number;
  /** How many real guests the audience has (differs from count in test mode). */
  audienceCount?: number;
  alreadySent: number;
  testModeLimited: boolean;
  samples: Array<{ name: string; phone: string; body: string }>;
  buttons: string[];
}

export interface Conversation {
  _id: string;
  phone: string;
  guestId?: string;
  guestName?: string;
  profileName?: string;
  lastInboundAt?: number;
  lastMessageAt?: number;
  lastPreview?: string;
  unreadCount: number;
  guestIsTest?: boolean;
}

export type MessageStatus =
  | "queued"
  | "sent"
  | "delivered"
  | "read"
  | "failed"
  | "blocked"
  | "received";
export type MessageKind = "text" | "template" | "button" | "interactive" | "media" | "other";

export interface Message {
  _id: string;
  direction: "in" | "out";
  kind: MessageKind;
  body: string;
  buttons?: string[];
  status: MessageStatus;
  errorCode?: string | number;
  errorMessage?: string;
  sentByEmail?: string;
  createdAt: number;
}

export interface Settings {
  testMode: boolean;
  testRecipientMasked?: string;
  autoReplyEnabled: boolean;
  autoReplyConfirmText: string;
  autoReplyDeclineText: string;
  /** WhatsApp number status, polled from Meta every 30 minutes (null until the first poll). */
  phone?: {
    verifiedName?: string;
    nameStatus?: string;
    qualityRating?: string;
    checkedAt?: number;
    error?: string;
  } | null;
}

export interface AllowedEmail {
  _id?: string;
  email: string;
  role: Role;
  permanent: boolean;
  addedBy?: string;
  addedAt?: number;
}

export interface AuditEntry {
  _id: string;
  at: number;
  actorEmail: string;
  action: string;
  detail?: string;
}

export interface SheetStatus {
  configured: boolean;
  mirrorEnabled: boolean;
  mirrorDirty: boolean;
  lastMirrorAt?: number;
  lastMirrorError?: string;
  importedAt?: number;
  guestCount: number;
}

export interface ImportResult {
  created: number;
  replaced?: number;
  skippedRows: number[];
  skipped?: Array<{ row: number; reason: string }>;
}
export interface DryRunResult {
  changedCells: number;
  rows: number;
}

/** One step in a sent message's life, as Meta reported it. */
export type MessageEventStatus =
  | "queued"
  | "blocked"
  | "failed"
  | "api_accepted"
  | "api_error"
  | "api_uncertain"
  | "sent"
  | "delivered"
  | "read"
  | "played";
export interface MessageEvent {
  status: MessageEventStatus | string;
  at: number;
  errorCode?: string | number;
  errorTitle?: string;
  errorMessage?: string;
  errorDetails?: string;
  /** Meta's pacing state on send: accepted, held_for_quality_assessment, paused. */
  sendState?: string;
  pricingCategory?: string;
  billable?: boolean;
}

/** What any single send (test send, reply, template to one person) returns. */
export interface SendOutcome {
  status: "sent" | "failed" | "blocked" | "uncertain";
  errorCode?: string | number;
  errorMessage?: string;
  rateLimited?: boolean;
}

export type Severity = "info" | "warning" | "critical";
export interface AccountEvent {
  _id: string;
  at: number;
  kind: string;
  title: string;
  detail?: string;
  severity: Severity;
}
