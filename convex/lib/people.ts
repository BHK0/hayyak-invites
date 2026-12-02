// Display names for actors and senders. Never returns an email address.
import type { QueryCtx } from "../_generated/server";

const SYSTEM_NAMES: Record<string, string> = {
  "auto-reply": "رد تلقائي",
  "meta-webhook": "واتساب",
  meta: "واتساب",
  system: "النظام",
  seed: "بيانات التجربة",
  cli: "سطر الأوامر",
};

export const UNKNOWN_PERSON = "فريق التطبيق";

/** Pure part: a known system actor, or a stored display name, else the neutral fallback. */
export function personLabel(actor: string | undefined, storedName?: string | null): string {
  if (!actor) return UNKNOWN_PERSON;
  if (SYSTEM_NAMES[actor]) return SYSTEM_NAMES[actor];
  const name = storedName?.trim();
  if (name && !name.includes("@")) return name;
  return UNKNOWN_PERSON;
}

/** Resolve many actors at once (one users lookup per distinct email). */
export async function namesFor(ctx: QueryCtx, actors: (string | undefined)[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const a of new Set(actors.filter((x): x is string => !!x))) {
    if (SYSTEM_NAMES[a]) {
      out.set(a, SYSTEM_NAMES[a]);
      continue;
    }
    const user = a.includes("@")
      ? await ctx.db
          .query("users")
          .withIndex("by_email", (q) => q.eq("email", a.toLowerCase()))
          .unique()
      : null;
    out.set(a, personLabel(a, user?.name));
  }
  return out;
}
