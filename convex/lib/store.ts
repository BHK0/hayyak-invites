// Small database helpers shared by many modules.
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { internal } from "../_generated/api";

export const DEFAULT_CONFIRM_TEXT = "شكراً لتأكيد حضوركم، يسعدنا لقاؤكم يوم الجمعة 18 ديسمبر بإذن الله.";
export const DEFAULT_DECLINE_TEXT = "نشكر لكم ردّكم الكريم، ونتمنى لكم دوام التوفيق.";

/** Defaults for a missing settings row. Test mode is ON. */
export function defaultSettings(): Omit<Doc<"settings">, "_id" | "_creationTime"> {
  return {
    testMode: true,
    autoReplyEnabled: true, // the user chose auto-reply ON for new installs
    autoReplyConfirmText: DEFAULT_CONFIRM_TEXT,
    autoReplyDeclineText: DEFAULT_DECLINE_TEXT,
    mirrorEnabled: false,
  };
}

export async function readSettings(ctx: QueryCtx): Promise<Doc<"settings"> | null> {
  return await ctx.db.query("settings").first();
}

/** Get the settings row, creating it (test mode ON) if missing. */
export async function ensureSettings(ctx: MutationCtx): Promise<Doc<"settings">> {
  const existing = await ctx.db.query("settings").first();
  if (existing) return existing;
  const id = await ctx.db.insert("settings", defaultSettings());
  return (await ctx.db.get(id))!;
}

export async function audit(ctx: MutationCtx, actorEmail: string, action: string, detail: string) {
  await ctx.db.insert("auditLog", { at: Date.now(), actorEmail, action, detail });
}

/** The sheet copy runs at most once per this window. */
export const MIRROR_DEBOUNCE_MS = 90_000;

export async function readMirrorState(ctx: QueryCtx) {
  return await ctx.db.query("mirrorState").first();
}

/** The mirror's bookkeeping row, created on first use (taking over the legacy values on the settings row). */
export async function ensureMirrorState(ctx: MutationCtx, settings?: Doc<"settings">): Promise<Doc<"mirrorState">> {
  const existing = await readMirrorState(ctx);
  if (existing) return existing;
  const s = settings ?? await readSettings(ctx);
  const id = await ctx.db.insert("mirrorState", {
    dirty: s?.mirrorDirty ?? false,
    lastAt: s?.lastMirrorAt,
    lastError: s?.lastMirrorError,
    lastChangedCells: s?.lastMirrorChangedCells,
  });
  return (await ctx.db.get(id))!;
}

/** Mark the sheet mirror dirty and schedule one coalesced run ~90s later (only when enabled). */
export async function markMirrorDirty(ctx: MutationCtx) {
  const s = await ensureSettings(ctx);
  const m = await ensureMirrorState(ctx, s);
  const now = Date.now();
  const patch: Partial<Doc<"mirrorState">> = {};
  if (!m.dirty) patch.dirty = true;
  if (s.mirrorEnabled && !(m.scheduledFor && m.scheduledFor > now)) {
    patch.scheduledFor = now + MIRROR_DEBOUNCE_MS;
    await ctx.scheduler.runAfter(MIRROR_DEBOUNCE_MS, internal.sheet.runMirror, {});
  }
  if (Object.keys(patch).length > 0) await ctx.db.patch(m._id, patch);
}

export async function guestByPhone(ctx: QueryCtx, phone: string) {
  return await ctx.db
    .query("guests")
    .withIndex("by_phone", (q) => q.eq("phone", phone))
    .unique();
}

export async function conversationByPhone(ctx: QueryCtx, phone: string) {
  return await ctx.db
    .query("conversations")
    .withIndex("by_phone", (q) => q.eq("phone", phone))
    .unique();
}

/** Find or create the conversation for a number (one per number). */
export async function ensureConversation(
  ctx: MutationCtx,
  phone: string,
  init: { guestId?: Id<"guests">; profileName?: string; at: number; preview: string },
): Promise<Doc<"conversations">> {
  const existing = await conversationByPhone(ctx, phone);
  if (existing) return existing;
  const guestId = init.guestId ?? (await guestByPhone(ctx, phone))?._id;
  const id = await ctx.db.insert("conversations", {
    phone,
    guestId,
    profileName: init.profileName,
    lastMessageAt: init.at,
    lastPreview: init.preview,
    unreadCount: 0,
  });
  return (await ctx.db.get(id))!;
}

export function preview(text: string): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > 80 ? t.slice(0, 80) + "…" : t;
}

/** A message's words for a one-line mention: "[صورة] نص" becomes "صورة نص". */
export function snippet(body: string, max = 40): string {
  const t = body.replace(/^\[([^\]]+)\]\s*/, "$1 ").replace(/\s+/g, " ").trim();
  return t.length > max ? t.slice(0, max) + "…" : t;
}

/** The chat-list line for an emoji reaction, as WhatsApp words it. */
export function reactionPreview(direction: "in" | "out", emoji: string, targetBody: string | undefined): string {
  const who = direction === "out" ? "تفاعلت" : "تفاعل";
  const on = targetBody ? snippet(targetBody) : "";
  return preview(on ? `${who} بـ ${emoji} على: «${on}»` : `${who} بـ ${emoji}`);
}

/** After a reaction is taken off: the chat-list line goes back to the latest real message. */
export async function restorePreview(ctx: MutationCtx, conversationId: Id<"conversations">) {
  const rows = await ctx.db
    .query("messages")
    .withIndex("by_conversation", (q) => q.eq("conversationId", conversationId))
    .order("desc")
    .take(30);
  const last = rows.find((m) => m.kind !== "reaction");
  if (last) await ctx.db.patch(conversationId, { lastPreview: preview(last.body) });
}

export const WINDOW_MS = 24 * 60 * 60 * 1000;
export function windowOpen(lastInboundAt: number | undefined, now: number): boolean {
  return lastInboundAt !== undefined && now - lastInboundAt < WINDOW_MS;
}

export type CampaignCounts = {
  total: number;
  queued: number;
  sending: number;
  accepted: number;
  held: number;
  sent: number;
  delivered: number;
  read: number;
  failed: number;
  blocked: number;
  uncertain: number;
};
export const ZERO_COUNTS: CampaignCounts = { total: 0, queued: 0, sending: 0, accepted: 0, held: 0, sent: 0, delivered: 0, read: 0, failed: 0, blocked: 0, uncertain: 0 };

async function countsRow(ctx: QueryCtx, campaignId: Id<"campaigns">) {
  return await ctx.db
    .query("campaignCounts")
    .withIndex("by_campaign", (q) => q.eq("campaignId", campaignId))
    .unique();
}

/**
 * A campaign's live counts: from campaignCounts, or (campaigns made before that table) the copy
 * still on the campaign row. Reads only the small counts row once it exists.
 */
export async function campaignCounts(ctx: QueryCtx, c: Doc<"campaigns">): Promise<CampaignCounts> {
  const row = await countsRow(ctx, c._id);
  return { ...ZERO_COUNTS, ...(row?.counts ?? c.counts) };
}

/** Store a campaign's counts in its counts row; the first write also clears the legacy copy on the campaign. */
async function writeCounts(ctx: MutationCtx, campaignId: Id<"campaigns">, counts: CampaignCounts, row?: Doc<"campaignCounts"> | null) {
  const existing = row === undefined ? await countsRow(ctx, campaignId) : row;
  if (existing) {
    await ctx.db.patch(existing._id, { counts });
    return;
  }
  await ctx.db.insert("campaignCounts", { campaignId, counts });
  const c = await ctx.db.get(campaignId);
  if (c?.counts) await ctx.db.patch(campaignId, { counts: undefined });
}

/** Recompute a campaign's counts from its recipients (small campaigns: a few hundred rows). */
export async function recountCampaign(ctx: MutationCtx, campaignId: Id<"campaigns">) {
  const rows = await ctx.db
    .query("campaignRecipients")
    .withIndex("by_campaign_status", (q) => q.eq("campaignId", campaignId))
    .collect();
  const counts = { ...ZERO_COUNTS, total: rows.length };
  for (const r of rows) counts[r.status]++;
  const row = await countsRow(ctx, campaignId);
  if (!row || JSON.stringify({ ...ZERO_COUNTS, ...row.counts }) !== JSON.stringify(counts)) await writeCounts(ctx, campaignId, counts, row);
  return counts;
}

/**
 * Move one recipient between two statuses in its campaign's counts, without re-reading every row.
 * Exact as long as the counts were exact before (they are recounted on the rare paths).
 * Touches only the campaign's counts row, never the campaign itself.
 */
export async function adjustCampaignCounts(
  ctx: MutationCtx,
  campaignId: Id<"campaigns">,
  from: Doc<"campaignRecipients">["status"],
  to: Doc<"campaignRecipients">["status"],
) {
  if (from === to) return;
  const row = await countsRow(ctx, campaignId);
  let counts: CampaignCounts;
  if (row) {
    counts = { ...ZERO_COUNTS, ...row.counts };
  } else {
    const c = await ctx.db.get(campaignId);
    if (!c) return;
    counts = { ...ZERO_COUNTS, ...c.counts };
  }
  counts[from] = Math.max(0, counts[from] - 1);
  counts[to] = counts[to] + 1;
  await writeCounts(ctx, campaignId, counts, row);
}

/** The last phone-number poll: its own row, or (before that row existed) the copy on settings. */
export async function readMetaPhone(ctx: QueryCtx, settings?: Doc<"settings"> | null) {
  const row = await ctx.db.query("metaPhone").first();
  if (row) {
    const { _id, _creationTime, ...phone } = row;
    void _id;
    void _creationTime;
    return phone;
  }
  const s = settings === undefined ? await ctx.db.query("settings").first() : settings;
  return s?.metaPhone ?? null;
}
