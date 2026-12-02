import { useMemo, type ReactNode } from "react";
import { ConvexReactClient, useAction, useConvex, useConvexAuth, useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ConvexAuthProvider, useAuthActions } from "@convex-dev/auth/react";
import { useOauth, useSignInWithGoogle } from "@convex-dev/auth/methods/google/react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import type { Backend } from "./Backend";
import { BackendContext } from "./context";
import { errorText } from "../lib/errors";
import type { AccountEvent, Campaign, Me, MessageEvent, Recipient, SendOutcome, Template } from "../lib/types";

const convex = new ConvexReactClient(import.meta.env.VITE_CONVEX_URL as string);

/* ---------- shape adapters (server -> UI) ---------- */

type ServerTemplate = FunctionReturnType<typeof api.templates.list>[number];
function toTemplate(t: ServerTemplate): Template {
  const cc = t.categoryChange;
  return {
    _id: t._id,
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
    categoryChange: cc
      ? { from: cc.previousCategory, to: cc.newCategory, at: cc.at, effectiveAt: cc.effectiveAt, pending: cc.kind === "impending" }
      : undefined,
  };
}

type ServerCampaign = FunctionReturnType<typeof api.campaigns.list>[number];
function toCampaign(c: ServerCampaign & { uncertain?: number }): Campaign {
  return {
    _id: c._id,
    templateId: c.templateId,
    templateName: c.templateName,
    purpose: c.purpose,
    audience: c.audience,
    status: c.status,
    counts: c.counts,
    createdBy: c.createdBy,
    createdAt: c.createdAt,
    testMode: c.testMode,
    pausedReason: c.pausedReason,
    uncertain: c.uncertain,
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
    uncertain: r.uncertain,
    messageId: r.messageId,
    errorCode: r.errorCode,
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

function toOutcome(r: FunctionReturnType<typeof api.inbox.sendText>): SendOutcome {
  return { status: r.status, errorCode: r.errorCode, errorMessage: r.errorMessage, rateLimited: r.rateLimited };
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
    if (auth.isLoading || me === undefined) return undefined;
    return me as Me;
  },
  useAuthActions() {
    const { signOut } = useAuthActions();
    const { signIn } = useSignInWithGoogle(api.auth);
    const { flowError } = useOauth();
    return useMemo(
      () => ({
        signOut,
        signInWithGoogle: async () => {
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
      [signOut, signIn, flowError],
    );
  },

  useDashboard() {
    const d = useQuery(api.dashboard.get, {});
    return useMemo(
      () =>
        d && {
          totals: d.totals,
          byCategory: d.byCategory,
          unreadConversations: d.unreadConversations,
          testMode: d.testMode,
        },
      [d],
    );
  },

  useGuests(f) {
    return useQuery(api.guests.list, { search: f.search, category: f.category, rsvp: f.rsvp });
  },
  useGuestActions() {
    const create = useMutation(api.guests.create);
    const update = useMutation(api.guests.update);
    const setRsvp = useMutation(api.guests.setRsvp);
    const remove = useMutation(api.guests.remove);
    return useMemo(
      () => ({
        create: (g) => create({ ...g }),
        // empty strings clear greetingName / notes on the server
        update: (id, g) => update({ id: gid(id), ...g, greetingName: g.greetingName ?? "", notes: g.notes ?? "" }),
        setRsvp: (id, rsvp) => setRsvp({ id: gid(id), rsvp }),
        remove: (id) => remove({ id: gid(id) }),
      }),
      [create, update, setRsvp, remove],
    );
  },

  useTemplates() {
    const list = useQuery(api.templates.list, {});
    return useMemo(() => list?.map(toTemplate), [list]);
  },
  useTemplateActions() {
    const save = useMutation(api.templates.save);
    const remove = useMutation(api.templates.remove);
    const submit = useAction(api.templates.submit);
    const refresh = useAction(api.templates.refresh);
    return useMemo(
      () => ({
        save: async ({ id, ...rest }) => save({ ...rest, id: id ? tid(id) : undefined }),
        remove: (id) => remove({ id: tid(id) }),
        submit: (id) => submit({ id: tid(id) }),
        refresh: () => refresh({}),
      }),
      [save, remove, submit, refresh],
    );
  },

  useCampaigns() {
    const list = useQuery(api.campaigns.list, {});
    return useMemo(() => list?.map(toCampaign), [list]);
  },
  useCampaign(id) {
    const c = useQuery(api.campaigns.get, id ? { id: kid(id) } : "skip");
    return useMemo(() => (c === undefined ? undefined : c === null ? null : toCampaign(c)), [c]);
  },
  useRecipients(id, status) {
    const list = useQuery(api.campaigns.recipients, id ? { campaignId: kid(id), status } : "skip");
    return useMemo(() => list?.map(toRecipient), [list]);
  },
  useCampaignActions() {
    const client = useConvex();
    const start = useMutation(api.campaigns.start);
    const pause = useMutation(api.campaigns.pause);
    const resume = useMutation(api.campaigns.resume);
    const retryFailed = useMutation(api.campaigns.retryFailed);
    const markUncertainFailed = useMutation(api.campaigns.markUncertainFailed);
    const testSend = useAction(api.campaigns.testSend);
    return useMemo(
      () => ({
        preview: async (templateId, audience) => {
          const p = await client.query(api.campaigns.preview, { templateId: tid(templateId), audience });
          return {
            count: p.count,
            audienceCount: p.audienceCount,
            alreadySent: p.alreadySent,
            testModeLimited: p.testModeLimited,
            samples: p.samples,
            buttons: p.buttons,
          };
        },
        start: (templateId, audience) => start({ templateId: tid(templateId), audience }),
        pause: (id) => pause({ campaignId: kid(id) }),
        resume: (id) => resume({ campaignId: kid(id) }),
        retryFailed: (id) => retryFailed({ campaignId: kid(id) }),
        markUncertainFailed: (id) => markUncertainFailed({ campaignId: kid(id) }),
        testSend: async (templateId, sampleName) => toOutcome(await testSend({ templateId: tid(templateId), sampleName })),
      }),
      [client, start, pause, resume, retryFailed, markUncertainFailed, testSend],
    );
  },

  useConversations(search) {
    return useQuery(api.inbox.conversations, { search });
  },
  useMessages(conversationId) {
    return useQuery(api.inbox.messages, conversationId ? { conversationId: cid(conversationId), limit: 200 } : "skip");
  },
  useMessageEvents(messageId) {
    const list = useQuery(api.inbox.messageEvents, messageId ? { messageId: messageId as Id<"messages"> } : "skip");
    return useMemo(() => list?.map(toEvent), [list]);
  },
  useInboxActions() {
    const markRead = useMutation(api.inbox.markRead);
    const sendText = useAction(api.inbox.sendText);
    const sendTemplate = useAction(api.inbox.sendTemplate);
    return useMemo(
      () => ({
        markRead: (id) => markRead({ conversationId: cid(id) }),
        sendText: async (id, text) => toOutcome(await sendText({ conversationId: cid(id), text })),
        sendTemplate: async (id, templateId) => toOutcome(await sendTemplate({ conversationId: cid(id), templateId: tid(templateId) })),
      }),
      [markRead, sendText, sendTemplate],
    );
  },

  useSettings() {
    const s = useQuery(api.settings.get, {});
    return useMemo(
      () =>
        s && {
          testMode: s.testMode,
          testRecipientMasked: s.testRecipientMasked,
          autoReplyEnabled: s.autoReplyEnabled,
          autoReplyConfirmText: s.autoReplyConfirmText,
          autoReplyDeclineText: s.autoReplyDeclineText,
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
    return useQuery(api.settings.allowedEmails, {});
  },
  useAuditLog(enabled) {
    return useQuery(api.settings.auditLog, enabled ? { limit: 200 } : "skip");
  },
  useAccountEvents(enabled) {
    const list = useQuery(api.settings.accountEvents, enabled ? { limit: 50 } : "skip");
    return useMemo(() => list?.map(toAccountEvent), [list]);
  },
  useSettingsActions() {
    const setTestMode = useMutation(api.settings.setTestMode);
    const setAutoReply = useMutation(api.settings.setAutoReply);
    const addEmail = useMutation(api.settings.addEmail);
    const removeEmail = useMutation(api.settings.removeEmail);
    const setRole = useMutation(api.settings.setRole);
    return useMemo(
      () => ({
        // Turning test mode off is only possible here, by a signed-in admin, with the typed phrase.
        setTestMode: (on, confirmPhrase) => setTestMode({ on, confirmPhrase }),
        setAutoReply: (v) => setAutoReply(v),
        addEmail: (email, role) => addEmail({ email, role }),
        removeEmail: (email) => removeEmail({ email }),
        setRole: (email, role) => setRole({ email, role }),
      }),
      [setTestMode, setAutoReply, addEmail, removeEmail, setRole],
    );
  },

  useSheetStatus() {
    return useQuery(api.sheet.status, {});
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
