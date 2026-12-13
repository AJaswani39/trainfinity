import { configureStore, createAsyncThunk, createSlice } from '@reduxjs/toolkit'
import { useDispatch, useSelector } from 'react-redux'
import type { RailSnapshot } from '../shared/rail.ts'
import { connectionSnapshot } from './connectivity.ts'
import { fetchApi } from './transitApi.ts'

export const refreshRail = createAsyncThunk('rail/refresh', async (_, { signal }) => {
  const epoch = connectionSnapshot().epoch
  const response = await fetchApi('/api/rail', { signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]) })
  const seconds = Number(response.headers.get('X-Rail-Poll-Seconds'))
  const pollSeconds = Number.isSafeInteger(seconds) && seconds >= 1 && seconds <= 86_400 ? seconds : null
  const snapshot = response.ok ? await response.json() as RailSnapshot : null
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

export const store = configureStore({ reducer: { rail: rail.reducer } })
type RootState = ReturnType<typeof store.getState>
export const useRail = () => useSelector((state: RootState) => state.rail)
export const useAppDispatch = useDispatch.withTypes<typeof store.dispatch>()
