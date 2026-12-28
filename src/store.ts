import { configureStore, createAsyncThunk, createSelector, createSlice } from '@reduxjs/toolkit'
import { useDispatch, useSelector } from 'react-redux'
import type { RailArrival, RailSnapshot, Train } from '../shared/rail.ts'
import { connectionSnapshot } from './connectivity.ts'
import { fetchApi, parseJson } from './transitApi.ts'
import { saveRailSnapshot } from './persistence.ts'
import { registerSelector } from './renderDiagnostics.ts'
import type { WatchedJourney } from './journeys/watchfinity.ts'
import type { RescueAlternative, RescueState } from './journeys/rescuefinity.ts'
import type { DisruptionState, TripDisruption, DisruptionEvent } from './disruptionSimulator.ts'
import { initialDisruptionState } from './disruptionSimulator.ts'

export const refreshRail = createAsyncThunk('rail/refresh', async (_, { signal }) => {
  const epoch = connectionSnapshot().epoch
  const response = await fetchApi('/api/rail', { signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]) })
  const seconds = Number(response.headers.get('X-Rail-Poll-Seconds'))
  const pollSeconds = Number.isSafeInteger(seconds) && seconds >= 1 && seconds <= 86_400 ? seconds : null
  const snapshot = response.ok ? await parseJson<RailSnapshot>(response) : null
  if (snapshot) void saveRailSnapshot(snapshot)
  return { snapshot, pollSeconds, epoch }
}, {
  condition: (_, { getState }) => !(getState() as RootState).rail.pending,
})

interface RailState {
  snapshot: RailSnapshot | null
  pending: boolean
  failed: boolean
  pollSeconds: number
  epoch: number
}

const initialState: RailState = { snapshot: null, pending: false, failed: false, pollSeconds: 30, epoch: 0 }

function shallowEqualRecord(first: Record<string, unknown>, second: Record<string, unknown>): boolean {
  const keys = Object.keys(first)
  return keys.length === Object.keys(second).length
    && keys.every(key => first[key] === second[key])
}

function shareById<T extends { id: string }>(previous: T[] | undefined, next: T[]): T[] {
  if (!previous?.length) return next
  const byId = new Map(previous.map(item => [item.id, item]))
  const shared = next.map(item => {
    const existing = byId.get(item.id)
    return existing && shallowEqualRecord(existing, item) ? existing : item
  })
  return shared.length === previous.length && shared.every((item, index) => item === previous[index])
    ? previous : shared
}

const rail = createSlice({
  name: 'rail',
  initialState,
  reducers: {},
  extraReducers: builder => {
    builder
      .addCase(refreshRail.pending, state => { state.pending = true })
      .addCase(refreshRail.fulfilled, (state, action) => {
        const { snapshot, pollSeconds, epoch } = action.payload
        if (snapshot) {
          if (state.snapshot) {
            snapshot.trains = shareById(state.snapshot.trains, snapshot.trains)
            snapshot.arrivals = shareById(state.snapshot.arrivals, snapshot.arrivals)
          }
          state.snapshot = snapshot
          state.epoch = epoch
        }
        if (pollSeconds !== null) state.pollSeconds = pollSeconds
        state.pending = false
        state.failed = !snapshot
      })
      .addCase(refreshRail.rejected, state => {
        state.pending = false
        state.failed = true
      })
  },
})

const watch = createSlice({
  name: 'watch',
  initialState: null as WatchedJourney | null,
  reducers: {
    watchJourney(_state, action: { payload: WatchedJourney }) { return action.payload },
    refreshWatchedJourney(state, action: { payload: WatchedJourney }) {
      if (state?.signature !== action.payload.signature) return state
      return {
        ...action.payload,
        previousLatestJourneyStart: state.latestJourneyStart !== action.payload.latestJourneyStart
          ? state.latestJourneyStart : action.payload.previousLatestJourneyStart,
        previousDeadlineReason: state.promotionReason !== action.payload.promotionReason
          ? state.promotionReason : action.payload.previousDeadlineReason,
      }
    },
    stopWatching() { return null },
  },
})

export const { watchJourney, refreshWatchedJourney, stopWatching } = watch.actions
interface RescueStoreState {
  state: RescueState
  reason: string
  alternatives: RescueAlternative[]
  searching: boolean
}

const rescue = createSlice({
  name: 'rescue',
  initialState: {
    state: 'NO VIABLE ALTERNATIVE FOUND',
    reason: '',
    alternatives: [],
    searching: false,
  } as RescueStoreState,
  reducers: {
    updateRescue(_state, action: { payload: Partial<RescueStoreState> }) {
      return { state: 'NO VIABLE ALTERNATIVE FOUND', reason: '', alternatives: [], searching: false, ...action.payload }
    },
  },
  extraReducers: builder => {
    builder.addCase(stopWatching, () => ({
      state: 'NO VIABLE ALTERNATIVE FOUND',
      reason: '',
      alternatives: [],
      searching: false,
    }))
  },
})

export const { updateRescue } = rescue.actions
const disruptions = createSlice({
  name: 'disruptions',
  initialState: initialDisruptionState as DisruptionState,
  reducers: {
    setTripDisruption(state, action: { payload: TripDisruption }) {
      const existing = state.trips.findIndex(trip => trip.id === action.payload.id)
      if (existing >= 0) state.trips[existing] = action.payload
      else state.trips.push(action.payload)
    },
    removeTripDisruption(state, action: { payload: string }) {
      state.trips = state.trips.filter(trip => trip.id !== action.payload)
    },
    setStalePredictions(state, action: { payload: boolean }) { state.stalePredictions = action.payload },
    setBackendOffline(state, action: { payload: boolean }) { state.backendOffline = action.payload },
    setAlertExpired(state, action: { payload: boolean }) { state.alertExpired = action.payload },
    resetDisruptions() { return initialDisruptionState },
    addDisruptionEvent(state, action: { payload: DisruptionEvent }) { state.events.push(action.payload) },
  },
})

export const {
  setTripDisruption, removeTripDisruption, setStalePredictions,
  setBackendOffline, setAlertExpired, resetDisruptions, addDisruptionEvent,
} = disruptions.actions
export const store = configureStore({
  reducer: { rail: rail.reducer, watch: watch.reducer, rescue: rescue.reducer, disruptions: disruptions.reducer },
})
type RootState = ReturnType<typeof store.getState>
export const selectRailSnapshot = (state: RootState) => state.rail.snapshot
const emptyTrains: Train[] = []
const emptyArrivals: RailArrival[] = []
export const selectRailTrains = createSelector(selectRailSnapshot, snapshot => snapshot?.trains ?? emptyTrains)
export const selectRailArrivals = createSelector(selectRailSnapshot, snapshot => snapshot?.arrivals ?? emptyArrivals)
export const selectRailPending = (state: RootState) => state.rail.pending
export const selectRailFailed = (state: RootState) => state.rail.failed
export const selectRailPollSeconds = (state: RootState) => state.rail.pollSeconds
export const selectRailEpoch = (state: RootState) => state.rail.epoch
registerSelector('railTrains', selectRailTrains)
registerSelector('railArrivals', selectRailArrivals)
export const useRailSnapshot = () => useSelector(selectRailSnapshot)
export const useRailTrains = () => useSelector(selectRailTrains)
export const useRailArrivals = () => useSelector(selectRailArrivals)
export const useRailPending = () => useSelector(selectRailPending)
export const useRailFailed = () => useSelector(selectRailFailed)
export const useRailPollSeconds = () => useSelector(selectRailPollSeconds)
export const useRailEpoch = () => useSelector(selectRailEpoch)
export const useWatchedJourney = () => useSelector((state: RootState) => state.watch)
export const useRescue = () => useSelector((state: RootState) => state.rescue)
export const useDisruptions = () => useSelector((state: RootState) => state.disruptions)
export const useAppDispatch = useDispatch.withTypes<typeof store.dispatch>()
