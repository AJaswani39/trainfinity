export interface BusOpportunity {
  tripId: string
  routeId: string
  destination: string
  direction: string
  stopId: string
  departure: number
}

/** Compare complete published schedules; missing realtime trips remain scheduled, never canceled. */
export function finalBusChanges(schedule: BusOpportunity[], canceled: ReadonlySet<string>) {
  const groups = new Map<string, BusOpportunity[]>()
  for (const call of schedule) {
    const key = JSON.stringify([call.routeId, call.direction, call.destination, call.stopId])
    const group = groups.get(key) ?? []
    group.push(call)
    groups.set(key, group)
  }
  return [...groups.values()].flatMap(calls => {
    calls.sort((a, b) => b.departure - a.departure)
    const original = calls[0]
    // Tied departures retain the final opportunity if any bus remains scheduled.
    const revised = calls.find(call => !canceled.has(call.tripId))
    if (!revised || revised.departure >= original.departure) return []
    const removed = calls.filter(call => call.departure > revised.departure)
    return [{ original, revised, canceledTrips: [...new Set(removed.map(call => call.tripId))] }]
  })
}
