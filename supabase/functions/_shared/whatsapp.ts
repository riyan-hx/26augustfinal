// WhatsApp Business Platform (Cloud API): template messages from Lumid's number.
// Templates must be approved in Meta's WhatsApp Manager with exactly these
// names, the "Utility" category and the body variables listed in
// docs/WHATSAPP_MEET_SETUP.md.

import { requireEnv } from "./http.ts";

const GRAPH = "https://graph.facebook.com/v21.0";

export type MessageKind =
  | "booking_confirmed"
  | "booking_rescheduled"
  | "booking_cancelled"
  | "reminder_24h"
  | "reminder_1h";
export type Audience = "patient" | "practitioner";

export interface BookingContext {
  booking_id: string;
  code: string;
  status: string;
  live: boolean;
  starts_at: string;
  ends_at: string;
  meet_url: string | null;
  calendar_event_id: string | null;
  session_type: string;
  patient_name: string;
  patient_email: string;
  practice_id: string;
  practice_name: string;
  practice_slug: string | null;
  timezone: string;
  meeting_link: string | null;
  google_connected: boolean;
  calendar_pending: boolean;
}

/** "Tue, 16 Dec, 3:00 PM IST" in the practice's time zone. */
export function formatWhen(iso: string, timeZone: string): string {
  const d = new Date(iso);
  const date = new Intl.DateTimeFormat("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone }).format(d);
  const time = new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit", hour12: true, timeZone }).format(d);
  const zone = timeZone === "Asia/Kolkata"
    ? "IST"
    : new Intl.DateTimeFormat("en-US", { timeZoneName: "short", timeZone }).formatToParts(d).find((p) => p.type === "timeZoneName")?.value ?? timeZone;
  // Intl uses narrow no-break spaces ("3:00\u202fPM"); WhatsApp templates want plain spaces.
  return `${date}, ${time.toUpperCase()} ${zone}`.replace(/\s+/g, " ");
}

const stamp = (iso: string) => new Date(iso).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");

/** Google Calendar "add event" link, so the patient can save it from WhatsApp. */
export function addToCalendarUrl(c: BookingContext): string {
  const q = new URLSearchParams({
    action: "TEMPLATE",
    text: `Session with ${c.practice_name}`,
    dates: `${stamp(c.starts_at)}/${stamp(c.ends_at)}`,
    details: `${c.session_type}${c.meet_url ? `\nJoin: ${c.meet_url}` : ""}\nBooking ref ${c.code}`,
  });
  if (c.meet_url) q.set("location", c.meet_url);
  return `https://calendar.google.com/calendar/render?${q}`;
}

const NO_LINK = "the link will be shared before your session";

/** Template name and its body variables, in order. Wording avoids clinical terms: lock screens show previews. */
export function buildTemplate(kind: MessageKind, audience: Audience, c: BookingContext): { name: string; params: string[] } {
  const when = formatWhen(c.starts_at, c.timezone);
  const link = c.meet_url ?? NO_LINK;
  const other = audience === "patient" ? c.practice_name : c.patient_name;
  switch (kind) {
    case "booking_confirmed":
      return audience === "patient"
        ? { name: "lumid_booking_confirmed", params: [c.patient_name, c.practice_name, when, link, addToCalendarUrl(c), c.code] }
        : { name: "lumid_new_booking", params: [c.patient_name, c.session_type, when, link, c.code] };
    case "reminder_24h":
    case "reminder_1h":
      return { name: "lumid_session_reminder", params: [other, kind === "reminder_1h" ? "in 1 hour" : "tomorrow", when, link] };
    case "booking_rescheduled":
      return { name: "lumid_booking_rescheduled", params: [other, when, link, c.code] };
    case "booking_cancelled":
      return { name: "lumid_booking_cancelled", params: [other, when, c.code] };
  }
}

export class WhatsAppError extends Error {
  constructor(message: string, readonly permanent: boolean) {
    super(message);
  }
}

/** Sends an approved template; returns Meta's message id. */
export async function sendTemplate(to: string, name: string, params: string[]): Promise<string> {
  const res = await fetch(`${GRAPH}/${requireEnv("WHATSAPP_PHONE_NUMBER_ID")}/messages`, {
    method: "POST",
    headers: { authorization: `Bearer ${requireEnv("WHATSAPP_TOKEN")}`, "content-type": "application/json" },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      to: to.replace(/^\+/, ""),
      type: "template",
      template: {
        name,
        language: { code: Deno.env.get("WHATSAPP_TEMPLATE_LANG") ?? "en" },
        components: [{
          type: "body",
          // WhatsApp rejects newlines/tabs and long runs of spaces inside variables.
          parameters: params.map((text) => ({ type: "text", text: text.replace(/\s+/g, " ").slice(0, 1000) })),
        }],
      },
    }),
  });
  const body = await res.json().catch(() => ({})) as { messages?: { id: string }[]; error?: { message?: string; code?: number } };
  if (!res.ok || !body.messages?.[0]?.id) {
    const msg = `whatsapp ${res.status}: ${body.error?.code ?? ""} ${body.error?.message ?? ""}`.slice(0, 280);
    // 4xx other than rate limits won't succeed on retry (bad number, template missing, etc.).
    throw new WhatsAppError(msg, res.status >= 400 && res.status < 500 && res.status !== 429);
  }
  return body.messages[0].id;
}
