import { useMemo, type ReactNode } from "react";
import {
  ConvexReactClient,
  useAction,
  useConvex,
  useConvexAuth,
  useMutation,
  useQuery,
  type OptionalRestArgsOrSkip,
} from "convex/react";
import type { FunctionReference, FunctionReturnType } from "convex/server";
import { ConvexAuthProvider, useAuthActions } from "@convex-dev/auth/react";
import { useOauth, useSignInWithGoogle } from "@convex-dev/auth/methods/google/react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import type { Backend } from "./Backend";
import { BackendContext } from "./context";
import { errorText } from "../lib/errors";
import { clearSigningOut, markSigningOut } from "./authIntent";
import { audienceCategories } from "../../convex/lib/audience";
import { filterChats, filterGuests } from "../../convex/lib/listFilters";
import type { AccountEvent, Audience, Campaign, Me, MessageEvent, Recipient, SendOutcome, Template } from "../lib/types";

const convex = new ConvexReactClient(import.meta.env.VITE_CONVEX_URL as string);

/* ---------- shape adapters (server -> UI) ---------- */

type ServerTemplate = FunctionReturnType<typeof api.templates.list>[number];
function toTemplate(t: ServerTemplate): Template {
  // pendingCategory = an announced change; previousCategory = a completed one
  const categoryChange = t.pendingCategory
    ? { from: t.effectiveCategory, to: t.pendingCategory, effectiveAt: t.pendingCategoryAt, pending: true }
    : t.previousCategory
      ? { from: t.previousCategory, to: t.effectiveCategory, at: t.categoryChange?.at, pending: false }
      : undefined;
  return {
    _id: t._id,
    title: t.title,
    name: t.name,
    language: t.language,
    metaCategory: t.metaCategory,
    purpose: t.purpose,
    bodyText: t.bodyText,
    exampleName: t.exampleName,
    buttons: t.buttons,
    status: t.status,
    rejectedReason: t.rejectedReason,
    lastSyncedAt: t.lastSyncedAt,
    quality: t.qualityScore,
    metaStatusRaw: t.metaStatusRaw,
    effectiveCategory: t.effectiveCategory,
    categoryChange,
    contentChangePending: t.contentChangePending,
    contentChangedAt: t.contentChangedAt,
    contentRevision: "contentRevision" in t ? (t.contentRevision as number) : undefined,
    buttonsPending: "buttonsPending" in t ? (t.buttonsPending as Template["buttonsPending"]) : undefined,
    sendBlocked: "sendBlocked" in t ? (t.sendBlocked as Template["sendBlocked"]) : undefined,
  };
}

type ServerCampaign = FunctionReturnType<typeof api.campaigns.list>[number];
function toCampaign(c: ServerCampaign, titles: Map<string, string | undefined>): Campaign {
  return {
    _id: c._id,
    templateId: c.templateId,
    templateName: c.templateName,
    templateTitle: titles.get(c.templateId),
    retryableFailed: "retryableFailed" in c ? (c.retryableFailed as number) : undefined,
    failedClosedNoResend: "failedClosedNoResend" in c ? (c.failedClosedNoResend as number) : undefined,
    failedDuplicateBlocked: "failedDuplicateBlocked" in c ? (c.failedDuplicateBlocked as number) : undefined,
    notRetryable: "notRetryable" in c ? (c.notRetryable as Campaign["notRetryable"]) : undefined,
    templateChangePending: "templateChangePending" in c ? (c.templateChangePending as boolean | undefined) : undefined,
    pendingTemplate: "pendingTemplate" in c ? (c.pendingTemplate as Campaign["pendingTemplate"]) : undefined,
    purpose: c.purpose,
    audience: c.audience,
    status: c.status,
    counts: { ...c.counts, uncertain: c.counts.uncertain ?? 0 },
    createdBy: c.createdBy,
    createdAt: c.createdAt,
    testMode: c.testMode,
    pausedReason: c.pausedReason,
    skippedAlreadySent: c.skippedAlreadySent,
  };
}

type ServerRecipient = FunctionReturnType<typeof api.campaigns.recipients>[number];
function toRecipient(r: ServerRecipient): Recipient {
  return {
    _id: r._id,
    guestId: r.guestId,
    name: r.name,
    phone: r.phone,
    status: r.status,
    closedUncertain: r.noResend === true && r.status !== "uncertain",
    messageId: r.messageId,
    errorCode: r.errorCode,
    errorArabic: r.errorArabic,
    errorMessage: r.errorMessage,
    updatedAt: r.updatedAt,
  };
}

type ServerEvent = FunctionReturnType<typeof api.inbox.messageEvents>[number];
function toEvent(e: ServerEvent): MessageEvent {
  return {
    status: e.status,
    at: e.at,
    errorCode: e.errorCode,
    errorArabic: e.errorArabic,
    errorTitle: e.errorTitle,
    errorMessage: e.errorMessage,
    errorDetails: e.errorDetails,
    sendState: e.sendState,
    pricingCategory: e.pricingCategory,
    billable: e.billable,
  };
}

type ServerAccountEvent = FunctionReturnType<typeof api.settings.accountEvents>[number];
function toAccountEvent(e: ServerAccountEvent): AccountEvent {
  return { _id: e._id, at: e.at, kind: e.field, title: e.summary, severity: e.severity };
}

const aud = (a: Audience) => ({
  kind: a.kind,
  ...(a.kind === "category" ? { categories: audienceCategories(a), excludeDeclined: a.excludeDeclined || undefined, onlyNoAnswer: a.onlyNoAnswer || undefined } : {}),
  campaignId: a.kind === "failed" ? (a.campaignId as Id<"campaigns"> | undefined) : undefined,
});

function toOutcome(r: FunctionReturnType<typeof api.inbox.sendText>): SendOutcome {
  return { status: r.status, errorCode: r.errorCode, errorMessage: r.errorMessage, rateLimited: r.rateLimited };
}

/* ---------- auth-gated queries ---------- */

/**
 * The connection carries a session the server has confirmed. `useConvexAuth` turns
 * `isAuthenticated` off while Convex Auth has no token (refresh failed, token cleared) and
 * `isLoading` on while a session is being (re)established, so both are checked.
 */
function useAuthReady(): boolean {
  const auth = useConvexAuth();
  return auth.isAuthenticated && !auth.isLoading;
}

/**
 * `useQuery` that is only requested while the session is confirmed; otherwise it is skipped and
 * reads as loading (undefined). Every data query goes through this. `me.get` does not: it is the
 * one query built to answer signed-out callers.
 */
function useAuthedQuery<Q extends FunctionReference<"query">>(
  query: Q,
  ...args: OptionalRestArgsOrSkip<Q>
): FunctionReturnType<Q> | undefined {
  const ready = useAuthReady();
  const gated = (ready ? args : ["skip"]) as OptionalRestArgsOrSkip<Q>;
  return useQuery(query, ...gated);
}

/** templateId -> Arabic title, for showing campaigns by their template's title. */
function useTemplateTitles() {
  const list = useAuthedQuery(api.templates.list, {});
  return useMemo(() => (list ? new Map<string, string | undefined>(list.map((t) => [t._id, t.title])) : undefined), [list]);
}

const gid = (id: string) => id as Id<"guests">;
const tid = (id: string) => id as Id<"templates">;
const kid = (id: string) => id as Id<"campaigns">;
const cid = (id: string) => id as Id<"conversations">;

/* ---------- the backend ---------- */

const backend: Backend = {
  kind: "convex",

  useMe() {
    const auth = useConvexAuth();
    const me = useQuery(api.me.get, auth.isLoading ? "skip" : {});
    return useMemo((): Me | undefined => {
      if (auth.isLoading || me === undefined) return undefined;
      if (me.status !== "signedIn") return me;
      return {
        status: "signedIn",
        email: me.email,
        role: me.role,
        assignee: me.assignee ? { _id: me.assignee.id, name: me.assignee.name } : null,
      };
    }, [auth.isLoading, me]);
  },
  useAuthReady,
  useAuthActions() {
    const { signOut: authSignOut } = useAuthActions();
    const { signIn } = useSignInWithGoogle(api.auth);
    const { flowError } = useOauth();
    return useMemo(
      () => ({
        signOut: async () => {
          markSigningOut();
          await authSignOut();
        },
        signInWithGoogle: async () => {
          clearSigningOut();
          const r = await signIn();
          if (r.status === "error") throw r.userError.cause;
        },
        signInError: !flowError
          ? null
          : flowError.error === "ACCESS_DENIED"
            ? "أُلغي تسجيل الدخول من Google."
            : flowError.error === "EXPIRED"
              ? "انتهت مهلة تسجيل الدخول. حاول مرة أخرى."
              : flowError.error === "OTHER_ERROR"
                ? errorText(flowError.cause)
                : "تعذّر تسجيل الدخول. حاول مرة أخرى.",
      }),
      [authSignOut, signIn, flowError],
    );
  },

  useDashboard() {
    const d = useAuthedQuery(api.dashboard.get, {});
    return useMemo(
      () =>
        d && {
          // "sent" = accepted by WhatsApp; "delivered" = reached the phone
          totals: { ...d.totals, sent: d.totals.invitationAccepted, delivered: d.totals.invitationDelivered },
          byCategory: d.byCategory.map((x) => ({ ...x, sent: x.invitationAccepted, delivered: x.invitationDelivered })),
          byAssignee: d.byAssignee?.map((x) => ({ ...x, assigneeId: x.assigneeId as string, sent: x.invitationAccepted, delivered: x.invitationDelivered })),
          unreadConversations: d.unreadConversations,
          testMode: d.testMode,
        },
      [d],
    );
  },

  useUnreadCount() {
    return useAuthedQuery(api.inbox.unread, {});
  },

  // ONE live subscription to the whole guest list (shared by every caller); search and filters run here,
  // so typing never re-reads the guests on the server.
  useGuests(f) {
    const list = useAuthedQuery(api.guests.list, {});
    const { search, category, rsvp, assigneeId } = f;
    return useMemo(
      () => list && filterGuests(list, { search, category, rsvp, assigneeId }).map((g) => ({ ...g, delivery: g.invitationDelivery })),
      [list, search, category, rsvp, assigneeId],
    );
  },
  useGuestCounts(f) {
    const all = useAuthedQuery(api.guests.counts, {});
    const searching = !!(f.search?.trim() || f.rsvp);
    const list = useAuthedQuery(api.guests.list, searching ? {} : "skip");
    const { search, rsvp } = f;
    return useMemo(() => {
      if (!searching) return all;
      if (!all || !list) return undefined;
      // The same counts as guests.counts, for the rows the search and answer filter leave.
      const rows = filterGuests(list, { search, rsvp });
      const real = rows.filter((g) => !g.isTest);
      return {
        total: real.length,
        byCategory: all.byCategory.map((c) => ({ category: c.category, count: real.filter((g) => g.category === c.category).length })),
        byAssignee: all.byAssignee.map((a) => ({ ...a, count: real.filter((g) => g.assigneeId === a.assigneeId).length })),
        unassigned: real.filter((g) => !g.assigneeId).length,
        testGuests: rows.length - real.length,
      };
    }, [searching, all, list, search, rsvp]);
  },
  useAssignees(enabled = true) {
    return useAuthedQuery(api.settings.assignees, enabled ? {} : "skip");
  },
  useGuestActions() {
    const create = useMutation(api.guests.create);
    const update = useMutation(api.guests.update);
    const setRsvp = useMutation(api.guests.setRsvp);
    const remove = useMutation(api.guests.remove);
    const openConversation = useMutation(api.guests.openConversation);
    return useMemo(
      () => ({
        openConversation: (id) => openConversation({ id: gid(id) }),
        // no owner chosen: send none, the server assigns one
        create: (g) => create({ ...g, assigneeId: (g.assigneeId || undefined) as Id<"assignees"> | undefined }),
        // empty strings clear greetingName / notes on the server; null clears the owner
        update: (id, g) =>
          update({
            id: gid(id),
            ...g,
            assigneeId: (g.assigneeId ?? null) as Id<"assignees"> | null,
            greetingName: g.greetingName ?? "",
            notes: g.notes ?? "",
          }),
        setRsvp: (id, rsvp) => setRsvp({ id: gid(id), rsvp }),
        remove: (id) => remove({ id: gid(id) }),
      }),
      [create, update, setRsvp, remove, openConversation],
    );
  },

  useTemplates() {
    const list = useAuthedQuery(api.templates.list, {});
    return useMemo(() => list?.map(toTemplate), [list]);
  },
  useTemplateActions() {
    const save = useMutation(api.templates.save);
    const remove = useMutation(api.templates.remove);
    const submit = useAction(api.templates.submit);
    const refresh = useAction(api.templates.refresh);
    const acknowledge = useMutation(api.templates.acknowledgeContentChange);
    return useMemo(
      () => ({
        save: async ({ id, ...rest }) => save({ ...rest, title: rest.title || undefined, id: id ? tid(id) : undefined }),
        remove: (id) => remove({ id: tid(id) }),
        submit: (id) => submit({ id: tid(id) }),
        refresh: () => refresh({}),
        acknowledgeContentChange: (id, revision, buttons) => acknowledge({ templateId: tid(id), revision, buttons }),
      }),
      [save, remove, submit, refresh, acknowledge],
    );
  },

  useCampaigns() {
    const list = useAuthedQuery(api.campaigns.list, {});
    const titles = useTemplateTitles();
    return useMemo(() => (list && titles ? list.map((c) => toCampaign(c, titles)) : undefined), [list, titles]);
  },
  useCampaign(id) {
    const c = useAuthedQuery(api.campaigns.get, id ? { id: kid(id) } : "skip");
    const titles = useTemplateTitles();
    return useMemo(() => (c === undefined || !titles ? undefined : c === null ? null : toCampaign(c, titles)), [c, titles]);
  },
  useRecipients(id, status) {
    const list = useAuthedQuery(api.campaigns.recipients, id ? { campaignId: kid(id), status } : "skip");
    return useMemo(() => list?.map(toRecipient), [list]);
  },
  useCampaignActions() {
    const client = useConvex();
    const start = useMutation(api.campaigns.start);
    const pause = useMutation(api.campaigns.pause);
    const resume = useMutation(api.campaigns.resume);
    const retryFailed = useMutation(api.campaigns.retryFailed);
    const acceptTemplateChange = useMutation(api.campaigns.acceptTemplateChange);
    const resolveUncertain = useMutation(api.campaigns.resolveUncertain);
    const testSend = useAction(api.campaigns.testSend);
    return useMemo(
      () => ({
        preview: async (templateId, audience) => {
          const p = await client.query(api.campaigns.preview, { templateId: tid(templateId), audience: aud(audience) });
          return {
            previewToken: p.previewToken,
            count: p.count,
            audienceCount: p.audienceCount,
            alreadySent: p.alreadySent,
            skippedInvitedAlready: p.skippedInvitedAlready,
            testModeLimited: p.testModeLimited,
            samples: p.samples,
            buttons: p.buttons,
          };
        },
        // previewToken ties the start to the preview the admin saw; a stale one is refused by the server
        start: (templateId, audience, previewToken) => start({ templateId: tid(templateId), audience: aud(audience), previewToken: previewToken ?? "" }),
        pause: (id) => pause({ campaignId: kid(id) }),
        resume: (id) => resume({ campaignId: kid(id) }),
        retryFailed: (id) => retryFailed({ campaignId: kid(id) }),
        // send back exactly the snapshot that was shown; the server refuses if the template moved on
        acceptTemplateChange: (id, snap) => acceptTemplateChange({ campaignId: kid(id), ...snap }),
        resolveUncertain: (target, as, confirmPhrase) =>
          resolveUncertain({
            ...("campaignId" in target
              ? { campaignId: kid(target.campaignId) }
              : { recipientId: target.recipientId as Id<"campaignRecipients"> }),
            as,
            confirmPhrase,
          }),
        testSend: async (templateId, sampleName) => toOutcome(await testSend({ templateId: tid(templateId), sampleName })),
      }),
      [client, start, pause, resume, retryFailed, acceptTemplateChange, resolveUncertain, testSend],
    );
  },

  // ONE live subscription to the whole inbox (chats, chips, banner), shared by the list, the chip row and
  // the shell; search and chip filters run here, so typing never re-reads the chats on the server.
  useConversations(search, filter) {
    const res = useAuthedQuery(api.inbox.overview, {});
    return useMemo(() => res && filterChats(res.conversations, search, filter, res.mine), [res, search, filter]);
  },
  useInboxFilters() {
    const res = useAuthedQuery(api.inbox.overview, {});
    return useMemo(() => {
      if (!res) return undefined;
      const list = res.chips;
      return {
          // inbox-only accounts cannot read settings: the test-mode banner comes from here
          testMode: res.testMode,
          testModeSettling: res.testModeSettling,
          unread: list.find((f) => f.kind === "unread")?.count ?? 0,
          mine: list.find((f) => f.kind === "mine")?.count,
          categories: list.filter((f) => f.kind === "category" && f.category).map((f) => ({ category: f.category!, count: f.count })),
          assignees: list
            .filter((f) => f.kind === "assignee" && f.assigneeId)
            .map((f) => ({ assigneeId: f.assigneeId as string, name: f.name ?? "", count: f.count })),
      };
    }, [res]);
  },
  useMessages(conversationId) {
    return useAuthedQuery(api.inbox.messages, conversationId ? { conversationId: cid(conversationId), limit: 200 } : "skip");
  },
  useMessageEvents(messageId) {
    const list = useAuthedQuery(api.inbox.messageEvents, messageId ? { messageId: messageId as Id<"messages"> } : "skip");
    return useMemo(() => list?.map(toEvent), [list]);
  },
  useInboxActions() {
    const markRead = useMutation(api.inbox.markRead);
    const sendText = useAction(api.inbox.sendText);
    const sendTemplate = useAction(api.inbox.sendTemplate);
    const generateUploadUrl = useMutation(api.inbox.generateUploadUrl);
    const sendMedia = useAction(api.inbox.sendMedia);
    const retryMedia = useMutation(api.inbox.retryMedia);
    const react = useAction(api.inbox.react);
    const setGuestRsvp = useMutation(api.inbox.setGuestRsvp);
    const deleteConversation = useMutation(api.inbox.deleteConversation);
    const deleteAll = useMutation(api.inbox.deleteAll);
    return useMemo(
      () => ({
        markRead: (id) => markRead({ conversationId: cid(id) }),
        sendText: async (id, text, replyTo) =>
          toOutcome(await sendText({ conversationId: cid(id), text, replyTo: replyTo as Id<"messages"> | undefined })),
        react: async (messageId, emoji) => toOutcome(await react({ messageId: messageId as Id<"messages">, emoji })),
        setGuestRsvp: (id, rsvp) => setGuestRsvp({ conversationId: cid(id), rsvp }),
        sendTemplate: async (id, templateId, confirmDuplicate) =>
          toOutcome(await sendTemplate({ conversationId: cid(id), templateId: tid(templateId), confirmDuplicate })),
        sendMedia: async (id, file, caption, replyTo) => {
          const url = await generateUploadUrl({});
          const res = await fetch(url, { method: "POST", headers: { "Content-Type": file.type || "application/octet-stream" }, body: file });
          if (!res.ok) throw new Error("تعذّر رفع الملف؛ تحقق من الاتصال وحاول مرة أخرى");
          const { storageId } = (await res.json()) as { storageId: Id<"_storage"> };
          return toOutcome(
            await sendMedia({
              conversationId: cid(id),
              storageId,
              caption: caption || undefined,
              filename: file.name || undefined,
              replyTo: replyTo as Id<"messages"> | undefined,
            }),
          );
        },
        retryMedia: (messageId) => retryMedia({ messageId: messageId as Id<"messages"> }),
        deleteConversation: (id) => deleteConversation({ conversationId: cid(id) }),
        // The server works in small batches: keep calling until it says it is done.
        deleteAll: async (confirmPhrase) => {
          const total = { conversations: 0, campaigns: 0, kept: 0 };
          for (let i = 0; i < 200; i++) {
            const r = await deleteAll({ confirmPhrase });
            total.conversations += r.conversations;
            total.campaigns += r.campaigns;
            total.kept = r.kept;
            if (!r.more) break;
          }
          return total;
        },
      }),
      [markRead, sendText, sendTemplate, deleteConversation, deleteAll, generateUploadUrl, sendMedia, retryMedia, react, setGuestRsvp],
    );
  },
  useDeleteAllPreview(enabled) {
    return useAuthedQuery(api.inbox.deleteAllPreview, enabled ? {} : "skip");
  },

  useSettings() {
    const s = useAuthedQuery(api.settings.get, {});
    return useMemo(
      () =>
        s && {
          testMode: s.testMode,
          testRecipientMasked: s.testRecipientMasked,
          extraTestRecipients: s.extraTestRecipients,
          maxTestRecipients: s.maxTestRecipients,
          autoReplyEnabled: s.autoReplyEnabled,
          autoReplyConfirmText: s.autoReplyConfirmText,
          autoReplyDeclineText: s.autoReplyDeclineText,
          testModeSettling: s.testModeSettling,
          phone: s.account.phone
            ? {
                verifiedName: s.account.phone.verifiedName,
                nameStatus: s.account.phone.nameStatus,
                qualityRating: s.account.phone.qualityRating,
                checkedAt: s.account.phone.checkedAt,
                error: s.account.phone.error,
              }
            : null,
        },
      [s],
    );
  },
  useAllowedEmails() {
    return useAuthedQuery(api.settings.allowedEmails, {});
  },
  useAuditLog(enabled) {
    return useAuthedQuery(api.settings.auditLog, enabled ? { limit: 200 } : "skip");
  },
  useAccountEvents(enabled) {
    const list = useAuthedQuery(api.settings.accountEvents, enabled ? { limit: 50 } : "skip");
    return useMemo(() => list?.map(toAccountEvent), [list]);
  },
  useSettingsActions() {
    const setTestMode = useMutation(api.settings.setTestMode);
    const setAutoReply = useMutation(api.settings.setAutoReply);
    const addEmail = useMutation(api.settings.addEmail);
    const removeEmail = useMutation(api.settings.removeEmail);
    const setRole = useMutation(api.settings.setRole);
    const updateAssignee = useMutation(api.settings.updateAssignee);
    const addTestRecipient = useMutation(api.settings.addTestRecipient);
    const updateTestRecipient = useMutation(api.settings.updateTestRecipient);
    const removeTestRecipient = useMutation(api.settings.removeTestRecipient);
    return useMemo(
      () => ({
        // Turning test mode off is only possible here, by a signed-in admin, with the typed phrase.
        setTestMode: (on, confirmPhrase) => setTestMode({ on, confirmPhrase }),
        setAutoReply: (v) => setAutoReply(v),
        addEmail: (email, role) => addEmail({ email, role }),
        removeEmail: (email) => removeEmail({ email }),
        setRole: (email, role) => setRole({ email, role }),
        addTestRecipient: (phone, name) => addTestRecipient({ phone, name }),
        updateTestRecipient: (phone, change) => updateTestRecipient({ phone, ...change }),
        removeTestRecipient: (phone) => removeTestRecipient({ phone }),
        updateAssignee: (assigneeId, change) => updateAssignee({ assigneeId: assigneeId as Id<"assignees">, ...change }),
      }),
      [setTestMode, setAutoReply, addEmail, removeEmail, setRole, updateAssignee, addTestRecipient, updateTestRecipient, removeTestRecipient],
    );
  },

  useSheetStatus() {
    return useAuthedQuery(api.sheet.status, {});
  },
  useSheetActions() {
    const importGuests = useAction(api.sheet.importGuests);
    const syncNow = useAction(api.sheet.syncNow);
    const dryRun = useAction(api.sheet.dryRun);
    const setMirrorEnabled = useMutation(api.sheet.setMirrorEnabled);
    return useMemo(
      () => ({
        importGuests: (replace) => importGuests({ replace }),
        syncNow: () => syncNow({}),
        dryRun: () => dryRun({}),
        setMirrorEnabled: (on) => setMirrorEnabled({ on }),
      }),
      [importGuests, syncNow, dryRun, setMirrorEnabled],
    );
  },
};

export function ConvexRoot({ children }: { children: ReactNode }) {
  return (
    <ConvexAuthProvider
      client={convex}
      api={{
        refreshSession: api.auth.refreshSession,
        signOut: api.auth.signOut,
        isAuthenticated: api.auth.isAuthenticated,
      }}
    >
      <BackendContext.Provider value={backend}>{children}</BackendContext.Provider>
    </ConvexAuthProvider>
  );
}
