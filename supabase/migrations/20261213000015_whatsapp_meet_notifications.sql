-- WhatsApp booking messages and Google Meet links.
--
-- When a booking goes live (paid, requested to pay at the session, or added by
-- the psychologist), is moved or is cancelled, a trigger queues WhatsApp
-- messages for both people and a calendar job (Google Calendar event + Meet
-- link). Reminders 24 hours and 1 hour before are queued by
-- queue_due_reminders(). The `notify` Edge Function sends everything; it runs
-- every minute from pg_cron.

-- ---------------------------------------------------------------------------
-- psychologist settings
-- ---------------------------------------------------------------------------
alter table public.psychologists
  add column if not exists whatsapp_number text
    check (whatsapp_number is null or whatsapp_number ~ '^\+[1-9][0-9]{7,14}$'),
  add column if not exists notify_whatsapp boolean not null default true,
  -- Used for every session when Google Calendar isn't connected.
  add column if not exists meeting_link text
    check (meeting_link is null or (meeting_link ~ '^https://[^\s]+$' and char_length(meeting_link) <= 300));

grant update (whatsapp_number, notify_whatsapp, meeting_link) on public.psychologists to authenticated;

-- ---------------------------------------------------------------------------
-- phone numbers: E.164, with 10-digit Indian mobiles accepted as +91
-- ---------------------------------------------------------------------------
create or replace function private.normalize_phone(p text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p is null then null
    when regexp_replace(p, '[^0-9+]', '', 'g') ~ '^\+[1-9][0-9]{7,14}$' then regexp_replace(p, '[^0-9+]', '', 'g')
    when regexp_replace(p, '[^0-9]', '', 'g') ~ '^0?[6-9][0-9]{9}$' then '+91' || right(regexp_replace(p, '[^0-9]', '', 'g'), 10)
    when regexp_replace(p, '[^0-9]', '', 'g') ~ '^91[6-9][0-9]{9}$' then '+' || regexp_replace(p, '[^0-9]', '', 'g')
    else null
  end;
$$;

-- People who replied STOP. Nothing is sent to these numbers until they reply START.
create table public.whatsapp_opt_outs (
  phone text primary key check (phone ~ '^\+[1-9][0-9]{7,14}$'),
  opted_out_at timestamptz not null default now()
);
alter table public.whatsapp_opt_outs enable row level security;
revoke all on public.whatsapp_opt_outs from anon, authenticated;

-- ---------------------------------------------------------------------------
-- notifications become an outbox: one row per message per person
-- ---------------------------------------------------------------------------
alter table public.notifications
  add column if not exists audience text not null default 'patient' check (audience in ('patient', 'practitioner')),
  add column if not exists session_start timestamptz,
  add column if not exists send_after timestamptz not null default now(),
  add column if not exists attempts smallint not null default 0,
  add column if not exists locked_until timestamptz,
  add column if not exists sent_at timestamptz;

-- Once per booking, message type, person and session time (a moved session gets fresh reminders).
drop index if exists public.notifications_once_per_booking;
create unique index notifications_once_per_booking
  on public.notifications (booking_id, kind, channel, audience, session_start)
  where kind in ('reminder_24h', 'reminder_1h', 'booking_confirmed');
create index notifications_queue_idx on public.notifications (send_after) where status = 'queued';

-- ---------------------------------------------------------------------------
-- calendar jobs: create/move/remove the Google Calendar event (with Meet)
-- ---------------------------------------------------------------------------
create table public.calendar_jobs (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings (id) on delete cascade,
  psychologist_id uuid not null references public.psychologists (id) on delete cascade,
  action text not null check (action in ('upsert', 'delete')),
  status text not null default 'queued' check (status in ('queued', 'done', 'skipped', 'failed')),
  attempts smallint not null default 0,
  locked_until timestamptz,
  error text check (char_length(error) <= 300),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index calendar_jobs_queue_idx on public.calendar_jobs (created_at) where status = 'queued';
create index calendar_jobs_booking_idx on public.calendar_jobs (booking_id);
create trigger calendar_jobs_updated_at before update on public.calendar_jobs
  for each row execute function private.set_updated_at();
alter table public.calendar_jobs enable row level security;
revoke all on public.calendar_jobs from anon, authenticated;

-- ---------------------------------------------------------------------------
-- queueing
-- ---------------------------------------------------------------------------

-- A booking patients and psychologists should hear about: confirmed, or held
-- to be paid at/after the session. Online checkout holds (10 minutes) are not.
create or replace function private.booking_is_live(p_status public.booking_status, p_during tstzrange, p_hold timestamptz)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_status = 'confirmed'
      or (p_status = 'pending_payment' and p_hold is not null and p_hold >= upper(p_during));
$$;

-- Queues one WhatsApp message of `p_kind` to the patient and to the psychologist.
create or replace function private.queue_booking_messages(b public.bookings, p_kind text, p_send_after timestamptz default now())
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_patient text;
  v_practitioner text;
  v_notify boolean;
begin
  select private.normalize_phone(phone) into v_patient from public.patients where id = b.patient_id;
  select whatsapp_number, notify_whatsapp into v_practitioner, v_notify from public.psychologists where id = b.psychologist_id;

  if v_patient is not null and not exists (select 1 from public.whatsapp_opt_outs where phone = v_patient) then
    insert into public.notifications (psychologist_id, booking_id, kind, channel, recipient, audience, session_start, send_after)
    values (b.psychologist_id, b.id, p_kind, 'whatsapp', v_patient, 'patient', lower(b.during), p_send_after)
    on conflict do nothing;
  end if;
  if v_notify and v_practitioner is not null and not exists (select 1 from public.whatsapp_opt_outs where phone = v_practitioner) then
    insert into public.notifications (psychologist_id, booking_id, kind, channel, recipient, audience, session_start, send_after)
    values (b.psychologist_id, b.id, p_kind, 'whatsapp', v_practitioner, 'practitioner', lower(b.during), p_send_after)
    on conflict do nothing;
  end if;
end;
$$;

create or replace function private.on_booking_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  was_live boolean := false;
  is_live boolean := private.booking_is_live(new.status, new.during, new.hold_expires_at);
begin
  if tg_op = 'UPDATE' then
    was_live := private.booking_is_live(old.status, old.during, old.hold_expires_at);
  end if;

  if is_live and not was_live then
    insert into public.calendar_jobs (booking_id, psychologist_id, action) values (new.id, new.psychologist_id, 'upsert');
    perform private.queue_booking_messages(new, 'booking_confirmed');
  elsif is_live and was_live and lower(new.during) <> lower(old.during) then
    -- Reminders for the old time are dropped; the new time gets its own.
    delete from public.notifications
     where booking_id = new.id and status = 'queued' and kind in ('reminder_24h', 'reminder_1h');
    insert into public.calendar_jobs (booking_id, psychologist_id, action) values (new.id, new.psychologist_id, 'upsert');
    perform private.queue_booking_messages(new, 'booking_rescheduled');
  elsif was_live and not is_live and new.status = 'cancelled' then
    delete from public.notifications
     where booking_id = new.id and status = 'queued' and kind in ('reminder_24h', 'reminder_1h', 'booking_confirmed', 'booking_rescheduled');
    insert into public.calendar_jobs (booking_id, psychologist_id, action) values (new.id, new.psychologist_id, 'delete');
    perform private.queue_booking_messages(new, 'booking_cancelled');
  end if;
  return null;
end;
$$;

create trigger bookings_notify
  after insert or update of status, during, hold_expires_at on public.bookings
  for each row execute function private.on_booking_change();

-- Queues 24-hour and 1-hour reminders that are due. Safe to run any number of times.
create or replace function public.queue_due_reminders()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  b public.bookings;
  n integer := 0;
begin
  for b in
    select * from public.bookings
     where private.booking_is_live(status, during, hold_expires_at)
       and lower(during) > now() + interval '5 minutes'
       and lower(during) <= now() + interval '24 hours'
  loop
    if lower(b.during) <= now() + interval '1 hour' then
      if b.created_at <= lower(b.during) - interval '2 hours' then
        perform private.queue_booking_messages(b, 'reminder_1h'); n := n + 1;
      end if;
    elsif lower(b.during) > now() + interval '2 hours' and b.created_at <= lower(b.during) - interval '24 hours' then
      perform private.queue_booking_messages(b, 'reminder_24h'); n := n + 1;
    end if;
  end loop;
  return n;
end;
$$;

-- ---------------------------------------------------------------------------
-- worker API (service role only)
-- ---------------------------------------------------------------------------

-- Takes up to p_limit due messages for 2 minutes, so parallel workers never double-send.
create or replace function public.claim_notifications(p_limit integer default 25)
returns setof public.notifications
language sql
security definer
set search_path = ''
as $$
  update public.notifications n
     set locked_until = now() + interval '2 minutes', attempts = n.attempts + 1
   where n.id in (
     select id from public.notifications
      where status = 'queued' and channel = 'whatsapp' and send_after <= now()
        and (locked_until is null or locked_until < now()) and attempts < 5
      order by send_after
      limit p_limit
      for update skip locked
   )
  returning n.*;
$$;

create or replace function public.claim_calendar_jobs(p_limit integer default 10)
returns setof public.calendar_jobs
language sql
security definer
set search_path = ''
as $$
  update public.calendar_jobs j
     set locked_until = now() + interval '2 minutes', attempts = j.attempts + 1
   where j.id in (
     select id from public.calendar_jobs
      where status = 'queued' and (locked_until is null or locked_until < now()) and attempts < 5
      order by created_at
      limit p_limit
      for update skip locked
   )
  returning j.*;
$$;

-- Everything a message or calendar event needs about one booking.
create or replace function public.booking_context(p_booking_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'booking_id', b.id,
    'code', b.code,
    'status', b.status,
    'live', private.booking_is_live(b.status, b.during, b.hold_expires_at),
    'starts_at', lower(b.during),
    'ends_at', upper(b.during),
    'meet_url', b.meet_url,
    'calendar_event_id', b.calendar_event_id,
    'session_type', s.name,
    'patient_name', pt.full_name,
    'patient_email', pt.email,
    'practice_id', p.id,
    'practice_name', p.display_name,
    'practice_slug', p.slug,
    'timezone', p.timezone,
    'meeting_link', p.meeting_link,
    'google_connected', exists (
      select 1 from public.integrations i
       where i.psychologist_id = p.id and i.provider = 'google' and i.status = 'connected' and i.secret_id is not null
    ),
    'calendar_pending', exists (
      select 1 from public.calendar_jobs j where j.booking_id = b.id and j.status = 'queued'
    )
  )
  from public.bookings b
  join public.patients pt on pt.id = b.patient_id
  join public.session_types s on s.id = b.session_type_id
  join public.psychologists p on p.id = b.psychologist_id
  where b.id = p_booking_id;
$$;

-- ---------------------------------------------------------------------------
-- Google connection: the refresh token lives in Vault, never in a table
-- ---------------------------------------------------------------------------
create or replace function public.save_google_integration(p_psychologist_id uuid, p_refresh_token text, p_label text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_secret uuid;
  v_name text := 'google_refresh_' || p_psychologist_id;
begin
  select secret_id into v_secret from public.integrations where psychologist_id = p_psychologist_id and provider = 'google';
  if v_secret is not null then
    execute 'select vault.update_secret($1, $2)' using v_secret, p_refresh_token;
  else
    execute 'delete from vault.secrets where name = $1' using v_name;
    execute 'select vault.create_secret($1, $2)' into v_secret using p_refresh_token, v_name;
  end if;
  insert into public.integrations (psychologist_id, provider, status, external_account_label, secret_id)
  values (p_psychologist_id, 'google', 'connected', left(p_label, 200), v_secret)
  on conflict (psychologist_id, provider) do update
    set status = 'connected', external_account_label = excluded.external_account_label, secret_id = excluded.secret_id;
end;
$$;

create or replace function public.google_refresh_token(p_psychologist_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_secret uuid;
  v_token text;
begin
  select secret_id into v_secret from public.integrations
   where psychologist_id = p_psychologist_id and provider = 'google' and status = 'connected';
  if v_secret is null then return null; end if;
  execute 'select decrypted_secret from vault.decrypted_secrets where id = $1' into v_token using v_secret;
  return v_token;
end;
$$;

create or replace function public.remove_google_integration(p_psychologist_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_secret uuid;
begin
  delete from public.integrations where psychologist_id = p_psychologist_id and provider = 'google'
  returning secret_id into v_secret;
  if v_secret is not null then
    execute 'delete from vault.secrets where id = $1' using v_secret;
  end if;
end;
$$;

-- Only the Edge Functions (service role) may call the worker and Google functions.
do $$
declare
  f text;
begin
  foreach f in array array[
    'public.queue_due_reminders()', 'public.claim_notifications(integer)', 'public.claim_calendar_jobs(integer)',
    'public.booking_context(uuid)', 'public.save_google_integration(uuid, text, text)',
    'public.google_refresh_token(uuid)', 'public.remove_google_integration(uuid)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- run the notify worker every minute (needs pg_cron + pg_net, and the Vault
-- secrets notify_worker_url and notify_cron_secret; see docs/WHATSAPP_MEET_SETUP.md)
-- ---------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron')
     and exists (select 1 from pg_extension where extname = 'pg_net') then
    perform cron.schedule('notify-worker', '* * * * *', $q$
      select net.http_post(
        url := private.get_secret('notify_worker_url'),
        headers := jsonb_build_object('content-type', 'application/json', 'x-cron-secret', private.get_secret('notify_cron_secret')),
        body := '{}'::jsonb
      )
    $q$);
  end if;
end;
$$;
