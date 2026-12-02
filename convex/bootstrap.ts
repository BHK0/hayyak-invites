// Starting data, safe and idempotent on production:
//   npx convex run bootstrap:run            (add --prod for production; the lead runs that)
// - settings row: created if missing (test mode ON, default auto-reply texts); an existing row is
//   never modified (in particular its testMode).
// - draft templates: invitation / RSVP / reminder, each only if no template with that purpose exists;
//   hayyak_test_rsvp only if no template has that name. Drafts are never submitted here.
// - test guest (isTest): phone from WHATSAPP_TEST_RECIPIENT at run time, only if no guest has that phone.
import { internalMutation } from "./_generated/server";
import type { MutationCtx } from "./_generated/server";
import { CATEGORIES } from "./lib/categories";
import { PURPOSE_DRAFTS, TEST_DRAFT, TEST_GUEST_NAME, type DraftSpec } from "./lib/drafts";
import { normalizeTestRecipient } from "./lib/sendGuard";
import { ensureAssignees } from "./lib/assignees";
import { defaultSettings } from "./lib/store";
import { validateTemplate } from "./lib/templates";

export type BootstrapResult = {
  settings: "created" | "existing";
  templatesCreated: string[];
  templatesSkipped: string[];
  titlesAdded: string[];
  assigneesCreated: number;
  testGuest: "created" | "existing" | "noTestRecipient";
};

async function insertDraft(ctx: MutationCtx, d: DraftSpec, now: number) {
  const errors = validateTemplate({ ...d, language: "ar" });
  if (errors.length) throw new Error(`bootstrap: invalid draft ${d.name}`);
  await ctx.db.insert("templates", { ...d, language: "ar", status: "draft", createdAt: now, updatedAt: now });
}

export async function bootstrapCore(ctx: MutationCtx): Promise<BootstrapResult> {
  const now = Date.now();
  const out: BootstrapResult = { settings: "existing", templatesCreated: [], templatesSkipped: [], titlesAdded: [], assigneesCreated: 0, testGuest: "existing" };

  // (a) settings: insert only. Never patch an existing row here.
  const existingSettings = await ctx.db.query("settings").first();
  if (!existingSettings) {
    await ctx.db.insert("settings", defaultSettings()); // testMode: true
    out.settings = "created";
  }

  // Guest owners: the four organisers, only when the table is empty.
  out.assigneesCreated = await ensureAssignees(ctx);

  // (b) drafts by purpose, (c) the test draft by name.
  const templates = await ctx.db.query("templates").collect();
  // Arabic titles for drafts this bootstrap created earlier (matched by Meta name, only when missing).
  for (const d of [...PURPOSE_DRAFTS, TEST_DRAFT]) {
    for (const t of templates.filter((x) => x.name === d.name && !x.title)) {
      await ctx.db.patch(t._id, { title: d.title });
      out.titlesAdded.push(d.name);
    }
  }
  for (const d of PURPOSE_DRAFTS) {
    const taken = templates.some((t) => t.purpose === d.purpose) || templates.some((t) => t.name === d.name);
    if (taken) out.templatesSkipped.push(d.name);
    else {
      await insertDraft(ctx, d, now);
      out.templatesCreated.push(d.name);
    }
  }
  if (templates.some((t) => t.name === TEST_DRAFT.name)) out.templatesSkipped.push(TEST_DRAFT.name);
  else {
    await insertDraft(ctx, TEST_DRAFT, now);
    out.templatesCreated.push(TEST_DRAFT.name);
  }

  // (d) the test guest.
  const phone = normalizeTestRecipient(process.env.WHATSAPP_TEST_RECIPIENT);
  if (!phone) {
    out.testGuest = "noTestRecipient";
  } else {
    const existing = await ctx.db
      .query("guests")
      .withIndex("by_phone", (q) => q.eq("phone", phone))
      .first();
    if (!existing) {
      const guestId = await ctx.db.insert("guests", {
        name: TEST_GUEST_NAME,
        phone,
        category: CATEGORIES[0],
        greetingName: TEST_GUEST_NAME,
        notes: "رقم التجربة — لا يظهر في الجدول ولا في العدّادات",
        rsvp: "none",
        order: 0,
        isTest: true,
        source: "manual",
        createdAt: now,
        updatedAt: now,
      });
      const conv = await ctx.db
        .query("conversations")
        .withIndex("by_phone", (q) => q.eq("phone", phone))
        .unique();
      if (conv && !conv.guestId) await ctx.db.patch(conv._id, { guestId });
      out.testGuest = "created";
    }
  }
  return out;
}

export const run = internalMutation({
  args: {},
  handler: async (ctx) => await bootstrapCore(ctx),
});
