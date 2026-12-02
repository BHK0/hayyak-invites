import { internalQuery, query } from "./_generated/server";
import { accessState } from "./lib/access";

/**
 * Who am I. Never throws: the UI uses it to choose between the sign-in screen,
 * the "email not allowed" screen and the app.
 * (Excepted from requireStaff on purpose: it is the check itself.)
 */
export const get = query({
  args: {},
  handler: async (ctx) => {
    const s = await accessState(ctx);
    if (s.status === "signedIn") return { status: "signedIn" as const, email: s.email, role: s.role, assignee: s.assignee };
    return s;
  },
});

/** Used by requireStaff/requireAdmin inside actions. */
export const accessForAction = internalQuery({
  args: {},
  handler: async (ctx) => accessState(ctx),
});

