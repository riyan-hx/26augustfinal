// Connect a psychologist's Google Calendar, so each booking gets a Meet link.
//
// POST /google-oauth/start       (signed in) → { url } to send the browser to Google
// GET  /google-oauth/callback    ← Google redirects here; stores the refresh token in Vault
// POST /google-oauth/disconnect  (signed in) → revokes and forgets the connection
//
// Deploy with --no-verify-jwt (Google's redirect carries no Supabase token);
// start/disconnect check the caller's token themselves.

import { apiError, log, ok, readJson, requireEnv, serve, type Ctx } from "../_shared/http.ts";
import { rpc, service } from "../_shared/supabase.ts";
import { GOOGLE_SCOPES, readState, signState } from "../_shared/google.ts";

const redirectUri = () => `${requireEnv("SUPABASE_URL")}/functions/v1/google-oauth/callback`;
const appUrl = () => (Deno.env.get("APP_URL") || "https://app.lumidai.in").replace(/\/+$/, "");

async function caller(ctx: Ctx): Promise<string> {
  const jwt = (ctx.req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!jwt) throw apiError("UNAUTHENTICATED");
  const { data, error } = await service().auth.getUser(jwt);
  if (error || !data.user) throw apiError("UNAUTHENTICATED");
  return data.user.id;
}

serve(async (ctx) => {
  const path = ctx.url.pathname;
  if (ctx.req.method === "GET" && path.endsWith("/callback")) return callback(ctx);
  if (ctx.req.method === "POST" && path.endsWith("/start")) return start(ctx);
  if (ctx.req.method === "POST" && path.endsWith("/disconnect")) return disconnect(ctx);
  throw apiError("NOT_FOUND");
});

async function start(ctx: Ctx): Promise<Response> {
  const userId = await caller(ctx);
  const body = (await readJson(ctx).catch(() => ({}))) as { return_to?: string };
  // Only paths inside the app are allowed as the place to come back to.
  const returnTo = typeof body.return_to === "string" && /^\/app(\/[\w\-/]*)?$/.test(body.return_to) ? body.return_to : "/app/settings";
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: requireEnv("GOOGLE_CLIENT_ID"),
    redirect_uri: redirectUri(),
    response_type: "code",
    scope: GOOGLE_SCOPES.join(" "),
    access_type: "offline",
    prompt: "consent", // always returns a refresh token
    include_granted_scopes: "true",
    state: await signState(userId, returnTo),
  }).toString();
  return ok(ctx, { url: url.toString() });
}

function back(returnTo: string, result: "connected" | "error" | "denied"): Response {
  return new Response(null, { status: 302, headers: { location: `${appUrl()}${returnTo}?google=${result}#notifications` } });
}

async function callback(ctx: Ctx): Promise<Response> {
  const p = ctx.url.searchParams;
  const state = await readState(p.get("state") ?? "");
  if (!state) return new Response("This link has expired. Go back to Lumid and try connecting again.", { status: 400 });
  if (p.get("error")) return back(state.r, "denied");

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code: p.get("code") ?? "",
      client_id: requireEnv("GOOGLE_CLIENT_ID"),
      client_secret: requireEnv("GOOGLE_CLIENT_SECRET"),
      redirect_uri: redirectUri(),
      grant_type: "authorization_code",
    }),
  });
  const tokens = await res.json().catch(() => ({})) as { refresh_token?: string; id_token?: string; scope?: string };
  if (!res.ok || !tokens.refresh_token || !tokens.scope?.includes("calendar.events")) {
    log(ctx, "warn", "google connect failed", { status: res.status, has_refresh: !!tokens.refresh_token });
    return back(state.r, "error");
  }

  // id_token comes straight from Google's token endpoint over TLS; only the email is read, for display.
  let email = "Google account";
  try {
    const claims = JSON.parse(atob((tokens.id_token ?? "").split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/"))) as { email?: string };
    email = claims.email ?? email;
  } catch { /* keep the generic label */ }

  await rpc("save_google_integration", { p_psychologist_id: state.p, p_refresh_token: tokens.refresh_token, p_label: email });
  log(ctx, "info", "google connected");
  return back(state.r, "connected");
}

async function disconnect(ctx: Ctx): Promise<Response> {
  const userId = await caller(ctx);
  const token = await rpc<string | null>("google_refresh_token", { p_psychologist_id: userId });
  if (token) {
    await fetch("https://oauth2.googleapis.com/revoke", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }),
    }).catch(() => undefined); // forgetting it locally matters more than the revoke call
  }
  await rpc("remove_google_integration", { p_psychologist_id: userId });
  return ok(ctx, { disconnected: true });
}
