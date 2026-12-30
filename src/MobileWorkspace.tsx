import { useRef, useState } from 'react'
import type { CSSProperties, PointerEvent } from 'react'
import { Clock3, Map, Route, SlidersHorizontal, X } from 'lucide-react'

const tabs = [
  { id: 'map', title: 'Map', icon: Map },
  { id: 'stops', title: 'Departures', icon: Clock3 },
  { id: 'plan', title: 'Plan', icon: Route },
  { id: 'more', title: 'More', icon: SlidersHorizontal },
] as const
export type MobileView = (typeof tabs)[number]['id']

export function MobileDock({ view, onSelect }: { view: MobileView; onSelect: (view: MobileView) => void }) {
  return <nav className="mobile-dock" aria-label="Transit navigation">
    {tabs.map(({ id, title, icon: Icon }) => <button key={id} type="button" id={'mobile-view-' + id}
      aria-controls={id === 'map' ? 'transit-map' : 'transit-sheet'} aria-pressed={id === view} onClick={() => onSelect(id)}>
      <Icon size={19} aria-hidden="true" /><span>{title}</span>
    </button>)}
  </nav>
}

export function MobileSheetHeader({ view, expanded, onExpand, onClose, titleOverride }: {
  view: MobileView; expanded: boolean; onExpand: (value: boolean) => void; onClose: () => void; titleOverride?: string
}) {
  const start = useRef<number | null>(null)
  const skipClick = useRef(false)
  const [drag, setDrag] = useState(0)
  const title = titleOverride ?? (view === 'plan' ? 'Journey planner' : view === 'stops' ? 'Departures' : 'Transit controls')

  function finish(event: PointerEvent<HTMLButtonElement>) {
    if (start.current === null) return
    const distance = event.clientY - start.current
    start.current = null
    setDrag(0)
    if (Math.abs(distance) < 42) return
    skipClick.current = true
    if (distance < 0) onExpand(true)
    else if (expanded) onExpand(false)
    else onClose()
  }

  return <div className="mobile-sheet-header">
    <button type="button" className="mobile-sheet-grip" aria-label={expanded ? 'Reduce panel height' : 'Expand panel'}
      aria-expanded={expanded} style={{ '--grip-offset': drag + 'px' } as CSSProperties}
      onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0) return
        skipClick.current = false
        start.current = event.clientY
        event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onPointerMove={event => {
        if (start.current !== null) setDrag(Math.max(-8, Math.min(8, (event.clientY - start.current) / 8)))
      }}
      onPointerUp={finish}
      onPointerCancel={() => { start.current = null; setDrag(0) }}
      onClick={event => {
        if (!skipClick.current || event.detail === 0) onExpand(!expanded)
        skipClick.current = false
      }}><span /></button>
    <div className="mobile-sheet-title">
      <h2 id="transit-sheet-title">{title}</h2>
      <button type="button" aria-label="Close panel" onClick={onClose}><X size={20} aria-hidden="true" /></button>
    </div>
  </div>
}
