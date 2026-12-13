import { describe, expect, it } from 'vitest'
import { needsSetup } from '../gate'

describe('setup gate', () => {
  it('sends a just-signed-up account to setup', () => {
    expect(needsSetup({ published: false, termsAcceptedAt: null, slug: null })).toBe(true)
  })
  it('lets a returning account with setup started open the dashboard', () => {
    expect(needsSetup({ published: false, termsAcceptedAt: null, slug: 'dr-asha' })).toBe(false)
  })
  it('lets a published practice open the dashboard', () => {
    expect(needsSetup({ published: true, termsAcceptedAt: new Date(), slug: 'dr-asha' })).toBe(false)
  })
  it('keeps the dashboard open after a practice pauses its page', () => {
    expect(needsSetup({ published: false, termsAcceptedAt: new Date(), slug: 'dr-asha' })).toBe(false)
  })
})
