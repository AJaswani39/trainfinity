import { useEffect } from 'react'
import { useAppDispatch, refreshWatchedJourney, updateRescue } from '../store.ts'
import type { WatchedJourney } from './watchfinity.ts'
import { useReturnJourney } from './useReturnJourney.ts'
import { updateJourneyWatch } from './journeyWatch.ts'

export function useJourneyWatch(journey: WatchedJourney) {
  const dispatch = useAppDispatch()
  const { evaluation, loading, error } = useReturnJourney(journey.request, journey.bufferMinutes, !!journey.request)
  const signature = journey.signature
  useEffect(() => {
    if (!journey.request) return
    dispatch((dispatch, getState) => {
      const current = getState().watch
      if (current?.signature !== signature) return
      if (evaluation) {
        const update = updateJourneyWatch(current, evaluation)
        dispatch(refreshWatchedJourney(update.journey))
        dispatch(updateRescue({ state: update.state, reason: update.reason, alternatives: update.alternatives }))
      } else {
        dispatch(refreshWatchedJourney({ ...current, liveFresh: false, alertsFresh: false }))
        dispatch(updateRescue({ state: loading ? 'SEARCHING FOR ALTERNATIVES' : 'UNVERIFIED', searching: loading,
          reason: error ? 'Journey refresh unavailable.' : 'Checking current journey evidence.' }))
      }
    })
  }, [dispatch, signature, journey.request, evaluation, loading, error])
}
