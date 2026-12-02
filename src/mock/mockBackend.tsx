// Development-only in-memory backend for ?mock=1. Never shipped (see src/main.tsx).
// Options in the URL: role=member to see the member view, me=out / me=denied for the
// sign-in states, test=off to see the app without the test-mode banner (mock data only),
// stale=1 to make the first campaign start fail as "preview out of date".
import { useMemo, useSyncExternalStore } from "react";
import { ConvexError } from "convex/values";
import type { Backend } from "../backend/Backend";
import { CATEGORIES } from "../lib/categories";
import { renderBody, toLocalPhone, windowOpen } from "../lib/format";
import type { Audience, CountSet, Guest, Me, Recipient, Rsvp } from "../lib/types";
import { buildFixtures, MOCK_NOW } from "./fixtures";

const wait = (ms = 350) => new Promise((r) => setTimeout(r, ms));

export function createMockBackend(params: URLSearchParams): Backend {
  const db = buildFixtures();
  if (params.get("test") === "off") db.settings.testMode = false;
  const role = params.get("role") === "member" ? "member" : "admin";
  let me: Me =
    params.get("me") === "out"
      ? { status: "signedOut" }
      : params.get("me") === "denied"
        ? { status: "notAllowed", email: "someone@example.com" }
        : { status: "signedIn", email: role === "admin" ? "organiser@example.com" : "helper.one@example.com", role };

  let staleOnce = params.get("stale") === "1";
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
  function useDerived<T>(fn: () => T, deps: unknown[]): T | undefined {
    const v = useVersion();
    return useMemo(fn, [v, ...deps]);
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
        return gs.filter((g) => g.category === a.category);
      case "notSent":
        return gs.filter((g) => !g.invitationSentAt);
      case "noAnswer":
        return gs.filter((g) => g.rsvp === "none");
      case "confirmed":
        return gs.filter((g) => g.rsvp === "confirmed");
      case "declined":
        return gs.filter((g) => g.rsvp === "declined");
    }
  };
  const recount = (id: string) => {
    const c = db.campaigns.find((x) => x._id === id)!;
    const rs = db.recipients[id] ?? [];
    const n = { total: rs.length, queued: 0, sending: 0, sent: 0, delivered: 0, read: 0, failed: 0, blocked: 0, uncertain: 0 };
    rs.forEach((r) => n[r.status]++);
    c.counts = n;
  };
  const log = (action: string, detail?: string) =>
    db.audit.unshift({ _id: `a${Date.now()}`, at: Date.now(), actorEmail: me.status === "signedIn" ? me.email : "", action, detail });

  return {
    kind: "mock",
    useMe: () => {
      useVersion();
      return me;
    },
    useAuthActions: () => ({
      signInWithGoogle: async () => {
        await wait();
        me = { status: "signedIn", email: "organiser@example.com", role: "admin" };
        bump();
      },
      signOut: async () => {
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
          unreadConversations: db.conversations.filter((c) => c.unreadCount > 0).length,
          testMode: db.settings.testMode,
        };
      }, []),

    useGuests: (f) =>
      useDerived(() => {
        const q = f.search?.trim();
        return db.guests
          .filter((g) => !f.category || g.category === f.category)
          .filter((g) => !f.rsvp || g.rsvp === f.rsvp)
          .filter(
            (g) =>
              !q ||
              g.name.includes(q) ||
              (g.greetingName ?? "").includes(q) ||
              g.phone.includes(q.replace(/^0/, "")) ||
              toLocalPhone(g.phone).includes(q),
          );
      }, [f.search, f.category, f.rsvp]),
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
          testGuests: gs.length - real.length,
        };
      }, [f.search, f.rsvp]),
    useGuestActions: () => ({
      create: async (input) => {
        await wait();
        if (db.guests.some((g) => g.phone === input.phone)) fail("هذا الرقم مسجّل لضيف آخر.");
        db.guests.push({ ...input, _id: `g${Date.now()}`, isTest: false, rsvpSource: input.rsvp !== "none" ? "manual" : undefined });
        bump();
      },
      update: async (id, input) => {
        await wait();
        if (db.guests.some((g) => g.phone === input.phone && g._id !== id)) fail("هذا الرقم مسجّل لضيف آخر.");
        Object.assign(guestOf(id), input);
        bump();
      },
      setRsvp: async (id, rsvp: Rsvp) => {
        await wait(200);
        Object.assign(guestOf(id), { rsvp, rsvpAt: Date.now(), rsvpSource: "manual" });
        bump();
      },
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
      save: async (input) => {
        await wait();
        requireAdmin();
        if (!/^[a-z0-9_]+$/.test(input.name)) fail("اسم القالب بالإنجليزية الصغيرة والأرقام و _ فقط.");
        if (input.id) {
          const t = db.templates.find((x) => x._id === input.id)!;
          Object.assign(t, input);
          bump();
          return t._id;
        }
        const _id = `t${Date.now()}`;
        db.templates.push({ ...input, _id, language: "ar", status: "draft" });
        bump();
        return _id;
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
        t.lastSyncedAt = Date.now();
        log("template.submit", t.name);
        bump();
      },
      refresh: async () => {
        await wait(800);
        db.templates.forEach((t) => t.status !== "draft" && (t.lastSyncedAt = Date.now()));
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
      preview: async (templateId, audience) => {
        await wait(500);
        requireAdmin();
        const t = db.templates.find((x) => x._id === templateId)!;
        const gs = audienceGuests(audience);
        const limited = db.settings.testMode;
        const list = limited ? db.guests.filter((g) => g.isTest) : gs;
        return {
          previewToken: `p${Date.now()}`,
          count: list.length,
          audienceCount: gs.length,
          alreadySent: limited ? 0 : Math.min(3, gs.length),
          skippedInvitedAlready: !limited && t.purpose === "invitation" ? 2 : 0,
          testModeLimited: limited,
          samples: list.slice(0, 3).map((g) => ({
            name: g.name,
            phone: g.phone,
            body: renderBody(t.bodyText, g.greetingName ?? g.name),
          })),
          buttons: t.buttons.map((b) => b.text),
        };
      },
      start: async (templateId, audience, previewToken) => {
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
          status: "running",
          counts: { total: 0, queued: 0, sending: 0, sent: 0, delivered: 0, read: 0, failed: 0, blocked: 0, uncertain: 0 },
          createdBy: me.status === "signedIn" ? me.email : "",
          createdAt: Date.now(),
          testMode: db.settings.testMode,
        });
        recount(_id);
        bump();
        // simulate the worker
        const tick = () => {
          const c = db.campaigns.find((x) => x._id === _id)!;
          if (c.status !== "running") return;
          const next = db.recipients[_id].find((r) => r.status === "queued");
          if (!next) {
            c.status = "done";
            bump();
            return;
          }
          next.status = "sent";
          next.updatedAt = Date.now();
          recount(_id);
          bump();
          setTimeout(tick, 1200);
        };
        setTimeout(tick, 1200);
        return _id;
      },
      pause: async (id) => {
        await wait(200);
        db.campaigns.find((c) => c._id === id)!.status = "paused";
        bump();
      },
      resume: async (id) => {
        await wait(200);
        const c = db.campaigns.find((x) => x._id === id)!;
        c.status = db.recipients[id].some((r) => r.status === "queued") ? "running" : "done";
        c.pausedReason = undefined;
        bump();
      },
      retryFailed: async (id) => {
        await wait(300);
        db.recipients[id].forEach((r) => r.status === "failed" && ((r.status = "queued"), (r.errorMessage = undefined)));
        recount(id);
        bump();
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
            r.errorArabic = "سُجّلت على أنها لم تصل، ولن يُعاد إرسالها.";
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

    useConversations: (search) =>
      useDerived(() => {
        const q = search?.trim();
        return db.conversations
          .filter((c) => !q || (c.guestName ?? c.profileName ?? "").includes(q) || toLocalPhone(c.phone).includes(q) || c.phone.includes(q))
          .sort((a, b) => (b.lastMessageAt ?? 0) - (a.lastMessageAt ?? 0));
      }, [search]),
    useMessages: (id) => useDerived(() => (id ? [...(db.messages[id] ?? [])] : []), [id]),
    useMessageEvents: (id) => useDerived(() => (id ? [...(db.events[id] ?? [])] : undefined), [id]),
    useInboxActions: () => ({
      markRead: async (id) => {
        const c = db.conversations.find((x) => x._id === id);
        if (c && c.unreadCount) {
          c.unreadCount = 0;
          bump();
        }
      },
      sendText: async (id, text) => {
        await wait(300);
        const c = db.conversations.find((x) => x._id === id)!;
        if (!windowOpen(c.lastInboundAt, Date.now())) fail("انتهت نافذة الـ 24 ساعة. أرسل قالبًا معتمدًا بدلًا من ذلك.");
        const blocked = db.settings.testMode && c.phone !== db.guests[0].phone;
        db.messages[id].push({
          _id: `m${Date.now()}`,
          direction: "out",
          kind: "text",
          body: text,
          status: blocked ? "blocked" : "sent",
          errorArabic: blocked ? "حُجبت لأن وضع التجربة مفعّل والرقم ليس رقم التجربة." : undefined,
          sentByName: "عبدالرحمن",
          createdAt: Date.now(),
          sentByEmail: me.status === "signedIn" ? me.email : undefined,
        });
        c.lastMessageAt = Date.now();
        c.lastPreview = text;
        bump();
        return blocked
          ? { status: "blocked" as const, errorArabic: "وضع التجربة مفعّل والرقم ليس رقم التجربة" }
          : { status: "sent" as const };
      },
      sendTemplate: async (id, templateId) => {
        await wait(400);
        const c = db.conversations.find((x) => x._id === id)!;
        const t = db.templates.find((x) => x._id === templateId)!;
        const g = c.guestId ? db.guests.find((x) => x._id === c.guestId) : undefined;
        const blocked = db.settings.testMode && c.phone !== db.guests[0].phone;
        db.messages[id].push({
          _id: `m${Date.now()}`,
          direction: "out",
          kind: "template",
          body: renderBody(t.bodyText, g?.greetingName ?? g?.name ?? ""),
          buttons: t.buttons.map((b) => b.text),
          status: blocked ? "blocked" : "sent",
          errorArabic: blocked ? "حُجبت لأن وضع التجربة مفعّل والرقم ليس رقم التجربة." : undefined,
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
        log("settings.testMode", on ? "on" : "off");
        bump();
        return { testMode: on, pausedCampaigns, cancelledMessages: pausedCampaigns ? 3 : 0 };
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
      addEmail: async (email, role) => {
        await wait();
        requireAdmin();
        if (db.allowed.length >= 4) fail("الحد الأقصى أربعة عناوين.");
        if (db.allowed.some((a) => a.email === email)) fail("هذا البريد مضاف من قبل.");
        db.allowed.push({ _id: `e${Date.now()}`, email, role, permanent: false, addedAt: Date.now() });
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
