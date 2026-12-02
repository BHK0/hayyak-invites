import { httpRouter } from "convex/server";
import { httpAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { verifySignature } from "./lib/signature";

const http = httpRouter();

// Meta verification handshake.
http.route({
  path: "/whatsapp/webhook",
  method: "GET",
  handler: httpAction(async (_ctx, request) => {
    const url = new URL(request.url);
    const mode = url.searchParams.get("hub.mode");
    const token = url.searchParams.get("hub.verify_token");
    const challenge = url.searchParams.get("hub.challenge");
    const expected = process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN;
    if (mode === "subscribe" && expected && token === expected && challenge) {
      return new Response(challenge, { status: 200, headers: { "Content-Type": "text/plain" } });
    }
    return new Response("Forbidden", { status: 403 });
  }),
});

// Events. The signature is checked on the raw bytes BEFORE anything is parsed or stored.
http.route({
  path: "/whatsapp/webhook",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const raw = await request.arrayBuffer();
    const ok = await verifySignature(raw, request.headers.get("x-hub-signature-256"), process.env.META_APP_SECRET);
    if (!ok) return new Response("Invalid signature", { status: 401 });
    try {
      await ctx.runMutation(internal.whatsapp.webhook.ingest, { body: new TextDecoder().decode(raw) });
    } catch (e) {
      // Never make Meta retry forever on a bug of ours; the error is in the Convex logs.
      console.error("webhook ingest failed", e instanceof Error ? e.message : "unknown");
    }
    return new Response("OK", { status: 200 });
  }),
});

export default http;
