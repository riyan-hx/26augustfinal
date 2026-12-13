import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  acceptTerms, archiveSessionType, computeSetup, getProfile, listAvailability, listSessionTypes,
  saveSessionType, saveWeeklyHours, setPublished, updateProfile, getProfileDetails, updateProfileDetails,
  getNotificationSettings, updateNotificationSettings, saveWhatsappNumber, disconnectGoogle,
} from './api'
import type { PracticeProfile } from '../../types/domain'

export const practiceKeys = {
  profile: ['practice', 'profile'] as const,
  sessionTypes: ['practice', 'session-types'] as const,
  availability: ['practice', 'availability'] as const,
  details: ['practice', 'details'] as const,
  notifications: ['practice', 'notifications'] as const,
}

export const useProfile = () => useQuery({ queryKey: practiceKeys.profile, queryFn: getProfile })
export const useSessionTypes = () => useQuery({ queryKey: practiceKeys.sessionTypes, queryFn: listSessionTypes })
export const useProfileDetails = () => useQuery({ queryKey: practiceKeys.details, queryFn: getProfileDetails })
export const useAvailability = () => useQuery({ queryKey: practiceKeys.availability, queryFn: listAvailability })

/** Onboarding status, derived from the three setup queries. */
export function useSetupStatus() {
  const profile = useProfile()
  const types = useSessionTypes()
  const rules = useAvailability()
  const isLoading = profile.isLoading || types.isLoading || rules.isLoading
  const error = profile.error ?? types.error ?? rules.error
  const status = profile.data && types.data && rules.data ? computeSetup(profile.data, types.data, rules.data) : null
  const refetch = () => Promise.all([profile.refetch(), types.refetch(), rules.refetch()])
  return { status, isLoading, error, profile: profile.data, refetch }
}

function useSaver<TArgs, TResult = void>(fn: (args: TArgs) => Promise<TResult>, key: readonly unknown[]) {
  const qc = useQueryClient()
  return useMutation({ mutationFn: fn, onSettled: () => qc.invalidateQueries({ queryKey: key }) })
}

export const useUpdateProfile = () => useSaver(updateProfile, practiceKeys.profile)
export const useSaveSessionType = () => useSaver(saveSessionType, practiceKeys.sessionTypes)
export const useArchiveSessionType = () => useSaver(archiveSessionType, practiceKeys.sessionTypes)
export const useSaveWeeklyHours = () => useSaver(saveWeeklyHours, practiceKeys.availability)
/** Publish and terms also update the cached profile at once, so the setup gate opens without waiting for a refetch. */
export function usePublish() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: setPublished,
    onSuccess: (_r, publish) => qc.setQueryData<PracticeProfile>(practiceKeys.profile, (p) => (p ? { ...p, published: publish } : p)),
    onSettled: () => qc.invalidateQueries({ queryKey: practiceKeys.profile }),
  })
}
export function useAcceptTerms() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: acceptTerms,
    onSuccess: () => qc.setQueryData<PracticeProfile>(practiceKeys.profile, (p) => (p ? { ...p, termsAcceptedAt: p.termsAcceptedAt ?? new Date() } : p)),
    onSettled: () => qc.invalidateQueries({ queryKey: practiceKeys.profile }),
  })
}
export const useSaveProfileDetails = () => useSaver(updateProfileDetails, practiceKeys.details)

export const useNotificationSettings = () => useQuery({ queryKey: practiceKeys.notifications, queryFn: getNotificationSettings })
export const useSaveNotificationSettings = () => useSaver(updateNotificationSettings, practiceKeys.notifications)
export const useSaveWhatsappNumber = () => useSaver(saveWhatsappNumber, practiceKeys.notifications)
export const useDisconnectGoogle = () => useSaver(disconnectGoogle, practiceKeys.notifications)
