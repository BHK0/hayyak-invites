import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  ConvexReactClient,
  useAction,
  useConvex,
  useConvexAuth,
  useMutation,
  useQuery,
  type OptionalRestArgsOrSkip,
  type WatchQueryOptions,
} from "convex/react";
import { getFunctionName, type ArgsAndOptions, type FunctionArgs, type FunctionReference, type FunctionReturnType } from "convex/server";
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
import { dashboardStats, guestCounts, inboxChips } from "../../convex/lib/listViews";
import { sortForSheet } from "../../convex/lib/mirror";
import { clearSyncedCopies, useSyncedRows } from "./syncFeed";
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
    editFrom: t.editFrom,
    importReview: t.importReview,
    ttlSeconds: t.ttlSeconds,
    cards: t.cards,
    cardUrls: t.cardUrls,
    metaCategory: t.metaCategory,
    purpose: t.purpose,
    bodyText: t.bodyText,
    exampleName: t.exampleName,
    buttons: t.buttons,
    header: t.header,
    headerUrl: t.headerUrl,
    footer: t.footer,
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
    scheduledAt: c.scheduledAt,
    expiresAt: c.expiresAt,
    endReason: c.endReason,
    retryableFailed: "retryableFailed" in c ? (c.retryableFailed as number) : undefined,
    failedClosedNoResend: "failedClosedNoResend" in c ? (c.failedClosedNoResend as number) : undefined,
    failedDuplicateBlocked: "failedDuplicateBlocked" in c ? (c.failedDuplicateBlocked as number) : undefined,
    notRetryable: "notRetryable" in c ? (c.notRetryable as Campaign["notRetryable"]) : undefined,
    templateChangePending: "templateChangePending" in c ? (c.templateChangePending as boolean | undefined) : undefined,
    pendingTemplate: "pendingTemplate" in c ? (c.pendingTemplate as Campaign["pendingTemplate"]) : undefined,
    purpose: c.purpose,
    audience: c.audience,
    status: c.status,
    counts: { ...c.counts, accepted: c.counts.accepted ?? 0, held: c.counts.held ?? 0, uncertain: c.counts.uncertain ?? 0 },
    createdBy: c.createdBy,
    createdAt: c.createdAt,
    testMode: c.testMode,
    pausedReason: c.pausedReason,
    skippedAlreadySent: c.skippedAlreadySent,
  };
}

type ServerRecipient = FunctionReturnType<typeof api.sync.recipients>["rows"][number];
function toRecipient(r: ServerRecipient, names: Map<string, string>): Recipient {
  return {
    _id: r._id,
    guestId: r.guestId,
    // the guest's current name (a renamed guest renames its row); the name it was sent with if it is gone
    name: names.get(r.guestId) ?? r.renderedName,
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

function sameAs(value: unknown): string | undefined {
  try {
    return JSON.stringify(value);
  } catch {
    return undefined; // not comparable: always treated as a change
  }
}

/**
 * A live query for the big screens that, while its data keeps changing (a campaign sending, a burst
 * of WhatsApp status updates), runs on the server about once per `gapMs` instead of once per write.
 * When things are quiet it is an ordinary live query and a change shows at once. When a second change
 * follows within `gapMs`, it is shown and the subscription is let go for `gapMs`; then it subscribes
 * again: an unchanged result (served from Convex's cache) means the burst is over and it stays live,
 * a changed one is shown and it waits again. Auth-gated like useAuthedQuery.
 */
function useCoalescedQuery<Q extends FunctionReference<"query">>(
  query: Q,
  args: FunctionArgs<Q> | "skip",
  gapMs = 4000,
): FunctionReturnType<Q> | undefined {
  const client = useConvex();
  const ready = useAuthReady();
  const key = ready && args !== "skip" ? `${getFunctionName(query)}:${JSON.stringify(args)}` : null;
  const [state, setState] = useState<{ key: string; value?: FunctionReturnType<Q>; error?: unknown } | null>(null);
  useEffect(() => {
    if (!key || args === "skip") return;
    let stop: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let shown: string | undefined;
    let shownAt = -Infinity;
    const subscribe = (resumed: boolean) => {
      const watch = client.watchQuery(query, ...([args] as ArgsAndOptions<Q, WatchQueryOptions>));
      let fresh = true; // the first result of this subscription
      const onUpdate = () => {
        let value: FunctionReturnType<Q> | undefined;
        try {
          value = watch.localQueryResult();
        } catch (error) {
          setState({ key, error });
          return;
        }
        if (value === undefined) return;
        const afterPause = resumed && fresh;
        fresh = false;
        const json = sameAs(value);
        if (json !== undefined && json === shown) return; // nothing new: stay live
        const now = Date.now();
        const busy = afterPause || now - shownAt < gapMs;
        shown = json;
        shownAt = now;
        setState({ key, value });
        if (!busy) return;
        // Changing fast: let go, and look again once the gap is over (however many writes land meanwhile).
        stop?.();
        stop = undefined;
        timer = setTimeout(() => subscribe(true), gapMs);
      };
      stop = watch.onUpdate(onUpdate);
      onUpdate();
    };
    subscribe(false);
    return () => {
      stop?.();
      clearTimeout(timer);
    };
    // key stands for query + args
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, key, gapMs]);
  if (!key || state?.key !== key) return undefined;
  if (state.error !== undefined) throw state.error;
  return state.value;
}

/* ---------- synced copies (convex/sync.ts) ---------- */

/** The signed-in account the copies belong to (null until known). */
function useCopyOwner(): string | null {
  const auth = useConvexAuth();
  const me = useQuery(api.me.get, auth.isLoading ? "skip" : {});
  const ready = useAuthReady();
  return ready && me?.status === "signedIn" ? me.email : null;
}

type GuestRow = FunctionReturnType<typeof api.sync.guests>["rows"][number];
type InboxRow = FunctionReturnType<typeof api.sync.inbox>["rows"][number];

/** The whole guest list, kept in the app and updated with only the changed rows. */
function useGuestRows() {
  return useSyncedRows<GuestRow>(useConvex(), api.sync.guests, {}, useCopyOwner(), true);
}
/** Every chat the account may see, kept the same way. */
function useInboxRows() {
  return useSyncedRows<InboxRow>(useConvex(), api.sync.inbox, {}, useCopyOwner(), true);
}
/** Owners, test numbers, test mode and the caller: joined with the synced rows. */
function useSyncMeta() {
  return useCoalescedQuery(api.sync.meta, {});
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
          clearSyncedCopies();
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
    const rows = useGuestRows();
    const meta = useSyncMeta();
    const unread = useAuthedQuery(api.inbox.unread, {});
    return useMemo(() => {
      if (!rows || !meta || unread === undefined) return undefined;
      const d = dashboardStats(rows, meta.owners);
      return {
        // "sent" = accepted by WhatsApp; "delivered" = reached the phone
        totals: { ...d.totals, sent: d.totals.invitationAccepted, delivered: d.totals.invitationDelivered },
        byCategory: d.byCategory.map((x) => ({ ...x, sent: x.invitationAccepted, delivered: x.invitationDelivered })),
        byAssignee: d.byAssignee.map((x) => ({ ...x, sent: x.invitationAccepted, delivered: x.invitationDelivered })),
        unreadConversations: unread,
        testMode: meta.testMode,
      };
    }, [rows, meta, unread]);
  },

  useUnreadCount() {
    return useAuthedQuery(api.inbox.unread, {});
  },

  // The guest list is the app's synced copy (only changed rows come from the server); search, filters,
  // order, chips and the dashboard are all computed here from it.
  useGuests(f) {
    const rows = useGuestRows();
    const meta = useSyncMeta();
    const { search, category, rsvp, assigneeId } = f;
    return useMemo(() => {
      if (!rows || !meta) return undefined;
      const names = new Map(meta.owners.map((o) => [o._id, o.name]));
      const list = filterGuests(rows, { search, category, rsvp, assigneeId });
      // Test guests first (badge), then the sheet order.
      const sorted = [...list.filter((g) => g.isTest), ...sortForSheet(list.filter((g) => !g.isTest))];
      return sorted.map((g) => ({ ...g, delivery: g.invitationDelivery, assigneeName: g.assigneeId ? names.get(g.assigneeId) : undefined }));
    }, [rows, meta, search, category, rsvp, assigneeId]);
  },
  useGuestCounts(f) {
    const rows = useGuestRows();
    const meta = useSyncMeta();
    const { search, rsvp } = f;
    return useMemo(() => (rows && meta ? guestCounts(filterGuests(rows, { search, rsvp }), meta.owners) : undefined), [rows, meta, search, rsvp]);
  },
  useAssignees(enabled = true) {
    const list = useCoalescedQuery(api.settings.assignees, enabled ? {} : "skip");
    // Counted here from the synced guest list (the same copy every screen shares).
    const rows = useSyncedRows<GuestRow>(useConvex(), api.sync.guests, enabled ? {} : "skip", useCopyOwner(), true);
    return useMemo(
      () => (list && rows ? list.map((a) => ({ ...a, guestCount: rows.filter((g) => !g.isTest && g.assigneeId === a._id).length })) : undefined),
      [list, rows],
    );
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
    const publishRsvp = useAction(api.templates.publishRsvp);
    const importFromManager = useAction(api.templates.importFromManager);
    const acknowledge = useMutation(api.templates.acknowledgeContentChange);
    const uploadUrl = useMutation(api.templates.generateUploadUrl);
    return useMemo(
      () => ({
        publishRsvp: () => publishRsvp({ confirmed: true }),
        importFromManager: () => importFromManager({}),
        save: async ({ id, header, cards, ...rest }) =>
          save({
            ...rest,
            cards: cards?.map(({ storageId, text, button, url }) => ({ storageId: storageId as Id<"_storage">, text, button, url })),
            title: rest.title || undefined,
            id: id ? tid(id) : undefined,
            header: header && { ...header, storageId: header.storageId as Id<"_storage"> | undefined },
          }),
        uploadHeaderFile: async (file) => {
          const url = await uploadUrl({});
          const res = await fetch(url, { method: "POST", headers: { "Content-Type": file.type || "application/octet-stream" }, body: file });
          if (!res.ok) throw new Error("تعذّر رفع الملف؛ تحقق من الاتصال وحاول مرة أخرى");
          const { storageId } = (await res.json()) as { storageId: string };
          return { storageId, url: URL.createObjectURL(file) };
        },
        remove: (id) => remove({ id: tid(id) }),
        submit: (id) => submit({ id: tid(id) }),
        refresh: () => refresh({}),
        acknowledgeContentChange: (id, revision, buttons, importPurpose) => acknowledge({ templateId: tid(id), revision, buttons, importPurpose }),
      }),
      [save, remove, submit, refresh, publishRsvp, importFromManager, acknowledge, uploadUrl],
    );
  },

  useCampaigns() {
    // The list changes only when a campaign starts, stops or ends; the counts (one small row each) with
    // every send and delivery report.
    const list = useCoalescedQuery(api.campaigns.list, {}, 3000);
    const counts = useCoalescedQuery(api.campaigns.counts, {}, 3000);
    const titles = useTemplateTitles();
    return useMemo(() => {
      if (!list || !counts || !titles) return undefined;
      const live = new Map(counts.map((c) => [c.campaignId as string, c.counts]));
      return list.map((c) => toCampaign({ ...c, counts: live.get(c._id) ?? c.counts }, titles));
    }, [list, counts, titles]);
  },
  useCampaign(id) {
    const c = useCoalescedQuery(api.campaigns.get, id ? { id: kid(id) } : "skip", 2000);
    // The failed-row analysis is its own query, needed only when something failed.
    const f = useCoalescedQuery(api.campaigns.failures, id && c && c.counts.failed > 0 ? { id: kid(id) } : "skip");
    const titles = useTemplateTitles();
    return useMemo(
      () => (c === undefined || !titles ? undefined : c === null ? null : toCampaign({ ...c, ...(f ?? {}) }, titles)),
      [c, f, titles],
    );
  },
  useRecipients(id, status) {
    // The campaign's rows are a synced copy: a status update brings back that one row.
    const rows = useSyncedRows<ServerRecipient>(useConvex(), api.sync.recipients, id ? { campaignId: kid(id) } : "skip", useCopyOwner(), false);
    const guests = useGuestRows();
    return useMemo(() => {
      if (!rows || !guests) return undefined;
      const names = new Map(guests.map((g) => [g._id as string, g.name]));
      // The order of the server's index: by status, then oldest first.
      const list = (status ? rows.filter((r) => r.status === status) : [...rows]).sort(
        (a, b) => (a.status < b.status ? -1 : a.status > b.status ? 1 : 0) || a._creationTime - b._creationTime,
      );
      return list.map((r) => toRecipient(r, names));
    }, [rows, guests, status]);
  },
  useCampaignActions() {
    const client = useConvex();
    const start = useMutation(api.campaigns.start);
    const pause = useMutation(api.campaigns.pause);
    const cancel = useMutation(api.campaigns.cancel);
    const resume = useMutation(api.campaigns.resume);
    const retryFailed = useMutation(api.campaigns.retryFailed);
    const acceptTemplateChange = useMutation(api.campaigns.acceptTemplateChange);
    const resolveUncertain = useMutation(api.campaigns.resolveUncertain);
    const testSend = useAction(api.campaigns.testSend);
    return useMemo(
      () => ({
        report: (templateId, days) => client.action(api.whatsapp.graph.templateReport, { templateId: tid(templateId), days }),
        preview: async (templateId, audience, timing) => {
          await client.action(api.whatsapp.graph.preflight, {});
          const p = await client.query(api.campaigns.preview, { templateId: tid(templateId), audience: aud(audience), ...timing });
          return {
            previewToken: p.previewToken,
            health: p.health,
            count: p.count,
            audienceCount: p.audienceCount,
            alreadySent: p.alreadySent,
            skippedInvitedAlready: p.skippedInvitedAlready,
            testModeLimited: p.testModeLimited,
            samples: p.samples,
            stopped: p.stopped, blocked: p.blocked, incomplete: p.incomplete,
            buttons: p.buttons,
          };
        },
        // previewToken ties the start to the preview the admin saw; a stale one is refused by the server
        start: (templateId, audience, previewToken, timing) => start({ templateId: tid(templateId), audience: aud(audience), previewToken: previewToken ?? "", ...timing }),
        cancel: (id) => cancel({ campaignId: kid(id) }),
        pause: (id) => pause({ campaignId: kid(id) }),
        resume: async (id) => {
          await client.action(api.whatsapp.graph.preflight, {});
          return resume({ campaignId: kid(id) });
        },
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
      [client, start, pause, cancel, resume, retryFailed, acceptTemplateChange, resolveUncertain, testSend],
    );
  },

  // The inbox is the app's synced copy of every chat the account may see; search, chips and filters run here.
  useConversations(search, filter) {
    const rows = useInboxRows();
    const meta = useSyncMeta();
    return useMemo(() => {
      if (!rows || !meta) return undefined;
      const names = new Map(meta.owners.map((o) => [o._id, o.name]));
      const list = rows
        .map((r) => ({
          ...r,
          assigneeName: r.assigneeId ? names.get(r.assigneeId) : undefined,
          isTestNumber: meta.testNumbers.includes(r.phone),
        }))
        .sort((a, b) => b.lastMessageAt - a.lastMessageAt);
      return filterChats(list, search, filter, meta.mine?.id ?? null);
    }, [rows, meta, search, filter]);
  },
  useInboxFilters() {
    const rows = useInboxRows();
    const meta = useSyncMeta();
    return useMemo(() => {
      if (!rows || !meta) return undefined;
      const list = inboxChips(rows, { role: meta.role, mine: meta.mine }, meta.owners);
      return {
        // inbox-only accounts cannot read settings: the test-mode banner comes from here
        testMode: meta.testMode,
        testModeSettling: meta.testModeSettling,
        unread: list.find((f) => f.kind === "unread")?.count ?? 0,
        mine: list.find((f) => f.kind === "mine")?.count,
        categories: list.filter((f) => f.kind === "category" && f.category).map((f) => ({ category: f.category!, count: f.count })),
        assignees: list
          .filter((f) => f.kind === "assignee" && f.assigneeId)
          .map((f) => ({ assigneeId: f.assigneeId as string, name: f.name ?? "", count: f.count })),
      };
    }, [rows, meta]);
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
    const sendChat = useAction(api.inbox.sendChat);
    const shareActivity = useAction(api.whatsapp.send.shareActivity);
    const setBlocked = useAction(api.whatsapp.send.setBlocked);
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
        sendText: async (id, text, replyTo, previewUrl) =>
          toOutcome(await sendText({ conversationId: cid(id), text, replyTo: replyTo as Id<"messages"> | undefined, previewUrl })),
        sendChat: async (id, chat, replyTo) =>
          toOutcome(await sendChat({ conversationId: cid(id), chat, replyTo: replyTo as Id<"messages"> | undefined })),
        shareActivity: (messageId, typing) => shareActivity({ messageId: messageId as Id<"messages">, typing }),
        setBlocked: (id, block) => setBlocked({ conversationId: cid(id), block }),
        react: async (messageId, emoji) => toOutcome(await react({ messageId: messageId as Id<"messages">, emoji })),
        setGuestRsvp: (id, rsvp) => setGuestRsvp({ conversationId: cid(id), rsvp }),
        sendTemplate: async (id, templateId, confirmDuplicate) =>
          toOutcome(await sendTemplate({ conversationId: cid(id), templateId: tid(templateId), confirmDuplicate })),
        sendMedia: async (id, file, caption, replyTo, as) => {
          const url = await generateUploadUrl({});
          const res = await fetch(url, { method: "POST", headers: { "Content-Type": file.type || "application/octet-stream" }, body: file });
          if (!res.ok) throw new Error("تعذّر رفع الملف؛ تحقق من الاتصال وحاول مرة أخرى");
          const { storageId } = (await res.json()) as { storageId: Id<"_storage"> };
          return toOutcome(
            await sendMedia({
              as,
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
      [markRead, sendText, sendChat, shareActivity, setBlocked, sendTemplate, deleteConversation, deleteAll, generateUploadUrl, sendMedia, retryMedia, react, setGuestRsvp],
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
    const st = useCoalescedQuery(api.sheet.status, {});
    // Counted here from the synced guest list (the query no longer reads every guest).
    const rows = useGuestRows();
    return useMemo(() => st && { ...st, guestCount: rows ? rows.filter((g) => !g.isTest).length : 0 }, [st, rows]);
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
