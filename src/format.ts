import { atlantaZone } from '../shared/atlantaTime.ts'

export const time = new Intl.DateTimeFormat('en-US', {
  timeZone: atlantaZone, weekday: 'short', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
})

export const atlantaDate = new Intl.DateTimeFormat('en-US', {
  timeZone: atlantaZone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
})

export const atlantaDateSeconds = new Intl.DateTimeFormat('en-US', {
  timeZone: atlantaZone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short',
})

export const atlantaTime = new Intl.DateTimeFormat('en-US', {
  timeZone: atlantaZone, hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
})

export const atlantaClock = new Intl.DateTimeFormat('en-US', {
  timeZone: atlantaZone, hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short',
})

export const atlantaFull = new Intl.DateTimeFormat('en-US', {
  timeZone: atlantaZone, month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short',
})

export function minutes(milliseconds: number) {
  return Math.max(0, Math.ceil(milliseconds / 60_000))
}

export function formatMs(ms: number | null) {
  if (ms === null) return '—'
  const mins = Math.round(ms / 60_000)
  return `${mins >= 0 ? '+' : ''}${mins} min`
}

export function formatCountdown(milliseconds: number) {
  const seconds = Math.max(0, Math.ceil(milliseconds / 1000))
  const hours = Math.floor(seconds / 3600)
  const mins = Math.floor((seconds % 3600) / 60)
  const secs = seconds % 60
  return [hours, mins, secs].map(v => String(v).padStart(2, '0')).join(':')
}

export function number(value: number | null) {
  return value === null ? '—' : value.toLocaleString()
}