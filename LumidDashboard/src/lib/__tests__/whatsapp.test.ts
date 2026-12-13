import { describe, expect, it } from 'vitest'
import { bookingRequestSchema, notificationSettingsSchema, toE164 } from '../schemas'

describe('WhatsApp numbers', () => {
  it('reads Indian mobiles as +91 however they are typed', () => {
    for (const raw of ['98765 43210', '098765-43210', '91 98765 43210', '+91 98765 43210', '(987) 654-3210']) {
      expect(toE164(raw)).toBe('+919876543210')
    }
  })
  it('keeps international numbers', () => {
    expect(toE164('+44 7700 900123')).toBe('+447700900123')
  })
  it('rejects numbers that cannot be messaged', () => {
    for (const raw of ['12345', '1234567890', 'abc', '+0 1234 5678']) expect(toE164(raw)).toBeNull()
  })
  it('requires a WhatsApp number to book and stores it normalised', () => {
    const base = { slug: 'anitha', session_type_id: crypto.randomUUID(), starts_at: '2026-12-20T05:00:00.000Z', full_name: 'Divya', email: 'd@example.com', accept_terms: true as const }
    expect(bookingRequestSchema.safeParse({ ...base, phone: '' }).success).toBe(false)
    const ok = bookingRequestSchema.safeParse({ ...base, phone: '98765 43210' })
    expect(ok.success && ok.data.phone).toBe('+919876543210')
  })
  it('meeting link must be https or empty', () => {
    expect(notificationSettingsSchema.safeParse({ whatsapp_number: '9876543210', notify_whatsapp: true, meeting_link: 'http://x.com' }).success).toBe(false)
    const ok = notificationSettingsSchema.safeParse({ whatsapp_number: '9876543210', notify_whatsapp: true, meeting_link: '' })
    expect(ok.success && ok.data.meeting_link).toBeNull()
  })
})
