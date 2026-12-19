// UI-side types. They follow the contract; the Convex adapter in
// src/backend/convexBackend.tsx maps the server's shapes onto these.
import type { InviteDetails, TemplateCard } from "../../convex/lib/templates";

/** admin: everything; member: helper; inbox: only the conversations of the guests its owner looks after. */
export type Role = "admin" | "member" | "inbox";

/** One of the four organisers who look after ("مسؤول عن") a share of the guests. */
export interface Assignee {
  _id: string;
  name: string;
  /** the allowed email linked to this owner, if any */
  email?: string;
  guestCount: number;
}
export type Rsvp = "none" | "confirmed" | "declined";
export type RsvpSource = "button" | "manual" | "import";

export type Me =
  | { status: "signedIn"; email: string; role: Role; assignee?: { _id: string; name: string } | null }
  | { status: "notAllowed"; email?: string }
  | { status: "signedOut" };

export interface Guest {
  flowAnswers?: string;
  flowAnsweredAt?: number;
  inviteDetails?: InviteDetails;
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
  /** How far the latest invitation got. */
  delivery?: InviteDelivery;
  /** the organiser who looks after this guest */
  assigneeId?: string;
  assigneeName?: string;
  isTest: boolean;
  conversationId?: string;
}

export type InviteDelivery = "none" | "sending" | "sent" | "delivered" | "read" | "failed" | "uncertain";

/** Guest counts with one convention: the test guest is never in total/byCategory. */
export interface GuestCounts {
  total: number;
  byCategory: Array<{ category: string; count: number }>;
  /** per owner (readable by all staff, unlike the owners list in settings) */
  byAssignee?: Array<{ assigneeId: string; name: string; count: number }>;
  testGuests: number;
}

export interface GuestInput {
  inviteDetails?: InviteDetails;
  /** owner, or null for none */
  assigneeId?: string | null;
  name: string;
  phone: string; // 9665XXXXXXXX
  category: string;
  greetingName?: string;
  notes?: string;
  rsvp: Rsvp;
}

export interface CountSet {
  total: number;
  /** Invitation accepted by WhatsApp. */
  sent: number;
  /** Invitation reached the guest's phone (delivered or read). */
  delivered?: number;
  confirmed: number;
  declined: number;
  noAnswer: number;
}

export interface Dashboard {
  totals: CountSet;
  byCategory: Array<CountSet & { category: string }>;
  byAssignee?: Array<CountSet & { assigneeId: string; name: string }>;
  unreadConversations: number;
  testMode: boolean;
}

export type ButtonAction = "confirm" | "decline" | "none";
export type TemplatePurpose = "invitation" | "rsvp" | "reminder" | "custom";
export type TemplateStatus = "draft" | "PENDING" | "APPROVED" | "REJECTED" | "PAUSED" | "DISABLED";
export type MetaCategory = "MARKETING" | "UTILITY";

export type ButtonType = "QUICK_REPLY" | "URL" | "PHONE_NUMBER" | "COPY_CODE" | "FLOW";
export interface TemplateButton {
  flowId?: string;
  flowScreen?: string;
  text: string;
  /** only a quick reply records an answer; every other kind is "none" */
  action: ButtonAction;
  /** absent = a quick reply */
  type?: ButtonType;
  url?: string;
  phone?: string;
  code?: string;
}

export type HeaderFormat = "TEXT" | "IMAGE" | "VIDEO" | "DOCUMENT" | "LOCATION";
export interface TemplateLocation {
  latitude: number;
  longitude: number;
  name?: string;
  address?: string;
}
/** The part above the body: a line of text, a picture, a video, a file or a place. */
export interface TemplateHeader {
  format: HeaderFormat;
  text?: string;
  storageId?: string;
  mime?: string;
  filename?: string;
  size?: number;
  location?: TemplateLocation;
}

export interface Template {
  importReview?: boolean;
  ttlSeconds?: number;
  cards?: TemplateCard[];
  cardUrls?: (string | null)[];
  editFrom?: "APPROVED" | "PAUSED" | "REJECTED";
  _id: string;
  /** Arabic title shown to the organiser. */
  title?: string;
  /** Meta's system name (latin); only shown as a small detail on the template's own page. */
  name: string;
  language: string;
  metaCategory: MetaCategory;
  purpose: TemplatePurpose;
  bodyText: string;
  exampleName: string;
  buttons: TemplateButton[];
  header?: TemplateHeader;
  /** the header's picture, video or file, to show */
  headerUrl?: string | null;
  footer?: string;
  status: TemplateStatus;
  rejectedReason?: string;
  lastSyncedAt?: number;
  /** Meta's quality rating, when it has one. */
  quality?: string; // GREEN / YELLOW / RED / UNKNOWN
  /** The category Meta charges today (may differ from the one requested). */
  effectiveCategory?: string;
  /** Set when Meta moves (or will move) the template to another category; it changes the price. */
  categoryChange?: { from?: string; to: string; at?: number; effectiveAt?: number; pending: boolean };
  /** Meta's raw status when it says more than `status` (FLAGGED, IN_APPEAL, LOCKED…). */
  metaStatusRaw?: string;
  /** WhatsApp approved a different text, which the app adopted; true until an admin acknowledges it. */
  contentChangePending?: boolean;
  contentChangedAt?: number;
  contentRevision?: number;
  /** WhatsApp changed the quick-reply buttons: nothing is sent with this template until an admin confirms each one */
  buttonsPending?: {
    labels: string[] | null;
    /** the same buttons with their kinds and targets */
    buttons?: (Omit<TemplateButton, "action"> & { type: ButtonType })[];
    reason: "changed" | "unreadable" | "verify";
  } | null;
  /** any non-null reason: the template cannot be sent right now (campaign, manual or test) */
  sendBlocked?: { reason: SendBlockedReason | null } | null;
}

export type SendBlockedReason = "buttons_changed" | "buttons_unreadable" | "verifying" | "content_ack";

export interface TemplateInput {
  language?: string;
  ttlSeconds?: number;
  cards?: TemplateCard[];
  id?: string;
  title?: string;
  name: string;
  metaCategory: MetaCategory;
  purpose: TemplatePurpose;
  bodyText: string;
  exampleName: string;
  buttons: TemplateButton[];
  header?: TemplateHeader;
  footer?: string;
}

export type AudienceKind = "all" | "category" | "notSent" | "noAnswer" | "invitedNoAnswer" | "confirmed" | "declined" | "test" | "failed";
export interface Audience {
  kind: AudienceKind;
  /** kind "category", older campaigns: the one category */
  category?: string;
  /** kind "category": the chosen categories (one or more) */
  categories?: string[];
  /** kind "category": leave out the guests who answered that they will not come */
  excludeDeclined?: boolean;
  /** kind "category": only the guests who have not answered yet (neither confirmed nor declined) */
  onlyNoAnswer?: boolean;
  /** kind "failed": only the guests whose send failed in this campaign (all campaigns when absent) */
  campaignId?: string;
}

export type CampaignStatus = "queued" | "running" | "paused" | "done";
export type RecipientStatus =
  | "queued"
  | "sending"
  | "accepted"
  | "held"
  | "sent"
  | "delivered"
  | "read"
  | "failed"
  | "blocked"
  | "uncertain";

export interface RecipientCounts {
  total: number;
  queued: number;
  sending: number;
  held: number;
  accepted: number;
  sent: number;
  delivered: number;
  read: number;
  failed: number;
  blocked: number;
  /** Sent to WhatsApp but no answer came back: may or may not have arrived. */
  uncertain: number;
}

export interface CampaignTiming {
  scheduledAt?: number;
  expiresAt?: number;
}

export interface Campaign extends CampaignTiming {
  endReason?: "expired" | "cancelled";
  _id: string;
  templateId: string;
  templateName: string;
  templateTitle?: string;
  purpose: TemplatePurpose;
  audience: Audience;
  /** Failed recipients that "retry" would really re-queue (definite failures, no WhatsApp id). */
  retryableFailed?: number;
  /** failed rows that retry will not touch: closed as "do not resend" */
  failedClosedNoResend?: number;
  /** failed rows that retry will skip because the number was (or may have been) reached already */
  failedDuplicateBlocked?: number;
  /** why the other failed rows are not retried; with retryableFailed they add up to the failed count */
  notRetryable?: {
    closedNoResend: number;
    sentInOtherCampaign: number;
    mayHaveArrived: number;
    restricted?: number;
    guestChanged: number;
    deliveryFailedAfterAccept: number;
    /** another campaign has it queued or in progress */
    pendingInOtherCampaign?: number;
  };
  /** paused because the template's text or approval changed after review; an admin must accept the change */
  templateChangePending?: boolean;
  /** exactly what would be accepted: show it, and send its revision values back */
  pendingTemplate?: PendingTemplate | null;
  status: CampaignStatus;
  counts: RecipientCounts;
  createdBy: string;
  createdAt: number;
  testMode: boolean;
  pausedReason?: string;
  skippedAlreadySent?: number;
}

export type TemplateChangeCause = "content" | "buttons" | "approval";
export interface PendingTemplate {
  revision: number;
  approvalRevision: number;
  contentHash: string;
  status: string;
  bodyText: string;
  buttons: TemplateButton[];
  cause: TemplateChangeCause[];
  /** the version the admin reviewed before (null for older campaigns) */
  reviewed?: { bodyText: string; buttons: TemplateButton[] } | null;
}

export interface Recipient {
  _id: string;
  guestId: string;
  name: string;
  phone: string;
  status: RecipientStatus;
  /** The result was unknown and an admin closed it without resending. */
  closedUncertain?: boolean;
  messageId?: string;
  errorCode?: string | number;
  /** Plain Arabic explanation of the failure. */
  errorArabic?: string;
  /** Meta's raw error text (shown only under "technical details"). */
  errorMessage?: string;
  updatedAt?: number;
}

export interface CampaignPreview {
  health?: {
    blocked: boolean;
    status?: string;
    sipOnly?: boolean;
    marketing?: string;
    limit?: number;
    unlimited?: boolean;
    estimatedRemaining?: number;
  };
  count: number;
  /** How many real guests the audience has (differs from count in test mode). */
  audienceCount?: number;
  alreadySent: number;
  testModeLimited: boolean;
  samples: Array<{ name: string; phone: string; body: string; headerText?: string; urls?: string[] }>;
  stopped?: number;
  blocked?: number;
  incomplete?: { name: string; phone: string; missing: string[] }[];
  buttons: string[];
  /** Invitations only: guests skipped because an invitation already reached them. */
  skippedInvitedAlready?: number;
  /** Must be passed to start(); the server refuses a start whose preview is out of date. */
  previewToken?: string;
}

export interface Conversation {
  guestGreetingName?: string;
  blockedAt?: number;
  _id: string;
  phone: string;
  guestId?: string;
  guestName?: string;
  profileName?: string;
  lastInboundAt?: number;
  lastMessageAt?: number;
  lastPreview?: string;
  /** the latest message: who sent it and (for ours) how far it got, for the ticks in the list */
  lastDirection?: "in" | "out";
  lastStatus?: MessageStatus;
  unreadCount: number;
  guestIsTest?: boolean;
  /** the guest's answer, shown beside the name and changed by hand from the chat */
  guestRsvp?: Rsvp;
  /** this number may receive messages while test mode is on */
  isTestNumber?: boolean;
  guestCategory?: string;
  /** the guest's owner (shown to staff only) */
  assigneeName?: string;
}

export type InboxFilter =
  | { kind: "all" }
  | { kind: "unread" }
  | { kind: "mine" }
  | { kind: "category"; category: string }
  | { kind: "assignee"; assigneeId: string };
export interface InboxFilters {
  unread: number;
  /** conversations of the signed-in user's own guests (only when they are linked to an owner) */
  mine?: number;
  /** admin only: the other owners */
  assignees?: Array<{ assigneeId: string; name: string; count: number }>;
  /** For accounts that may not read settings: whether test mode is on. */
  testMode?: boolean;
  /** sends authorised before test mode came on that may still be in transit */
  testModeSettling?: number;
  categories: Array<{ category: string; count: number }>;
}

export type MessageStatus =
  | "queued"
  | "dispatching"
  | "accepted"
  | "held"
  | "sent"
  | "delivered"
  | "read"
  | "failed"
  | "blocked"
  | "uncertain"
  | "received";
/** "reaction" rows are folded into the message they mark; a chat never lists one. */
export type MessageKind = "text" | "template" | "button" | "interactive" | "media" | "reaction" | "other";

export interface MessageMedia {
  type: "image" | "video" | "audio" | "voice" | "document" | "sticker";
  mime?: string;
  filename?: string;
  caption?: string;
  size?: number;
  /** pending: still being copied from WhatsApp */
  state: "pending" | "done" | "failed" | "too_large";
  url?: string;
  canRetry?: boolean;
}

/** The earlier message a reply quotes, as much of it as the quote shows. */
export interface QuotedMessage {
  _id: string;
  direction: "in" | "out";
  kind?: MessageKind;
  /** its words; a file's caption (may be empty) */
  body: string;
  mediaType?: MessageMedia["type"];
  filename?: string;
  /** a small copy of a quoted picture */
  thumbUrl?: string;
}

export interface Message {
  _id: string;
  direction: "in" | "out";
  kind: MessageKind;
  body: string;
  /** the message this one answers */
  quoted?: QuotedMessage;
  /** emoji on this message: the guest's and ours (the business number has one for all its users) */
  reactions?: { theirs?: string; ours?: string };
  /** forwarded by the guest from another chat */
  forwarded?: boolean;
  /** WhatsApp knows this message, so it can be answered and (a guest's message) reacted to */
  onWhatsApp?: boolean;
  buttons?: string[];
  listLabel?: string;
  linkUrl?: string;
  /** template sends: the kind of each button (absent = all quick replies) */
  buttonTypes?: ButtonType[];
  /** template sends: the header's text line and the footer */
  headerText?: string;
  footer?: string;
  media?: MessageMedia;
  location?: { latitude: number; longitude: number; name?: string; address?: string };
  contacts?: { name: string; phones: string[] }[];
  status: MessageStatus;
  errorCode?: string | number;
  errorArabic?: string;
  errorMessage?: string;
  sentByEmail?: string;
  /** Arabic display name of whoever sent it ("رد تلقائي" for auto-replies). */
  sentByName?: string;
  createdAt: number;
}

export interface TestRecipient {
  phone: string;
  /** 05XXXXXXXX */
  local: string;
  guestName?: string;
  /** the number belongs to a guest in the real list */
  realGuest: boolean;
}

export interface DeleteAllResult {
  conversations: number;
  campaigns: number;
  /** conversations kept because they hold a real template send or a message on its way */
  kept: number;
}

export interface Settings {
  testMode: boolean;
  testRecipientMasked?: string;
  /** test numbers added in the app, besides the permanent one */
  extraTestRecipients?: TestRecipient[];
  maxTestRecipients?: number;
  autoReplyEnabled: boolean;
  autoReplyConfirmText: string;
  autoReplyDeclineText: string;
  /** Live messages handed to WhatsApp before test mode came on, still settling (0 when done). */
  testModeSettling?: number;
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
  /** the owner linked to this email, if any */
  assigneeName?: string;
  /** false when the row is over the 4-email cap (or an inbox account without categories): it cannot sign in. */
  active?: boolean;
  addedBy?: string;
  addedAt?: number;
}

export interface AuditEntry {
  _id: string;
  at: number;
  actorEmail: string;
  action: string;
  detail?: string;
  /** The whole entry as one Arabic sentence. */
  text?: string;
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
  | "accepted"
  | "held"
  | "sent"
  | "delivered"
  | "read"
  | "played";
export interface MessageEvent {
  status: MessageEventStatus | string;
  at: number;
  errorCode?: string | number;
  errorArabic?: string;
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
  status: "accepted" | "held" | "sent" | "failed" | "blocked" | "uncertain";
  errorCode?: string | number;
  errorArabic?: string;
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
