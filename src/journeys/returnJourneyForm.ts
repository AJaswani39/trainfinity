import type { BusCatalog } from '../../shared/bus.ts'
import type { DisruptionState } from '../disruptionSimulator.ts'
import { RETURN_JOURNEY_TYPES } from './returnJourney.ts'
import type { ReturnJourneyRequest, ReturnJourneyType } from './returnJourney.ts'

export interface ReturnJourneyForm {
  originId: string
  destinationId: string
  journeyType: ReturnJourneyType
  busRoute: string
  walkingMinutes: string
}

export function buildReturnJourneyRequest(form: ReturnJourneyForm, names: ReadonlyMap<string, string>,
  catalog?: BusCatalog): ReturnJourneyRequest {
  const busOnly = form.journeyType === 'BUS_ONLY'
  const busNeeded = busOnly || form.journeyType === 'CONNECTING_BUS'
  const name = (id: string, bus: boolean) => bus ? catalog?.stops[id]?.[0] ?? id : names.get(id) ?? id
  return { originId: form.originId, originName: name(form.originId, busOnly), originMode: busOnly ? 'bus' : 'rail',
    endpointId: form.destinationId, endpointName: name(form.destinationId, busNeeded), endpointMode: busNeeded ? 'bus' : 'rail',
    journeyType: form.journeyType,
    segments: [{ originId: form.originId, originName: name(form.originId, busOnly),
      destinationId: form.destinationId, destinationName: name(form.destinationId, busNeeded),
      mode: busOnly ? 'bus' : 'rail', required: true }],
    ...(form.journeyType === 'WALKING' ? { walkingDurationMs: form.walkingMinutes.trim() === ''
      ? undefined : Number(form.walkingMinutes) * 60_000 } : {}),
  }
}

/** Endpoint IDs, never headsigns or a two-hour stop board, drive full-day routing. */
export function returnJourneyPath(request: ReturnJourneyRequest, buffer: number,
  simulation?: { now: number; disruptions: DisruptionState }): string | null {
  if (!request.originId || !request.endpointId || request.originId === request.endpointId && request.originMode === request.endpointMode
    || !['BUS_ONLY', 'CONNECTING_BUS'].includes(request.journeyType)) return null
  const params = new URLSearchParams({ origin: request.originMode + '/' + request.originId,
    destination: request.endpointMode + '/' + request.endpointId, buffer: String(buffer) })
  if (request.journeyType === 'BUS_ONLY') params.set('mode', 'bus-only')
  if (simulation) {
    params.set('simulation', '1')
    params.set('now', String(simulation.now))
    params.set('disruptionState', JSON.stringify(simulation.disruptions))
  }
  return '/api/bus/journeys?' + params
}

export function isReturnJourneyForm(value: unknown): value is ReturnJourneyForm {
  if (!value || typeof value !== 'object') return false
  const form = value as Record<string, unknown>
  return ['originId', 'destinationId', 'busRoute', 'walkingMinutes'].every(key =>
    typeof form[key] === 'string' && form[key].length <= 100)
    && RETURN_JOURNEY_TYPES.includes(form.journeyType as ReturnJourneyType)
}
