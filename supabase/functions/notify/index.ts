// POST /notify — the outbox worker. Called every minute by pg_cron (pg_net)
// with the x-cron-secret header. Deploy with --no-verify-jwt.
//
// 1. Queues due 24h / 1h reminders.
// 2. Calendar jobs: creates/moves/removes the Google Calendar event and saves
//    the Meet link (or the practice's own meeting link when Google isn't connected).
// 3. Sends queued WhatsApp messages. A confirmation waits (up to 10 minutes)
//    for its calendar job so it can carry the Meet link.

import { apiError, log, ok, serve, type Ctx } from "../_shared/http.ts";
import { timingSafeEqual } from "../_shared/razorpay.ts";
import { rpc, runtimeSecret, service } from "../_shared/supabase.ts";
import { accessTokenFrom, deleteEvent, GoogleError, upsertEvent } from "../_shared/google.ts";
import { buildTemplate, sendTemplate, WhatsAppError, type Audience, type BookingContext, type MessageKind } from "../_shared/whatsapp.ts";

interface Notification {
  id: string;
  booking_id: string | null;
  kind: MessageKind;
  recipient: string;
  audience: Audience;
  attempts: number;
  created_at: string;
}
interface CalendarJob { id: string; booking_id: string; psychologist_id: string; action: "upsert" | "delete"; attempts: number }

const MAX_ATTEMPTS = 5;
const WAIT_FOR_MEET_MS = 10 * 60_000;

serve(async (ctx) => {
  if (ctx.req.method !== "POST") throw apiError("NOT_FOUND");
  if (!timingSafeEqual(ctx.req.headers.get("x-cron-secret") ?? "", await runtimeSecret("NOTIFY_CRON_SECRET", "notify_cron_secret"))) {
    throw apiError("UNAUTHENTICATED");
  }
  const reminders = await rpc<number>("queue_due_reminders", {});
  const calendar = await runCalendarJobs(ctx);
  const messages = await sendMessages(ctx);
  return ok(ctx, { reminders, calendar, messages });
});

const context = (bookingId: string) => rpc<BookingContext | null>("booking_context", { p_booking_id: bookingId });

async function runCalendarJobs(ctx: Ctx): Promise<number> {
  const db = service();
  const jobs = await rpc<CalendarJob[]>("claim_calendar_jobs", { p_limit: 10 });
  for (const job of jobs) {
    const finish = (status: "done" | "skipped" | "failed" | "queued", error: string | null = null) =>
      db.from("calendar_jobs").update({ status, error, locked_until: null }).eq("id", job.id);
    try {
      const c = await context(job.booking_id);
      if (!c) { await finish("skipped", "booking gone"); continue; }

      if (!c.google_connected) {
        // No Google: use the practice's own link for the session, if they set one.
        if (job.action === "upsert" && !c.meet_url && c.meeting_link) {
          await db.from("bookings").update({ meet_url: c.meeting_link }).eq("id", c.booking_id);
        }
        await finish("skipped", "google not connected");
        continue;
      }

      const refresh = await rpc<string | null>("google_refresh_token", { p_psychologist_id: job.psychologist_id });
      if (!refresh) { await finish("skipped", "google not connected"); continue; }
      const token = await accessTokenFrom(refresh);

      if (job.action === "delete") {
        if (c.calendar_event_id) await deleteEvent(token, c.calendar_event_id);
        await finish("done");
        continue;
      }
      if (!c.live) { await finish("skipped", "booking no longer live"); continue; }
      const { eventId, meetUrl } = await upsertEvent(token, c);
      await db.from("bookings").update({ calendar_event_id: eventId, meet_url: meetUrl ?? c.meet_url ?? c.meeting_link }).eq("id", c.booking_id);
      await finish("done");
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (e instanceof GoogleError && e.revoked) {
        // Access was removed in Google: mark the connection broken so the dashboard asks to reconnect.
        await db.from("integrations").update({ status: "needs_reauth" }).eq("psychologist_id", job.psychologist_id).eq("provider", "google");
      }
      const giveUp = job.attempts >= MAX_ATTEMPTS || (e instanceof GoogleError && e.revoked);
      await finish(giveUp ? "failed" : "queued", msg.slice(0, 280));
      log(ctx, "warn", "calendar job failed", { job_id: job.id, attempts: job.attempts, error: msg.slice(0, 200) });
    }
  }
  return jobs.length;
}

async function sendMessages(ctx: Ctx): Promise<number> {
  const db = service();
  const batch = await rpc<Notification[]>("claim_notifications", { p_limit: 25 });
  let sent = 0;
  for (const n of batch) {
    const update = (patch: Record<string, unknown>) => db.from("notifications").update({ locked_until: null, ...patch }).eq("id", n.id);
    try {
      const c = n.booking_id ? await context(n.booking_id) : null;
      if (!c) { await update({ status: "failed", error: "booking gone" }); continue; }

      // Reminders and confirmations for a booking that was since cancelled are dropped.
      if (n.kind !== "booking_cancelled" && !c.live) { await update({ status: "failed", error: "booking no longer live" }); continue; }

      // Let the Meet link arrive first (bounded, so a Google outage never blocks the confirmation).
      if (n.kind === "booking_confirmed" && c.calendar_pending && !c.meet_url && Date.now() - Date.parse(n.created_at) < WAIT_FOR_MEET_MS) {
        await update({ attempts: Math.max(0, n.attempts - 1), send_after: new Date(Date.now() + 30_000).toISOString() });
        continue;
      }

      const { data: optedOut } = await db.from("whatsapp_opt_outs").select("phone").eq("phone", n.recipient).maybeSingle();
      if (optedOut) { await update({ status: "failed", error: "opted out" }); continue; }

      const t = buildTemplate(n.kind, n.audience, c);
      const id = await sendTemplate(n.recipient, t.name, t.params);
      await update({ status: "sent", provider_message_id: id, sent_at: new Date().toISOString(), error: null });
      sent++;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const giveUp = n.attempts >= MAX_ATTEMPTS || (e instanceof WhatsAppError && e.permanent);
      await update({
        status: giveUp ? "failed" : "queued",
        error: msg.slice(0, 280),
        // Back off: 1, 2, 4, 8 minutes.
        send_after: new Date(Date.now() + 60_000 * 2 ** Math.max(0, n.attempts - 1)).toISOString(),
      });
      log(ctx, "warn", "whatsapp send failed", { notification_id: n.id, attempts: n.attempts, error: msg.slice(0, 200) });
    }
  }
  return sent;
}
