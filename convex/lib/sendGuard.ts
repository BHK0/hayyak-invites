// The pure recipient guard used by the send lock (convex/whatsapp/send.ts).
// Fail closed: anything unexpected means "refuse".
import { digitsOnly } from "./phone";

export type GuardInput = {
  /** The raw value read from the settings row. Only the literal `false` means test mode is off. */
  testMode: unknown;
  recipient: string | null | undefined;
  /** WHATSAPP_TEST_RECIPIENT from the environment. */
  testRecipient: string | null | undefined;
};

export type GuardResult = { allowed: true } | { allowed: false; reason: string };

export const GUARD_REASONS = {
  noTestRecipient: "رقم التجربة غير مضبوط في الخادم؛ تم إيقاف كل الإرسال",
  badRecipient: "رقم المستلم غير صالح",
  testModeOnly: "وضع التجربة مفعّل: الإرسال مسموح إلى رقم التجربة فقط",
  settingsError: "تعذّرت قراءة إعداد وضع التجربة؛ تم إيقاف الإرسال",
} as const;

/** Test mode is ON unless the stored value is exactly the boolean `false`. */
export function isTestModeOn(testMode: unknown): boolean {
  return testMode !== false;
}

export function checkRecipient(input: GuardInput): GuardResult {
  try {
    const test = digitsOnly(input.testRecipient);
    // A missing test recipient refuses everything, even with test mode off.
    if (test.length < 8) return { allowed: false, reason: GUARD_REASONS.noTestRecipient };
    const to = digitsOnly(input.recipient);
    if (to.length < 8 || to.length > 15) return { allowed: false, reason: GUARD_REASONS.badRecipient };
    if (isTestModeOn(input.testMode)) {
      if (to !== test) return { allowed: false, reason: GUARD_REASONS.testModeOnly };
    }
    return { allowed: true };
  } catch {
    return { allowed: false, reason: GUARD_REASONS.settingsError };
  }
}
