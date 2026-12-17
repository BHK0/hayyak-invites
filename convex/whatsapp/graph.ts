// Graph API helpers OTHER than sending messages (sending lives only in ./send.ts).
// GET helpers are read-only. createOrEditTemplate writes at Meta and is only reached
// through the admin action templates.submit.
import { v } from "convex/values";
import { internalAction } from "../_generated/server";
import { internalMutation } from "../functions";
import { internal } from "../_generated/api";
import { readMetaPhone } from "../lib/store";
import { vMetaPhone } from "../schema";

export const GRAPH = "https://graph.facebook.com/v25.0";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export class GraphError extends Error {
  constructor(
    message: string,
    public code: string,
    public userMessage?: string,
  ) {
    super(message);
  }
}

function token(): string {
  const t = process.env.WHATSAPP_ACCESS_TOKEN;
  if (!t) throw new GraphError("missing token", "config", "إعدادات واتساب ناقصة في الخادم");
  return t;
}

async function parse(res: Response): Promise<Json> {
  let json: Json = {};
  try {
    json = (await res.json()) as Json;
  } catch {
    json = {};
  }
  if (!res.ok || json.error) {
    const e = json.error ?? {};
    throw new GraphError(
      String(e.message ?? `HTTP ${res.status}`),
      e.code !== undefined ? String(e.code) : `http_${res.status}`,
      e.error_user_msg ? String(e.error_user_msg) : e.error_user_title ? String(e.error_user_title) : undefined,
    );
  }
  return json;
}

export async function graphGet(path: string, params: Record<string, string> = {}): Promise<Json> {
  const url = new URL(`${GRAPH}/${path.replace(/^\//, "")}`);
  for (const [k, val] of Object.entries(params)) url.searchParams.set(k, val);
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token()}` } });
  return await parse(res);
}

/** All templates of the WABA (follows paging). */
export async function listMetaTemplates(): Promise<Json[]> {
  const waba = process.env.WHATSAPP_BUSINESS_ACCOUNT_ID;
  if (!waba) throw new GraphError("missing waba", "config", "معرّف حساب واتساب للأعمال غير مضبوط");
  const out: Json[] = [];
  let after: string | undefined;
  for (let page = 0; page < 20; page++) {
    const params: Record<string, string> = {
      fields: "id,name,language,status,category,rejected_reason,quality_score,components",
      limit: "100",
    };
    if (after) params.after = after;
    const json = await graphGet(`${waba}/message_templates`, params);
    out.push(...((json.data as Json[]) ?? []));
    after = json.paging?.cursors?.after;
    if (!json.paging?.next || !after) break;
  }
  return out;
}

/**
 * WRITE at Meta: create a template (POST /{waba}/message_templates), or edit a
 * rejected one (POST /{template-id}). Only called from templates.submit (admin).
 */
export async function createOrEditTemplate(payload: Json, existingMetaId?: string): Promise<Json> {
  const waba = process.env.WHATSAPP_BUSINESS_ACCOUNT_ID;
  if (!waba) throw new GraphError("missing waba", "config", "معرّف حساب واتساب للأعمال غير مضبوط");
  const url = existingMetaId ? `${GRAPH}/${existingMetaId}` : `${GRAPH}/${waba}/message_templates`;
  const body = existingMetaId ? { category: payload.category, components: payload.components } : payload;
  const res = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return await parse(res);
}

/** The Meta app the token belongs to (WHATSAPP_APP_ID when set, else asked of Graph). */
async function appId(): Promise<string> {
  const set = process.env.WHATSAPP_APP_ID ?? process.env.META_APP_ID;
  if (set) return set;
  try {
    const app = await graphGet("app", { fields: "id" });
    if (app.id) return String(app.id);
  } catch {
    // a system-user token may not read /app: ask debug_token instead
  }
  const dbg = await graphGet("debug_token", { input_token: token() });
  const id = dbg.data?.app_id;
  if (!id) throw new GraphError("no app id", "config", "تعذّر معرفة تطبيق Meta؛ اضبط WHATSAPP_APP_ID في الخادم");
  return String(id);
}

/**
 * WRITE at Meta (an upload, not a message): the sample file Meta reviews a media header from
 * (Resumable Upload API). Returns the handle for `example.header_handle`. Only called from templates.submit.
 */
export async function uploadTemplateExample(file: Blob, mime: string, filename: string): Promise<string> {
  const start = new URL(`${GRAPH}/${await appId()}/uploads`);
  start.searchParams.set("file_name", filename.replace(/[^\w.-]+/g, "_").slice(0, 100) || "header");
  start.searchParams.set("file_length", String(file.size));
  start.searchParams.set("file_type", mime);
  const session = await parse(await fetch(start, { method: "POST", headers: { Authorization: `Bearer ${token()}` } }));
  if (!session.id) throw new GraphError("no upload session", "upload", "تعذّر بدء رفع الملف إلى واتساب");
  const res = await fetch(`${GRAPH}/${String(session.id)}`, {
    method: "POST",
    headers: { Authorization: `OAuth ${token()}`, file_offset: "0", "Content-Type": mime },
    body: file,
  });
  const done = await parse(res);
  if (!done.h) throw new GraphError("no handle", "upload", "لم يُرجع واتساب معرّف الملف المرفوع");
  return String(done.h);
}

/**
 * Read-only account check for the lead: phone number display name and status,
 * quality, and which apps (with override callback) the WABA is subscribed to.
 * Run with: npx convex run whatsapp/graph:accountInfo
 */
export const accountInfo = internalAction({
  args: {},
  returns: v.any(),
  handler: async () => {
    const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
    const waba = process.env.WHATSAPP_BUSINESS_ACCOUNT_ID;
    const out: Json = {};
    try {
      out.phone = await graphGet(String(phoneId), {
        fields: "verified_name,name_status,new_name_status,quality_rating,code_verification_status,platform_type,throughput,messaging_limit_tier",
      });
    } catch (e) {
      out.phoneError = e instanceof GraphError ? `${e.code}: ${e.message}` : "error";
    }
    try {
      const subs = await graphGet(`${waba}/subscribed_apps`);
      out.subscribedApps = ((subs.data as Json[]) ?? []).map((d) => ({
        app: d.whatsapp_business_api_data?.name,
        appId: d.whatsapp_business_api_data?.id,
        overrideCallbackUri: d.override_callback_uri,
      }));
    } catch (e) {
      out.subscribedAppsError = e instanceof GraphError ? `${e.code}: ${e.message}` : "error";
    }
    try {
      out.templates = (await listMetaTemplates()).map((t) => ({ name: t.name, language: t.language, status: t.status, category: t.category }));
    } catch (e) {
      out.templatesError = e instanceof GraphError ? `${e.code}: ${e.message}` : "error";
    }
    return out;
  },
});

export const saveMetaPhone = internalMutation({
  args: { phone: vMetaPhone },
  handler: async (ctx, { phone }) => {
    // Its own row: settings is read by nearly every screen, and this runs every 30 minutes.
    const prev = await readMetaPhone(ctx);
    const next = phone.error ? { ...prev, ...phone, checkedAt: phone.checkedAt } : phone;
    const row = await ctx.db.query("metaPhone").first();
    if (row) await ctx.db.replace(row._id, next);
    else {
      await ctx.db.insert("metaPhone", next);
      const s = await ctx.db.query("settings").first();
      if (s?.metaPhone) await ctx.db.patch(s._id, { metaPhone: undefined });
    }
    if (phone.error) return;
    const changes: string[] = [];
    if (prev?.nameStatus !== phone.nameStatus) changes.push(`حالة اسم العرض: ${prev?.nameStatus ?? "—"} ← ${phone.nameStatus ?? "—"}`);
    if (prev?.qualityRating !== phone.qualityRating) changes.push(`جودة الرقم: ${prev?.qualityRating ?? "—"} ← ${phone.qualityRating ?? "—"}`);
    if (changes.length && prev) {
      const bad = phone.nameStatus === "DECLINED" || phone.qualityRating === "RED";
      await ctx.db.insert("accountEvents", {
        at: phone.checkedAt,
        receivedAt: phone.checkedAt,
        field: "poll:phone_number",
        summary: changes.join("، "),
        severity: bad ? "critical" : phone.qualityRating === "YELLOW" ? "warning" : "info",
        handled: true,
        raw: JSON.stringify(phone),
      });
    }
  },
});

/** Cron: read-only GET of the phone number's display-name status and quality. */
export const pollPhone = internalAction({
  args: {},
  handler: async (ctx) => {
    const checkedAt = Date.now();
    try {
      const p = await graphGet(String(process.env.WHATSAPP_PHONE_NUMBER_ID), {
        fields: "verified_name,display_phone_number,name_status,new_name_status,quality_rating,throughput",
      });
      await ctx.runMutation(internal.whatsapp.graph.saveMetaPhone, {
        phone: {
          verifiedName: p.verified_name,
          displayPhoneNumber: p.display_phone_number ? String(p.display_phone_number).replace(/\D/g, "") : undefined,
          nameStatus: p.name_status,
          newNameStatus: p.new_name_status,
          qualityRating: p.quality_rating,
          throughputLevel: p.throughput?.level,
          checkedAt,
        },
      });
    } catch (e) {
      await ctx.runMutation(internal.whatsapp.graph.saveMetaPhone, {
        phone: { checkedAt, error: e instanceof GraphError ? `${e.code}: ${e.message}`.slice(0, 200) : "error" },
      });
    }
    return null;
  },
});
