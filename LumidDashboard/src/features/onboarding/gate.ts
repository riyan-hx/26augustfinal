import type { PracticeProfile } from '../../types/domain'

/**
 * Setup is finished once the practice has gone live, or has confirmed the
 * terms in the final setup step (so a practice that later pauses its page
 * from Settings keeps its dashboard).
 */
export const isSetupComplete = (p: Pick<PracticeProfile, 'published' | 'termsAcceptedAt'>): boolean =>
  p.published || p.termsAcceptedAt !== null
