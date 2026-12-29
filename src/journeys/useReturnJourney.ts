import { usePanelActive } from '../panelActivity.ts'
import { kickPoll } from '../pollfinity.ts'
import { useEffect, useMemo, useState } from 'react'
import { loadJourneyData } from '../railSchedule.ts'
import { useBusCatalog, useBusResource } from '../useBus.ts'
import type { MultimodalResult } from '../../shared/bus.ts'
import { railStations } from '../railNetwork.ts'
import { useRailSnapshot, useRailFailed, useRailEpoch, useDisruptions } from '../store.ts'
import { isDisconnected, useConnectivity } from '../connectivity.ts'
import { useServiceAlerts } from '../useServiceAlerts.ts'
import { useNowTick } from '../useNow.ts'
import { useSimulationClock } from '../simulation.ts'
import { materializeJourneys, journeyEvidence, minuteMs, operatingDay } from './journeyTimetable.ts'
import { returnJourneyPath } from './returnJourneyForm.ts'
import { evaluateReturnJourney } from './returnJourney.ts'
import type { ReturnJourneyRequest } from './returnJourney.ts'

const stations = new Map(railStations.map(station => [station.id, station.name]))
type StaticData = Awaited<ReturnType<typeof loadJourneyData>>

/** Shared evidence and planning for the visible planner and an independently watched trip. */
export function useReturnJourney(request: ReturnJourneyRequest | undefined, buffer: number, enabled = true) {
  const panelActive = usePanelActive()
  const active = enabled && panelActive
  const snapshot = useRailSnapshot()
  const failed = useRailFailed()
  const epoch = useRailEpoch()
  const connection = useConnectivity()
  const disruptions = useDisruptions()
  const simulation = useSimulationClock()
  const { snapshot: alerts } = useServiceAlerts()
  const now = useNowTick(60_000)
  const minute = Math.floor(now / minuteMs) * minuteMs
  const busNeeded = request?.journeyType === 'BUS_ONLY' || request?.journeyType === 'CONNECTING_BUS'
  const catalog = useBusCatalog(active && busNeeded)
  const [data, setData] = useState<StaticData>()
  const [loadFailed, setLoadFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!active || busNeeded) return
    let mounted = true
    void loadJourneyData().then(value => { if (mounted) { setData(value); setLoadFailed(false) } },
      () => { if (mounted) setLoadFailed(true) })
    return () => { mounted = false }
  }, [active, busNeeded, attempt])
  const day = operatingDay(now)
  const timetable = useMemo(() => data ? materializeJourneys(data[1], data[0], stations, day) : undefined, [data, day])
  const railStatus = failed || isDisconnected(connection.status) || connection.epoch !== epoch || disruptions.backendOffline
    ? 'stale' as const : snapshot?.status
  const arrivals = snapshot?.arrivals
  const refreshedAt = snapshot?.lastSuccessfulRefresh
  const evidence = useMemo(() => timetable ? journeyEvidence(timetable, stations, minute,
    railStatus && arrivals && refreshedAt ? { status: railStatus, arrivals, lastSuccessfulRefresh: refreshedAt } : undefined, alerts) : undefined,
  [timetable, minute, railStatus, arrivals, refreshedAt, alerts])
  const path = active && request ? returnJourneyPath(request, buffer,
    simulation.enabled ? { now: minute, disruptions } : undefined) : null
  const planned = useBusResource<MultimodalResult>(path, 30_000)
  const planData = planned?.data
  const planFailed = planned?.failed
  const names = useMemo(() => new Map([...stations,
    ...[...stations].map(([id, name]) => ['rail/' + id, name] as [string, string]),
    ...Object.entries(catalog.data?.stops ?? {}).map(([id, stop]) => ['bus/' + id, stop[0]] as [string, string])]), [catalog.data])
  const evaluation = useMemo(() => active && request && request.originId && request.endpointId && (busNeeded ? !!planData : !!timetable && !!evidence)
    ? evaluateReturnJourney(request, { railTimetable: timetable ?? null, railEvidence: evidence ?? null,
      multimodal: planData, multimodalFailed: planFailed, stationNames: names, walkingDurationsMs: new Map(),
      transferBufferMinutes: buffer, historicalReliability: null }, now) : undefined,
  [active, request, busNeeded, planData, timetable, evidence, planFailed, names, buffer, now])
  return { evaluation, loading: active && (busNeeded ? !!path && !planData && !planFailed : !data && !loadFailed),
    error: busNeeded ? !!planFailed : loadFailed, retry: () => { if (path) kickPoll(path); setAttempt(value => value + 1) }, now }
}
