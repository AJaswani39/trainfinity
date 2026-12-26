import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { CircleMarker, Polyline, useMap } from 'react-leaflet'
import type { TrainPath } from '../shared/history.ts'
import type { Coordinate } from './railNetwork.ts'
import { fetchJson } from './transitApi.ts'
import { atlantaDate } from './format.ts'

export type TrainPathRequest = { trainId: string } | { runId: number }

const pathCache = new Map<string, Promise<TrainPath | null>>()

async function loadPath(request: TrainPathRequest, signal?: AbortSignal, before?: number) {
  const params = new URLSearchParams('runId' in request ? { runId: String(request.runId) } : { trainId: request.trainId })
  if (before) params.set('before', String(before))
  const url = '/api/history/path?' + params

  let fetchPromise = pathCache.get(url)
  if (!fetchPromise) {
    fetchPromise = (async () => {
      let path: TrainPath
      try {
        path = await fetchJson<TrainPath>(url, { signal: AbortSignal.timeout(45_000) })
      } catch (error) {
        if ((error as Error).message.includes('HTTP 404')) return null
        throw error
      }
      return { ...path, points: path.points.filter(point => point
        && Number.isFinite(point.latitude) && Math.abs(point.latitude) <= 90
        && Number.isFinite(point.longitude) && Math.abs(point.longitude) <= 180
        && Number.isFinite(point.at) && Math.abs(point.at) <= 8.64e15) }
    })()
    pathCache.set(url, fetchPromise)
    fetchPromise.finally(() => pathCache.delete(url))
  }

  const result = await fetchPromise
  if (signal?.aborted) return result
  return result
}

const pane = 'historical-train-path'
const pathStyle = { className: 'historical-path-line', color: '#f6f8fc', weight: 4, dashArray: '6 7' }
const isolatedStyle = { color: '#f6f8fc', fillOpacity: 1 }
const latestStyle = { color: '#64e6d2', fillOpacity: 1 }

export default memo(function TrainPathLayer({ request, onClose }: { request: TrainPathRequest; onClose: () => void }) {
  const map = useMap()
  const [path, setPath] = useState<TrainPath | null>()
  const [loadingMore, setLoadingMore] = useState(false)
  const [failed, setFailed] = useState(false)
  const pagination = useRef<AbortController | null>(null)

  useEffect(() => {
    const abort = new AbortController()
    void loadPath(request, abort.signal).then(result => {
      if (abort.signal.aborted) return
      setPath(result)
      setFailed(false)
      if (result?.points.length) {
        // Give the map plain coordinates so it constructs bounds using its own Leaflet instance.
        map.fitBounds(result.points.map(point => [point.latitude, point.longitude]),
          { padding: [38, 38], maxZoom: 15 })
      }
    }).catch(() => {
      if (!abort.signal.aborted) setFailed(true)
    })
    return () => {
      abort.abort()
      pagination.current?.abort()
      pagination.current = null
    }
  }, [request, map])

  function earlier() {
    if (!path?.next || pagination.current) return
    const abort = new AbortController()
    pagination.current = abort
    setLoadingMore(true)
    void loadPath({ runId: path.run.id }, abort.signal, path.next).then(older => {
      if (!abort.signal.aborted && older) setPath({ ...older, points: [...older.points, ...path.points] })
    }, () => {
      if (!abort.signal.aborted) setFailed(true)
    }).finally(() => {
      if (pagination.current !== abort) return
      pagination.current = null
      setLoadingMore(false)
    })
  }

  const { lines, isolated, latest } = useMemo(() => {
    const segments: Coordinate[][] = []
    const points = path?.points ?? []
    for (const [index, point] of points.entries()) {
      const previous = points[index - 1]
      if (!previous || point.at - previous.at > 3 * 60_000) segments.push([])
      segments.at(-1)?.push([point.latitude, point.longitude])
    }
    return {
      lines: segments.filter(segment => segment.length > 1),
      isolated: segments.filter(segment => segment.length === 1),
      latest: segments.at(-1)?.at(-1),
    }
  }, [path?.points])

  return (
    <>
      {lines.length > 0 && <Polyline pane={pane} positions={lines} interactive={false} pathOptions={pathStyle} />}
      {isolated.map(([point], index) => <CircleMarker pane={pane} key={index} center={point} radius={3} interactive={false}
        pathOptions={isolatedStyle} />)}
      {latest && <CircleMarker pane={pane} center={latest} radius={5} interactive={false} pathOptions={latestStyle} />}
      <div className="leaflet-top leaflet-left">
        <section className="leaflet-control history-path-control" aria-label="Historical train path">
          <div><strong>Recorded train path{path ? ' · ' + path.run.trainId : ''}</strong>
            <button type="button" className="board-button" aria-label="Close historical path" onClick={onClose}><X size={15} /></button>
          </div>
          {failed ? <p>Path unavailable.</p> : path === undefined ? <p>Loading path…</p>
            : !path?.points.length ? <p>No reported coordinates for this run yet.</p>
              : <p>{path.points.length} recorded points · {path.run.serviceDate}<br />
                {atlantaDate.format(path.points[0].at)} – {atlantaDate.format(path.points[path.points.length - 1].at)}</p>}
          {path?.next && <button type="button" className="board-button" onClick={earlier} disabled={loadingMore}>Earlier positions</button>}
        </section>
      </div>
    </>
  )
})
