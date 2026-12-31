export interface BusOpportunity {
  tripId: string
  routeId: string
  destination: string
  direction: string
  stopId: string
  departure: number
}

interface ArchivedBusTrip {
  tripId: string
  routeId: string
  scheduledCalls: { stopId: string; departure: number | null }[]
}

const opportunityKey = (call: BusOpportunity) => JSON.stringify([call.routeId, call.direction, call.destination, call.stopId])

/** Final boarding opportunities come from the full timetable, never the subset seen in a feed. */
export class BusFinalSchedule {
  private readonly byTrip = new Map<string, BusOpportunity[]>()
  private readonly latest = new Map<string, number>()
  private readonly matched = new WeakMap<ArchivedBusTrip, BusOpportunity[]>()
  private readonly schedule: readonly BusOpportunity[]
  private groups: BusOpportunity[][] | undefined

  constructor(schedule: BusOpportunity[]) {
    this.schedule = schedule
    for (const call of schedule) {
      const calls = this.byTrip.get(call.tripId) ?? []
      calls.push(call)
      this.byTrip.set(call.tripId, calls)
      const key = opportunityKey(call)
      this.latest.set(key, Math.max(this.latest.get(key) ?? -Infinity, call.departure))
    }
  }

  matchedCalls(trip: ArchivedBusTrip): BusOpportunity[] {
    const cached = this.matched.get(trip)
    if (cached) return cached
    const calls = (this.byTrip.get(trip.tripId) ?? []).filter(call => call.routeId === trip.routeId)
    const saved = new Set(trip.scheduledCalls.map(call => JSON.stringify([call.stopId, call.departure])))
    const matched = calls.length > 0 && calls.every(call => saved.has(JSON.stringify([call.stopId, call.departure]))) ? calls : []
    this.matched.set(trip, matched)
    return matched
  }

  isFinalTrip(trip: ArchivedBusTrip, atStop: (stopId: string) => boolean = () => true): boolean {
    return this.matchedCalls(trip).some(call => atStop(call.stopId) && call.departure === this.latest.get(opportunityKey(call)))
  }

  /** Reuse published groups, but evaluate the current cancellation set on every call. */
  changes(canceled: ReadonlySet<string>) {
    if (canceled.size === 0) return []
    this.groups ??= groupedOpportunities(this.schedule)
    return changesFromGroups(this.groups, canceled)
  }
}

function groupedOpportunities(schedule: readonly BusOpportunity[]) {
  const groups = new Map<string, BusOpportunity[]>()
  for (const call of schedule) {
    const key = opportunityKey(call)
    const group = groups.get(key) ?? []
    group.push(call)
    groups.set(key, group)
  }
  return [...groups.values()].map(calls => calls.sort((a, b) => b.departure - a.departure))
}

function changesFromGroups(groups: readonly BusOpportunity[][], canceled: ReadonlySet<string>) {
  return groups.flatMap(calls => {
    const original = calls[0]
    // Tied departures retain the final opportunity if any bus remains scheduled.
    const revised = calls.find(call => !canceled.has(call.tripId))
    if (!revised || revised.departure >= original.departure) return []
    const removed = calls.filter(call => call.departure > revised.departure)
    return [{ original, revised, canceledTrips: [...new Set(removed.map(call => call.tripId))] }]
  })
}

/** Compare complete published schedules; missing realtime trips remain scheduled, never canceled. */
export function finalBusChanges(schedule: BusOpportunity[], canceled: ReadonlySet<string>) {
  if (canceled.size === 0) return []
  return changesFromGroups(groupedOpportunities(schedule), canceled)
}
