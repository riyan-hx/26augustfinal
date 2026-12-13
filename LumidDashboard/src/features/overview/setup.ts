import type { SetupStatus } from '../../types/domain'

/** `step` is the matching setup-wizard step id, for deep links. */
export const setupSteps: { key: keyof SetupStatus; step: 'profile' | 'sessions' | 'hours'; label: string; hint: string }[] = [
  { key: 'hasProfile', step: 'profile', label: 'Tell patients who you are', hint: 'Name, title and languages' },
  { key: 'hasSlug', step: 'profile', label: 'Choose your booking link', hint: 'The link patients book from' },
  { key: 'hasSessionTypes', step: 'sessions', label: 'Add a session type', hint: 'Length and price' },
  { key: 'hasAvailability', step: 'hours', label: 'Set your weekly hours', hint: 'When patients can book' },
]

export const setupDone = (s: SetupStatus) => setupSteps.filter((step) => s[step.key]).length
