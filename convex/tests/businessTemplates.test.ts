// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import { buildCreatePayload, buildTemplateSendPayload, personalize, validateTemplate, type TemplateLike } from "../lib/templates";
import { contentHash, readComponents, sendBlockedReason, templateSendable } from "../lib/templateContent";
import { ADMIN, approvedTemplate, mockFetch, newT, setEnv, signIn, TEST_NUMBER } from "./harness.helper";

beforeEach(() => setEnv());
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const invite: TemplateLike = {
  name: "evening_invite", language: "en", metaCategory: "MARKETING", exampleName: "Ahmed", ttlSeconds: 43_200,
  bodyText: "See you on {{date}} at {{time}}, {{1}}. Table {{table}} for {{partySize}}!",
  buttons: [
    { text: "Invitation", type: "URL", url: "https://example.invalid/i/{{1}}", action: "none" },
    { text: "RSVP", type: "FLOW", flowId: "999", flowScreen: "RSVP", action: "none" },
  ],
};
const guest = { inviteDetails: { date: "Thursday", time: "7pm", table: "10", partySize: "4", linkCode: "G-007" } };
const draft = { name: "evening_invite", language: "en", metaCategory: "MARKETING" as const, exampleName: "Ahmed", purpose: "invitation" as const, bodyText: "Hello {{1}}, welcome!", buttons: [] };

describe("guest variables, URL suffix and Flow buttons", () => {
  it("sends exactly the body, URL and Flow token that match the preview", () => {
    expect(validateTemplate(invite)).toEqual([]);
    const built = buildCreatePayload(invite);
    expect(built).toMatchObject({ language: "en", message_send_ttl_seconds: 43_200, components: [
      { type: "BODY", text: "See you on {{1}} at {{2}}, {{3}}. Table {{4}} for {{5}}!", example: { body_text: [["24 December", "8 pm", "Ahmed", "12", "3"]] } },
      { type: "BUTTONS", buttons: [
        { type: "URL", example: ["https://example.invalid/i/example123"] },
        { type: "FLOW", flow_id: "999", navigate_screen: "RSVP" },
      ] },
    ] });
    const preview = personalize(invite, "Sam", guest);
    expect(preview.body).toBe("See you on Thursday at 7pm, Sam. Table 10 for 4!");
    expect(preview.urls).toEqual(["https://example.invalid/i/G-007"]);
    expect(buildTemplateSendPayload(invite, TEST_NUMBER, "Sam", undefined, { guest, flowToken: "test" })).toMatchObject({
      template: { components: [
        { type: "body", parameters: preview.values.map((text) => ({ type: "text", text })) },
        { sub_type: "url", index: "0", parameters: [{ text: "G-007" }] },
        { sub_type: "flow", index: "1", parameters: [{ type: "action", action: { flow_token: "test" } }] },
      ] },
    });
    expect(personalize(invite, "Sam", null).missing).toHaveLength(5);
    expect(() => buildTemplateSendPayload(invite, TEST_NUMBER, "Sam")).toThrow();
  });

  it("round-trips positional parameters on refresh and blocks unmapped parameters", async () => {
    const t = newT();
    const id = await approvedTemplate(t, "invitation", invite.name);
    await t.run(async (ctx) => ctx.db.patch(id, { language: invite.language, bodyText: invite.bodyText, buttons: invite.buttons }));
    const refresh = (body: string) => {
      const read = readComponents(buildCreatePayload({ ...invite, bodyText: body }).components);
      if (!read.ok) throw new Error("unreadable template");
      return t.mutation(internal.templates.applyMetaStatuses, { items: [{ name: invite.name, language: invite.language, status: "APPROVED", id: "45", read }] });
    };
    await refresh(invite.bodyText);
    const row = (await t.run((ctx) => ctx.db.get(id)))!;
    expect(row.bodyText).toBe(invite.bodyText);
    expect(sendBlockedReason(row)).toBeNull();
    await refresh(invite.bodyText + " Unknown {{6}}.");
    expect(sendBlockedReason((await t.run((ctx) => ctx.db.get(id)))!)).toBe("buttons_unreadable");
  });

  it("rejects unsafe URL placeholders, invalid expiry and codes over 20 characters", () => {
    for (const url of ["https://{{1}}.invalid", "https://example.invalid/{{1}}/x", "https://example.invalid/{{2}}"]) {
      expect(validateTemplate({ ...invite, buttons: [{ ...invite.buttons[0], url }] }).length).toBeGreaterThan(0);
    }
    expect(validateTemplate({ ...invite, ttlSeconds: 43199 })).not.toEqual([]);
    expect(validateTemplate({ ...invite, metaCategory: "UTILITY", ttlSeconds: 30 })).toEqual([]);
    expect(validateTemplate({ ...invite, metaCategory: "UTILITY", ttlSeconds: 43201 })).not.toEqual([]);
    for (const n of [20, 21]) {
      expect(validateTemplate({ ...invite, buttons: [{ type: "COPY_CODE", text: "", action: "none", code: "X".repeat(n) }] })).toHaveLength(n - 20);
    }
  });
});

describe("template management", () => {
  it("allows translations under a common name without duplicates in one language", async () => {
    const t = newT();
    const { as: admin } = await signIn(t, ADMIN);
    await admin.mutation(api.templates.save, draft);
    await admin.mutation(api.templates.save, { ...draft, language: "ar" });
    await expect(admin.mutation(api.templates.save, draft)).rejects.toThrow();
    expect(await admin.query(api.templates.list, {})).toHaveLength(2);
  });

  it("imports compatible templates once and requires explicit administrator review", async () => {
    const t = newT();
    const { as: admin } = await signIn(t, ADMIN);
    const row = { ...buildCreatePayload(draft), status: "APPROVED", id: "786" };
    mockFetch([{ status: 200, json: { data: [
      row, { ...row, id: "999", name: "unsupported", components: [{ type: "HEADER", format: "IMAGE" }, { type: "BODY", text: "Welcome" }] },
    ] } }]);
    expect(await admin.action(api.templates.importFromManager, {})).toEqual({ imported: 1, skipped: 1 });
    expect(await admin.action(api.templates.importFromManager, {})).toEqual({ imported: 0, skipped: 2 });
    const [tpl] = await admin.query(api.templates.list, {});
    expect(tpl.sendBlocked.reason).toBe("content_ack");
    await expect(admin.mutation(api.templates.acknowledgeContentChange, { templateId: tpl._id, revision: 1 })).rejects.toThrow();
    await admin.mutation(api.templates.acknowledgeContentChange, { templateId: tpl._id, revision: 1, importPurpose: "invitation" });
    expect((await t.run((ctx) => ctx.db.get(tpl._id)))?.purpose).toBe("invitation");
    expect(templateSendable(await t.run((ctx) => ctx.db.get(tpl._id)))).toBe(true);
  });

  it("stages approved edits, blocks stale approvals, submits to the template ID and respects the edit limit", async () => {
    const t = newT();
    const { as: admin } = await signIn(t, ADMIN);
    const id = await approvedTemplate(t, "invitation", draft.name);
    await t.run((ctx) => ctx.db.patch(id, { language: "en", metaTemplateId: "555" }));
    await expect(admin.mutation(api.templates.save, { ...draft, id, metaCategory: "UTILITY" })).rejects.toThrow();
    await admin.mutation(api.templates.save, { ...draft, id });
    await t.mutation(internal.templates.applyMetaStatuses, { items: [{ id: "555", name: draft.name, language: "en", status: "APPROVED", bodyText: "old" }] });
    expect(await t.run((ctx) => ctx.db.get(id))).toMatchObject({ status: "draft", editFrom: "APPROVED", bodyText: draft.bodyText });
    const calls = mockFetch([{ status: 200, json: { success: true } }]);
    await admin.action(api.templates.submit, { id });
    expect(calls[0].url).toMatch(/\/555$/);
    expect(calls[0].body).not.toHaveProperty("category");
    expect(await t.run((ctx) => ctx.db.get(id))).toMatchObject({ status: "PENDING" });
    await t.run((ctx) => ctx.db.patch(id, { status: "APPROVED" }));
    await expect(admin.mutation(api.templates.save, { ...draft, id })).rejects.toThrow(/24/);
    await t.run((ctx) => ctx.db.patch(id, { status: "PAUSED" }));
    await admin.mutation(api.templates.save, { ...draft, id });
  });

  it("caches carousel media IDs separately from reviewed images and sends all cards in order", async () => {
    const t = newT();
    const { as: admin } = await signIn(t, ADMIN);
    const cards = await t.run(async (ctx) => Promise.all(["A", "B"].map(async (text) => ({
      text, button: "View", url: "https://example.invalid/" + text,
      storageId: await ctx.storage.store(new Blob([text], { type: "image/jpeg" })),
    }))));
    const id = await admin.mutation(api.templates.save, { ...draft, cards });
    await t.run((ctx) => ctx.db.patch(id, { status: "APPROVED" }));
    const tpl = (await t.run((ctx) => ctx.db.get(id)))!;
    expect(readComponents(buildCreatePayload(tpl, { cardHandles: ["A", "B"] }).components)).toMatchObject({ ok: true, cards: [{ text: "A" }, { text: "B" }] });
    const calls = mockFetch([{ status: 200, json: { id: "77" } }, { status: 200, json: { id: "88" } }]);
    await t.action(internal.templates.ensureCardMedia, { id });
    await t.action(internal.templates.ensureCardMedia, { id });
    expect(calls).toHaveLength(2);
    const cached = (await t.run((ctx) => ctx.db.get(id)))!;
    expect(contentHash(cached)).toBe(contentHash(tpl));
    expect(buildTemplateSendPayload(cached, TEST_NUMBER, "Sam")).toMatchObject({
      template: { components: [
        { type: "body" }, { type: "carousel", cards: ["77", "88"].map((id, card_index) => ({
          card_index, components: [{ type: "header", parameters: [{ type: "image", image: { id } }] }],
        })) },
      ] },
    });
  });
});
