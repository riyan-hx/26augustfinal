// deno test --allow-env --config supabase/functions/deno.json supabase/functions/_shared/whatsapp_test.ts
import { addToCalendarUrl, buildTemplate, formatWhen, type BookingContext } from "./whatsapp.ts";

const c: BookingContext = {
  booking_id: "b1", code: "B-ABC123", status: "confirmed", live: true,
  starts_at: "2026-12-16T09:30:00Z", ends_at: "2026-12-16T10:20:00Z",
  meet_url: "https://meet.google.com/abc-defg-hij", calendar_event_id: null, session_type: "Individual Consultation",
  patient_name: "Divya", patient_email: "d@example.com", practice_id: "p1", practice_name: "Dr. Anitha", practice_slug: "anitha",
  timezone: "Asia/Kolkata", meeting_link: null, google_connected: true, calendar_pending: false,
};

function eq(a: unknown, b: unknown, msg: string) {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`);
}

Deno.test("time is shown in the practice's time zone", () => {
  eq(formatWhen(c.starts_at, "Asia/Kolkata"), "Wed, 16 Dec, 3:00 PM IST", "IST");
});

Deno.test("patient confirmation carries the Meet link and a calendar link", () => {
  const t = buildTemplate("booking_confirmed", "patient", c);
  eq(t.name, "lumid_booking_confirmed", "template");
  eq(t.params.length, 6, "variables");
  eq(t.params[3], c.meet_url, "meet link");
  if (!t.params[4]!.startsWith("https://calendar.google.com/calendar/render?")) throw new Error("calendar link");
});

Deno.test("psychologist gets the patient's name; reminders name the other person", () => {
  eq(buildTemplate("booking_confirmed", "practitioner", c).params[0], "Divya", "new booking");
  eq(buildTemplate("reminder_1h", "patient", c).params.slice(0, 2), ["Dr. Anitha", "in 1 hour"], "patient reminder");
  eq(buildTemplate("reminder_24h", "practitioner", c).params.slice(0, 2), ["Divya", "tomorrow"], "practitioner reminder");
});

Deno.test("a missing link never leaves a variable empty", () => {
  const t = buildTemplate("booking_rescheduled", "patient", { ...c, meet_url: null });
  if (t.params.some((p) => !p.trim())) throw new Error("empty variable");
});

Deno.test("calendar link has UTC start/end", () => {
  const u = new URL(addToCalendarUrl(c));
  eq(u.searchParams.get("dates"), "20261216T093000Z/20261216T102000Z", "dates");
});
