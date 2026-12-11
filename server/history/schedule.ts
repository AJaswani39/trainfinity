import { readFileSync } from 'node:fs'
import { reconcileDepartures, scheduledDepartures, departureHorizonMs } from '../../src/departures.ts'
import type { RailSchedule } from '../../src/departures.ts'
import { railStations } from '../../src/railNetwork.ts'
import { stationKey } from '../../shared/stationNames.ts'
import type { RailArrival } from '../../shared/rail.ts'

export interface PublishedSchedule {
  key: string
  serviceDate?: string
  station: string
  line: string
  direction: string
  destination: string
  target: number
  source: 'GTFS' | 'MARTA'
}

export class HistorySchedule {
  private schedule: RailSchedule
  private minute = -1
  private calls = new Map<string, ReturnType<typeof scheduledDepartures>>()

  constructor() {
    this.schedule = JSON.parse(readFileSync(new URL('../../src/data/martaSchedule.json', import.meta.url), 'utf8')) as RailSchedule
  }

  at(now: number, arrivals: RailArrival[]) {
    const minute = Math.floor(now / 60_000) * 60_000
    if (minute !== this.minute) {
      this.calls = new Map(railStations.map(station => [
        stationKey(station.name), scheduledDepartures(this.schedule, station.id, minute),
      ]))
      this.minute = minute
    }

    const grouped = new Map<string, RailArrival[]>()
    for (const row of arrivals) {
      const rows = grouped.get(row.station) ?? []
      rows.push(row)
      grouped.set(row.station, rows)
    }

    const scheduled = new Map<string, PublishedSchedule>()
    const matches = new Map<string, PublishedSchedule>()
    for (const station of new Set([...this.calls.keys(), ...grouped.keys()])) {
      const rows = grouped.get(station) ?? []
      const calls = this.calls.get(station) ?? []
      const feedRows = new Map(rows.filter(row => !row.realtime).map(row => [row.id, row]))
      for (const entry of reconcileDepartures(calls, rows)) {
        const id = entry.prediction ? entry.scheduleMatchId : entry.id
        const target = entry.scheduledArrival
        if (!id || target === undefined) continue
        if (!entry.prediction && (entry.when < now || entry.when > now + departureHorizonMs)) continue
        const call = calls.find(row => row.id === id)
        const published: PublishedSchedule = {
          key: station + '/' + id, station, line: entry.line, direction: entry.direction,
          destination: call?.destination ?? feedRows.get(id)?.destination ?? entry.destination, target,
          source: call ? 'GTFS' : 'MARTA',
          serviceDate: call ? new Date(Number(id.split('/')[1])).toISOString().slice(0, 10) : undefined,
        }
        scheduled.set(published.key, published)
        if (entry.prediction) matches.set(entry.prediction.id, published)
      }
    }
    return { scheduled: [...scheduled.values()], matches }
  }
}
