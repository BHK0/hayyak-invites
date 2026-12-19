import type {
  AccountEvent,
  Assignee,
  AllowedEmail,
  Audience,
  AuditEntry,
  Campaign,
  CampaignPreview,
  CampaignTiming,
  Conversation,
  Dashboard,
  DeleteAllResult,
  DryRunResult,
  Guest,
  GuestCounts,
  GuestInput,
  InboxFilter,
  InboxFilters,
  ImportResult,
  Me,
  Message,
  MessageEvent,
  Recipient,
  RecipientStatus,
  Role,
  SendOutcome,
  Rsvp,
  Settings,
  SheetStatus,
  Template,
  TemplateButton,
  TemplateInput,
} from "../lib/types";

/**
 * Everything the screens need from the server, as React hooks.
 * `undefined` from a query hook means "still loading".
 *
 * Two implementations: the real one on Convex (convexBackend.tsx) and, in
 * development only, an in-memory one fed by src/mock/ (open the app with ?mock=1).
 * The app picks one at start-up and never switches, so calling these hooks
 * through the object keeps React's rules of hooks.
 */
export interface Backend {
  kind: "convex" | "mock";

  useMe(): Me | undefined;
  /**
   * True while the connection carries a confirmed session. Data queries are not requested
   * otherwise (they stay "loading"), so a token refresh or reconnect never runs them signed out.
   */
  useAuthReady(): boolean;
  useAuthActions(): {
    signInWithGoogle(): Promise<void>;
    signOut(): Promise<void>;
    /** Why the last Google sign-in failed after coming back (e.g. email not allowed), or null. */
    signInError: string | null;
  };

  useDashboard(): Dashboard | undefined;
  /** Chats with unread messages the caller may see: the tab-bar badge on every page (a light query). */
  useUnreadCount(): number | undefined;

  useGuests(filter: { search?: string; category?: string; rsvp?: Rsvp; assigneeId?: string }): Guest[] | undefined;
  /** admin only (pass false for others so nothing is requested) */
  useAssignees(enabled?: boolean): Assignee[] | undefined;
  useGuestCounts(filter: { search?: string; rsvp?: Rsvp }): GuestCounts | undefined;
  useGuestActions(): {
    create(input: GuestInput): Promise<unknown>;
    update(id: string, input: GuestInput): Promise<unknown>;
    setRsvp(id: string, rsvp: Rsvp): Promise<unknown>;
    remove(id: string): Promise<unknown>;
    /** the guest's conversation id, created empty when there is none (to send one template to this guest) */
    openConversation(id: string): Promise<string>;
  };

  useTemplates(): Template[] | undefined;
  useTemplateActions(): {
    publishRsvp(): Promise<string>;
    importFromManager(): Promise<{ imported: number; skipped: number }>;
    save(input: TemplateInput): Promise<string>;
    /** store a header picture, video or file; it is attached to the template when the draft is saved */
    uploadHeaderFile(file: File): Promise<{ storageId: string; url: string }>;
    remove(id: string): Promise<unknown>;
    submit(id: string): Promise<unknown>;
    refresh(): Promise<unknown>;
    /** acknowledge WhatsApp's change; when its buttons changed, each must come with an explicit action */
    acknowledgeContentChange(id: string, revision: number, buttons?: TemplateButton[], importPurpose?: Template["purpose"]): Promise<unknown>;
  };

  useCampaigns(): Campaign[] | undefined;
  useCampaign(id: string | undefined): Campaign | null | undefined;
  useRecipients(campaignId: string | undefined, status?: RecipientStatus): Recipient[] | undefined;
  useCampaignActions(): {
    preview(templateId: string, audience: Audience, timing?: CampaignTiming): Promise<CampaignPreview>;
    start(templateId: string, audience: Audience, previewToken?: string, timing?: CampaignTiming): Promise<string>;
    cancel(id: string): Promise<unknown>;
    report(templateId: string, days: 7 | 30 | 90): Promise<import("../../convex/lib/templateMetrics").TemplateReport>;
    pause(id: string): Promise<unknown>;
    resume(id: string): Promise<unknown>;
    retryFailed(id: string): Promise<{ requeued: number; skippedDuplicates?: number }>;
    /** record the shown template snapshot as reviewed for this campaign (admin); refused if it changed again */
    acceptTemplateChange(
      id: string,
      snapshot: { revision: number; approvalRevision: number; contentHash: string },
    ): Promise<unknown>;
    /** For recipients whose result is unknown: record them as not delivered, or send again (may duplicate). */
    resolveUncertain(
      target: { campaignId: string } | { recipientId: string },
      as: "failed_no_resend" | "resend",
      confirmPhrase?: string,
    ): Promise<{ resolved: number; skippedDuplicates: number }>;
    testSend(templateId: string, sampleName: string): Promise<SendOutcome>;
  };

  useConversations(search?: string, filter?: InboxFilter): Conversation[] | undefined;
  useInboxFilters(): InboxFilters | undefined;
  useMessages(conversationId: string | undefined): Message[] | undefined;
  useMessageEvents(messageId: string | undefined): MessageEvent[] | undefined;
  useInboxActions(): {
    markRead(conversationId: string): Promise<unknown>;
    /** `replyTo`: the message of this conversation the text answers; the guest sees it quoted */
    sendText(conversationId: string, text: string, replyTo?: string, previewUrl?: boolean): Promise<SendOutcome>;
    sendChat(conversationId: string, chat: import("../../convex/lib/chat").ChatContent, replyTo?: string): Promise<SendOutcome>;
    shareActivity(messageId: string, typing: boolean): Promise<boolean>;
    setBlocked(conversationId: string, block: boolean): Promise<unknown>;
    /** put an emoji on a guest's message; an empty emoji takes ours off */
    react(messageId: string, emoji: string): Promise<SendOutcome>;
    /** record the guest's answer by hand (they said it in words or in person) */
    setGuestRsvp(conversationId: string, rsvp: Rsvp): Promise<unknown>;
    sendTemplate(conversationId: string, templateId: string, confirmDuplicate?: boolean): Promise<SendOutcome>;
    /** reply with a file (picture, video, sound, document); needs the open 24-hour window like text */
    sendMedia(conversationId: string, file: File, caption?: string, replyTo?: string, as?: "voice" | "sticker"): Promise<SendOutcome>;
    /** try again to bring a guest's file from WhatsApp */
    retryMedia(messageId: string): Promise<unknown>;
    /** admin only: the conversation with its messages; refused when it holds a real template send */
    deleteConversation(conversationId: string): Promise<unknown>;
    /** admin only: every test conversation and test campaign (needs the typed phrase) */
    deleteAll(confirmPhrase: string): Promise<DeleteAllResult>;
  };
  /** admin only (pass false for others): what deleteAll would remove and keep */
  useDeleteAllPreview(enabled: boolean): { conversations: number; messages: number; kept: number; testCampaigns: number } | undefined;

  useSettings(): Settings | undefined;
  useAllowedEmails(): AllowedEmail[] | undefined;
  useAuditLog(enabled: boolean): AuditEntry[] | undefined;
  useAccountEvents(enabled: boolean): AccountEvent[] | undefined;
  useSettingsActions(): {
    setTestMode(
      on: boolean,
      confirmPhrase?: string,
    ): Promise<{ testMode: boolean; pausedCampaigns?: number; cancelledMessages?: number; inFlight?: number }>;
    setAutoReply(v: { enabled: boolean; confirmText: string; declineText: string }): Promise<unknown>;
    addEmail(email: string, role: Role): Promise<unknown>;
    removeEmail(email: string): Promise<unknown>;
    setRole(email: string, role: Role): Promise<unknown>;
    addTestRecipient(phone: string, name?: string): Promise<{ realGuest: boolean }>;
    /** change the number and/or the name used in its messages */
    updateTestRecipient(phone: string, change: { newPhone?: string; name?: string }): Promise<{ realGuest: boolean }>;
    removeTestRecipient(phone: string): Promise<unknown>;
    /** rename and/or link in one save; an email linked to another owner is moved here */
    updateAssignee(assigneeId: string, change: { name?: string; email?: string | null }): Promise<unknown>;
  };

  useSheetStatus(): SheetStatus | undefined;
  useSheetActions(): {
    importGuests(replace: boolean): Promise<ImportResult>;
    syncNow(): Promise<DryRunResult>;
    dryRun(): Promise<DryRunResult>;
    setMirrorEnabled(on: boolean): Promise<unknown>;
  };
}
