import { useState, type FormEvent } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Check, MessageCircle, Video } from '../../lib/icons'
import { toApiError } from '../../lib/errors'
import { isDemoMode } from '../../lib/env'
import { ErrorState, PrimaryButton, Skeleton } from '../../components/ui/StateViews'
import { connectGoogle, type NotificationSettings } from './api'
import { useDisconnectGoogle, useNotificationSettings, useSaveNotificationSettings } from './hooks'

const card = 'bg-white border border-[var(--hairline)] rounded-[16px] p-5 lg:p-6 scroll-mt-[120px]'

/** WhatsApp alerts and how sessions get their video link (Google Meet or a fixed link). */
export function NotificationsSection() {
  const { data, isLoading, error, refetch } = useNotificationSettings()
  return (
    <section id="notifications" className={card} aria-labelledby="notifications-h">
      <h2 id="notifications-h" className="text-[16px] font-semibold">WhatsApp & video calls</h2>
      <p className="text-[12px] text-[var(--stone)] mt-1">
        When a session is booked, moved or cancelled, you and your patient get a WhatsApp message from Lumid with the time and the video link,
        plus reminders a day and an hour before.
      </p>
      {isLoading && <div className="mt-4 space-y-3"><Skeleton className="h-10" /><Skeleton className="h-16" /></div>}
      {error && <ErrorState compact error={error} onRetry={() => void refetch()} />}
      {data && <GoogleCalendar settings={data} />}
      {data && <NotificationsForm key={data.whatsappNumber + data.meetingLink} settings={data} />}
    </section>
  )
}

function GoogleCalendar({ settings }: { settings: NotificationSettings }) {
  const [params, setParams] = useSearchParams()
  const result = params.get('google')
  const disconnect = useDisconnectGoogle()
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const { status, account } = settings.google

  async function connect() {
    setErr(null); setBusy(true)
    try { await connectGoogle() } catch (e) { setErr(toApiError(e).userMessage); setBusy(false) }
  }
  const dismiss = () => { params.delete('google'); setParams(params, { replace: true }) }

  return (
    <div className="mt-4 rounded-xl border border-[var(--hairline)] p-4">
      {result && (
        <p role="status" className={`mb-3 text-[12px] font-medium flex items-center justify-between gap-3 ${result === 'connected' ? 'text-[var(--badge-green-fg)]' : 'text-[var(--color-danger,#B42318)]'}`}>
          {result === 'connected' ? 'Google Calendar connected. New bookings will get a Meet link.' : result === 'denied' ? 'Google access wasn’t allowed, so nothing changed.' : 'Connecting Google didn’t work. Please try again.'}
          <button type="button" className="underline underline-offset-2" onClick={dismiss}>Dismiss</button>
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <span className="icon-tile !w-9 !h-9 !rounded-[10px]"><Video size={16} /></span>
        <div className="flex-1 min-w-[200px]">
          <p className="text-[13px] font-semibold">Google Calendar & Meet</p>
          <p className="text-[12px] text-[var(--stone)]">
            {status === 'connected'
              ? <>Connected as <span className="font-medium text-[var(--ink)]">{account}</span>. Each booking goes on your calendar with its own Meet link, and your patient gets the invite.</>
              : status === 'needs_reauth'
                ? 'Google stopped accepting Lumid’s access. Reconnect so new bookings get Meet links.'
                : 'Connect once and every booking gets a Google Meet link on your calendar.'}
          </p>
        </div>
        {status === 'connected'
          ? <button type="button" className="btn-secondary" disabled={disconnect.isPending} onClick={() => disconnect.mutate(undefined)}>{disconnect.isPending ? 'Disconnecting…' : 'Disconnect'}</button>
          : <PrimaryButton type="button" loading={busy} onClick={() => void connect()} disabled={isDemoMode}>{status === 'needs_reauth' ? 'Reconnect Google' : 'Connect Google'}</PrimaryButton>}
      </div>
      {isDemoMode && <p className="text-[12px] text-[var(--stone)] mt-2">Not available in the demo.</p>}
      {(err || disconnect.error) && <p className="form-error">{err ?? toApiError(disconnect.error).userMessage}</p>}
    </div>
  )
}

function NotificationsForm({ settings }: { settings: NotificationSettings }) {
  const save = useSaveNotificationSettings()
  const [form, setForm] = useState({ whatsapp_number: settings.whatsappNumber, notify_whatsapp: settings.notifyWhatsapp, meeting_link: settings.meetingLink })
  const [saved, setSaved] = useState(false)
  const fields = save.error ? toApiError(save.error).fields ?? {} : {}
  const apiError = save.error && !toApiError(save.error).fields ? toApiError(save.error) : null

  function submit(e: FormEvent) {
    e.preventDefault()
    setSaved(false)
    save.mutate(form, { onSuccess: () => setSaved(true) })
  }

  return (
    <form onSubmit={submit} noValidate className="mt-4 grid sm:grid-cols-2 gap-4">
      <div>
        <label htmlFor="whatsapp_number" className="field-label">Your WhatsApp number</label>
        <input id="whatsapp_number" type="tel" autoComplete="tel" className="field" placeholder="98765 43210" value={form.whatsapp_number}
          aria-invalid={fields.whatsapp_number ? true : undefined} aria-describedby={fields.whatsapp_number ? 'whatsapp_number-err' : 'whatsapp_number-hint'}
          onChange={(e) => { setSaved(false); setForm({ ...form, whatsapp_number: e.target.value }) }} />
        {fields.whatsapp_number
          ? <p id="whatsapp_number-err" className="form-error">{fields.whatsapp_number}</p>
          : <p id="whatsapp_number-hint" className="text-[11px] text-[var(--stone)] mt-1">Only you see this. Indian numbers can skip +91.</p>}
      </div>
      <div>
        <label htmlFor="meeting_link" className="field-label">Your own meeting link (optional)</label>
        <input id="meeting_link" type="url" className="field" placeholder="https://meet.google.com/abc-defg-hij" value={form.meeting_link}
          aria-invalid={fields.meeting_link ? true : undefined}
          onChange={(e) => { setSaved(false); setForm({ ...form, meeting_link: e.target.value }) }} />
        {fields.meeting_link
          ? <p className="form-error">{fields.meeting_link}</p>
          : <p className="text-[11px] text-[var(--stone)] mt-1">Used for every session when Google isn’t connected.</p>}
      </div>
      <label className="sm:col-span-2 flex items-start gap-2.5 text-[13px]">
        <input type="checkbox" className="mt-0.5 w-4 h-4 accent-[var(--color-primary)]" checked={form.notify_whatsapp}
          onChange={(e) => { setSaved(false); setForm({ ...form, notify_whatsapp: e.target.checked }) }} />
        <span><span className="font-medium inline-flex items-center gap-1.5"><MessageCircle size={14} /> Send me booking alerts and reminders on WhatsApp</span>
          <span className="block text-[12px] text-[var(--stone)]">Patients still get theirs if you turn this off.</span></span>
      </label>
      <div className="sm:col-span-2 flex items-center justify-end gap-3">
        {apiError && <p className="form-error !mt-0 mr-auto">{apiError.userMessage}</p>}
        {saved && !save.isPending && <span className="text-[12px] text-[var(--badge-green-fg)] inline-flex items-center gap-1" aria-live="polite"><Check size={13} /> Saved</span>}
        <PrimaryButton type="submit" loading={save.isPending}>Save changes</PrimaryButton>
      </div>
    </form>
  )
}
