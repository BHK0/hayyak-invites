/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as assignments from "../assignments.js";
import type * as auth from "../auth.js";
import type * as bootstrap from "../bootstrap.js";
import type * as campaigns from "../campaigns.js";
import type * as crons from "../crons.js";
import type * as dashboard from "../dashboard.js";
import type * as devWebhook from "../devWebhook.js";
import type * as functions from "../functions.js";
import type * as guests from "../guests.js";
import type * as http from "../http.js";
import type * as inbox from "../inbox.js";
import type * as lib_access from "../lib/access.js";
import type * as lib_assignees from "../lib/assignees.js";
import type * as lib_audience from "../lib/audience.js";
import type * as lib_auditText from "../lib/auditText.js";
import type * as lib_categories from "../lib/categories.js";
import type * as lib_chat from "../lib/chat.js";
import type * as lib_devTools from "../lib/devTools.js";
import type * as lib_drafts from "../lib/drafts.js";
import type * as lib_eligibility from "../lib/eligibility.js";
import type * as lib_errors from "../lib/errors.js";
import type * as lib_flowResponse from "../lib/flowResponse.js";
import type * as lib_google from "../lib/google.js";
import type * as lib_greeting from "../lib/greeting.js";
import type * as lib_hash from "../lib/hash.js";
import type * as lib_identity from "../lib/identity.js";
import type * as lib_invitationMark from "../lib/invitationMark.js";
import type * as lib_listFilters from "../lib/listFilters.js";
import type * as lib_listViews from "../lib/listViews.js";
import type * as lib_media from "../lib/media.js";
import type * as lib_metaErrors from "../lib/metaErrors.js";
import type * as lib_mirror from "../lib/mirror.js";
import type * as lib_people from "../lib/people.js";
import type * as lib_personalization from "../lib/personalization.js";
import type * as lib_phone from "../lib/phone.js";
import type * as lib_sendGuard from "../lib/sendGuard.js";
import type * as lib_sendOutcome from "../lib/sendOutcome.js";
import type * as lib_sentMarks from "../lib/sentMarks.js";
import type * as lib_sheetImport from "../lib/sheetImport.js";
import type * as lib_signature from "../lib/signature.js";
import type * as lib_status from "../lib/status.js";
import type * as lib_store from "../lib/store.js";
import type * as lib_templateContent from "../lib/templateContent.js";
import type * as lib_templateMetrics from "../lib/templateMetrics.js";
import type * as lib_templates from "../lib/templates.js";
import type * as lib_ticks from "../lib/ticks.js";
import type * as lib_webhookParse from "../lib/webhookParse.js";
import type * as maintenance from "../maintenance.js";
import type * as me from "../me.js";
import type * as seed from "../seed.js";
import type * as settings from "../settings.js";
import type * as sheet from "../sheet.js";
import type * as sync from "../sync.js";
import type * as templates from "../templates.js";
import type * as ticks from "../ticks.js";
import type * as users from "../users.js";
import type * as whatsapp_graph from "../whatsapp/graph.js";
import type * as whatsapp_media from "../whatsapp/media.js";
import type * as whatsapp_send from "../whatsapp/send.js";
import type * as whatsapp_webhook from "../whatsapp/webhook.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  assignments: typeof assignments;
  auth: typeof auth;
  bootstrap: typeof bootstrap;
  campaigns: typeof campaigns;
  crons: typeof crons;
  dashboard: typeof dashboard;
  devWebhook: typeof devWebhook;
  functions: typeof functions;
  guests: typeof guests;
  http: typeof http;
  inbox: typeof inbox;
  "lib/access": typeof lib_access;
  "lib/assignees": typeof lib_assignees;
  "lib/audience": typeof lib_audience;
  "lib/auditText": typeof lib_auditText;
  "lib/categories": typeof lib_categories;
  "lib/chat": typeof lib_chat;
  "lib/devTools": typeof lib_devTools;
  "lib/drafts": typeof lib_drafts;
  "lib/eligibility": typeof lib_eligibility;
  "lib/errors": typeof lib_errors;
  "lib/flowResponse": typeof lib_flowResponse;
  "lib/google": typeof lib_google;
  "lib/greeting": typeof lib_greeting;
  "lib/hash": typeof lib_hash;
  "lib/identity": typeof lib_identity;
  "lib/invitationMark": typeof lib_invitationMark;
  "lib/listFilters": typeof lib_listFilters;
  "lib/listViews": typeof lib_listViews;
  "lib/media": typeof lib_media;
  "lib/metaErrors": typeof lib_metaErrors;
  "lib/mirror": typeof lib_mirror;
  "lib/people": typeof lib_people;
  "lib/personalization": typeof lib_personalization;
  "lib/phone": typeof lib_phone;
  "lib/sendGuard": typeof lib_sendGuard;
  "lib/sendOutcome": typeof lib_sendOutcome;
  "lib/sentMarks": typeof lib_sentMarks;
  "lib/sheetImport": typeof lib_sheetImport;
  "lib/signature": typeof lib_signature;
  "lib/status": typeof lib_status;
  "lib/store": typeof lib_store;
  "lib/templateContent": typeof lib_templateContent;
  "lib/templateMetrics": typeof lib_templateMetrics;
  "lib/templates": typeof lib_templates;
  "lib/ticks": typeof lib_ticks;
  "lib/webhookParse": typeof lib_webhookParse;
  maintenance: typeof maintenance;
  me: typeof me;
  seed: typeof seed;
  settings: typeof settings;
  sheet: typeof sheet;
  sync: typeof sync;
  templates: typeof templates;
  ticks: typeof ticks;
  users: typeof users;
  "whatsapp/graph": typeof whatsapp_graph;
  "whatsapp/media": typeof whatsapp_media;
  "whatsapp/send": typeof whatsapp_send;
  "whatsapp/webhook": typeof whatsapp_webhook;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  auth: import("@convex-dev/auth/_generated/component.js").ComponentApi<"auth">;
  authGoogle: import("@convex-dev/auth/components/google/_generated/component.js").ComponentApi<"authGoogle">;
};
