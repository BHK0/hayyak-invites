// @vitest-environment edge-runtime
// Headers (text, picture, video, file, place), footers and the other button kinds. fetch is always mocked; data made up.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { ACCEPTED, ADMIN, approvedTemplate, mockFetch, newT, settingsRow, setEnv, signIn, TEST_NUMBER, type T } from "./harness.helper";
import { buildCreatePayload, buildTemplateSendPayload, orderButtons, validateTemplate, type TemplateLike } from "../lib/templates";
import { contentHash, normalizeBody, readComponents } from "../lib/templateContent";
import { stableHash } from "../lib/hash";

beforeEach(() => setEnv());
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const base: TemplateLike = {
  name: "hayyak_card",
  language: "ar",
  metaCategory: "MARKETING",
  bodyText: "حيّاكم الله {{1}} في حفلنا.",
  exampleName: "محمد",
  buttons: [
    { text: "تأكيد الحضور", action: "confirm" },
    { text: "اعتذار", action: "decline" },
  ],
};
const url = { text: "الموقع", action: "none" as const, type: "URL" as const, url: "https://example.invalid/invite" };
const call = { text: "اتصل بنا", action: "none" as const, type: "PHONE_NUMBER" as const, phone: "+966500000001" };
const copy = { text: "", action: "none" as const, type: "COPY_CODE" as const, code: "VIP2026" };

describe("validation of the new parts", () => {
  it("accepts every header kind, a footer and all button kinds together", () => {
    expect(validateTemplate({ ...base, footer: "حيّاك", buttons: [...base.buttons, url, call, copy] })).toEqual([]);
    expect(validateTemplate({ ...base, header: { format: "TEXT", text: "دعوة {{1}}" } })).toEqual([]);
    expect(validateTemplate({ ...base, header: { format: "IMAGE", storageId: "s1", mime: "image/jpeg", size: 1000 } })).toEqual([]);
    expect(validateTemplate({ ...base, header: { format: "DOCUMENT", storageId: "s1", mime: "application/pdf", size: 1000 } })).toEqual([]);
    expect(validateTemplate({ ...base, header: { format: "LOCATION", location: { latitude: 24.7, longitude: 46.7 } } })).toEqual([]);
  });
  it("refuses what Meta refuses", () => {
    const one = (t: Partial<TemplateLike>) => validateTemplate({ ...base, ...t });
    expect(one({ header: { format: "TEXT", text: "x".repeat(61) } })).toHaveLength(1);
    expect(one({ header: { format: "TEXT", text: "{{1}} و {{1}}" } })).toHaveLength(1);
    expect(one({ header: { format: "IMAGE" } })).toHaveLength(1);
    expect(one({ header: { format: "IMAGE", storageId: "s", mime: "image/gif" } })).toHaveLength(1);
    expect(one({ header: { format: "VIDEO", storageId: "s", mime: "video/mp4", size: 17 * 1024 * 1024 } })).toHaveLength(1);
    expect(one({ header: { format: "LOCATION" } })).toHaveLength(1);
    expect(one({ footer: "x".repeat(61) })).toHaveLength(1);
    expect(one({ footer: "مرحبا {{1}}" })).toHaveLength(1);
    expect(one({ buttons: [url, { ...url, text: "ب" }, { ...url, text: "ج" }] })).toHaveLength(1);
    expect(one({ buttons: [call, { ...call, text: "ب" }] })).toHaveLength(1);
    expect(one({ buttons: [{ ...url, url: "example.invalid" }] })).toHaveLength(1);
    expect(one({ buttons: [{ ...call, phone: "123" }] })).toHaveLength(1);
    expect(one({ buttons: [{ ...copy, code: "مرحبا" }] })).toHaveLength(1);
    expect(one({ metaCategory: "UTILITY", buttons: [copy] })).toHaveLength(1);
    expect(one({ buttons: [{ ...url, action: "confirm" }] })).toHaveLength(1);
    expect(one({ buttons: [base.buttons[0], url, base.buttons[1]] })).toHaveLength(1);
  });
  it("orders quick replies first", () => {
    expect(orderButtons([url, base.buttons[0], call, base.buttons[1]])).toEqual([base.buttons[0], base.buttons[1], url, call]);
  });
});

describe("Meta payloads with the new parts", () => {
  it("create payload: header, footer and every button kind", () => {
    const p = buildCreatePayload({ ...base, header: { format: "TEXT", text: "دعوة {{1}}" }, footer: "حيّاك", buttons: [...base.buttons, url, call, copy] });
    expect(p.components).toEqual([
      { type: "HEADER", format: "TEXT", text: "دعوة {{1}}", example: { header_text: ["محمد"] } },
      { type: "BODY", text: base.bodyText, example: { body_text: [["محمد"]] } },
      { type: "FOOTER", text: "حيّاك" },
      {
        type: "BUTTONS",
        buttons: [
          { type: "QUICK_REPLY", text: "تأكيد الحضور" },
          { type: "QUICK_REPLY", text: "اعتذار" },
          { type: "URL", text: "الموقع", url: url.url },
          { type: "PHONE_NUMBER", text: "اتصل بنا", phone_number: call.phone },
          { type: "COPY_CODE", example: "VIP2026" },
        ],
      },
    ]);
    const img = buildCreatePayload({ ...base, header: { format: "IMAGE", storageId: "s" } }, { headerHandle: "4::aGFuZGxl" });
    expect((img.components as unknown[])[0]).toEqual({ type: "HEADER", format: "IMAGE", example: { header_handle: ["4::aGFuZGxl"] } });
    expect(() => buildCreatePayload({ ...base, header: { format: "IMAGE", storageId: "s" } })).toThrow();
    const loc = buildCreatePayload({ ...base, header: { format: "LOCATION", location: { latitude: 1, longitude: 2 } } });
    expect((loc.components as unknown[])[0]).toEqual({ type: "HEADER", format: "LOCATION" });
  });
  it("send payload: header parameters, quick-reply payloads at their index, the coupon code", () => {
    const doc = buildTemplateSendPayload(
      { ...base, header: { format: "DOCUMENT", storageId: "s", filename: "invite.pdf" }, buttons: [...base.buttons, url, copy] },
      TEST_NUMBER,
      "سعد",
      "https://made-up-test.convex.cloud/api/storage/abc",
    );
    expect((doc.template as { components: unknown[] }).components).toEqual([
      { type: "header", parameters: [{ type: "document", document: { link: "https://made-up-test.convex.cloud/api/storage/abc", filename: "invite.pdf" } }] },
      { type: "body", parameters: [{ type: "text", text: "سعد" }] },
      { type: "button", sub_type: "quick_reply", index: "0", parameters: [{ type: "payload", payload: "RSVP_CONFIRM" }] },
      { type: "button", sub_type: "quick_reply", index: "1", parameters: [{ type: "payload", payload: "RSVP_DECLINE" }] },
      { type: "button", sub_type: "copy_code", index: "3", parameters: [{ type: "coupon_code", coupon_code: "VIP2026" }] },
    ]);
    const loc = buildTemplateSendPayload({ ...base, bodyText: "حفلنا غداً.", buttons: [], header: { format: "LOCATION", location: { latitude: 24.7, longitude: 46.7, name: "القاعة" } } }, TEST_NUMBER, "سعد");
    expect((loc.template as { components: unknown[] }).components).toEqual([
      { type: "header", parameters: [{ type: "location", location: { latitude: 24.7, longitude: 46.7, name: "القاعة" } }] },
    ]);
    const txt = buildTemplateSendPayload({ ...base, bodyText: "حفلنا غداً.", buttons: [], header: { format: "TEXT", text: "أهلاً {{1}}" } }, TEST_NUMBER, "سعد");
    expect((txt.template as { components: unknown[] }).components).toEqual([{ type: "header", parameters: [{ type: "text", text: "سعد" }] }]);
    expect(() => buildTemplateSendPayload({ ...base, header: { format: "IMAGE", storageId: "s" } }, TEST_NUMBER, "س")).toThrow();
  });
});

describe("reading Meta's components", () => {
  it("reads headers, footers and the button kinds; flows and the like stay unreadable", () => {
    expect(
      readComponents([
        { type: "HEADER", format: "IMAGE", example: { header_handle: ["https://x"] } },
        { type: "BODY", text: "a" },
        { type: "FOOTER", text: " f " },
        {
          type: "BUTTONS",
          buttons: [
            { type: "QUICK_REPLY", text: "ب" },
            { type: "URL", text: "رابط", url: "https://example.invalid" },
            { type: "PHONE_NUMBER", text: "اتصال", phone_number: "+966 50 000 0001" },
            { type: "COPY_CODE", text: "Copy offer code", example: ["VIP"] },
          ],
        },
      ]),
    ).toEqual({
      ok: true,
      body: "a",
      labels: ["ب", "رابط", "اتصال", "Copy offer code"],
      buttons: [
        { type: "QUICK_REPLY", text: "ب" },
        { type: "URL", text: "رابط", url: "https://example.invalid" },
        { type: "PHONE_NUMBER", text: "اتصال", phone: "+966500000001" },
        { type: "COPY_CODE", text: "Copy offer code", code: "VIP" },
      ],
      header: { format: "IMAGE" },
      footer: "f",
    });
    expect(readComponents([{ type: "HEADER", format: "TEXT", text: "عنوان" }, { type: "BODY", text: "a" }])).toMatchObject({ ok: true, header: { format: "TEXT", text: "عنوان" } });
    expect(readComponents([{ type: "BODY", text: "a" }, { type: "BUTTONS", buttons: [{ type: "FLOW", text: "x" }] }])).toEqual({ ok: false });
    expect(readComponents([{ type: "HEADER", format: "GIF" }, { type: "BODY", text: "a" }])).toEqual({ ok: false });
  });
  it("a template with no header or footer and only quick replies hashes exactly as before", () => {
    const old = stableHash(normalizeBody(base.bodyText) + "\u0000" + JSON.stringify(base.buttons.map((b) => [b.text, b.action])));
    expect(contentHash({ bodyText: base.bodyText, buttons: base.buttons, header: undefined, footer: undefined })).toBe(old);
    expect(contentHash({ bodyText: base.bodyText, buttons: base.buttons, header: undefined, footer: "f" })).not.toBe(old);
  });
});

/** An approved template with a picture header, a footer and a link button, at Meta as "meta_card". */
async function cardTemplate(t: T) {
  const storageId = await t.run(async (ctx) => ctx.storage.store(new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: "image/jpeg" })));
  const id = await approvedTemplate(t, "rsvp", "meta_card");
  await t.run(async (ctx) =>
    ctx.db.patch(id, {
      metaTemplateId: "555",
      header: { format: "IMAGE", storageId, mime: "image/jpeg", size: 3 },
      footer: "حيّاك",
      buttons: [{ text: "تأكيد الحضور", action: "confirm" }, { text: "اعتذار", action: "decline" }, url],
    }),
  );
  return { id, storageId };
}
const metaRead = (overrides: Record<string, unknown> = {}) => ({
  ok: true as const,
  body: "حيّاكم الله {{1}}، نرجو تأكيد الحضور.",
  labels: ["تأكيد الحضور", "اعتذار", "الموقع"],
  buttons: [
    { type: "QUICK_REPLY", text: "تأكيد الحضور" },
    { type: "QUICK_REPLY", text: "اعتذار" },
    { type: "URL", text: "الموقع", url: url.url },
  ] as { type: "QUICK_REPLY" | "URL"; text: string; url?: string }[],
  header: { format: "IMAGE" },
  footer: "حيّاك",
  ...overrides,
});
const apply = (t: T, read: ReturnType<typeof metaRead>) =>
  t.mutation(internal.templates.applyMetaStatuses, { items: [{ id: "555", name: "meta_card", language: "ar", status: "APPROVED", read }] });

describe("a template with a picture, a footer and a link", () => {
  it("an identical read from Meta changes nothing and does not block sending", async () => {
    const t = newT();
    const { id } = await cardTemplate(t);
    await apply(t, metaRead());
    const doc = (await t.run(async (ctx) => ctx.db.get(id)))!;
    expect(doc.buttonsPending ?? null).toBeNull();
    expect(doc.contentChangedAt).toBeUndefined();
  });

  it("Meta's new footer is adopted for acknowledgement; a different link asks the admin, who keeps the link Meta holds", async () => {
    const t = newT();
    const { as: admin } = await signIn(t, ADMIN);
    const { id } = await cardTemplate(t);
    await apply(t, metaRead({ footer: "أهلاً" }));
    let doc = (await t.run(async (ctx) => ctx.db.get(id)))!;
    expect(doc.footer).toBe("أهلاً");
    expect(doc.contentChangedAt).toBeDefined();

    const moved = metaRead({ footer: "أهلاً" });
    moved.buttons[2] = { ...moved.buttons[2], url: "https://example.invalid/new" };
    await apply(t, moved);
    doc = (await t.run(async (ctx) => ctx.db.get(id)))!;
    expect(doc.buttonsPending).toMatchObject({ reason: "changed", labels: ["تأكيد الحضور", "اعتذار", "الموقع"] });
    await expect(
      admin.mutation(api.templates.acknowledgeContentChange, {
        templateId: id,
        revision: doc.contentRevision ?? 0,
        buttons: [{ text: "تأكيد الحضور", action: "confirm" }, { text: "اعتذار", action: "decline" }, { text: "الموقع", action: "confirm" }],
      }),
    ).rejects.toThrow();
    await admin.mutation(api.templates.acknowledgeContentChange, {
      templateId: id,
      revision: doc.contentRevision ?? 0,
      buttons: [{ text: "تأكيد الحضور", action: "confirm" }, { text: "اعتذار", action: "decline" }, { text: "الموقع", action: "none" }],
    });
    doc = (await t.run(async (ctx) => ctx.db.get(id)))!;
    expect(doc.buttonsPending ?? null).toBeNull();
    expect(doc.buttons[2]).toEqual({ text: "الموقع", action: "none", type: "URL", url: "https://example.invalid/new" });
  });

  it("a header of another kind at Meta blocks sending", async () => {
    const t = newT();
    const { id } = await cardTemplate(t);
    await apply(t, metaRead({ header: { format: "VIDEO" } }));
    expect((await t.run(async (ctx) => ctx.db.get(id)))!.buttonsPending).toMatchObject({ reason: "unreadable" });
  });

  it("a send carries the picture by our link; the chat keeps the picture, body as caption, footer and button kinds", async () => {
    const t = newT();
    await settingsRow(t, true);
    const { id, storageId } = await cardTemplate(t);
    const calls = mockFetch([ACCEPTED()]);
    await t.action(internal.whatsapp.send.send, { to: TEST_NUMBER, content: { type: "template", templateId: id, greetingName: "سعد" }, sentByEmail: ADMIN, isTestSend: true });
    expect(calls).toHaveLength(1);
    const comps = (calls[0].body as { template: { components: { type: string; parameters?: { type: string; image?: { link: string } }[] }[] } }).template.components;
    expect(comps[0].type).toBe("header");
    expect(comps[0].parameters![0].image!.link).toMatch(/^https?:\/\//);
    expect(comps.filter((c) => c.type === "button")).toHaveLength(2); // the link button takes no parameter
    const msg = (await t.run(async (ctx) => ctx.db.query("messages").collect()))[0];
    expect(msg.media).toMatchObject({ type: "image", storageId, state: "done", caption: "حيّاكم الله سعد، نرجو تأكيد الحضور." });
    expect(msg.footer).toBe("حيّاك");
    expect(msg.buttonTypes).toEqual(["QUICK_REPLY", "QUICK_REPLY", "URL"]);
  });

  it("deleting the chat keeps the template's picture", async () => {
    const t = newT();
    await settingsRow(t, true);
    const { as: admin } = await signIn(t, ADMIN);
    const { id, storageId } = await cardTemplate(t);
    mockFetch([ACCEPTED()]);
    await t.action(internal.whatsapp.send.send, { to: TEST_NUMBER, content: { type: "template", templateId: id, greetingName: "سعد" }, sentByEmail: ADMIN, isTestSend: true });
    const conv = (await t.run(async (ctx) => ctx.db.query("conversations").collect()))[0];
    await admin.mutation(api.inbox.deleteConversation, { conversationId: conv._id });
    expect(await t.run(async (ctx) => ctx.db.system.get(storageId as Id<"_storage">))).not.toBeNull();
  });
});

describe("saving and submitting", () => {
  it("save keeps only each kind's fields, orders quick replies first and takes the file's type from storage", async () => {
    const t = newT();
    const { as: admin } = await signIn(t, ADMIN);
    const storageId = await t.run(async (ctx) => ctx.storage.store(new Blob([new Uint8Array([1, 2, 3])], { type: "application/pdf" })));
    const id = await admin.mutation(api.templates.save, {
      name: "card_doc",
      metaCategory: "MARKETING",
      purpose: "invitation",
      bodyText: base.bodyText,
      exampleName: "محمد",
      header: { format: "DOCUMENT", storageId, mime: "image/png", filename: " دعوة.pdf " },
      footer: "  حيّاك  ",
      buttons: [{ ...url, url: " https://example.invalid/x ", phone: "+1" }, { text: "نعم", action: "confirm" }],
    });
    const doc = (await t.run(async (ctx) => ctx.db.get(id)))!;
    expect(doc.header).toEqual({ format: "DOCUMENT", storageId, mime: "application/pdf", size: 3, filename: "دعوة.pdf" });
    expect(doc.footer).toBe("حيّاك");
    expect(doc.buttons).toEqual([{ text: "نعم", action: "confirm" }, { text: "الموقع", action: "none", type: "URL", url: "https://example.invalid/x" }]);
  });

  it("submit uploads the picture to Meta first and sends its handle", async () => {
    const t = newT();
    const { as: admin } = await signIn(t, ADMIN);
    const storageId = await t.run(async (ctx) => ctx.storage.store(new Blob([new Uint8Array([0xff, 0xd8])], { type: "image/jpeg" })));
    const id = await admin.mutation(api.templates.save, {
      name: "card_img",
      metaCategory: "MARKETING",
      purpose: "invitation",
      bodyText: base.bodyText,
      exampleName: "محمد",
      header: { format: "IMAGE", storageId },
      buttons: [],
    });
    const calls = mockFetch([
      { status: 200, json: { id: "700000000000007" } }, // GET /app
      { status: 200, json: { id: "upload:abc?sig=1" } },
      { status: 200, json: { h: "4::HANDLE" } },
      { status: 200, json: { id: "888", status: "PENDING", category: "MARKETING" } },
    ]);
    await admin.action(api.templates.submit, { id });
    expect(calls[0].url).toContain("/app?");
    expect(calls[1].url).toContain("/700000000000007/uploads?");
    expect(calls[1].url).toContain("file_type=image%2Fjpeg");
    expect(calls[2].url).toContain("/upload:abc?sig=1");
    expect((calls[3].body as { components: unknown[] }).components[0]).toEqual({ type: "HEADER", format: "IMAGE", example: { header_handle: ["4::HANDLE"] } });
    expect((await t.run(async (ctx) => ctx.db.get(id)))!.status).toBe("PENDING");
  });
});
