import type { ReactNode } from 'react'
import { Navigate } from 'react-router-dom'
import { ErrorState } from '../../components/ui/StateViews'
import { LumidLogo } from '../../components/LumidLogo'
import { useProfile } from '../practice/hooks'
import { needsSetup } from './gate'

/**
 * A brand-new account (just signed up, nothing set up yet) is sent to the
 * guided setup before it can use the dashboard. Returning sign-ins go
 * straight to the dashboard.
 */
export function RequireSetup({ children }: { children: ReactNode }) {
  const profile = useProfile()

  if (profile.data) {
    return needsSetup(profile.data) ? <Navigate to="/app/setup" replace /> : <>{children}</>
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
