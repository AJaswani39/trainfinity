import { railLines, routeShapes } from './railNetwork.ts'
import type { Coordinate } from './railNetwork.ts'

const metresPerLatitude = 111_320
const metresPerLongitude = metresPerLatitude * Math.cos(34 * Math.PI / 180)
const matchRadius = 25
const latitudeMargin = matchRadius / metresPerLatitude
const longitudeMargin = matchRadius / metresPerLongitude
const equivalentPathTolerance = 18

// Cache matchRailPath results keyed by quantized line + from + to coordinates.
// Trains often traverse the same line segment repeatedly; quantizing to ~11 m
// (4 decimal places) is well within GPS accuracy and avoids recomputing rail
// geometry projections for identical segment traversals.
const pathCache = new Map<string, ReturnType<typeof matchRailPathUncached> | undefined>()
const pathCacheMax = 256

function quantize(coord: Coordinate): string {
  return coord[0].toFixed(4) + ',' + coord[1].toFixed(4)
}

function cacheKey(line: string, from: Coordinate, to: Coordinate): string {
  return line + '|' + quantize(from) + '|' + quantize(to)
}

function distance(a: Coordinate, b: Coordinate) {
  return Math.hypot((a[1] - b[1]) * metresPerLongitude, (a[0] - b[0]) * metresPerLatitude)
}

function between(a: Coordinate, b: Coordinate, fraction: number): Coordinate {
  return [a[0] + (b[0] - a[0]) * fraction, a[1] + (b[1] - a[1]) * fraction]
}

function measure(points: Coordinate[]) {
  const offsets = [0]
  for (let i = 1; i < points.length; i++) {
    offsets.push(offsets[i - 1] + distance(points[i - 1], points[i]))
  }
  return { points, offsets, length: offsets[offsets.length - 1] }
}

const shapesByLine = new Map<string, ReturnType<typeof measure>[]>(
  railLines.map(({ code }) => [code, routeShapes[code].map(measure)]),
)

function project(position: Coordinate, { points, offsets }: ReturnType<typeof measure>) {
  let best: { point: Coordinate; error: number; offset: number; segment: number } | undefined
  const [latitude, longitude] = position
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]
    const b = points[i]
    // Segments outside this padded rectangle cannot be within the match radius.
    if (latitude < Math.min(a[0], b[0]) - latitudeMargin || latitude > Math.max(a[0], b[0]) + latitudeMargin
      || longitude < Math.min(a[1], b[1]) - longitudeMargin || longitude > Math.max(a[1], b[1]) + longitudeMargin) continue
    const x = (b[1] - a[1]) * metresPerLongitude
    const y = (b[0] - a[0]) * metresPerLatitude
    const lengthSquared = x * x + y * y
    if (!lengthSquared) continue
    const t = ((longitude - a[1]) * metresPerLongitude * x + (latitude - a[0]) * metresPerLatitude * y) / lengthSquared
    const fraction = Math.max(0, Math.min(1, t))
    const point = between(a, b, fraction)
    const error = distance(position, point)
    if (error <= matchRadius && (!best || error < best.error)) {
      best = { point, error, offset: offsets[i - 1] + fraction * Math.sqrt(lengthSquared), segment: i }
    }
  }
  return best
}

function sample(path: ReturnType<typeof measure>, progress: number): Coordinate {
  if (progress <= 0) return path.points[0]
  if (progress >= 1) return path.points[path.points.length - 1]
  const target = progress * path.length
  let low = 1
  let high = path.offsets.length - 1
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (path.offsets[mid] < target) low = mid + 1
    else high = mid
  }
  const start = path.offsets[low - 1]
  return between(path.points[low - 1], path.points[low], (target - start) / (path.offsets[low] - start))
}

export function matchRailPath(line: string, from: Coordinate, to: Coordinate) {
  const key = cacheKey(line, from, to)
  const cached = pathCache.get(key)
  if (cached !== undefined) return cached
  const result = matchRailPathUncached(line, from, to)
  if (pathCache.size >= pathCacheMax) pathCache.clear()
  pathCache.set(key, result)
  return result
}

function matchRailPathUncached(line: string, from: Coordinate, to: Coordinate) {
  const shapes = shapesByLine.get(line)
  const direct = distance(from, to)
  if (!shapes || direct < 25) return undefined

  const candidates: { path: ReturnType<typeof measure>; error: number }[] = []
  for (const shape of shapes) {
    const start = project(from, shape)
    const end = project(to, shape)
    if (!start || !end) continue
    const alongShape = Math.abs(start.offset - end.offset)
    if (alongShape < direct * 0.6 || alongShape + start.error + end.error > direct * 1.35 + 25) continue

    const forward = start.offset <= end.offset
    const first = forward ? start : end
    const last = forward ? end : start
    const interior = shape.points.slice(first.segment, last.segment)
    if (!forward) interior.reverse()
    const path = measure([from, start.point, ...interior, end.point, to])
    candidates.push({ path, error: start.error + end.error })
  }

  candidates.sort((a, b) => a.error - b.error)
  const best = candidates[0]?.path
  if (!best) return undefined
  // Opposite directions and short turns can describe the same physical corridor.
  // Check every vertex on both paths, including bends between regular samples.
  for (const { path } of candidates.slice(1)) {
    const differs = (source: typeof path, other: typeof path) => source.points.some((point, i) => (
      distance(point, sample(other, source.offsets[i] / source.length)) > equivalentPathTolerance
    ))
    if (differs(path, best) || differs(best, path)) return undefined
  }
  return (progress: number) => sample(best, progress)
}
