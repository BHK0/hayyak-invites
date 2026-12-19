// Development-only in-memory backend for ?mock=1. Never shipped (see src/main.tsx).
// Options in the URL: role=member to see the member view, me=out / me=denied for the
// sign-in states, test=off to see the app without the test-mode banner (mock data only),
// stale=1 to make the first campaign start fail as "preview out of date",
// role=inbox for a "محادثات فقط" account (linked to إبراهيم المقبل; add owner=none for an unlinked one),
// settling=2 to see test mode still settling, slow=N to add N seconds before a chat message is stored,
// reactFail=1 to have WhatsApp refuse every emoji reaction.
// Connection faults (authBlip=N, authDrop=N, authGone=1, outdated=1, faultAt=S) are described at `fault` below.
import { useMemo, useSyncExternalStore } from "react";
import { ConvexError } from "convex/values";
import type { Backend } from "../backend/Backend";
import { clearSigningOut, markSigningOut } from "../backend/authIntent";
import { SIGNED_OUT_TEXT } from "../lib/errors";
import { CATEGORIES } from "../lib/categories";
import { renderBody, toLocalPhone, windowOpen } from "../lib/format";
import { personalize } from "../../convex/lib/templates";
import { classifyUpload } from "../../convex/lib/media";
import { audienceCategories } from "../../convex/lib/audience";
import { quoteOf } from "../components/MessageActions";
import type { Audience, Conversation, CountSet, Guest, InboxFilter, Me, Recipient, Rsvp } from "../lib/types";
import { buildFixtures, MOCK_NOW } from "./fixtures";

const wait = (ms = 350) => new Promise((r) => setTimeout(r, ms));
/** Uploaded header files in mock mode: storage id -> a link to the picked file. */
const mockFiles = new Map<string, string>();

export function createMockBackend(params: URLSearchParams): Backend {
  const db = buildFixtures();
  if (params.get("test") === "off") db.settings.testMode = false;
  if (params.get("settling")) db.settings.testModeSettling = Number(params.get("settling"));
  const role = params.get("role") === "member" ? "member" : params.get("role") === "inbox" ? "inbox" : "admin";
  if (role === "inbox" && params.get("owner") === "none") db.assignees.forEach((a) => a.email === "reception.desk@example.com" && (a.email = undefined));
  const myEmail = role === "admin" ? "organiser@example.com" : role === "member" ? "helper.one@example.com" : "reception.desk@example.com";
  const ownerFor = (email: string) => {
    const a = db.assignees.find((x) => x.email === email);
    return a ? { _id: a._id, name: a.name } : null;
  };
  let me: Me =
    params.get("me") === "out"
      ? { status: "signedOut" }
      : params.get("me") === "denied"
        ? { status: "notAllowed", email: "someone@example.com" }
        : { status: "signedIn", email: myEmail, role, assignee: ownerFor(myEmail) };
  const myOwner = () => (me.status === "signedIn" ? (me.assignee?._id ?? null) : null);
  const ownerOfConv = (c: Conversation) => db.guests.find((g) => g._id === c.guestId)?.assigneeId;
  // what this account may see: everything, or (inbox role) only its owner's guests
  const visible = (c: Conversation) =>
    me.status !== "signedIn" || me.role !== "inbox" || (!!myOwner() && ownerOfConv(c) === myOwner());
  const matches = (c: Conversation, f?: InboxFilter) => {
    if (!f || f.kind === "all") return true;
    if (f.kind === "unread") return c.unreadCount > 0;
    if (f.kind === "mine") return !!myOwner() && ownerOfConv(c) === myOwner();
    if (f.kind === "assignee") return ownerOfConv(c) === f.assigneeId;
    return c.guestCategory === f.category;
  };
  const withOwner = (c: Conversation): Conversation => ({
    ...c,
    assigneeName: db.assignees.find((a) => a._id === ownerOfConv(c))?.name,
  });
  const ownerName = (id?: string | null) => (id ? db.assignees.find((a) => a._id === id)?.name : undefined);
  // templates already sent (or maybe sent) to a conversation, for the duplicate check
  const sentTemplates = new Set<string>();
  db.conversations.forEach((c) => c.guestId && ["t1", "t2"].forEach((t) => sentTemplates.add(`${c._id}:${t}`)));

  // conversations whose chat-list line is "reacted with…" until the next message
  const reactedLine = new Map<string, string>();
  const quotedIn = (convId: string, messageId?: string) => {
    const q = messageId ? db.messages[convId]?.find((x) => x._id === messageId) : undefined;
    return q ? quoteOf(q) : undefined;
  };
  let staleOnce = params.get("stale") === "1";
  let changedAgainOnce = params.get("changedAgain") === "1";
  if (params.get("pendingStatus"))
    db.campaigns.forEach((c) => c.pendingTemplate && (c.pendingTemplate.status = params.get("pendingStatus")!));
  let version = 0;
  const listeners = new Set<() => void>();
  const bump = () => {
    version++;
    listeners.forEach((l) => l());
  };
  const subscribe = (l: () => void) => {
    listeners.add(l);
    return () => listeners.delete(l);
  };
  const useVersion = () => useSyncExternalStore(subscribe, () => version);

  /*
   * Connection faults, to rehearse coming back from the background. Each starts `faultAt`
   * seconds after load (default 2) so the screen first loads normally:
   *   authBlip=N  every query fails "not signed in" for N seconds while the client still thinks it
   *               is signed in (the worst case: the server saw no session), then recovers
   *   authDrop=N  the client itself loses the session for N seconds: queries are skipped and
   *               me reads signed out, then the session returns
   *   authGone=1  like authBlip, but the session never comes back
   *   outdated=1  every query fails the way an old build does after a deploy
   *   queryError=N every query fails with an ordinary server error for N seconds (the red card;
   *               its retry button works once the N seconds are over)
   */
  const fault =
    params.get("authBlip") !== null
      ? { mode: "blip" as const, secs: Number(params.get("authBlip")) || 4 }
      : params.get("authDrop") !== null
        ? { mode: "drop" as const, secs: Number(params.get("authDrop")) || 4 }
        : params.get("authGone") !== null
          ? { mode: "blip" as const, secs: Infinity }
          : params.get("outdated") !== null
            ? { mode: "outdated" as const, secs: Infinity }
            : params.get("queryError") !== null
              ? { mode: "other" as const, secs: Number(params.get("queryError")) || 4 }
              : null;
  let faultOn = false;
  if (fault) {
    const at = (Number(params.get("faultAt") ?? 2) || 0) * 1000;
    setTimeout(() => {
      faultOn = true;
      bump();
    }, at);
    if (Number.isFinite(fault.secs))
      setTimeout(() => {
        faultOn = false;
        bump();
      }, at + fault.secs * 1000);
  }
  const authReady = () => !(faultOn && fault?.mode === "drop");

  function useDerived<T>(fn: () => T, deps: unknown[]): T | undefined {
    const v = useVersion();
    const value = useMemo(fn, [v, ...deps]);
    if (faultOn && fault?.mode === "blip") throw new ConvexError(SIGNED_OUT_TEXT);
    if (faultOn && fault?.mode === "outdated")
      throw new Error(
        "[CONVEX Q(inbox:conversations)] [Request ID: 5c1d0e2f] Server Error\nArgumentValidationError: Object contains extra field `filter` that is not in the validator.",
      );
    if (faultOn && fault?.mode === "other") throw new ConvexError("تعذّر قراءة البيانات من الخادم.");
    if (!authReady()) return undefined; // skipped, as the real adapter does without a confirmed session
    return value;
  }
  const fail = (msg: string): never => {
    throw new ConvexError(msg);
  };
  const requireAdmin = () => {
    if (me.status !== "signedIn" || me.role !== "admin") fail("هذا الإجراء للمشرف فقط.");
  };
  const guestOf = (id: string) => db.guests.find((g) => g._id === id) ?? fail("الضيف غير موجود.");
  const counts = (gs: Guest[]): CountSet => ({
    total: gs.length,
    sent: gs.filter((g) => g.invitationSentAt).length,
    delivered: gs.filter((g) => g.delivery === "delivered" || g.delivery === "read").length,
    confirmed: gs.filter((g) => g.rsvp === "confirmed").length,
    declined: gs.filter((g) => g.rsvp === "declined").length,
    noAnswer: gs.filter((g) => g.rsvp === "none").length,
  });
  const audienceGuests = (a: Audience) => {
    const gs = db.guests.filter((g) => !g.isTest);
    switch (a.kind) {
      case "all":
        return gs;
      case "category":
        return gs.filter((g) => audienceCategories(a).includes(g.category) && !(a.excludeDeclined && g.rsvp === "declined") && !(a.onlyNoAnswer && g.rsvp !== "none"));
      case "notSent":
        return gs.filter((g) => !g.invitationSentAt);
      case "noAnswer":
        return gs.filter((g) => g.rsvp === "none");
      case "invitedNoAnswer":
        return gs.filter((g) => g.invitationSentAt !== undefined && g.rsvp === "none");
      case "confirmed":
        return gs.filter((g) => g.rsvp === "confirmed");
      case "declined":
        return gs.filter((g) => g.rsvp === "declined");
      case "test":
        return [];
      case "failed": {
        const ids = new Set(
          Object.entries(db.recipients)
            .filter(([cid]) => !a.campaignId || cid === a.campaignId)
            .flatMap(([, rows]) => rows.filter((r) => r.status === "failed").map((r) => r.guestId)),
        );
        return gs.filter((g) => ids.has(g._id));
      }
    }
  };
  const recount = (id: string) => {
    const c = db.campaigns.find((x) => x._id === id)!;
    const rs = db.recipients[id] ?? [];
    const n = { total: rs.length, queued: 0, sending: 0, accepted: 0, held: 0, sent: 0, delivered: 0, read: 0, failed: 0, blocked: 0, uncertain: 0 };
    rs.forEach((r) => n[r.status]++);
    c.counts = n;
  };
  const finishQueue = (id: string, reason: "expired" | "cancelled") => {
    const c = db.campaigns.find((x) => x._id === id);
    if (!c || c.status === "done") return;
    for (const row of db.recipients[id]) {
      if (row.status !== "queued") continue;
      row.status = "blocked";
      row.errorArabic = reason === "expired" ? "انتهت مهلة الإرسال" : "ألغى المشرف الإرسال";
    }
    c.endReason = reason;
    c.status = "done";
    recount(id);
    bump();
  };
  const runCampaign = (id: string) => {
    const c = db.campaigns.find((x) => x._id === id);
    if (!c || c.status === "done") return;
    if (c.expiresAt && c.expiresAt <= Date.now()) return finishQueue(id, "expired");
    if (c.status === "paused" || (c.scheduledAt && c.scheduledAt > Date.now())) {
      setTimeout(() => runCampaign(id), 1200);
      return;
    }
    c.status = "running";
    const next = db.recipients[id].find(r => r.status === "queued");
    if (!next) c.status = "done";
    else {
      const keep = c.testMode || audienceGuests(c.audience).some(g => g._id === next.guestId);
      next.status = keep ? "sent" : "blocked";
      if (!keep) next.errorArabic = "لم يعد الضيف ضمن المجموعة المختارة";
      next.updatedAt = Date.now();
      recount(id);
      setTimeout(() => runCampaign(id), 1200);
    }
    bump();
  };
  const log = (action: string, detail?: string) =>
    db.audit.unshift({ _id: `a${Date.now()}`, at: Date.now(), actorEmail: me.status === "signedIn" ? me.email : "", action, detail });

  return {
    kind: "mock",
    useMe: () => {
      useVersion();
      return authReady() ? me : { status: "signedOut" };
    },
    useAuthReady: () => {
      useVersion();
      return authReady();
    },
    useAuthActions: () => ({
      signInWithGoogle: async () => {
        clearSigningOut();
        await wait();
        me = { status: "signedIn", email: "organiser@example.com", role: "admin" };
        bump();
      },
      signOut: async () => {
        markSigningOut();
        me = { status: "signedOut" };
        bump();
      },
      signInError: params.get("signinError") ? "هذا البريد غير مسموح له باستخدام التطبيق" : null,
    }),

    useDashboard: () =>
      useDerived(() => {
        const gs = db.guests.filter((g) => !g.isTest);
        return {
          totals: counts(gs),
          byCategory: CATEGORIES.map((c) => ({ category: c, ...counts(gs.filter((g) => g.category === c)) })),
          byAssignee: db.assignees.map((a) => ({ assigneeId: a._id, name: a.name, ...counts(gs.filter((g) => g.assigneeId === a._id)) })),
          unreadConversations: db.conversations.filter((c) => c.unreadCount > 0).length,
          testMode: db.settings.testMode,
        };
      }, []),

    useUnreadCount: () => useDerived(() => db.conversations.filter((c) => c.unreadCount > 0).length, []),

    useGuests: (f) =>
      useDerived(() => {
        const q = f.search?.trim();
        return db.guests
          .filter((g) => !f.category || g.category === f.category)
          .filter((g) => !f.rsvp || g.rsvp === f.rsvp)
          .filter((g) => !f.assigneeId || g.assigneeId === f.assigneeId)
          .filter(
            (g) =>
              !q ||
              g.name.includes(q) ||
              (g.greetingName ?? "").includes(q) ||
              g.phone.includes(q.replace(/^0/, "")) ||
              toLocalPhone(g.phone).includes(q),
          );
      }, [f.search, f.category, f.rsvp, f.assigneeId]),
    useAssignees: (enabled = true) =>
      useDerived(
        () =>
          enabled
            ? db.assignees.map((a) => ({ ...a, guestCount: db.guests.filter((g) => !g.isTest && g.assigneeId === a._id).length }))
            : undefined,
        [enabled],
      ),
    useGuestCounts: (f) =>
      useDerived(() => {
        const q = f.search?.trim();
        const gs = db.guests
          .filter((g) => !f.rsvp || g.rsvp === f.rsvp)
          .filter((g) => !q || g.name.includes(q) || toLocalPhone(g.phone).includes(q));
        const real = gs.filter((g) => !g.isTest);
        return {
          total: real.length,
          byCategory: CATEGORIES.map((c) => ({ category: c, count: real.filter((g) => g.category === c).length })),
          byAssignee: db.assignees.map((a) => ({ assigneeId: a._id, name: a.name, count: real.filter((g) => g.assigneeId === a._id).length })),
          testGuests: gs.length - real.length,
        };
      }, [f.search, f.rsvp]),
    useGuestActions: () => ({
      create: async (input) => {
        await wait();
        if (db.guests.some((g) => g.phone === input.phone)) fail("هذا الرقم مسجّل لضيف آخر.");
        // no owner chosen: the owner with the fewest guests takes it (never unowned)
        const auto = [...db.assignees].sort(
          (x, y) => db.guests.filter((g) => g.assigneeId === x._id).length - db.guests.filter((g) => g.assigneeId === y._id).length,
        )[0]._id;
        const owner = input.assigneeId || auto;
        db.guests.push({
          ...input,
          assigneeId: owner,
          assigneeName: ownerName(owner),
          _id: `g${Date.now()}`,
          isTest: false,
          rsvpSource: input.rsvp !== "none" ? "manual" : undefined,
        });
        bump();
      },
      update: async (id, input) => {
        await wait();
        if (db.guests.some((g) => g.phone === input.phone && g._id !== id)) fail("هذا الرقم مسجّل لضيف آخر.");
        if (!guestOf(id).isTest && input.assigneeId === null) fail("لا بد من مسؤول لكل ضيف");
        Object.assign(guestOf(id), { ...input, assigneeId: input.assigneeId ?? undefined, assigneeName: ownerName(input.assigneeId) });
        bump();
      },
      setRsvp: async (id, rsvp: Rsvp) => {
        await wait(200);
        Object.assign(guestOf(id), { rsvp, rsvpAt: Date.now(), rsvpSource: "manual" });
        bump();
      },
      openConversation: async (id) => db.guests.find((g) => g._id === id)?.conversationId ?? db.conversations[0]._id,
      remove: async (id) => {
        await wait();
        requireAdmin();
        db.guests = db.guests.filter((g) => g._id !== id);
        log("guest.remove", id);
        bump();
      },
    }),

    useTemplates: () => useDerived(() => [...db.templates], []),
    useTemplateActions: () => ({
      publishRsvp: async () => "1000000000001",
      importFromManager: async () => ({ imported: 0, skipped: 0 }),
      save: async (input) => {
        await wait();
        requireAdmin();
        if (!/^[a-z0-9_]+$/.test(input.name)) fail("اسم القالب بالإنجليزية الصغيرة والأرقام و _ فقط.");
        const headerUrl = input.header?.storageId ? (mockFiles.get(input.header.storageId) ?? db.templates.find((x) => x._id === input.id)?.headerUrl) : null;
        const cardUrls = input.cards?.map((c) => mockFiles.get(c.storageId) ?? null);
        if (input.id) {
          const t = db.templates.find((x) => x._id === input.id)!;
          Object.assign(t, input, { headerUrl, cardUrls, editFrom: t.status === "draft" ? t.editFrom : t.status, status: "draft" });
          bump();
          return t._id;
        }
        const _id = `t${Date.now()}`;
        db.templates.push({ ...input, headerUrl, cardUrls, _id, language: input.language ?? "ar", status: "draft" });
        bump();
        return _id;
      },
      uploadHeaderFile: async (file) => {
        await wait(600);
        const storageId = `file${Date.now()}`;
        const url = URL.createObjectURL(file);
        mockFiles.set(storageId, url);
        return { storageId, url };
      },
      remove: async (id) => {
        await wait();
        requireAdmin();
        db.templates = db.templates.filter((t) => t._id !== id);
        bump();
      },
      submit: async (id) => {
        await wait(800);
        requireAdmin();
        const t = db.templates.find((x) => x._id === id)!;
        t.status = "PENDING";
        t.editFrom = undefined;
        t.lastSyncedAt = Date.now();
        log("template.submit", t.name);
        bump();
      },
      refresh: async () => {
        await wait(800);
        db.templates.forEach((t) => t.status !== "draft" && (t.lastSyncedAt = Date.now()));
        bump();
      },
      acknowledgeContentChange: async (id, _revision, buttons) => {
        await wait(200);
        requireAdmin();
        const t = db.templates.find((x) => x._id === id)!;
        if (t.buttonsPending?.reason === "changed") {
          if (!buttons || buttons.length !== (t.buttonsPending.labels ?? []).length) fail("اختر وظيفة كل زر");
          t.buttons = buttons!;
          t.buttonsPending = null;
        }
        t.contentChangePending = false;
        t.sendBlocked = null;
        bump();
      },
    }),

    useCampaigns: () => useDerived(() => [...db.campaigns].sort((a, b) => b.createdAt - a.createdAt), []),
    useCampaign: (id) => useDerived(() => (id ? (db.campaigns.find((c) => c._id === id) ?? null) : null), [id]),
    useRecipients: (id, status) =>
      useDerived(
        () => (id ? (db.recipients[id] ?? []).filter((r) => !status || r.status === status) : []),
        [id, status],
      ),
    useCampaignActions: () => ({
      cancel: async (id) => { requireAdmin(); finishQueue(id, "cancelled"); },
      report: async () => {
        requireAdmin();
        return {
          currency: "SAR", missing: [],
          days: [{ date: Date.now(), product: "CLOUD_API", sent: 45, delivered: 42, read: 29, spent: 6.72,
            clicks: [{ type: "quick_reply_button", label: "تأكيد الحضور", count: 18 }] }],
          benchmarks: { readRate: 69, readBenchmark: 73, clickRate: 21, clickBenchmark: 15 },
        };
      },
      preview: async (templateId, audience) => {
        await wait(500);
        requireAdmin();
        const t = db.templates.find((x) => x._id === templateId)!;
        const gs = audienceGuests(audience);
        const limited = db.settings.testMode;
        const list = limited ? db.guests.filter((g) => g.isTest) : gs;
        return {
          previewToken: `p${Date.now()}`,
          health: { status: "AVAILABLE", blocked: false, limit: 2000, estimatedRemaining: 1930, marketing: "ONBOARDED" },
          count: list.length,
          audienceCount: gs.length,
          alreadySent: limited ? 0 : Math.min(3, gs.length),
          skippedInvitedAlready: !limited && t.purpose === "invitation" ? 2 : 0,
          testModeLimited: limited,
          samples: list.map((g) => ({
            name: g.name,
            phone: g.phone,
            body: personalize(t, g.greetingName ?? g.name, g).body,
            urls: personalize(t, g.greetingName ?? g.name, g).urls,
            headerText: t.header?.format === "TEXT" && t.header.text ? renderBody(t.header.text, g.greetingName ?? g.name) : undefined,
          })),
          buttons: t.buttons.map((b) => b.text),
        };
      },
      start: async (templateId, audience, previewToken, timing) => {
        await wait(600);
        requireAdmin();
        if (!previewToken) fail("اعرض المعاينة أولًا.");
        if (staleOnce) {
          staleOnce = false;
          fail("تغيّرت البيانات منذ المعاينة؛ اعرض المعاينة من جديد ثم أرسل");
        }
        const t = db.templates.find((x) => x._id === templateId)!;
        const list = db.settings.testMode ? db.guests.filter((g) => g.isTest) : audienceGuests(audience);
        const _id = `k${Date.now()}`;
        db.recipients[_id] = list.map(
          (g, i): Recipient => ({ _id: `${_id}-${i}`, guestId: g._id, name: g.name, phone: g.phone, status: "queued" }),
        );
        db.campaigns.push({
          _id,
          templateId,
          templateName: t.name,
          templateTitle: t.title,
          purpose: t.purpose,
          audience,
          ...timing,
          status: timing?.scheduledAt ? "queued" : "running",
          counts: { total: 0, queued: 0, sending: 0, accepted: 0, held: 0, sent: 0, delivered: 0, read: 0, failed: 0, blocked: 0, uncertain: 0 },
          createdBy: me.status === "signedIn" ? me.email : "",
          createdAt: Date.now(),
          testMode: db.settings.testMode,
        });
        recount(_id);
        bump();
        setTimeout(() => runCampaign(_id), 1200);
        return _id;
      },
      pause: async (id) => {
        await wait(200);
        db.campaigns.find((c) => c._id === id)!.status = "paused";
        bump();
      },
      acceptTemplateChange: async (id, snap) => {
        await wait(300);
        requireAdmin();
        const c = db.campaigns.find((x) => x._id === id)!;
        const pt = c.pendingTemplate;
        if (changedAgainOnce && pt) {
          // simulate WhatsApp changing the template again while the sheet was open
          changedAgainOnce = false;
          c.pendingTemplate = { ...pt, revision: pt.revision + 1, contentHash: `${pt.contentHash}-b`, bodyText: pt.bodyText.replace("في قاعة الفرح", "في قاعة الربيع") };
          bump();
          fail("تغيّر القالب مرة أخرى؛ راجعه من جديد");
        }
        if (!pt || pt.revision !== snap.revision || pt.contentHash !== snap.contentHash) fail("تغيّر القالب مرة أخرى؛ راجعه من جديد");
        c.templateChangePending = false;
        c.pendingTemplate = null;
        bump();
      },
      resume: async (id) => {
        await wait(200);
        const c = db.campaigns.find((x) => x._id === id)!;
        if (c.templateChangePending) fail("تغيّر القالب بعد المراجعة؛ راجعه واقبل التغيير أولاً");
        c.status = c.scheduledAt && c.scheduledAt > Date.now() ? "queued" : db.recipients[id].some((r) => r.status === "queued") ? "running" : "done";
        c.pausedReason = undefined;
        bump();
      },
      retryFailed: async (id) => {
        await wait(300);
        requireAdmin();
        const c = db.campaigns.find((x) => x._id === id)!;
        if (db.settings.testMode && !c.testMode) fail("وضع التجربة مفعّل؛ أوقفه أولاً لاستئناف حملة حقيقية");
        let requeued = 0;
        // only definite failures that never reached WhatsApp; retrying never resumes the campaign
        db.recipients[id].forEach((r) => {
          if (r.status === "failed" && !r.closedUncertain && requeued < (c.retryableFailed ?? Infinity)) {
            r.status = "queued";
            r.errorArabic = r.errorMessage = undefined;
            requeued++;
          }
        });
        c.retryableFailed = 0;
        if (c.status === "done") c.status = "paused";
        recount(id);
        bump();
        return { requeued, skippedDuplicates: 0 };
      },
      resolveUncertain: async (target, as, confirmPhrase) => {
        await wait(300);
        requireAdmin();
        if (as === "resend" && confirmPhrase !== "إعادة الإرسال") fail("عبارة التأكيد غير مطابقة.");
        const id = "campaignId" in target ? target.campaignId : Object.keys(db.recipients).find((k) => db.recipients[k].some((r) => r._id === target.recipientId))!;
        let resolved = 0;
        db.recipients[id].forEach((r) => {
          if (r.status !== "uncertain" || ("recipientId" in target && r._id !== target.recipientId)) return;
          resolved++;
          if (as === "resend") {
            r.status = "queued";
            r.errorArabic = r.errorMessage = undefined;
          } else {
            r.status = "failed";
            r.closedUncertain = true;
          }
        });
        recount(id);
        bump();
        return { resolved, skippedDuplicates: 0 };
      },
      testSend: async () => {
        await wait(700);
        requireAdmin();
        return { status: "sent" as const };
      },
    }),

    useConversations: (search, filter) =>
      useDerived(() => {
        const q = search?.trim();
        return db.conversations
          .filter(visible)
          .filter((c) => matches(c, filter))
          .filter((c) => !q || (c.guestName ?? c.profileName ?? "").includes(q) || toLocalPhone(c.phone).includes(q) || c.phone.includes(q))
          .sort((a, b) => (b.lastMessageAt ?? 0) - (a.lastMessageAt ?? 0))
          .map((c) => (me.status === "signedIn" && me.role === "inbox" ? c : withOwner(c)))
          .map((c) => {
            const last = db.messages[c._id]?.at(-1);
            const reacted = reactedLine.get(c._id);
            return {
              ...c,
              guestRsvp: db.guests.find((g) => g._id === c.guestId)?.rsvp,
              lastPreview: reacted ?? last?.body ?? c.lastPreview,
              lastDirection: reacted ? undefined : last?.direction,
              lastStatus: reacted ? undefined : last?.status,
            };
          });
      }, [search, filter?.kind, filter?.kind === "category" ? filter.category : filter?.kind === "assignee" ? filter.assigneeId : ""]),
    useInboxFilters: () =>
      useDerived(() => {
        const mine = db.conversations.filter(visible);
        const staff = me.status === "signedIn" && me.role !== "inbox";
        const isAdmin = me.status === "signedIn" && me.role === "admin";
        return {
          unread: mine.filter((c) => c.unreadCount > 0).length,
          mine: staff && myOwner() ? mine.filter((c) => ownerOfConv(c) === myOwner()).length : undefined,
          assignees: isAdmin
            ? db.assignees
                .filter((a) => a._id !== myOwner())
                .map((a) => ({ assigneeId: a._id, name: a.name, count: mine.filter((c) => ownerOfConv(c) === a._id).length }))
                .filter((a) => a.count > 0)
            : undefined,
          testMode: db.settings.testMode,
          testModeSettling: db.settings.testMode ? (db.settings.testModeSettling ?? 0) : 0,
          categories: CATEGORIES.map((category) => ({ category, count: mine.filter((c) => c.guestCategory === category).length })).filter(
            (x) => x.count > 0,
          ),
        };
      }, []),
    useMessages: (id) =>
      useDerived(
        () =>
          id
            ? (db.messages[id] ?? []).map((m) => ({
                ...m,
                reactions: m.reactions ? { ...m.reactions } : undefined,
                // WhatsApp knows every message that reached it
                onWhatsApp: m.onWhatsApp ?? (m.direction === "in" || ["sent", "delivered", "read"].includes(m.status)),
              }))
            : [],
        [id],
      ),
    useMessageEvents: (id) => useDerived(() => (id ? [...(db.events[id] ?? [])] : undefined), [id]),
    useDeleteAllPreview: (enabled) =>
      useDerived(
        () =>
          enabled
            ? { conversations: db.conversations.length, messages: Object.values(db.messages).reduce((n, l) => n + l.length, 0), kept: 0, testCampaigns: 0 }
            : undefined,
        [enabled],
      ),
    useInboxActions: () => ({
      deleteConversation: async (id) => {
        await wait();
        requireAdmin();
        db.conversations = db.conversations.filter((x) => x._id !== id);
        delete db.messages[id];
        bump();
      },
      deleteAll: async (phrase) => {
        await wait(400);
        requireAdmin();
        if (phrase !== "حذف كل الرسائل") fail("عبارة التأكيد غير مطابقة.");
        const conversations = db.conversations.length;
        db.conversations = [];
        db.messages = {};
        bump();
        return { conversations, campaigns: 0, kept: 0 };
      },
      markRead: async (id) => {
        const c = db.conversations.find((x) => x._id === id);
        if (c && c.unreadCount) {
          c.unreadCount = 0;
          bump();
        }
      },
      react: async (messageId, emoji) => {
        await wait(Number(params.get("slow") ?? 0) * 1000 + 300);
        const convId = Object.keys(db.messages).find((k) => db.messages[k].some((x) => x._id === messageId));
        const m = convId ? db.messages[convId].find((x) => x._id === messageId) : undefined;
        const c = db.conversations.find((x) => x._id === convId);
        if (!m || !c) return fail("المحادثة غير موجودة");
        if (m.direction !== "in") fail("واتساب يسمح بالتفاعل مع رسائل الضيف فقط");
        if (!windowOpen(c.lastInboundAt, Date.now())) fail("مرّت 24 ساعة على آخر رسالة من هذا الرقم؛ لا يمكن التفاعل الآن");
        if (params.get("reactFail")) return { status: "failed" as const, errorArabic: "الرسالة أقدم من 30 يومًا أو حُذفت" };
        m.reactions = { ...m.reactions, ours: emoji || undefined };
        if (emoji) {
          reactedLine.set(c._id, `تفاعلت بـ ${emoji} على: «${m.body.slice(0, 40)}»`);
          c.lastMessageAt = Date.now();
        } else reactedLine.delete(c._id);
        bump();
        return { status: "sent" as const };
      },
      setGuestRsvp: async (id, rsvp) => {
        await wait(200);
        const c = db.conversations.find((x) => x._id === id);
        if (!c?.guestId) fail("هذا الرقم ليس في قائمة الضيوف");
        Object.assign(guestOf(c!.guestId!), { rsvp, rsvpAt: Date.now(), rsvpSource: "manual" });
        log("guest.rsvp", rsvp);
        bump();
      },
      shareActivity: async () => true,
      setBlocked: async (id, block) => {
        requireAdmin();
        const c = db.conversations.find((x) => x._id === id)!;
        c.blockedAt = block ? Date.now() : undefined;
        bump();
      },
      sendChat: async (id, chat, replyTo) => {
        const { showChat } = await import("../../convex/lib/chat");
        const c = db.conversations.find((x) => x._id === id)!;
        if (!windowOpen(c.lastInboundAt, Date.now())) fail("انتهت نافذة الرد.");
        const card = showChat(chat);
        db.messages[id].push({
          _id: `m${Date.now()}`, direction: "out", kind: "interactive", ...card,
          listLabel: chat.kind === "list" ? chat.label : undefined,
          linkUrl: chat.kind === "url" ? chat.url : undefined,
          quoted: quotedIn(id, replyTo), status: "sent", sentByName: "عبدالرحمن", createdAt: Date.now(),
        });
        c.lastMessageAt = Date.now();
        c.lastPreview = card.body;
        reactedLine.delete(id);
        bump();
        return { status: "sent" };
      },
      sendMedia: async (id, file, caption, replyTo, as) => {
        await wait(500);
        const c = db.conversations.find((x) => x._id === id)!;
        if (!windowOpen(c.lastInboundAt, Date.now())) fail("انتهت نافذة الـ 24 ساعة. أرسل قالبًا معتمدًا بدلًا من ذلك.");
        const kind = classifyUpload(file.type, file.size, as);
        if (!kind.ok) return fail(kind.reason);
        db.messages[id].push({
          _id: `m${Date.now()}`,
          direction: "out",
          kind: "media",
          body: caption ?? "",
          media: { type: kind.type, mime: file.type, filename: file.name, caption, size: file.size, state: "done", url: URL.createObjectURL(file) },
          quoted: quotedIn(id, replyTo),
          status: "sent",
          sentByName: "عبدالرحمن",
          createdAt: Date.now(),
        });
        c.lastMessageAt = Date.now();
        reactedLine.delete(id);
        bump();
        return { status: "sent" };
      },
      retryMedia: async () => {
        await wait();
      },
      sendText: async (id, text, replyTo) => {
        await wait(Number(params.get("slow") ?? 0) * 1000 + 250);
        if (text.includes("ارفض")) fail("تعذّر الإرسال؛ حاول مرة أخرى");
        const c = db.conversations.find((x) => x._id === id)!;
        if (!windowOpen(c.lastInboundAt, Date.now())) fail("انتهت نافذة الـ 24 ساعة. أرسل قالبًا معتمدًا بدلًا من ذلك.");
        const blocked = db.settings.testMode && c.phone !== db.guests[0].phone;
        const mid = `m${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const move = (status: "sent" | "delivered" | "read") => {
          const m = db.messages[id].find((x) => x._id === mid);
          if (m) m.status = status;
          bump();
        };
        db.messages[id].push({
          _id: mid,
          direction: "out",
          kind: "text",
          body: text,
          quoted: quotedIn(id, replyTo),
          status: blocked ? "blocked" : "queued",
          errorArabic: blocked ? "محجوبة: وضع التجربة مفعّل، والرسائل لا تُرسل إلا إلى رقم التجربة." : undefined,
          sentByName: "عبدالرحمن",
          createdAt: Date.now(),
          sentByEmail: me.status === "signedIn" ? me.email : undefined,
        });
        c.lastMessageAt = Date.now();
        c.lastPreview = text;
        reactedLine.delete(id);
        bump();
        if (blocked) return { status: "blocked" as const, errorArabic: "وضع التجربة مفعّل والرقم ليس رقم التجربة" };
        await wait(600);
        move("sent");
        setTimeout(() => move("delivered"), 900);
        setTimeout(() => move("read"), 2200);
        return { status: "sent" as const };
      },
      sendTemplate: async (id, templateId, confirmDuplicate) => {
        await wait(400);
        if (me.status === "signedIn" && me.role === "inbox") fail("هذه الصفحة غير متاحة لحسابك");
        if (sentTemplates.has(`${id}:${templateId}`)) {
          const tp = db.templates.find((x) => x._id === templateId)!;
          if (!confirmDuplicate)
            throw new ConvexError({
              message: "أُرسل هذا القالب لهذا الرقم من قبل أو ربما أُرسل.",
              code: "duplicate",
              reason: templateId === "t1" ? "sent" : "uncertain",
            });
          if (tp.purpose === "invitation") requireAdmin();
        }
        sentTemplates.add(`${id}:${templateId}`);
        const c = db.conversations.find((x) => x._id === id)!;
        const t = db.templates.find((x) => x._id === templateId)!;
        const g = c.guestId ? db.guests.find((x) => x._id === c.guestId) : undefined;
        const blocked = db.settings.testMode && c.phone !== db.guests[0].phone;
        db.messages[id].push({
          _id: `m${Date.now()}`,
          direction: "out",
          kind: "template",
          body: personalize(t, g?.greetingName?.trim() || g?.name || (t.language.startsWith("en") ? "Guest" : "ضيفنا الكريم"), g).body,
          buttonTypes: t.buttons.map((button) => button.type ?? "QUICK_REPLY"),
          buttons: t.buttons.map((b) => b.text),
          status: blocked ? "blocked" : "sent",
          errorArabic: blocked ? "محجوبة: وضع التجربة مفعّل، والرسائل لا تُرسل إلا إلى رقم التجربة." : undefined,
          sentByName: "عبدالرحمن",
          createdAt: Date.now(),
        });
        c.lastMessageAt = Date.now();
        c.lastPreview = `قالب: ${t.title ?? t.name}`;
        bump();
        return blocked
          ? { status: "blocked" as const, errorArabic: "وضع التجربة مفعّل والرقم ليس رقم التجربة" }
          : { status: "sent" as const };
      },
    }),

    useSettings: () => useDerived(() => ({ ...db.settings }), []),
    useAllowedEmails: () => useDerived(() => [...db.allowed], []),
    useAuditLog: (enabled) => useDerived(() => (enabled ? [...db.audit] : undefined), [enabled]),
    useAccountEvents: (enabled) => useDerived(() => (enabled ? [...db.accountEvents] : undefined), [enabled]),
    useSettingsActions: () => ({
      setTestMode: async (on, phrase) => {
        await wait();
        requireAdmin();
        if (!on && phrase !== "إيقاف وضع التجربة") fail("عبارة التأكيد غير مطابقة.");
        // Mock only: flips local state, nothing is sent anywhere.
        db.settings.testMode = on;
        let pausedCampaigns = 0;
        if (on)
          db.campaigns.forEach((c) => {
            if (c.status === "running" || c.status === "queued") {
              c.status = "paused";
              c.pausedReason = "فُعّل وضع التجربة";
              pausedCampaigns++;
            }
          });
        const inFlight = on && pausedCampaigns ? 2 : 0;
        db.settings.testModeSettling = inFlight;
        if (inFlight)
          setTimeout(() => {
            db.settings.testModeSettling = 0;
            bump();
          }, 8000);
        log("settings.testMode", on ? "on" : "off");
        bump();
        return { testMode: on, pausedCampaigns, cancelledMessages: pausedCampaigns ? 3 : 0, inFlight };
      },
      setAutoReply: async (v) => {
        await wait();
        requireAdmin();
        Object.assign(db.settings, {
          autoReplyEnabled: v.enabled,
          autoReplyConfirmText: v.confirmText,
          autoReplyDeclineText: v.declineText,
        });
        bump();
      },
      addTestRecipient: async (phone, name) => {
        await wait();
        requireAdmin();
        const d = phone.replace(/\D/g, "");
        const local = d.startsWith("966") ? "0" + d.slice(3) : d;
        if (!/^05\d{8}$/.test(local)) fail("اكتب رقم جوال سعودي صحيحًا، مثل 05XXXXXXXX");
        const list = (db.settings.extraTestRecipients ??= []);
        if (list.length >= 4) fail("الحد الأقصى 5 أرقام تجربة");
        if (list.some((r) => r.local === local)) fail("هذا الرقم من أرقام التجربة بالفعل");
        list.push({ phone: "966" + local.slice(1), local, guestName: name || `ضيف تجربة ${list.length + 2}`, realGuest: false });
        bump();
        return { realGuest: false };
      },
      updateTestRecipient: async (phone, change) => {
        await wait();
        requireAdmin();
        const list = db.settings.extraTestRecipients ?? [];
        const row = list.find((r) => r.phone === phone);
        if (!row) return fail("هذا الرقم ليس من أرقام التجربة المضافة");
        if (change.newPhone !== undefined) {
          const d = change.newPhone.replace(/\D/g, "");
          const local = d.startsWith("966") ? "0" + d.slice(3) : d;
          if (!/^05\d{8}$/.test(local)) fail("اكتب رقم جوال سعودي صحيحًا، مثل 05XXXXXXXX");
          if (list.some((r) => r !== row && r.local === local)) fail("هذا الرقم من أرقام التجربة بالفعل");
          row.local = local;
          row.phone = "966" + local.slice(1);
        }
        if (change.name && !row.realGuest) row.guestName = change.name;
        bump();
        return { realGuest: row.realGuest };
      },
      removeTestRecipient: async (phone) => {
        await wait();
        requireAdmin();
        db.settings.extraTestRecipients = (db.settings.extraTestRecipients ?? []).filter((r) => r.phone !== phone);
        bump();
      },
      addEmail: async (email, role) => {
        await wait();
        requireAdmin();
        if (db.allowed.length >= 12) fail("الحد الأقصى 12 عنوانًا.");
        if (db.allowed.some((a) => a.email === email)) fail("هذا البريد مضاف من قبل.");
        db.allowed.push({ _id: `e${Date.now()}`, email, role, permanent: false, active: true, addedAt: Date.now() });
        bump();
      },
      removeEmail: async (email) => {
        await wait();
        requireAdmin();
        db.allowed = db.allowed.filter((a) => a.email !== email || a.permanent);
        bump();
      },
      setRole: async (email, r) => {
        await wait();
        requireAdmin();
        const a = db.allowed.find((x) => x.email === email);
        if (a && !a.permanent) a.role = r;
        bump();
      },
      updateAssignee: async (assigneeId, change) => {
        await wait();
        requireAdmin();
        const a = db.assignees.find((x) => x._id === assigneeId)!;
        if (change.name !== undefined) {
          a.name = change.name;
          db.guests.forEach((g) => g.assigneeId === assigneeId && (g.assigneeName = change.name));
        }
        if (change.email !== undefined) {
          // an email links to one owner at most: linking it here moves it from the other owner
          db.assignees.forEach((x) => change.email && x.email === change.email && (x.email = undefined));
          a.email = change.email ?? undefined;
        }
        bump();
      },
    }),

    useSheetStatus: () => useDerived(() => ({ ...db.sheet }), []),
    useSheetActions: () => ({
      importGuests: async (replace) => {
        await wait(900);
        requireAdmin();
        if (!replace && db.guests.some((g) => !g.isTest)) fail("يوجد ضيوف مسجّلون. اختر الاستبدال إن أردت إعادة الاستيراد.");
        db.sheet.importedAt = Date.now();
        bump();
        return { created: 62, skippedRows: [14, 87], skipped: [{ row: 14, reason: "badPhone" }, { row: 87, reason: "duplicatePhone" }] };
      },
      syncNow: async () => {
        await wait(900);
        requireAdmin();
        db.sheet.lastMirrorAt = Date.now();
        db.sheet.mirrorDirty = false;
        bump();
        return { changedCells: 23, rows: db.guests.length - 1 };
      },
      dryRun: async () => {
        await wait(700);
        return { changedCells: 23, rows: db.guests.length - 1 };
      },
      setMirrorEnabled: async (on) => {
        await wait();
        requireAdmin();
        db.sheet.mirrorEnabled = on;
        bump();
      },
    }),
  };
}

export { MOCK_NOW };
