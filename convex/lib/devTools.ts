// Dev-only tools (seed, clearDev, webhook simulator) are inert unless ALLOW_DEV_TOOLS is exactly "1".
// The lead sets it on the dev deployment only.
export function devToolsAllowed(): boolean {
  return process.env.ALLOW_DEV_TOOLS === "1";
}

export function requireDevTools(name: string): void {
  if (!devToolsAllowed()) throw new Error(`${name} refused: ALLOW_DEV_TOOLS is not "1" on this deployment`);
}
