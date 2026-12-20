// Google Calendar: one event per session on the psychologist's own calendar,
// with a Google Meet link, the patient invited (Google emails them the invite).

import { requireEnv } from "./http.ts";
import { runtimeSecret } from "./supabase.ts";
import type { BookingContext } from "./whatsapp.ts";

export const GOOGLE_SCOPES = ["openid", "email", "https://www.googleapis.com/auth/calendar.events"];
const CAL = "https://www.googleapis.com/calendar/v3/calendars/primary/events";

export class GoogleError extends Error {
  constructor(message: string, readonly revoked = false) {
    super(message);
  }
}

export async function accessTokenFrom(refreshToken: string): Promise<string> {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: requireEnv("GOOGLE_CLIENT_ID"),
      client_secret: requireEnv("GOOGLE_CLIENT_SECRET"),
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }),
  });
  const body = await res.json().catch(() => ({})) as { access_token?: string; error?: string };
  if (!res.ok || !body.access_token) {
    // invalid_grant: the psychologist removed access or the token expired.
    throw new GoogleError(`google token ${res.status} ${body.error ?? ""}`, body.error === "invalid_grant");
  }
  return body.access_token;
}

function eventBody(c: BookingContext) {
  return {
    // Neutral wording: calendars are often shared or visible on lock screens.
    summary: `Session: ${c.patient_name} with ${c.practice_name}`,
    description: `${c.session_type}\nBooking ref ${c.code}\nBooked through Lumid.`,
    start: { dateTime: c.starts_at, timeZone: c.timezone },
    end: { dateTime: c.ends_at, timeZone: c.timezone },
    attendees: [{ email: c.patient_email, displayName: c.patient_name }],
    guestsCanInviteOthers: false,
    guestsCanSeeOtherGuests: false,
    reminders: { useDefault: true },
  };
}

async function call(token: string, url: string, init: RequestInit): Promise<Record<string, unknown>> {
  const res = await fetch(url, { ...init, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } });
  if (res.status === 204) return {};
  const body = await res.json().catch(() => ({})) as Record<string, unknown>;
  if (!res.ok) {
    const err = (body.error as { message?: string } | undefined)?.message ?? "";
    throw new GoogleError(`google calendar ${res.status} ${err}`.slice(0, 280));
  }
  return body;
}

/** Creates the event (with Meet) or moves an existing one. Returns event id and Meet link. */
export async function upsertEvent(token: string, c: BookingContext): Promise<{ eventId: string; meetUrl: string | null }> {
  if (c.calendar_event_id) {
    const ev = await call(token, `${CAL}/${encodeURIComponent(c.calendar_event_id)}?sendUpdates=all&conferenceDataVersion=1`, {
      method: "PATCH",
      body: JSON.stringify({ start: eventBody(c).start, end: eventBody(c).end }),
    });
    return { eventId: String(ev.id), meetUrl: (ev.hangoutLink as string | undefined) ?? c.meet_url };
  }
  const ev = await call(token, `${CAL}?sendUpdates=all&conferenceDataVersion=1`, {
    method: "POST",
    body: JSON.stringify({
      ...eventBody(c),
      conferenceData: { createRequest: { requestId: c.booking_id, conferenceSolutionKey: { type: "hangoutsMeet" } } },
    }),
  });
  return { eventId: String(ev.id), meetUrl: (ev.hangoutLink as string | undefined) ?? null };
}

export async function deleteEvent(token: string, eventId: string): Promise<void> {
  try {
    await call(token, `${CAL}/${encodeURIComponent(eventId)}?sendUpdates=all`, { method: "DELETE" });
  } catch (e) {
    // Already gone (deleted by hand in Google Calendar) is fine.
    if (!(e instanceof GoogleError && /\b(404|410)\b/.test(e.message))) throw e;
  }
}

// ---- OAuth state: signed, short-lived, ties the callback to the signed-in psychologist ----

const enc = new TextEncoder();
const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function hmac(data: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(await runtimeSecret("GOOGLE_STATE_SECRET", "google_state_secret")), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(data))));
}

export async function signState(psychologistId: string, returnTo: string): Promise<string> {
  const payload = b64url(enc.encode(JSON.stringify({ p: psychologistId, r: returnTo, e: Date.now() + 10 * 60_000 })));
  return `${payload}.${await hmac(payload)}`;
}

export async function readState(state: string): Promise<{ p: string; r: string } | null> {
  const [payload, sig] = state.split(".");
  if (!payload || !sig || (await hmac(payload)) !== sig) return null;
  try {
    const json = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/"))) as { p: string; r: string; e: number };
    return json.e > Date.now() ? json : null;
  } catch {
    return null;
  }
}
