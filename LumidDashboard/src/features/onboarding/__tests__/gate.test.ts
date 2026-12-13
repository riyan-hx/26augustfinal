import { describe, expect, it } from 'vitest'
import { isSetupComplete } from '../gate'

describe('setup gate', () => {
  it('keeps a new practice in setup until it goes live', () => {
    expect(isSetupComplete({ published: false, termsAcceptedAt: null })).toBe(false)
  })
  it('opens the dashboard once published', () => {
    expect(isSetupComplete({ published: true, termsAcceptedAt: null })).toBe(true)
  })
  it('keeps the dashboard open after a finished practice pauses its page', () => {
    expect(isSetupComplete({ published: false, termsAcceptedAt: new Date() })).toBe(true)
  })
})
