/**
 * Whether the person asked to sign out. A sign-out they asked for takes effect at once; a session
 * that drops by itself (token refresh, reconnect after the phone slept) gets a few seconds to come
 * back before the app gives up and shows the sign-in screen. See useSettledMe.
 */
let signingOut = false;

export function markSigningOut() {
  signingOut = true;
}
export function clearSigningOut() {
  signingOut = false;
}
export function isSigningOut() {
  return signingOut;
}

/** How long a dropped session may take to come back before the sign-in screen shows. */
export const AUTH_GRACE_MS = 8000;
