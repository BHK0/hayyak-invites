// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import { ACCEPTED, ADMIN, approvedTemplate, guest, mockFetch, newT, settingsRow, setEnv, signIn } from "./harness.helper";
import { dailyMetrics, portfolioLimit, previousPeriod } from "../lib/templateMetrics";

beforeEach(() => {
  vi.useFakeTimers();
  setEnv();
  mockFetch(["throw"]);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("compares only fully reported prior days, excluding today and keeping a real zero", () => {
  const day = 86400000;
  const rows = [0,1,2,3,4,5,6].map(i => ({
    product: "CLOUD_API" as const, date: i * day, clicks: [], delivered: i === 3 ? 20 : 10,
    read: i === 6 ? 10 : i === 3 ? 8 : 0,
  }));
  expect(previousPeriod(rows, 6.5 * day)).toEqual({readRate: 20, readBenchmark: 0});
  expect(previousPeriod(rows.slice(1), 6.5 * day)).toBeUndefined();
  expect(previousPeriod([{ ...rows[0], read: undefined }, ...rows.slice(1)], 6.5 * day)).toBeUndefined();
});

async function fixture() {
  const t = newT();
  await settingsRow(t, false);
  const { as: admin } = await signIn(t, ADMIN);
  const templateId = await approvedTemplate(t, "reminder");
  const invited = await guest(t, 1, { invitationSentAt: 1 });
  await guest(t, 2, { invitationSentAt: 2, rsvp: "declined" });
  await guest(t, 3);
  const plan = {
    templateId,
    audience: { kind: "invitedNoAnswer" as const },
    scheduledAt: Date.now() + 120000,
    expiresAt: Date.now() + 240000,
  };
  const preview = await admin.query(api.campaigns.preview, plan);
  expect(preview.count).toBe(1);
  const reviewed = { ...plan, previewToken: preview.previewToken };
  const start = () => admin.mutation(api.campaigns.start, reviewed);
  return { t, admin, invited, plan, reviewed, start };
}

describe("reviewed campaign schedule", () => {
  it("binds the dates to the preview and guards the deadline", async () => {
    const { admin, reviewed, plan } = await fixture();
    await expect(admin.mutation(api.campaigns.start, { ...reviewed, scheduledAt: undefined })).rejects.toThrow(/المعاينة/);
    await expect(admin.query(api.campaigns.preview, { ...plan, expiresAt: plan.scheduledAt })).rejects.toThrow(/المهلة/);
    await expect(admin.query(api.campaigns.preview, { ...plan, scheduledAt: Date.now() })).rejects.toThrow(/المستقبل/);
  });

  it("never starts early (even after resume) and skips an RSVP received before dispatch", async () => {
    const { t, admin, plan, invited, start } = await fixture();
    const campaignId = await start();
    const calls = mockFetch([ACCEPTED()]);
    await admin.mutation(api.campaigns.pause, { campaignId });
    await admin.mutation(api.campaigns.resume, { campaignId });
    await t.mutation(internal.campaigns.launch, { campaignId });
    expect(await t.mutation(internal.campaigns.claimOne, { campaignId })).toBeNull();
    expect((await t.run(ctx => ctx.db.get(campaignId)))?.status).toBe("queued");
    vi.setSystemTime(plan.scheduledAt);
    await t.mutation(internal.campaigns.launch, { campaignId });
    await t.run(ctx => ctx.db.patch(invited, { rsvp: "confirmed" }));
    await t.action(internal.campaigns.work, { campaignId });
    expect(calls).toHaveLength(0);
    const row = await t.run(ctx => ctx.db.query("campaignRecipients").first());
    expect(row).toMatchObject({ status: "blocked", errorCode: "audience_changed" });
  });

  it("launches a valid reminder once at the deadline", async () => {
    const { t, start, plan } = await fixture();
    const campaignId = await start();
    const calls = mockFetch([ACCEPTED()]);
    vi.setSystemTime(plan.scheduledAt);
    await t.mutation(internal.campaigns.launch, { campaignId });
    await t.mutation(internal.campaigns.launch, { campaignId });
    await t.action(internal.campaigns.work, { campaignId });
    await t.action(internal.campaigns.work, { campaignId });
    expect(calls).toHaveLength(1);
    expect(calls[0].body).toMatchObject({ to: "966500000001" });
  });

  it("stops a scheduled start when its author loses permission or test mode changes", async () => {
    for (const reason of ["admin", "test"]) {
      setEnv();
      const { t, plan, start } = await fixture();
      const campaignId = await start();
      if (reason === "admin") vi.stubEnv("ADMIN_EMAIL", "new-admin@example.invalid");
      else await settingsRow(t, true);
      vi.setSystemTime(plan.scheduledAt);
      await t.mutation(internal.campaigns.launch, { campaignId });
      expect((await t.run(ctx => ctx.db.get(campaignId)))?.status).toBe("paused");
    }
  });

  it("expires a paused campaign, releases reservations and refuses retry", async () => {
    const { t, admin, plan, start } = await fixture();
    const campaignId = await start();
    await admin.mutation(api.campaigns.pause, { campaignId });
    vi.setSystemTime(plan.expiresAt);
    await t.mutation(internal.campaigns.expire, { campaignId });
    await t.mutation(internal.campaigns.launch, { campaignId });
    expect(await admin.query(api.campaigns.get, { id: campaignId })).toMatchObject({
      status: "done", endReason: "expired", counts: { queued: 0, blocked: 1 },
    });
    await expect(admin.mutation(api.campaigns.retryFailed, { campaignId })).rejects.toThrow(/مهلة/);
    expect((await admin.query(api.campaigns.preview, { audience: plan.audience, templateId: plan.templateId })).count).toBe(1);
  });

  it("cancellation releases claimed recipients and blocks the late worker", async () => {
    const { t, admin, plan, start } = await fixture();
    const campaignId = await start();
    vi.setSystemTime(plan.scheduledAt);
    await t.mutation(internal.campaigns.launch, { campaignId });
    const claim = (await t.mutation(internal.campaigns.claimOne, { campaignId }))!;
    expect(claim).toBeTruthy();
    const prepared = await t.mutation(internal.whatsapp.send.prepare, {
      campaignId, to: claim.phone, recipientId: claim.recipientId, attemptId: claim.attemptId,
      sentByEmail: ADMIN, content: { type: "template", templateId: plan.templateId, greetingName: claim.greetingName },
    });
    if (!prepared.ok) throw Error("prepare failed");
    await admin.mutation(api.campaigns.cancel, { campaignId });
    expect((await t.mutation(internal.whatsapp.send.beginDispatch, { messageId: prepared.messageId, to: claim.phone })).ok).toBe(false);
    expect(await admin.query(api.campaigns.get, { id: campaignId })).toMatchObject({
      status: "done", endReason: "cancelled", counts: { queued: 0, blocked: 1 },
    });
  });
});

describe("read-only Meta checks", () => {
  it("checks health, shared tier and onboarding before launch, even when the template is approved", async () => {
    const { admin, plan, start } = await fixture();
    const calls = mockFetch([
      { status: 200, json: { health_status: { can_send_message: "BLOCKED" }, whatsapp_business_manager_messaging_limit: "TIER_2K" } },
      { status: 200, json: { marketing_messages_onboarding_status: "ELIGIBLE" } },
    ]);
    await admin.action(api.whatsapp.graph.preflight, {});
    expect(calls[0].url).toContain("whatsapp_business_manager_messaging_limit");
    expect(calls[1].url).toContain("marketing_messages_onboarding_status");
    expect(calls.every(c => c.body === undefined)).toBe(true);
    expect((await admin.query(api.campaigns.preview, plan)).health).toMatchObject({
      blocked: true, limit: 2000, estimatedRemaining: 2000, marketing: "ELIGIBLE",
    });
    await expect(start()).rejects.toThrow(/يمنع/);
    expect(portfolioLimit("TIER_250")).toBe(250);
    expect(portfolioLimit("TIER_10K")).toBe(10_000);
    expect(portfolioLimit("TIER_UNLIMITED")).toBeUndefined();
  });

  it("distinguishes SIP-only warnings from actual messaging restrictions", async () => {
    const { admin, plan } = await fixture();
    const entities = [
      { can_send_message: "AVAILABLE", can_receive_call_sip: "BLOCKED", errors: [{ error_code: 138024 }] },
      { can_send_message: "AVAILABLE", can_receive_call_sip: "BLOCKED", errors: [{ error_code: 138025 }] },
    ];
    for (const messagingIssue of [false, true]) {
      const health = { can_send_message: "LIMITED", entities: [
        ...entities,
        messagingIssue ? { can_send_message: "LIMITED", additional_info: ["Message limit"] } : { can_send_message: "AVAILABLE" },
      ] };
      mockFetch([
        { status: 200, json: { health_status: health, whatsapp_business_manager_messaging_limit: "TIER_10K" } },
        { status: 200, json: { marketing_messages_onboarding_status: "ONBOARDED" } },
      ]);
      await admin.action(api.whatsapp.graph.preflight, {});
      expect((await admin.query(api.campaigns.preview, plan)).health).toMatchObject({
        blocked: false, status: "LIMITED", sipOnly: !messagingIssue, limit: 10_000,
      });
    }
  });

  it("queries both products, keeps actual cost separate from rates and uses the linked ad for benchmarks", async () => {
    const { t, admin, plan } = await fixture();
    await t.run(ctx => ctx.db.patch(plan.templateId, { metaTemplateId: "123" }));
    const point = {
      template_id: "123", start: Math.floor(Date.now() / 1000) - 86400, sent: 10, delivered: 8, read: 6,
      clicked: [{ type: "url_button", button_content: "الموقع", count: 3 }, { type: "unique_url_button", count: 2 }],
      cost: [{ type: "cost_per_delivered", value: 0.25 }, { type: "amount_spent", value: 2 }],
    };
    const calls = mockFetch([
      { status: 200, json: { currency: "SAR" } },
      { status: 200, json: { ad_id: "452", cta_url_link_tracking_opted_out: false } },
      { status: 200, json: { data: [{ data_points: [point] }] } },
      { status: 403, json: { error: { code: 10 } } },
      { status: 200, json: { data: [{ marketing_messages_read_rate: "64.01", marketing_messages_read_rate_benchmark: "70.27" }] } },
    ]);
    const report = await admin.action(api.whatsapp.graph.templateReport, { templateId: plan.templateId, days: 30 });
    expect(report).toMatchObject({ currency: "SAR", missing: ["MARKETING_MESSAGES_LITE_API"], benchmarks: { readRate: 64.01, readBenchmark: 70.27 } });
    expect(report.days).toHaveLength(1);
    expect(report.days[0]).toMatchObject({ spent: 2, sent: 10, read: 6, clicks: [{ count: 3 }, { count: 2 }] });
    expect(calls[2].url).toContain("product_type=CLOUD_API");
    expect(calls[3].url).toContain("product_type=MARKETING_MESSAGES_LITE_API");
    expect(calls[4].url).toContain("/452/insights");
    expect(calls.every(c => c.body === undefined)).toBe(true);
    const old = dailyMetrics([{ data_points: [point] }], "123", "CLOUD_API", Date.now() + 8 * 86400000);
    expect(old[0].read).toBeUndefined();
    expect(old[0].clicks).toEqual([]);
    expect(old[0].spent).toBe(2);
  });
});
