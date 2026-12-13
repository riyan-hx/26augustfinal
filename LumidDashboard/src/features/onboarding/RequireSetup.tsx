import type { ReactNode } from 'react'
import { Navigate } from 'react-router-dom'
import { ErrorState } from '../../components/ui/StateViews'
import { LumidLogo } from '../../components/LumidLogo'
import { useProfile } from '../practice/hooks'
import { isSetupComplete } from './gate'

/**
 * The dashboard opens only once setup is finished. Until then every /app
 * screen sends the practitioner to the guided setup, so nobody ends up with
 * a booking link that patients can't open.
 */
export function RequireSetup({ children }: { children: ReactNode }) {
  const profile = useProfile()

  if (profile.data) {
    return isSetupComplete(profile.data) ? <>{children}</> : <Navigate to="/app/setup" replace />
  }
  if (profile.error) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[var(--canvas)] px-4">
        <div className="w-full max-w-[560px] bg-white border border-[var(--hairline)] rounded-[24px]">
          <ErrorState error={profile.error} onRetry={() => void profile.refetch()} />
        </div>
      </div>
    )
  }
  return (
    <div className="min-h-screen flex items-center justify-center bg-[var(--canvas)]" role="status" aria-label="Loading">
      <LumidLogo className="h-[20px] opacity-60 animate-pulse" />
    </div>
  )
}
