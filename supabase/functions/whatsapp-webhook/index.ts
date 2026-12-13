// GET  /whatsapp-webhook  → Meta's one-time verification handshake
// POST /whatsapp-webhook  → delivery statuses and replies (STOP / START).
// Deploy with --no-verify-jwt. Every POST is checked against X-Hub-Signature-256.

import { apiError, log, ok, requireEnv, serve, type Ctx } from "../_shared/http.ts";
import { timingSafeEqual } from "../_shared/razorpay.ts";
import { service } from "../_shared/supabase.ts";

interface StatusUpdate { id: string; status: "sent" | "delivered" | "read" | "failed"; errors?: { code?: number; title?: string }[] }
interface InboundMessage { from: string; type: string; text?: { body?: string }; button?: { text?: string } }
interface WebhookBody {
  entry?: { changes?: { value?: { statuses?: StatusUpdate[]; messages?: InboundMessage[] } }[] }[];
}

const enc = new TextEncoder();

async function signatureOk(raw: string, header: string | null): Promise<boolean> {
  if (!header?.startsWith("sha256=")) return false;
  const key = await crypto.subtle.importKey("raw", enc.encode(requireEnv("WHATSAPP_APP_SECRET")), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(raw)));
  const hex = Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("");
  return timingSafeEqual(hex, header.slice(7).toLowerCase());
}

serve(async (ctx) => {
  if (ctx.req.method === "GET") return verify(ctx);
  if (ctx.req.method !== "POST") throw apiError("NOT_FOUND");

  const raw = await ctx.req.text();
  if (!(await signatureOk(raw, ctx.req.headers.get("x-hub-signature-256")))) {
    log(ctx, "warn", "whatsapp webhook signature rejected");
    throw apiError("UNAUTHENTICATED");
  }
  const body = JSON.parse(raw) as WebhookBody;
  const db = service();

  for (const entry of body.entry ?? []) {
    for (const change of entry.changes ?? []) {
      for (const s of change.value?.statuses ?? []) {
        // "read" means delivered for our purposes; never move a delivered message back to "sent".
        const status = s.status === "failed" ? "failed" : s.status === "sent" ? "sent" : "delivered";
        let q = db.from("notifications").update({
          status,
          ...(s.status === "failed" ? { error: `${s.errors?.[0]?.code ?? ""} ${s.errors?.[0]?.title ?? ""}`.trim().slice(0, 280) } : {}),
        }).eq("provider_message_id", s.id);
        if (status === "sent") q = q.eq("status", "queued");
        const { error } = await q;
        if (error) throw error;
      }
      for (const m of change.value?.messages ?? []) {
        const text = (m.text?.body ?? m.button?.text ?? "").trim().toUpperCase();
        const phone = `+${m.from.replace(/\D/g, "")}`;
        if (/^(STOP|UNSUBSCRIBE|STOP ALL)$/.test(text)) {
          await db.from("whatsapp_opt_outs").upsert({ phone }, { onConflict: "phone", ignoreDuplicates: true });
          await db.from("notifications").update({ status: "failed", error: "opted out" }).eq("recipient", phone).eq("status", "queued");
          log(ctx, "info", "whatsapp opt-out");
        } else if (/^(START|SUBSCRIBE)$/.test(text)) {
          await db.from("whatsapp_opt_outs").delete().eq("phone", phone);
          log(ctx, "info", "whatsapp opt-in");
        }
      }
    }
  }
  return ok(ctx, { received: true });
});

function verify(ctx: Ctx): Response {
  const p = ctx.url.searchParams;
  if (p.get("hub.mode") === "subscribe" && timingSafeEqual(p.get("hub.verify_token") ?? "", requireEnv("WHATSAPP_VERIFY_TOKEN"))) {
    return new Response(p.get("hub.challenge") ?? "", { status: 200, headers: { "content-type": "text/plain" } });
  }
  return new Response("forbidden", { status: 403 });
}
