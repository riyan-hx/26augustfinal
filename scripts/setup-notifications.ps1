# Sets up Google Calendar sync + WhatsApp booking messages on the live Supabase project.
#
#   powershell -ExecutionPolicy Bypass -File scripts\setup-notifications.ps1
#
# Run it from the repository root, in your own terminal. Keys are typed here
# (hidden), go straight to Supabase secrets, and are never written to disk in
# the repo. Leave a prompt empty to keep the value already stored in Supabase.
# Background: docs/WHATSAPP_MEET_SETUP.md

# 'Continue', not 'Stop': Windows PowerShell 5.1 turns any stderr line from a
# native tool (npx/supabase progress, "not logged in") into a fatal error.
# Each native step checks $LASTEXITCODE instead.
$ErrorActionPreference = 'Continue'
$ProjectRef = 'jcyosmpshdbuwpukonrn'
$FunctionsUrl = "https://$ProjectRef.supabase.co/functions/v1"

function Write-Step($text) { Write-Host "`n== $text" -ForegroundColor Cyan }

function New-RandomSecret {
  $bytes = New-Object byte[] 32
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  -join ($bytes | ForEach-Object { $_.ToString('x2') })
}

function Read-Value($label, [switch]$Secret) {
  if ($Secret) {
    $secure = Read-Host "$label (hidden, Enter to keep current)" -AsSecureString
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr).Trim() }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
  }
  return (Read-Host "$label (Enter to keep current)").Trim()
}

if (-not (Test-Path 'supabase\functions\notify\index.ts')) {
  throw 'Run this from the repository root (the folder that contains supabase\functions).'
}

Write-Step '1/5  Supabase sign-in'
npx -y supabase@latest projects list *> $null
if ($LASTEXITCODE -ne 0) {
  Write-Host 'Opening the Supabase sign-in in your browser...'
  npx -y supabase@latest login
  if ($LASTEXITCODE -ne 0) { throw 'Supabase sign-in failed.' }
}

Write-Step '2/5  Keys (from Meta WhatsApp Manager and Google Cloud; see docs/WHATSAPP_MEET_SETUP.md)'
$values = [ordered]@{
  WHATSAPP_PHONE_NUMBER_ID = Read-Value 'WhatsApp Phone number ID'
  WHATSAPP_TOKEN           = Read-Value 'WhatsApp permanent system-user token' -Secret
  WHATSAPP_APP_SECRET      = Read-Value 'Meta app secret' -Secret
  GOOGLE_CLIENT_ID         = Read-Value 'Google OAuth client ID'
  GOOGLE_CLIENT_SECRET     = Read-Value 'Google OAuth client secret' -Secret
}
$verify = Read-Value 'WhatsApp webhook verify token (Enter to generate a new one)'
$newVerify = -not $verify
if ($newVerify) { $verify = New-RandomSecret }

# Internal secrets: generated fresh so the cron job and the function always match.
$cronSecret = New-RandomSecret
$values['WHATSAPP_VERIFY_TOKEN'] = $verify
$values['WHATSAPP_TEMPLATE_LANG'] = 'en'
$values['GOOGLE_STATE_SECRET'] = New-RandomSecret
$values['NOTIFY_CRON_SECRET'] = $cronSecret
$values['APP_URL'] = 'https://app.lumidai.in'

$envFile = Join-Path $env:TEMP ("lumid-secrets-" + [guid]::NewGuid() + '.env')
try {
  $lines = foreach ($k in $values.Keys) { if ($values[$k]) { "$k=$($values[$k])" } }
  [IO.File]::WriteAllLines($envFile, $lines)
  npx -y supabase@latest secrets set --env-file $envFile --project-ref $ProjectRef
  if ($LASTEXITCODE -ne 0) { throw 'Saving the secrets failed.' }
} finally {
  Remove-Item $envFile -Force -ErrorAction SilentlyContinue
}
Write-Host ("Saved: " + (($values.Keys | Where-Object { $values[$_] }) -join ', '))

Write-Step '3/5  Deploying the functions'
foreach ($fn in 'notify', 'google-oauth', 'whatsapp-webhook') {
  npx -y supabase@latest functions deploy $fn --no-verify-jwt --project-ref $ProjectRef
  if ($LASTEXITCODE -ne 0) { throw "Deploying $fn failed." }
}

Write-Step '4/5  Database: every-minute worker'
$sql = @"
-- Lumid: WhatsApp + Google Calendar worker. Paste into Supabase -> SQL Editor -> Run.
-- 1) The tables from migration 20261213000015 must exist (if this says NULL, run that migration file first):
select to_regclass('public.calendar_jobs') as calendar_jobs_table;

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- 2) Secrets the cron job uses (created, or updated if they already exist)
do `$`$
declare v uuid;
begin
  select id into v from vault.secrets where name = 'notify_worker_url';
  if v is null then perform vault.create_secret('$FunctionsUrl/notify', 'notify_worker_url');
  else perform vault.update_secret(v, '$FunctionsUrl/notify'); end if;

  select id into v from vault.secrets where name = 'notify_cron_secret';
  if v is null then perform vault.create_secret('$cronSecret', 'notify_cron_secret');
  else perform vault.update_secret(v, '$cronSecret'); end if;
end `$`$;

-- 3) Run the worker every minute
select cron.schedule('notify-worker', '* * * * *', `$q`$
  select net.http_post(
    url := private.get_secret('notify_worker_url'),
    headers := jsonb_build_object('content-type', 'application/json', 'x-cron-secret', private.get_secret('notify_cron_secret')),
    body := '{}'::jsonb
  )
`$q`$);
"@
Set-Clipboard -Value $sql
Write-Host 'The SQL is on your clipboard. Open Supabase -> SQL Editor, paste it and click Run.' -ForegroundColor Yellow
Write-Host "  https://supabase.com/dashboard/project/$ProjectRef/sql/new"
Read-Host 'Press Enter after it ran without errors'

Write-Step '5/5  Checking the worker'
try {
  $r = Invoke-RestMethod -Method Post -Uri "$FunctionsUrl/notify" -Headers @{ 'x-cron-secret' = $cronSecret } -ContentType 'application/json' -Body '{}'
  Write-Host ("notify answered: " + ($r | ConvertTo-Json -Compress)) -ForegroundColor Green
} catch {
  Write-Host "notify did not answer correctly: $($_.Exception.Message)" -ForegroundColor Red
  Write-Host 'Check Supabase -> Edge Functions -> notify -> Logs.'
}

Write-Host "`nStill to do by hand (once):" -ForegroundColor Cyan
Write-Host "  Google Cloud -> Credentials -> your OAuth client -> Authorised redirect URI:"
Write-Host "      $FunctionsUrl/google-oauth/callback"
Write-Host "  Google Cloud -> OAuth consent screen -> Test users: add each psychologist's Google email (until the app is verified)."
Write-Host "  Meta -> WhatsApp -> Configuration -> Webhook URL: $FunctionsUrl/whatsapp-webhook  (subscribe to 'messages')"
if ($newVerify) { Write-Host "      Verify token: $verify" }
Write-Host "  Meta -> WhatsApp Manager -> the 5 message templates approved (names in docs/WHATSAPP_MEET_SETUP.md)."
Write-Host "`nThen: Settings -> WhatsApp & video -> add your number -> Connect Google, and book a test session."
