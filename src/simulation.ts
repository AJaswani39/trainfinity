import { useSyncExternalStore } from 'react'
import { atlantaInstant } from '../shared/atlantaTime.ts'

declare const __SIMULATION_AVAILABLE__: boolean

export interface SimulationClock {
  enabled: boolean
  now: number
}

let state: SimulationClock = { enabled: false, now: 0 }
const listeners = new Set<() => void>()

function publish() {
  for (const listener of listeners) listener()
}

export function isDevelopmentSimulationAvailable() {
  return typeof __SIMULATION_AVAILABLE__ !== 'undefined' && __SIMULATION_AVAILABLE__
}

export function getSimulationNow() {
  return state.enabled ? state.now : Date.now()
}

export function useSimulationClock() {
  return useSyncExternalStore(
    listener => { listeners.add(listener); return () => listeners.delete(listener) },
    () => state,
  )
}

export function enableSimulation(now = Date.now()) {
  if (!isDevelopmentSimulationAvailable()) return
  state = { enabled: true, now }
  publish()
}

export function disableSimulation() {
  state = { enabled: false, now: 0 }
  publish()
}

export function setSimulationNow(now: number) {
  if (!isDevelopmentSimulationAvailable() || !Number.isFinite(now)) return
  state = { enabled: true, now }
  publish()
}

export function advanceSimulation(minutes: 1 | 5 | 15) {
  if (!isDevelopmentSimulationAvailable()) return
  state = { enabled: true, now: (state.enabled ? state.now : Date.now()) + minutes * 60_000 }
  publish()
}

/**
 * @param value a string representing a date and time in the format "YYYY-MM-DDTHH:MM"
 * @returns the corresponding epoch timestamp in milliseconds for the specified date and time in the "America/New_York" timezone, or undefined if the input is invalid or refers to a non-existent wall-clock time during a spring-forward DST transition
 */
export function parseAtlantaDateTime(value: string): number | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value)
  if (!match) return undefined
  const [, year, month, day, hour, minute] = match
  const wallDay = Date.UTC(Number(year), Number(month) - 1, Number(day))
  const date = new Date(wallDay)
  if (date.getUTCFullYear() !== Number(year) || date.getUTCMonth() !== Number(month) - 1 ||
    date.getUTCDate() !== Number(day) || Number(hour) > 23 || Number(minute) > 59) return undefined
  const unique = atlantaInstant(wallDay, (Number(hour) * 3600 + Number(minute) * 60))
  if (unique !== undefined) return unique
  const wall = `${year}-${month}-${day}T${hour}:${minute}`
  const candidates: number[] = []
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  })
  for (let offset = -360; offset <= 360; offset++) {
    const instant = wallDay + (Number(hour) * 3600 + Number(minute) * 60) * 1000
      + offset * 60_000
    const parts = Object.fromEntries(formatter.formatToParts(instant).map(part => [part.type, part.value]))
    if (`${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}` === wall) candidates.push(instant)
  }
  return candidates.length > 0 ? candidates[0] : undefined
}

/**
 * @param now the current epoch timestamp in milliseconds
 * @returns a formatted string representing the current date and time in the "America/New_York" timezone in the format "YYYY-MM-DDTHH:MM"
 */
export function formatAtlantaDateTime(now: number) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now)
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]))
  return `${values.year}-${values.month}-${values.day}T${values.hour}:${values.minute}`
}
