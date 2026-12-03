// Made-up names only.
import { describe, expect, it } from "vitest";
import { guestGreeting, hasTitle, withTitle } from "../lib/greeting";

describe("title in the greeting", () => {
  it("a name without a title gets الأستاذ", () => {
    expect(withTitle("سعد المثال")).toBe("الأستاذ سعد المثال");
    expect(withTitle("  سعد  ")).toBe("الأستاذ سعد");
    expect(withTitle("الوليد المثال")).toBe("الأستاذ الوليد المثال");
  });

  it("a name that already has a title is left as written", () => {
    for (const n of ["الأستاذ سعد", "الاستاذ سعد", "الدكتور سعد", "المهندس سعد", "المحامي سعد", "الشيخ سعد", "معالي الوزير سعد", "د. سعد", "م/ سعد", "أ.سعد", "الأستاذة نورة"]) {
      expect(hasTitle(n)).toBe(true);
      expect(withTitle(n)).toBe(n);
    }
  });

  it("a kunya is left as written; an empty name stays empty", () => {
    expect(withTitle("أبو سعد")).toBe("أبو سعد");
    expect(withTitle("ابو سعد")).toBe("ابو سعد");
    expect(withTitle("")).toBe("");
  });

  it("uses the greeting name when there is one, otherwise the name", () => {
    expect(guestGreeting({ name: "سعد بن فهد المثال", greetingName: "سعد المثال" })).toBe("الأستاذ سعد المثال");
    expect(guestGreeting({ name: "سعد المثال", greetingName: " " })).toBe("الأستاذ سعد المثال");
    expect(guestGreeting({ name: "سعد المثال", greetingName: "الدكتور سعد" })).toBe("الدكتور سعد");
  });
});
