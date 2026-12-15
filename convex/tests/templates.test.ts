import { describe, expect, it } from "vitest";
import {
  buildCreatePayload,
  buildTemplateSendPayload,
  buildTextSendPayload,
  mapMetaTemplateStatus,
  renderBody,
  validateTemplate,
} from "../lib/templates";

const rsvp = {
  name: "hayyak_rsvp",
  language: "ar",
  metaCategory: "UTILITY" as const,
  bodyText: "حيّاكم الله {{1}}، نرجو تأكيد الحضور.",
  exampleName: "محمد",
  buttons: [
    { text: "تأكيد الحضور", action: "confirm" as const },
    { text: "اعتذار", action: "decline" as const },
  ],
};

describe("template validation", () => {
  it("accepts a good template", () => expect(validateTemplate(rsvp)).toEqual([]));
  it("rejects bad names, other variables, edge placeholders and bad buttons", () => {
    expect(validateTemplate({ ...rsvp, name: "Hayyak RSVP" }).length).toBe(1);
    expect(validateTemplate({ ...rsvp, bodyText: "مرحبا {{1}} و {{2}} شكراً" }).length).toBeGreaterThan(0);
    expect(validateTemplate({ ...rsvp, bodyText: "{{1}} مرحبا" }).length).toBe(1);
    expect(validateTemplate({ ...rsvp, bodyText: "مرحبا {{1}}" }).length).toBe(1);
    expect(validateTemplate({ ...rsvp, buttons: [{ text: "x".repeat(26), action: "none" }] }).length).toBe(1);
    expect(
      validateTemplate({ ...rsvp, buttons: [...rsvp.buttons, ..."جدهوزحطيكل".split("").map((text) => ({ text, action: "none" as const }))] }).length,
    ).toBe(1);
    expect(validateTemplate({ ...rsvp, buttons: [{ text: "أ", action: "confirm" }, { text: "ب", action: "confirm" }] }).length).toBe(1);
  });
});

describe("Meta payloads", () => {
  it("create payload: positional, example, quick replies", () => {
    expect(buildCreatePayload(rsvp)).toEqual({
      name: "hayyak_rsvp",
      language: "ar",
      category: "UTILITY",
      parameter_format: "positional",
      components: [
        { type: "BODY", text: rsvp.bodyText, example: { body_text: [["محمد"]] } },
        {
          type: "BUTTONS",
          buttons: [
            { type: "QUICK_REPLY", text: "تأكيد الحضور" },
            { type: "QUICK_REPLY", text: "اعتذار" },
          ],
        },
      ],
    });
  });
  it("create payload without a variable has no example and no buttons component", () => {
    const p = buildCreatePayload({ ...rsvp, bodyText: "تذكير بالحفل غداً.", buttons: [] });
    expect(p.components).toEqual([{ type: "BODY", text: "تذكير بالحفل غداً." }]);
  });
  it("send payload carries the name and one quick_reply payload per button", () => {
    expect(buildTemplateSendPayload(rsvp, "966500000001", "أبو خالد")).toEqual({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "966500000001",
      type: "template",
      template: {
        name: "hayyak_rsvp",
        language: { code: "ar" },
        components: [
          { type: "body", parameters: [{ type: "text", text: "أبو خالد" }] },
          { type: "button", sub_type: "quick_reply", index: "0", parameters: [{ type: "payload", payload: "RSVP_CONFIRM" }] },
          { type: "button", sub_type: "quick_reply", index: "1", parameters: [{ type: "payload", payload: "RSVP_DECLINE" }] },
        ],
      },
    });
  });
  it("text payload", () => {
    expect(buildTextSendPayload("966500000001", "شكراً")).toMatchObject({ type: "text", text: { body: "شكراً" } });
  });
  it("renders the guest's name", () => {
    expect(renderBody(rsvp.bodyText, "سعد")).toBe("حيّاكم الله سعد، نرجو تأكيد الحضور.");
  });
});

describe("template status mapping", () => {
  it("maps known events and keeps the current status for informational or unknown ones", () => {
    expect(mapMetaTemplateStatus("APPROVED", "PENDING")).toBe("APPROVED");
    expect(mapMetaTemplateStatus("REINSTATED", "PAUSED")).toBe("APPROVED");
    expect(mapMetaTemplateStatus("IN_APPEAL", "REJECTED")).toBe("PENDING");
    expect(mapMetaTemplateStatus("rejected", "PENDING")).toBe("REJECTED");
    expect(mapMetaTemplateStatus("PAUSED", "APPROVED")).toBe("PAUSED");
    expect(mapMetaTemplateStatus("PENDING_DELETION", "APPROVED")).toBe("DISABLED");
    expect(mapMetaTemplateStatus("FLAGGED", "APPROVED")).toBe("APPROVED");
    expect(mapMetaTemplateStatus("SOMETHING_NEW", "APPROVED")).toBe("APPROVED");
  });
});
