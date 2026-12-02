// @vitest-environment edge-runtime
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../_generated/api";
import { ADMIN, MEMBER, newT, setEnv, signIn } from "./harness.helper";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("harness", () => {
  it("signs in through a real auth session and applies the allowlist", async () => {
    setEnv();
    const t = newT();
    const admin = await signIn(t, ADMIN);
    expect(await admin.as.query(api.me.get, {})).toMatchObject({ status: "signedIn", role: "admin" });
    const stranger = await signIn(t, MEMBER);
    expect(await stranger.as.query(api.me.get, {})).toMatchObject({ status: "notAllowed" });
    expect(await t.query(api.me.get, {})).toEqual({ status: "signedOut" });
  });
});
