/// <reference types="node" />
// Source-level rules for the send lock and test mode.
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name === "_generated" || name === "tests" || name === "node_modules") continue;
      out.push(...sourceFiles(p));
    } else if (/\.(ts|tsx|js|mjs|cjs)$/.test(name) && !/\.test\./.test(name)) {
      out.push(p);
    }
  }
  return out;
}

const files = sourceFiles(ROOT).map((p) => ({ rel: relative(ROOT, p).split(sep).join("/"), text: readFileSync(p, "utf8") }));
const SENDER = "whatsapp/send.ts";

describe("only one sender", () => {
  it("finds the convex sources", () => {
    expect(files.some((f) => f.rel === SENDER)).toBe(true);
    expect(files.length).toBeGreaterThan(10);
  });

  it("no file other than whatsapp/send.ts mentions a /messages endpoint", () => {
    const offenders = files.filter((f) => f.rel !== SENDER && /\/(?:marketing_)?messages(?![A-Za-z0-9_])/.test(f.text)).map((f) => f.rel);
    expect(offenders).toEqual([]);
  });

  it("send.ts alone dispatches messages, with a separate fixed read/block operation", () => {
    const send = files.find((f) => f.rel === SENDER)!.text;
    expect(send.match(/\bfetch\(/g)).toHaveLength(2);
    expect(send).toContain('fetch(`${GRAPH}/${phoneNumberId}/${gate.endpoint}`');
    expect(send).toContain('endpoint: marketing ? "marketing_messages" : "messages"');
    expect(send).toContain('fetch(`${GRAPH}/${phoneNumberId}/${endpoint}`');
    expect(send).toContain('const endpoint = signal ? "messages" : "block_users"');
    expect(send).toContain('status: "read", message_id: op.messageId');
  });

  it("whatsapp/media.ts only reads from Meta: no POST, no body, two GETs", () => {
    const media = files.find((f) => f.rel === "whatsapp/media.ts")!.text;
    expect(media.split("fetch(").length - 1).toBe(2);
    expect(media).not.toMatch(/method\s*:|POST|body\s*:/);
  });

  it("no other file builds a messages URL by string concatenation", () => {
    const offenders = files
      .filter((f) => f.rel !== SENDER && /["'`]messages["'`]/.test(f.text) && /\bfetch\(/.test(f.text))
      .map((f) => f.rel);
    expect(offenders).toEqual([]);
  });
});

describe("test mode can only be turned off by settings.setTestMode", () => {
  it("no file other than settings.ts writes testMode: false (a campaign's own testMode field excepted)", () => {
    const offenders: string[] = [];
    for (const f of files) {
      if (f.rel === "settings.ts") continue;
      const re = /testMode\s*:\s*false/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(f.text))) {
        // Allowed only inside ctx.db.insert("campaigns", {...}): that is the campaign's record of
        // how it was created, not the setting.
        const before = f.text.slice(0, m.index);
        const lastDbCall = before.slice(before.lastIndexOf("ctx.db."));
        if (!lastDbCall.startsWith('ctx.db.insert("campaigns"')) offenders.push(`${f.rel}@${m.index}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("nothing patches or replaces the settings row's testMode outside settings.ts", () => {
    const offenders = files
      .filter((f) => f.rel !== "settings.ts" && /(patch|replace)\([^)]*testMode/s.test(f.text))
      .map((f) => f.rel);
    expect(offenders).toEqual([]);
  });

  it("settings.ts writes testMode false only behind requireAdmin and the exact phrase", () => {
    const s = files.find((f) => f.rel === "settings.ts")!.text;
    expect((s.match(/testMode\s*:\s*false/g) ?? []).length).toBe(2); // the patch and the return value
    const fn = s.slice(s.indexOf("export const setTestMode"), s.indexOf("export const setAutoReply"));
    expect(fn).toContain("requireAdmin(ctx)");
    expect(fn).toContain("confirmPhrase !== TEST_MODE_OFF_PHRASE");
    expect(fn.indexOf("confirmPhrase !== TEST_MODE_OFF_PHRASE")).toBeLessThan(fn.indexOf("testMode: false"));
    expect(s).toContain('TEST_MODE_OFF_PHRASE = "إيقاف وضع التجربة"');
    expect(fn.startsWith("export const setTestMode = mutation(")).toBe(true);
  });
});

describe("every public function checks access", () => {
  /** Public functions an inbox-only account may call (the ONLY users of requireInboxAccess). */
  const INBOX_ALLOWED = [
    "inbox.ts:conversations",
    "inbox.ts:filters",
    "inbox.ts:overview",
    "inbox.ts:unread",
    "inbox.ts:conversation",
    "inbox.ts:messages",
    "inbox.ts:messageEvents",
    "inbox.ts:markRead",
    "inbox.ts:sendText",
    "inbox.ts:sendChat",
    "whatsapp/send.ts:shareActivity",
    "inbox.ts:generateUploadUrl",
    "inbox.ts:sendMedia",
    "inbox.ts:retryMedia",
    "inbox.ts:react",
    "inbox.ts:setGuestRsvp",
    "sync.ts:inbox",
    "sync.ts:meta",
  ].sort();

  function publicFunctions() {
    const out: { name: string; body: string }[] = [];
    for (const f of files) {
      const re = /export const (\w+) = (query|mutation|action)\(\{/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(f.text))) {
        const rest = f.text.slice(m.index + m[0].length);
        const next = rest.search(/\nexport (const|async function|function) /);
        out.push({ name: `${f.rel}:${m[1]}`, body: next === -1 ? rest : rest.slice(0, next) });
      }
    }
    return out;
  }

  it("each exported query/mutation/action handler starts with requireStaff, requireAdmin or requireInboxAccess", () => {
    const missing: string[] = [];
    for (const fn of publicFunctions()) {
      if (fn.name === "me.ts:get") continue; // the access check itself; never throws
      const handler = fn.body.slice(fn.body.indexOf("handler:"));
      const firstAwait = handler.match(/await (\w+)\(/);
      if (!firstAwait || !["requireStaff", "requireAdmin", "requireInboxAccess"].includes(firstAwait[1])) missing.push(fn.name);
    }
    expect(missing).toEqual([]);
  });

  it("only the inbox functions accept the inbox role", () => {
    const inbox = publicFunctions()
      .filter((fn) => /await requireInboxAccess\(ctx\)/.test(fn.body))
      .map((fn) => fn.name)
      .sort();
    expect(inbox).toEqual(INBOX_ALLOWED);
  });

  it("requireUser no longer exists", () => {
    expect(files.filter((f) => /\brequireUser\(/.test(f.text)).map((f) => f.rel)).toEqual([]);
  });
});

describe("dev-only helpers are inert on production", () => {
  const src = (rel: string) => files.find((f) => f.rel === rel)!.text;

  it("devWebhook.simulate checks the seed marker and the import flag before applying anything", () => {
    const t = src("devWebhook.ts");
    const handler = t.slice(t.indexOf("handler: async"));
    const marker = handler.indexOf("if (!settings?.devSeededAt) throw");
    const imported = handler.indexOf("if (settings.importedAt) throw");
    const firstApply = handler.indexOf("applyWebhook(");
    expect(marker).toBeGreaterThan(-1);
    expect(imported).toBeGreaterThan(marker);
    expect(firstApply).toBeGreaterThan(imported);
  });

  it("applyWebhook (no signature check) is only called by the signed ingest path, failure replay and the dev simulator", () => {
    const callers = files.filter((f) => /\bapplyWebhook\(/.test(f.text)).map((f) => f.rel).sort();
    expect(callers).toEqual(["devWebhook.ts", "whatsapp/webhook.ts"]);
  });

  it("seed.clearDev and seed.run refuse without their guards", () => {
    const t = src("seed.ts");
    expect(t).toContain('if (!s.devSeededAt) throw new Error("clearDev refused');
    expect(t).toContain('if (imported || settings.importedAt) throw new Error("seed refused');
  });

  it("bootstrap never patches settings", () => {
    const t = src("bootstrap.ts");
    const code = t.replace(/\/\/[^\n]*/g, ""); // ignore comments
    expect(code).not.toMatch(/db\.patch\([^)]*[sS]ettings/);
    expect(code).not.toMatch(/db\.replace\(/);
    expect(code).not.toMatch(/testMode\s*:/);
    expect(code).toContain('if (!existingSettings) {');
  });
});

describe("every write is stamped for the app's synced copies", () => {
  it("mutations are built from functions.ts, never straight from _generated/server", () => {
    const offenders = files
      .filter((f) => f.rel !== "functions.ts")
      .filter((f) => /import\s*\{[^}]*\b(mutation|internalMutation)\b[^}]*\}\s*from\s*"(\.\.?\/)+_generated\/server"/.test(f.text))
      .map((f) => f.rel);
    expect(offenders).toEqual([]);
  });
});
