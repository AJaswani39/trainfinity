import type { Train } from '../shared/rail.ts'

const endpoint = 'https://developerservices.itsmarta.com:18096/itsmarta/railrealtimearrivals/developerservices/traindata'

interface MartaArrival {
  TRAIN_ID: string
  LINE: string
  DIRECTION: string
  DESTINATION: string
  IS_REALTIME: string
  LATITUDE?: string | null
  LONGITUDE?: string | null
  WAITING_SECONDS?: string | null
  EVENT_TIME?: string | null
  NEXT_ARR?: string | null
  STATION?: string | null
  WAITING_TIME?: string | null
  DELAY?: string | null
}

function isArrival(value: unknown): value is MartaArrival {
  if (!value || typeof value !== 'object') return false
  const row = value as Record<string, unknown>
  return ['TRAIN_ID', 'LINE', 'DIRECTION', 'DESTINATION', 'IS_REALTIME'].every(key => typeof row[key] === 'string')
    && ['LATITUDE', 'LONGITUDE', 'WAITING_SECONDS', 'EVENT_TIME', 'NEXT_ARR', 'STATION', 'WAITING_TIME', 'DELAY']
      .every(key => row[key] == null || typeof row[key] === 'string')
}

export function normalizeArrivals(payload: unknown): Train[] {
  if (!Array.isArray(payload)) throw new Error('Unexpected MARTA response')
  const rows = payload.filter(isArrival)
  if (payload.length && !rows.length) throw new Error('Unrecognized MARTA records')

  const positions = new Map<string, { train: Train; wait: number }>()
  for (const row of rows) {
    const id = row.TRAIN_ID.trim()
    if (!id || row.IS_REALTIME.trim().toLowerCase() !== 'true' || !row.LATITUDE?.trim() || !row.LONGITUDE?.trim()) continue
    const latitude = Number(row.LATITUDE)
    const longitude = Number(row.LONGITUDE)
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) continue
    if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180 || (latitude === 0 && longitude === 0)) continue
    const seconds = row.WAITING_SECONDS?.trim() ? Number(row.WAITING_SECONDS) : NaN
    const wait = Number.isFinite(seconds) ? Math.abs(seconds) : Infinity
    const existing = positions.get(id)
    if (existing && existing.wait <= wait) continue
    positions.set(id, { wait, train: {
      id, latitude, longitude,
      line: row.LINE.trim().toUpperCase(),
      direction: row.DIRECTION.trim().toUpperCase(),
      destination: row.DESTINATION.trim(),
    } })
  }
  return Array.from(positions.values(), ({ train }) => train)
}

export async function fetchMartaTrains(): Promise<Train[]> {
  const key = process.env.MARTA_API_KEY?.trim()
  if (!key) throw new Error('MARTA key is missing')
  const url = new URL(endpoint)
  url.searchParams.set('apiKey', key)
  const response = await fetch(url, {
    headers: { Accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(8_000),
  })
  if (!response.ok) throw new Error('MARTA returned an HTTP error')
  return normalizeArrivals(await response.json())
}
