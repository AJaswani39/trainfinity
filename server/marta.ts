import type { RailArrival, RailData, Train } from '../shared/rail.ts'
import { parseMartaArrival, parseMartaEvent } from '../shared/atlantaTime.ts'
import { stationKey, directionNames } from '../shared/stationNames.ts'

const endpoint = 'https://developerservices.itsmarta.com/mcsmrail/itsmarta/railrealtimearrivals/developerservices/traindata'
const timeoutMs = 8_000

interface MartaArrival {
  TRAIN_ID: string
  LINE: string
  DIRECTION: string
  DESTINATION: string
  IS_REALTIME: string
  LATITUDE?: unknown
  LONGITUDE?: unknown
  WAITING_SECONDS?: unknown
  STATION?: unknown
  EVENT_TIME?: unknown
  NEXT_ARR?: unknown
  DELAY?: unknown
}

function isArrival(value: unknown): value is MartaArrival {
  if (!value || typeof value !== 'object') return false
  const row = value as Record<string, unknown>
  return typeof row.TRAIN_ID === 'string' && typeof row.IS_REALTIME === 'string'
    && ['LINE', 'DIRECTION', 'DESTINATION'].every(key => typeof row[key] === 'string')
}

export function normalizeArrivals(payload: unknown, receivedAt = Date.now()): RailData {
  if (!Array.isArray(payload)) throw new Error('Unexpected MARTA response')
  const rows = payload.filter(isArrival)
  if (payload.length && !rows.length) throw new Error('Unrecognized MARTA records')
  const arrivals = new Map<string, RailArrival>()
  for (const row of rows) {
    const flag = row.IS_REALTIME.trim().toLowerCase()
    if (flag !== 'true' && flag !== 'false') continue
    if (typeof row.STATION !== 'string' || typeof row.EVENT_TIME !== 'string' || typeof row.NEXT_ARR !== 'string') continue
    const station = stationKey(row.STATION)
    const destination = row.DESTINATION.trim()
    const direction = row.DIRECTION.trim().toUpperCase()
    const line = row.LINE.trim().toUpperCase()
    if (!station || !destination || !Object.hasOwn(directionNames, direction) || !line) continue
    const time = parseMartaArrival(row.EVENT_TIME, row.NEXT_ARR, readNumber(row.WAITING_SECONDS), receivedAt)
    if (!time) continue
    const realtime = flag === 'true'
    const trainId = realtime ? row.TRAIN_ID.trim() || null : null
    const id = JSON.stringify([station, line, direction, stationKey(destination), realtime, trainId ?? time.arrivalAt])
    const delay = realtime && typeof row.DELAY === 'string' ? /^T([+-]?\d+)S$/.exec(row.DELAY.trim()) : null
    if ((arrivals.get(id)?.observedAt ?? -Infinity) > time.observedAt) continue
    arrivals.set(id, { id, station, destination, direction, line, trainId, realtime, ...time,
      delaySeconds: delay ? Number(delay[1]) : undefined,
    })
  }
  const realTimeRows = rows.filter(row => row.IS_REALTIME.trim().toLowerCase() === 'true')

  const positions = new Map<string, { train: Train; wait: number }>()
  for (const row of realTimeRows) {
    const id = row.TRAIN_ID.trim()
    if (!id) continue
    const latitude = readNumber(row.LATITUDE)
    const longitude = readNumber(row.LONGITUDE)
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) continue
    if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180 || (latitude === 0 && longitude === 0)) continue
    const seconds = readNumber(row.WAITING_SECONDS)
    const wait = Number.isFinite(seconds) ? Math.abs(seconds) : Infinity
    const existing = positions.get(id)
    if (existing && existing.wait <= wait) continue
    positions.set(id, { wait, train: {
      id, latitude, longitude,
      observedAt: typeof row.EVENT_TIME === 'string' ? parseMartaEvent(row.EVENT_TIME, receivedAt) : undefined,
      line: row.LINE.trim().toUpperCase(),
      direction: row.DIRECTION.trim().toUpperCase(),
      destination: row.DESTINATION.trim(),
    } })
  }
  if (realTimeRows.length && !positions.size && !arrivals.size) throw new Error('MARTA supplied no usable rail data')
  const trains = realTimeRows.length && !positions.size ? null : Array.from(positions.values(), ({ train }) => train)
  return { trains, arrivals: [...arrivals.values()] }
}

function readNumber(value: unknown): number {
  if (typeof value !== 'string' || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim())) return NaN
  return Number(value)
}

export async function fetchMartaRail(): Promise<RailData> {
  const key = process.env.MARTA_API_KEY?.trim()
  if (!key) {
    console.warn('MARTA rail refresh failed: MARTA_API_KEY is missing')
    throw new Error('MARTA key is missing')
  }
  const url = new URL(endpoint)
  url.searchParams.set('apiKey', key)
  const signal = AbortSignal.timeout(timeoutMs)
  const started = Date.now()
  const logFailure = (reason: string) => {
    console.warn('MARTA rail refresh failed: %s (port %s, %d ms)', reason, url.port || '443', Date.now() - started)
  }
  const response = await fetch(url, {
    headers: { Accept: 'application/json' },
    redirect: 'manual',
    signal,
  }).catch((error: unknown) => {
    const cause = error instanceof Error ? error.cause : undefined
    const connectTimeout = typeof cause === 'object' && cause !== null
      && 'code' in cause && cause.code === 'UND_ERR_CONNECT_TIMEOUT'
    logFailure(connectTimeout || signal.aborted ? 'timed out before HTTP response' : 'network failure before HTTP response')
    throw new Error('MARTA connection failed')
  })
  if (!response.ok) {
    const mediaType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
    const bodyType = mediaType === 'text/html' ? 'HTML' : mediaType === 'application/json' ? 'JSON' : 'other body type'
    logFailure('upstream HTTP ' + response.status + ' (' + bodyType + ')')
    await response.body?.cancel().catch(() => undefined)
    throw new Error('MARTA returned an HTTP error')
  }
  const payload: unknown = await response.json().catch((error: unknown) => {
    logFailure(signal.aborted ? 'response body timed out'
      : error instanceof SyntaxError ? 'response was not valid JSON' : 'response body could not be read')
    throw new Error('Invalid MARTA response body')
  })
  try {
    return normalizeArrivals(payload)
  } catch (error) { console.error(error)
    logFailure('JSON contained no usable rail data')
    throw new Error('Invalid MARTA payload', { cause: error })
  }
}
