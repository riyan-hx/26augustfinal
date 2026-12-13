import { env, isDemoMode } from '../../lib/env'
import { unwrap } from '../../lib/query'
import { db } from '../../lib/supabase'
import { ApiError } from '../../lib/errors'
import {
  availabilityRuleSchema, fieldErrors, notificationSettingsSchema, profileSchema, sessionTypeSchema, whatsappSchema,
  type AvailabilityRuleInput, type NotificationSettingsInput, type ProfileInput, type SessionTypeInput,
} from '../../lib/schemas'
import { createApiClient } from '../../lib/api'
import type { AvailabilityRule, PracticeProfile, SessionType, SetupStatus } from '../../types/domain'
import { demoAvailability, demoDelay, demoProfile, demoSessionTypes } from '../demo/fixtures'
import { demoProfileDetails, profileDetailsSchema, type ProfileDetails, type ProfileDetailsInput } from './details'

interface ProfileRow {
  id: string; slug: string | null; display_name: string; title: string; bio: string; city: string
  languages: string[]; photo_path: string | null; published: boolean; terms_accepted_at: string | null; timezone: string
  cancellation_cutoff_hours: number; min_notice_minutes: number; booking_window_days: number
}
interface SessionTypeRow {
  id: string; name: string; description: string; duration_minutes: number; price_paise: number
  buffer_minutes: number; is_active: boolean
}
interface RuleRow { id: string; weekday: number; start_time: string; end_time: string }

const toProfile = (r: ProfileRow): PracticeProfile => ({
  id: r.id, slug: r.slug, displayName: r.display_name, title: r.title, bio: r.bio, city: r.city,
  languages: r.languages, photoPath: r.photo_path, published: r.published,
  termsAcceptedAt: r.terms_accepted_at ? new Date(r.terms_accepted_at) : null, timezone: r.timezone,
  cancellationCutoffHours: r.cancellation_cutoff_hours, minNoticeMinutes: r.min_notice_minutes,
  bookingWindowDays: r.booking_window_days,
})
const toSessionType = (r: SessionTypeRow): SessionType => ({
  id: r.id, name: r.name, description: r.description, durationMinutes: r.duration_minutes,
  pricePaise: r.price_paise, bufferMinutes: r.buffer_minutes, isActive: r.is_active,
})
const toRule = (r: RuleRow): AvailabilityRule => ({
  id: r.id, weekday: r.weekday, startTime: r.start_time.slice(0, 5), endTime: r.end_time.slice(0, 5),
})

function validate<T>(schema: { safeParse: (v: unknown) => { success: true; data: T } | { success: false; error: import('zod').ZodError } }, value: unknown): T {
  const parsed = schema.safeParse(value)
  if (!parsed.success) throw new ApiError('VALIDATION_FAILED', { fields: fieldErrors(parsed.error) })
  return parsed.data
}

export async function getProfile(): Promise<PracticeProfile> {
  if (isDemoMode) return demoDelay(demoProfile)
  const row = unwrap(
    await db().from('psychologists').select(
      'id, slug, display_name, title, bio, city, languages, photo_path, published, terms_accepted_at, timezone, cancellation_cutoff_hours, min_notice_minutes, booking_window_days',
    ).single(),
  ) as ProfileRow
  return toProfile(row)
}

export async function updateProfile(input: ProfileInput): Promise<void> {
  const data = validate(profileSchema, input)
  if (isDemoMode) { Object.assign(demoProfile, { slug: data.slug ?? demoProfile.slug, displayName: data.display_name, bio: data.bio, city: data.city, title: data.title, languages: data.languages, ...(data.photo_path !== undefined ? { photoPath: data.photo_path } : {}) }); return }
  // Only write the optional profile extras when the caller sent them, so a
  // partial form (setup wizard, settings) never wipes stored values.
  const patch: Record<string, unknown> = { ...data }
  for (const key of ['specialties', 'years_experience', 'rci_number', 'slug', 'photo_path'] as const) if (!(key in input) || patch[key] === undefined) delete patch[key]
  const { data: auth } = await db().auth.getUser()
  const result = await db().from('psychologists').update(patch).eq('id', auth.user?.id ?? '')
  if (result.error?.code === '23505') {
    throw new ApiError('VALIDATION_FAILED', { fields: { slug: 'This link is taken. Try another.' } })
  }
  unwrap(result)
}

interface DetailsRow {
  specialties: string[]; years_experience: number | null; approach: string; modalities: string[]; audiences: string[]
  qualifications: { title: string; place?: string; year?: string | null }[]; rci_number: string | null; show_rci: boolean
}

export async function getProfileDetails(): Promise<ProfileDetails> {
  if (isDemoMode) return demoDelay(structuredClone(demoProfileDetails))
  const r = unwrap(
    await db().from('psychologists').select('specialties, years_experience, approach, modalities, audiences, qualifications, rci_number, show_rci').single(),
  ) as DetailsRow
  return {
    specialties: r.specialties ?? [], yearsExperience: r.years_experience, approach: r.approach ?? '', modalities: r.modalities ?? [],
    audiences: r.audiences ?? [], qualifications: (r.qualifications ?? []).map((q) => ({ title: q.title, place: q.place ?? '', year: q.year ?? null })),
    rciNumber: r.rci_number ?? '', showRci: r.show_rci ?? false,
  }
}

export async function updateProfileDetails(input: ProfileDetailsInput): Promise<void> {
  const data = validate(profileDetailsSchema, input)
  if (isDemoMode) {
    Object.assign(demoProfileDetails, {
      specialties: data.specialties, yearsExperience: data.years_experience, approach: data.approach, modalities: data.modalities,
      audiences: data.audiences, qualifications: data.qualifications, rciNumber: data.rci_number ?? '', showRci: data.show_rci,
    })
    return demoDelay(undefined)
  }
  const { data: auth } = await db().auth.getUser()
  unwrap(await db().from('psychologists').update({ ...data, rci_number: data.rci_number || null }).eq('id', auth.user?.id ?? ''))
}

export async function listSessionTypes(): Promise<SessionType[]> {
  if (isDemoMode) return demoDelay(demoSessionTypes)
  const rows = unwrap(
    await db().from('session_types').select('id, name, description, duration_minutes, price_paise, buffer_minutes, is_active')
      .is('archived_at', null).order('position').order('created_at'),
  ) as SessionTypeRow[]
  return rows.map(toSessionType)
}

/** Creates or updates a session type and returns its id. */
export async function saveSessionType(input: SessionTypeInput & { id?: string }): Promise<string> {
  const data = validate(sessionTypeSchema, input)
  if (isDemoMode) {
    const existing = demoSessionTypes.find((s) => s.id === input.id)
    const mapped = { name: data.name, description: data.description, durationMinutes: data.duration_minutes, pricePaise: data.price_paise, bufferMinutes: data.buffer_minutes, isActive: data.is_active }
    if (existing) { Object.assign(existing, mapped); return existing.id }
    const id = crypto.randomUUID()
    demoSessionTypes.push({ id, ...mapped })
    return id
  }
  if (input.id) {
    unwrap(await db().from('session_types').update(data).eq('id', input.id))
    return input.id
  }
  const { data: auth } = await db().auth.getUser()
  const row = unwrap(await db().from('session_types').insert({ ...data, psychologist_id: auth.user?.id }).select('id').single()) as { id: string }
  return row.id
}

export async function archiveSessionType(id: string): Promise<void> {
  if (isDemoMode) {
    const i = demoSessionTypes.findIndex((s) => s.id === id)
    if (i >= 0) demoSessionTypes.splice(i, 1)
    return
  }
  unwrap(await db().from('session_types').update({ archived_at: new Date().toISOString(), is_active: false }).eq('id', id))
}

export async function listAvailability(): Promise<AvailabilityRule[]> {
  if (isDemoMode) return demoDelay(demoAvailability)
  const rows = unwrap(
    await db().from('availability_rules').select('id, weekday, start_time, end_time').order('weekday').order('start_time'),
  ) as RuleRow[]
  return rows.map(toRule)
}

/** Replaces the weekly hours atomically (one transaction on the server). */
export async function saveWeeklyHours(rules: AvailabilityRuleInput[]): Promise<void> {
  const valid = rules.map((r) => validate(availabilityRuleSchema, r))
  if (isDemoMode) {
    demoAvailability.splice(0, demoAvailability.length, ...valid.map((r, i) => ({ id: `av-${i}`, weekday: r.weekday, startTime: r.start_time, endTime: r.end_time })))
    return
  }
  unwrap(await db().rpc('replace_availability', { p_rules: valid }))
}

/** Records that the practitioner confirmed Lumid's terms (server sets the time). */
export async function acceptTerms(version: string): Promise<void> {
  if (isDemoMode) { demoProfile.termsAcceptedAt = new Date(); return }
  unwrap(await db().rpc('accept_practice_terms', { p_version: version }))
}

export async function setPublished(publish: boolean): Promise<void> {
  if (isDemoMode) { demoProfile.published = publish; return }
  unwrap(await db().rpc('publish_practice', { p_publish: publish }))
}

export function computeSetup(profile: PracticeProfile, types: SessionType[], rules: AvailabilityRule[]): SetupStatus {
  return {
    hasProfile: profile.displayName.trim().length > 1,
    hasSlug: Boolean(profile.slug),
    hasSessionTypes: types.some((t) => t.isActive),
    hasAvailability: rules.length > 0,
    published: profile.published,
  }
}

// ------------------------------------------------------------ notifications

export interface NotificationSettings {
  whatsappNumber: string
  notifyWhatsapp: boolean
  meetingLink: string
  /** Google Calendar connection, for a Meet link on every session. */
  google: { status: 'connected' | 'needs_reauth' | null; account: string | null }
}

const demoNotifications: NotificationSettings = {
  whatsappNumber: '+919876543210', notifyWhatsapp: true, meetingLink: '',
  google: { status: null, account: null },
}

export async function getNotificationSettings(): Promise<NotificationSettings> {
  if (isDemoMode) return demoDelay(structuredClone(demoNotifications))
  const row = unwrap(await db().from('psychologists').select('whatsapp_number, notify_whatsapp, meeting_link').single()) as {
    whatsapp_number: string | null; notify_whatsapp: boolean; meeting_link: string | null
  }
  const google = unwrap(
    await db().from('integrations').select('status, external_account_label').eq('provider', 'google').maybeSingle(),
  ) as { status: string; external_account_label: string | null } | null
  return {
    whatsappNumber: row.whatsapp_number ?? '', notifyWhatsapp: row.notify_whatsapp, meetingLink: row.meeting_link ?? '',
    google: {
      status: google?.status === 'connected' || google?.status === 'needs_reauth' ? google.status : null,
      account: google?.external_account_label ?? null,
    },
  }
}

export async function updateNotificationSettings(input: NotificationSettingsInput): Promise<void> {
  const data = validate(notificationSettingsSchema, input)
  if (isDemoMode) {
    Object.assign(demoNotifications, { whatsappNumber: data.whatsapp_number, notifyWhatsapp: data.notify_whatsapp, meetingLink: data.meeting_link ?? '' })
    return demoDelay(undefined)
  }
  const { data: auth } = await db().auth.getUser()
  unwrap(await db().from('psychologists').update(data).eq('id', auth.user?.id ?? ''))
}

/** Saves only the WhatsApp number (setup wizard). */
export async function saveWhatsappNumber(raw: string): Promise<string> {
  const parsed = whatsappSchema.safeParse(raw)
  if (!parsed.success) throw new ApiError('VALIDATION_FAILED', { fields: { whatsapp_number: parsed.error.issues[0]?.message ?? 'Enter a valid WhatsApp number.' } })
  if (isDemoMode) { demoNotifications.whatsappNumber = parsed.data; return parsed.data }
  const { data: auth } = await db().auth.getUser()
  unwrap(await db().from('psychologists').update({ whatsapp_number: parsed.data }).eq('id', auth.user?.id ?? ''))
  return parsed.data
}

/** Edge Functions called as the signed-in psychologist. */
const authedFunctions = createApiClient({
  baseUrl: env.functionsUrl,
  anonKey: env.supabaseAnonKey,
  getAccessToken: async () => (await db().auth.getSession()).data.session?.access_token ?? null,
})

/** Sends the browser to Google to allow calendar access; Google returns to Settings. */
export async function connectGoogle(): Promise<void> {
  if (isDemoMode) throw new ApiError('VALIDATION_FAILED', { detail: 'Connecting Google is not available in the demo.' })
  const { url } = await authedFunctions.post<{ url: string }>('/google-oauth/start', { return_to: '/app/settings' })
  window.location.assign(url)
}

export async function disconnectGoogle(): Promise<void> {
  if (isDemoMode) return
  await authedFunctions.post('/google-oauth/disconnect', {})
}
