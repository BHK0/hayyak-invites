import { useEffect, useState } from "react";
import type { Me } from "../lib/types";
import { AUTH_GRACE_MS, isSigningOut } from "./authIntent";

type SignedIn = Extract<Me, { status: "signedIn" }>;

/**
 * The signed-in account, steadied against short drops.
 *
 * When a phone comes back from the background the auth token is refreshed and the connection
 * re-established; for a moment the server may see no session. Without this the whole app would
 * fall back to the sign-in screen (or a spinner) and lose its place. Instead the last signed-in
 * account is kept for up to AUTH_GRACE_MS while the data queries wait (they are skipped or show
 * their loading state). If the session is still gone after that, the real state wins and the
 * sign-in screen shows. A sign-out the person asked for is never held.
 */
export function useSettledMe(raw: Me | undefined): Me | undefined {
  const [lastIn, setLastIn] = useState<SignedIn | null>(null);
  const [expired, setExpired] = useState(false);

  if (raw?.status === "signedIn" && raw !== lastIn) {
    setLastIn(raw);
    if (expired) setExpired(false);
  }
  // forget the held account once it is really gone: refused, signed out on purpose, or the grace ran out
  if (
    lastIn !== null &&
    raw?.status !== "signedIn" &&
    (raw?.status === "notAllowed" || isSigningOut() || (expired && raw?.status === "signedOut"))
  ) {
    setLastIn(null);
  }

  const dropped = raw?.status !== "signedIn" && raw?.status !== "notAllowed" && lastIn !== null && !isSigningOut();

  useEffect(() => {
    if (!dropped) return;
    const t = setTimeout(() => setExpired(true), AUTH_GRACE_MS);
    return () => clearTimeout(t);
  }, [dropped]);

  if (raw?.status === "signedIn") return raw;
  if (dropped && !expired) return lastIn;
  return raw;
}
