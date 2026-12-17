// Convex Auth (2.x, component based) with Google as the only sign-in method.
// Who may sign in is decided in convex/users.ts (createUserGoogle / onSignInGoogle).
import { setupConvexAuth } from "@convex-dev/auth/server";
import { setupGoogle } from "@convex-dev/auth/methods/google/server";
import { components, internal } from "./_generated/api";

function redirectOrigins(): string[] {
  const origins = new Set<string>(["http://localhost:5173", "http://127.0.0.1:5173"]);
  for (const raw of [process.env.SITE_URL, process.env.EXTRA_REDIRECT_ORIGIN]) {
    if (!raw) continue;
    try {
      const u = new URL(raw);
      if (u.protocol === "http:" || u.protocol === "https:") origins.add(u.origin);
    } catch {
      // ignore a malformed value rather than failing the deploy
    }
  }
  return [...origins];
}

// The library's default access token lives one minute, so every open tab refreshed its session (a
// database write) every minute. Who may do what is checked against the allowlist on every call
// (lib/access.ts), so a longer-lived token changes no permission: one hour is the library's maximum.
const auth = setupConvexAuth({ component: components.auth, accessTokenTtlSeconds: 60 * 60 });
export const { signOut, refreshSession, isAuthenticated } = auth;

export const { startSignInWithGoogle, completeSignInWithGoogle } = setupGoogle(auth, {
  component: components.authGoogle,
  allowedRedirectOrigins: redirectOrigins(),
}).attachUserCallbacks({
  createUser: internal.users.createUserGoogle,
  onSignIn: internal.users.onSignInGoogle,
});
