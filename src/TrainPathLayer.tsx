import { memo, useEffect, useState } from 'react'
import { X } from 'lucide-react'
import { CircleMarker, Pane, Polyline, useMap } from 'react-leaflet'
import { atlantaZone } from '../shared/atlantaTime.ts'
import type { TrainPath } from '../shared/history.ts'
import type { Coordinate } from './railNetwork.ts'
import { fetchApi } from './transitApi.ts'

export type TrainPathRequest = { trainId: string } | { runId: number }

async function loadPath(request: TrainPathRequest, signal?: AbortSignal, before?: number) {
  const params = new URLSearchParams('runId' in request ? { runId: String(request.runId) } : { trainId: request.trainId })
  if (before) params.set('before', String(before))
  const response = await fetchApi('/api/history/path?' + params, { signal })
  if (response.status === 404) return null
  if (!response.ok) throw Error('Train history unavailable')
  const path = await response.json() as TrainPath
  return { ...path, points: path.points.filter(point => point
    && Number.isFinite(point.latitude) && Math.abs(point.latitude) <= 90
    && Number.isFinite(point.longitude) && Math.abs(point.longitude) <= 180
    && Number.isFinite(point.at) && Math.abs(point.at) <= 8.64e15) }
}

const atlantaClock = new Intl.DateTimeFormat('en-US', {
  timeZone: atlantaZone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
})

export default memo(function TrainPathLayer({ request, onClose }: { request: TrainPathRequest; onClose: () => void }) {
  const map = useMap()
  const [path, setPath] = useState<TrainPath | null>()
  const [loadingMore, setLoadingMore] = useState(false)
  const [failed, setFailed] = useState(false)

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
    return () => abort.abort()
  }, [request, map])

  function earlier() {
    if (!path?.next || loadingMore) return
    setLoadingMore(true)
    void loadPath({ runId: path.run.id }, undefined, path.next).then(older => {
      if (older) setPath({ ...older, points: [...older.points, ...path.points] })
    }, () => setFailed(true)).finally(() => setLoadingMore(false))
  }

  const segments: Coordinate[][] = []
  for (const [index, point] of (path?.points ?? []).entries()) {
    const previous = path?.points[index - 1]
    if (!previous || point.at - previous.at > 3 * 60_000) segments.push([])
    segments.at(-1)?.push([point.latitude, point.longitude])
  }
  const isolated = segments.filter(segment => segment.length === 1)
  const latest = segments.at(-1)?.at(-1)

  return (
    <>
      <Pane name="historical-train-path" style={{ zIndex: 530, pointerEvents: 'none' }}>
        <Polyline positions={segments.filter(segment => segment.length > 1)} interactive={false}
          pathOptions={{ className: 'historical-path-line', color: '#f6f8fc', weight: 4, dashArray: '6 7' }} />
        {isolated.map(([point], index) => <CircleMarker key={index} center={point} radius={3} interactive={false}
          pathOptions={{ color: '#f6f8fc', fillOpacity: 1 }} />)}
        {latest && <CircleMarker center={latest} radius={5} interactive={false} pathOptions={{ color: '#64e6d2', fillOpacity: 1 }} />}
      </Pane>
      <div className="leaflet-top leaflet-left">
        <section className="leaflet-control history-path-control" aria-label="Historical train path">
          <div><strong>Recorded train path{path ? ' · ' + path.run.trainId : ''}</strong>
            <button type="button" className="board-button" aria-label="Close historical path" onClick={onClose}><X size={15} /></button>
          </div>
          {failed ? <p>Path unavailable.</p> : path === undefined ? <p>Loading path…</p>
            : !path?.points.length ? <p>No reported coordinates for this run yet.</p>
              : <p>{path.points.length} recorded points · {path.run.serviceDate}<br />
                {atlantaClock.format(path.points[0].at)} – {atlantaClock.format(path.points.at(-1)!.at)}</p>}
          {path?.next && <button type="button" className="board-button" onClick={earlier} disabled={loadingMore}>Earlier positions</button>}
        </section>
      </div>
    </>
  )
})
