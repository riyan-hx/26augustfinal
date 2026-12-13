import type { PracticeProfile } from '../../types/domain'

/**
 * Only a brand-new account goes through setup before the dashboard: right
 * after signing up there is no booking link yet, nothing published and no
 * terms confirmed. From then on, signing in opens the dashboard directly,
 * and anything unfinished is offered there through "Finish setup".
 */
export const needsSetup = (p: Pick<PracticeProfile, 'published' | 'termsAcceptedAt' | 'slug'>): boolean =>
  !p.published && p.termsAcceptedAt === null && !p.slug
