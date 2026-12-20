# WhatsApp messages + Google Meet: setup

What it does: when a session is booked, moved or cancelled, the patient and the
psychologist each get a WhatsApp message from Lumid's number with the time, the
video link and (for the patient) an "add to calendar" link. Reminders go out
24 hours and 1 hour before. If the psychologist connected Google Calendar, every
booking gets an event on their calendar with its own Google Meet link and the
patient receives Google's calendar invite by email.

Never paste tokens or secrets into chat, tickets or code. They go only into
Supabase secrets (step 4) and Vault (step 6).

**Shortcut for steps 4–7:** once the Meta and Google parts (steps 1–2) are done,
run `powershell -ExecutionPolicy Bypass -File scripts\setup-notifications.ps1`
from the repository root. It asks for the keys (hidden), saves them as Supabase
secrets, deploys the three functions, puts the worker SQL on your clipboard and
checks that `notify` answers.

## How it works

```
booking confirmed / moved / cancelled
  └─ trigger bookings_notify (DB) ── queues ──> notifications (one row per message per person)
                                            └─> calendar_jobs (create / move / delete event)
pg_cron every minute ── pg_net POST ──> Edge Function `notify`
  1. queue_due_reminders()            (24h + 1h reminders)
  2. calendar jobs → Google Calendar  (Meet link saved on the booking)
  3. WhatsApp templates → Meta Cloud API
Meta ── delivery status / STOP replies ──> Edge Function `whatsapp-webhook`
Settings → "Connect Google" ──> Edge Function `google-oauth` (token kept in Vault)
```

Who gets what is decided in the database (`supabase/migrations/20261213000015_whatsapp_meet_notifications.sql`):

| Event | Patient | Psychologist | Calendar |
|---|---|---|---|
| Paid online, requested (pay at session), or added by the psychologist | `lumid_booking_confirmed` | `lumid_new_booking` | event + Meet created |
| Moved | `lumid_booking_rescheduled` | `lumid_booking_rescheduled` | event moved (same Meet link) |
| Cancelled | `lumid_booking_cancelled` | `lumid_booking_cancelled` | event deleted |
| 24 h before (if booked more than 24 h ahead) | `lumid_session_reminder` | `lumid_session_reminder` | — |
| 1 h before (if booked more than 2 h ahead) | `lumid_session_reminder` | `lumid_session_reminder` | — |

Unpaid 10-minute checkout holds send nothing. Psychologists can turn their own
alerts off in Settings; patients reply STOP to stop (START to resume).

---

## 1. WhatsApp Business Platform (Meta)

1. business.facebook.com → create/choose the **Lumid** business → **Business verification** (GST or incorporation documents, website with privacy policy). Until verified you can message only ~250 people a day.
2. developers.facebook.com → **Create app** → type **Business** → add product **WhatsApp**.
3. WhatsApp → **API Setup** → **Add phone number**: the Lumid number. It must **not** be logged in to the WhatsApp or WhatsApp Business app (delete that account first if it is). Verify it by SMS/call. Set the display name "Lumid" (Meta reviews it).
4. Note these (not secret): **Phone number ID** and **WhatsApp Business Account ID**.
5. Permanent token: Business settings → **System users** → add (Admin) → **Assign assets**: the app (full control) and the WhatsApp account (full control) → **Generate token** with `whatsapp_business_messaging` and `whatsapp_business_management`, expiry **Never**. This is `WHATSAPP_TOKEN` (secret).
6. App settings → Basic → **App secret**. This is `WHATSAPP_APP_SECRET` (secret).
7. Payment method: WhatsApp Manager → Settings → Payment methods (messages are billed per message, roughly ₹0.12 each for Utility in India; check Meta's rate card).

### Message templates

WhatsApp Manager → **Message templates** → **Create template**. For each one:
category **Utility**, language **English** (code `en`), name exactly as below,
body exactly as below (variables in this order). No header, footer or buttons.
Meta asks for sample values for each variable; any realistic sample works.

**lumid_booking_confirmed** (to the patient)
```
Hi {{1}}, your session with {{2}} is confirmed for {{3}}.

Join here: {{4}}
Add it to your calendar: {{5}}

Booking ref {{6}}. Reply STOP to stop these messages.
```

**lumid_new_booking** (to the psychologist)
```
New booking: {{1}} booked {{2}} for {{3}}.

Join here: {{4}}
Booking ref {{5}}. See it in your Lumid dashboard.
```

**lumid_session_reminder** (both; {{1}} is the other person, {{2}} is "tomorrow" or "in 1 hour")
```
Reminder: your session with {{1}} is {{2}}, on {{3}}.

Join here: {{4}}
See you then.
```

**lumid_booking_rescheduled** (both)
```
Your session with {{1}} has moved to {{2}}.

Join here: {{3}}
Booking ref {{4}}. Reply STOP to stop these messages.
```

**lumid_booking_cancelled** (both)
```
Your session with {{1}} on {{2}} has been cancelled.

Booking ref {{3}}. You can book a new time from the same booking page.
```

Approval usually takes minutes to a day. Messages to a template that isn't
approved yet fail and are retried (5 attempts over ~15 minutes), then marked failed.

### Webhook

WhatsApp → **Configuration** → Webhook:
- Callback URL: `https://jcyosmpshdbuwpukonrn.supabase.co/functions/v1/whatsapp-webhook`
- Verify token: any long random string you choose; the same value goes in `WHATSAPP_VERIFY_TOKEN` (step 4). Deploy the functions (step 5) before clicking **Verify and save**.
- Subscribe to the **messages** field.

## 2. Google Cloud (Calendar + Meet)

1. console.cloud.google.com → new project "Lumid" → **APIs & Services → Library** → enable **Google Calendar API**.
2. **OAuth consent screen**: External; app name Lumid; support email; app domain `https://app.lumidai.in`; privacy policy and terms URLs; authorised domains `lumidai.in` and `supabase.co`. Scopes: `openid`, `email`, `.../auth/calendar.events`.
3. **Credentials → Create OAuth client ID** → Web application.
   - Authorised redirect URI: `https://jcyosmpshdbuwpukonrn.supabase.co/functions/v1/google-oauth/callback`
   - Client ID → `GOOGLE_CLIENT_ID`; client secret → `GOOGLE_CLIENT_SECRET` (secret).
4. While the app is in **Testing**, add each psychologist's Google email under **Test users** (max 100). For everyone: **Publish app** and submit for verification (`calendar.events` is a sensitive scope: Google wants a short demo video of the Connect flow and the privacy policy; takes days to a few weeks). Until verified, people see an "unverified app" warning.

## 3. Database

Supabase → SQL Editor → run `supabase/migrations/20261213000015_whatsapp_meet_notifications.sql`.

Then Database → **Extensions**: enable **pg_cron** and **pg_net** (if not already).

## 4. Edge Function secrets

Supabase → Edge Functions → **Secrets** (or `npx supabase secrets set NAME=value --project-ref jcyosmpshdbuwpukonrn`):

| Name | Value |
|---|---|
| `WHATSAPP_TOKEN` | system-user token (step 1.5) |
| `WHATSAPP_PHONE_NUMBER_ID` | Phone number ID (step 1.4) |
| `WHATSAPP_APP_SECRET` | App secret (step 1.6) |
| `WHATSAPP_VERIFY_TOKEN` | the random string from the webhook step |
| `WHATSAPP_TEMPLATE_LANG` | `en` (optional; must match the templates' language) |
| `GOOGLE_CLIENT_ID` | from step 2.3 |
| `GOOGLE_CLIENT_SECRET` | from step 2.3 |
| `GOOGLE_STATE_SECRET` | a new random string (e.g. `openssl rand -hex 32`) |
| `NOTIFY_CRON_SECRET` | a new random string |
| `APP_URL` | `https://app.lumidai.in` |

## 5. Deploy the functions

From the repository root, signed in with your own Supabase account:

```
npx supabase login
npx supabase functions deploy notify --no-verify-jwt --project-ref jcyosmpshdbuwpukonrn
npx supabase functions deploy whatsapp-webhook --no-verify-jwt --project-ref jcyosmpshdbuwpukonrn
npx supabase functions deploy google-oauth --no-verify-jwt --project-ref jcyosmpshdbuwpukonrn
```

`--no-verify-jwt` is required: Meta, Google and pg_cron don't send a Supabase
token. Each function checks its own secret/signature instead.

## 6. Run the worker every minute

SQL Editor (put your `NOTIFY_CRON_SECRET` value in place of the placeholder; it is stored encrypted in Vault):

```sql
select vault.create_secret('https://jcyosmpshdbuwpukonrn.supabase.co/functions/v1/notify', 'notify_worker_url');
select vault.create_secret('PASTE-NOTIFY_CRON_SECRET-HERE', 'notify_cron_secret');

select cron.schedule('notify-worker', '* * * * *', $q$
  select net.http_post(
    url := private.get_secret('notify_worker_url'),
    headers := jsonb_build_object('content-type', 'application/json', 'x-cron-secret', private.get_secret('notify_cron_secret')),
    body := '{}'::jsonb
  )
$q$);
```

(If pg_cron and pg_net were already enabled when the migration ran, the job
already exists and `cron.schedule` just updates it.)

## 7. Check it

1. Settings → **WhatsApp & video**: add your WhatsApp number, **Connect Google**.
2. Book a session on your own page with another WhatsApp number.
3. Within a minute both phones get a message; the Google event has a Meet link.
4. Watch it in SQL:
   ```sql
   select kind, audience, status, error, created_at from public.notifications order by created_at desc limit 20;
   select action, status, error from public.calendar_jobs order by created_at desc limit 10;
   select * from cron.job_run_details where jobid = (select jobid from cron.job where jobname = 'notify-worker') order by start_time desc limit 5;
   ```
   `error` tells you what went wrong (template not approved, bad token, Google access removed…).

## Privacy notes

- Messages and calendar events never say therapy, counselling or a diagnosis: phones show previews on lock screens and calendars are often shared.
- The psychologist's number is never shown to patients.
- Tokens: WhatsApp/Google secrets live only in Edge Function secrets; each psychologist's Google refresh token lives in Supabase Vault and is never readable from the app.
