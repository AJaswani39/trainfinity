import type { BusHistoryUpdate, BusStop } from '../../shared/bus.ts'

export const busPassagePilotRoute = '84'

export interface BusPositionSample {
  vehicleId: string
  at: number
  latitude: number
  longitude: number
}

export interface BusStopPassage {
  stopId: string
  scheduledAt: number
  earliestAt: number
  latestAt: number
}

const maxGapMs = 95_000
const maxScheduleOffsetMs = 30 * 60_000
const metersPerDegree = 111_195

type Point = { x: number; y: number }
const dot = (a: Point, b: Point) => a.x * b.x + a.y * b.y
const cross = (a: Point, b: Point) => a.x * b.y - a.y * b.x
const length = (point: Point) => Math.hypot(point.x, point.y)

export function inferBusStopPassages(
  schedule: BusHistoryUpdate['scheduledCalls'],
  samples: BusPositionSample[],
  stops: Record<string, BusStop>,
): BusStopPassage[] {
  const counts = new Map<string, number>()
  for (const call of schedule) counts.set(call.stopId, (counts.get(call.stopId) ?? 0) + 1)
  const byVehicle = new Map<string, BusPositionSample[]>()
  for (const sample of samples) {
    if (!Number.isFinite(sample.at) || !Number.isFinite(sample.latitude) || !Number.isFinite(sample.longitude)) continue
    const positions = byVehicle.get(sample.vehicleId) ?? []
    positions.push(sample)
    byVehicle.set(sample.vehicleId, positions)
  }
  for (const positions of byVehicle.values()) positions.sort((a, b) => a.at - b.at)

  const passages: BusStopPassage[] = []
  for (let i = 1; i + 1 < schedule.length; i++) {
    const call = schedule[i]
    const scheduledAt = call.arrival
    const stop = stops[call.stopId]
    const previous = stops[schedule[i - 1].stopId]
    const next = stops[schedule[i + 1].stopId]
    if (scheduledAt === null || counts.get(call.stopId) !== 1 || !stop || !previous || !next) continue

    const [, latitude, longitude] = stop
    const longitudeScale = metersPerDegree * Math.cos(latitude * Math.PI / 180)
    const local = (lat: number, lon: number): Point => ({
      x: (lon - longitude) * longitudeScale, y: (lat - latitude) * metersPerDegree,
    })
    const inbound = local(previous[1], previous[2])
    const outbound = local(next[1], next[2])
    const inboundLength = length(inbound)
    const outboundLength = length(outbound)
    // Omit tight stop spacing and turns that don't give a clear through direction.
    if (inboundLength < 40 || outboundLength < 40 || dot(inbound, outbound) >= 0) continue

    let match: BusStopPassage | undefined
    let ambiguous = false
    for (const positions of byVehicle.values()) {
      for (let j = 1; j < positions.length; j++) {
        const before = positions[j - 1]
        const after = positions[j]
        const gap = after.at - before.at
        if (gap <= 0 || gap > maxGapMs || Math.abs(before.at - scheduledAt) > maxScheduleOffsetMs ||
          Math.abs(after.at - scheduledAt) > maxScheduleOffsetMs) continue
        const a = local(before.latitude, before.longitude)
        const b = local(after.latitude, after.longitude)
        if (length(a) > Math.min(250, inboundLength) || length(b) > Math.min(250, outboundLength)) continue
        if (dot(a, inbound) / inboundLength < 12 || dot(b, outbound) / outboundLength < 12) continue
        if (Math.abs(cross(a, inbound)) / inboundLength > 35 || Math.abs(cross(b, outbound)) / outboundLength > 35) continue

        const segment = { x: b.x - a.x, y: b.y - a.y }
        const segmentLength = length(segment)
        if (segmentLength < 24 || segmentLength / (gap / 1000) > 35) continue
        const fraction = -dot(a, segment) / (segmentLength * segmentLength)
        if (fraction <= 0 || fraction >= 1 || Math.abs(cross(a, segment)) / segmentLength > 25) continue
        if (match) ambiguous = true
        else match = { stopId: call.stopId, scheduledAt, earliestAt: before.at, latestAt: after.at }
      }
    }
    if (match && !ambiguous) passages.push(match)
  }
  return passages
}
