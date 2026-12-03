// @vitest-environment edge-runtime
// Behavioural tests: allowlist rules, session revocation, bootstrap, dev-tool guards, audit text.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import { MAX_ALLOWED_EMAILS } from "../lib/access";
import { ADMIN, MEMBER, newT, settingsRow, setEnv, signIn, TEST_NUMBER } from "./harness.helper";

beforeEach(() => {
  vi.useFakeTimers();
  setEnv();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("allowlist", () => {
  it("refuses every change while ADMIN_EMAIL is not configured", async () => {
    const t = newT();
    await t.run(async (ctx) => ctx.db.insert("allowedEmails", { email: "boss@example.invalid", role: "admin", addedBy: "x", addedAt: 1 }));
    const { as: boss } = await signIn(t, "boss@example.invalid");
    vi.stubEnv("ADMIN_EMAIL", "");
    await expect(boss.mutation(api.settings.addEmail, { email: "a@example.invalid", role: "member" })).rejects.toThrow("المشرف الدائم");
  });

  it("an admin cannot remove or demote themselves; the permanent admin cannot be changed", async () => {
    const t = newT();
    await t.run(async (ctx) => ctx.db.insert("allowedEmails", { email: "second@example.invalid", role: "admin", addedBy: "x", addedAt: 1 }));
    const { as: second } = await signIn(t, "second@example.invalid");
    await expect(second.mutation(api.settings.removeEmail, { email: "second@example.invalid" })).rejects.toThrow("عن نفسك");
    await expect(second.mutation(api.settings.setRole, { email: "second@example.invalid", role: "member" })).rejects.toThrow("عن نفسك");
    await expect(second.mutation(api.settings.removeEmail, { email: ADMIN })).rejects.toThrow("المشرف الدائم");
  });

  it("the cap always counts ADMIN_EMAIL", async () => {
    const t = newT();
    const { as: admin } = await signIn(t, ADMIN);
    for (const e of Array.from({ length: MAX_ALLOWED_EMAILS - 1 }, (_, i) => `p${i}`)) await admin.mutation(api.settings.addEmail, { email: `${e}@example.invalid`, role: "member" });
    await expect(admin.mutation(api.settings.addEmail, { email: "d@example.invalid", role: "member" })).rejects.toThrow(String(MAX_ALLOWED_EMAILS));
  });

  it("removing an email revokes that person's sessions", async () => {
    const t = newT();
    const { as: admin } = await signIn(t, ADMIN);
    await admin.mutation(api.settings.addEmail, { email: MEMBER, role: "member" });
    const { as: member } = await signIn(t, MEMBER);
    expect(await member.query(api.me.get, {})).toMatchObject({ status: "signedIn", role: "member" });
    const r = await admin.mutation(api.settings.removeEmail, { email: MEMBER });
    expect(r).toEqual({ revokedSessions: 1 });
    expect(await member.query(api.me.get, {})).toEqual({ status: "signedOut" });
    // Re-adding does not bring the old session back.
    await admin.mutation(api.settings.addEmail, { email: MEMBER, role: "member" });
    expect(await member.query(api.me.get, {})).toEqual({ status: "signedOut" });
  });

  it("members cannot use admin functions", async () => {
    const t = newT();
    const { as: admin } = await signIn(t, ADMIN);
    await admin.mutation(api.settings.addEmail, { email: MEMBER, role: "member" });
    const { as: member } = await signIn(t, MEMBER);
    await expect(member.mutation(api.settings.setTestMode, { on: false, confirmPhrase: "إيقاف وضع التجربة" })).rejects.toThrow("للمشرف فقط");
    await expect(member.query(api.settings.auditLog, {})).rejects.toThrow("للمشرف فقط");
  });

  it("audit rows carry a ready Arabic sentence with the actor's name, never the email", async () => {
    const t = newT();
    await settingsRow(t, true);
    const { as: admin } = await signIn(t, ADMIN);
    await admin.mutation(api.settings.setTestMode, { on: true });
    const log = await admin.query(api.settings.auditLog, {});
    expect(log[0].text).toContain("شغّل وضع التجربة");
    expect(log[0].text).not.toContain("@");
  });
});

describe("bootstrap", () => {
  it("first run creates settings (test mode ON, auto-reply ON), four titled drafts and the test guest; second run changes nothing", async () => {
    const t = newT();
    const r1 = await t.mutation(internal.bootstrap.run, {});
    expect(r1).toMatchObject({ settings: "created", testGuest: "created" });
    expect(r1.templatesCreated).toHaveLength(4);
    const s = await t.run(async (ctx) => ctx.db.query("settings").first());
    expect(s).toMatchObject({ testMode: true, autoReplyEnabled: true });
    const titles = await t.run(async (ctx) => (await ctx.db.query("templates").collect()).map((x) => x.title).sort());
    expect(titles).toEqual(["التذكير", "الدعوة", "تأكيد الحضور", "قالب تجريبي"].sort());
    const g = await t.run(async (ctx) => ctx.db.query("guests").collect());
    expect(g).toHaveLength(1);
    expect(g[0]).toMatchObject({ phone: TEST_NUMBER, isTest: true, name: "ضيف تجريبي" });
    const r2 = await t.mutation(internal.bootstrap.run, {});
    expect(r2).toMatchObject({ settings: "existing", templatesCreated: [], titlesAdded: [], testGuest: "existing" });
  });

  it("never modifies an existing settings row", async () => {
    const t = newT();
    await settingsRow(t, false, { autoReplyEnabled: false }); // test-only setup of a live row
    await t.mutation(internal.bootstrap.run, {});
    expect(await t.run(async (ctx) => ctx.db.query("settings").first())).toMatchObject({ testMode: false, autoReplyEnabled: false });
  });

  it("skips the test guest when WHATSAPP_TEST_RECIPIENT is malformed", async () => {
    vi.stubEnv("WHATSAPP_TEST_RECIPIENT", "12345");
    const t = newT();
    expect((await t.mutation(internal.bootstrap.run, {})).testGuest).toBe("noTestRecipient");
  });
});

describe("dev tools are inert unless ALLOW_DEV_TOOLS=1", () => {
  it("seed, clearDev and the simulator refuse without the flag", async () => {
    const t = newT();
    await expect(t.mutation(internal.seed.run, {})).rejects.toThrow("ALLOW_DEV_TOOLS");
    await expect(t.mutation(internal.seed.clearDev, { scope: "all" })).rejects.toThrow("ALLOW_DEV_TOOLS");
    await expect(t.mutation(internal.devWebhook.simulate, { scenario: "all" })).rejects.toThrow("ALLOW_DEV_TOOLS");
  });

  it("with the flag: the simulator still needs the seed marker; the seed runs and the simulator never schedules a send", async () => {
    vi.stubEnv("ALLOW_DEV_TOOLS", "1");
    const t = newT();
    await expect(t.mutation(internal.devWebhook.simulate, { scenario: "rsvp" })).rejects.toThrow("seed marker");
    await t.mutation(internal.seed.run, {});
    await t.run(async (ctx) => {
      const s = (await ctx.db.query("settings").first())!;
      await ctx.db.patch(s._id, { autoReplyEnabled: true });
    });
    await t.mutation(internal.devWebhook.simulate, { scenario: "rsvp" });
    const scheduled = await t.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expect(scheduled.filter((f) => f.name.includes("send"))).toHaveLength(0);
  });
});
