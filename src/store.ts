import { configureStore, createAsyncThunk, createSlice } from '@reduxjs/toolkit'
import { useDispatch, useSelector } from 'react-redux'
import type { RailSnapshot } from '../shared/rail.ts'

export const refreshRail = createAsyncThunk('rail/refresh', async () => {
  const response = await fetch('/api/rail', { signal: AbortSignal.timeout(12_000) })
  if (!response.ok) throw new Error('Rail feed unavailable')
  return await response.json() as RailSnapshot
}, {
  condition: (_, { getState }) => !(getState() as RootState).rail.pending,
})

interface RailState {
  snapshot: RailSnapshot | null
  pending: boolean
  failed: boolean
}

const initialState: RailState = { snapshot: null, pending: false, failed: false }
const rail = createSlice({
  name: 'rail',
  initialState,
  reducers: {},
  extraReducers: builder => {
    builder
      .addCase(refreshRail.pending, state => { state.pending = true })
      .addCase(refreshRail.fulfilled, (state, action) => {
        state.snapshot = action.payload
        state.pending = false
        state.failed = false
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
