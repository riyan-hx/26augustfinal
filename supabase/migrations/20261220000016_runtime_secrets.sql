-- Internal secrets for the notify worker and the Google connect flow, kept in
-- Vault and generated inside the database, so nobody has to copy them by hand.
--
--   notify_cron_secret   pg_cron sends it to the `notify` function
--   google_state_secret  signs the Google OAuth `state`
--
-- Edge Functions read them with runtime_secret() (service role only) when the
-- matching NOTIFY_CRON_SECRET / GOOGLE_STATE_SECRET env var is not set.

create or replace function public.runtime_secret(p_name text)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_name not in ('notify_cron_secret', 'google_state_secret') then
    raise exception 'unknown secret' using errcode = '22023';
  end if;
  return private.get_secret(p_name);
end;
$$;

revoke all on function public.runtime_secret(text) from public, anon, authenticated;
grant execute on function public.runtime_secret(text) to service_role;

-- Create each secret once with a random value (never overwrite an existing one).
do $$
declare
  n text;
begin
  if to_regclass('vault.secrets') is null then
    return;
  end if;
  foreach n in array array['notify_cron_secret', 'google_state_secret'] loop
    if not exists (select 1 from vault.secrets where name = n) then
      perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), n);
    end if;
  end loop;
end;
$$;
