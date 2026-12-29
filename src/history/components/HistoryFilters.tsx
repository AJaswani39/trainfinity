import { useContext } from 'react'
import { UnifiedFilters } from '../unifiedFilters.ts'
import { useState, type FormEvent } from 'react'
import { stationKey } from '../../../shared/stationNames.ts'
import { railLines, railStations } from '../../railNetwork.ts'
import { sameFilters } from '../filterState.ts'
import { historyRangeError } from '../../../shared/historyDate.ts'

const stationOptions = [...railStations].sort((a, b) => a.name.localeCompare(b.name))

export type HistoryFilterField =
  | { type: 'mode' }
  | { type: 'line' }
  | { type: 'direction' }
  | { type: 'station' }
  | { type: 'from' }
  | { type: 'to' }
  | { type: 'dateRange' }
  | { type: 'custom'; shared?: boolean; render: (ctx: { filters: Record<string, string>; setFilters: (next: Record<string, string>) => void }) => React.ReactNode }

interface HistoryFiltersProps {
  fields: HistoryFilterField[]
  initialFilters: Record<string, string>
  appliedFilters?: Record<string, string>
  onApply: (filters: Record<string, string>) => void
  showReset?: boolean
  id?: string
  ariaLabel?: string
  className?: string
  unifiedControls?: boolean
}

export function HistoryFilters({ fields, initialFilters, appliedFilters, onApply, showReset = true, className, unifiedControls = false, id, ariaLabel }: HistoryFiltersProps) {
  const shared = useContext(UnifiedFilters)
  const visibleFields = shared && !unifiedControls ? fields.filter(field => !(field.type === 'custom' && field.shared) && !['mode', 'line', 'station', 'direction', 'from', 'to', 'dateRange'].includes(field.type)) : fields
  const startingFilters = appliedFilters ?? initialFilters
  const [filters, setFilters] = useState<Record<string, string>>({ ...startingFilters })
  const [applied, setApplied] = useState<Record<string, string>>({ ...startingFilters })

  const [previousAppliedFilters, setPreviousAppliedFilters] = useState(appliedFilters)
  // Synchronize external changes before committing a render with stale filter values.
  if (previousAppliedFilters !== appliedFilters) {
    setPreviousAppliedFilters(appliedFilters)
    if (appliedFilters) {
      setFilters({ ...appliedFilters })
      setApplied({ ...appliedFilters })
    }
  }

  const isDirty = !sameFilters(applied, filters)
  const rangeError = historyRangeError(filters.from, filters.to)

  const handleApply = (event: FormEvent) => {
    event.preventDefault()
    if (!isDirty || rangeError) return
    onApply({ ...filters })
    setApplied({ ...filters })
  }

  const handleReset = () => setFilters({ ...applied })

  const modeOptions = [
    { value: 'rail', label: 'Rail' },
    { value: 'bus', label: 'Bus' },
  ]
  const directionOptions = [
    { value: 'N', label: 'Northbound' },
    { value: 'S', label: 'Southbound' },
    { value: 'E', label: 'Eastbound' },
    { value: 'W', label: 'Westbound' },
  ]


  if (visibleFields.length === 0) return null

  return (
    <form id={id} aria-label={ariaLabel} className={className} onSubmit={handleApply}>
      {visibleFields.map((field, index) => {
        switch (field.type) {
          case 'mode':
            return (
              <label key={index}>
                Mode
                <select value={filters.mode ?? ''} onChange={event => setFilters({ ...filters, mode: event.target.value, line: '', station: '', direction: '' })}>
                  {unifiedControls && <option value="combined" disabled>Rail + bus (view separately)</option>}
                  {modeOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
              </label>
            )
          case 'line':
            if (filters.mode === 'bus') return <label key={index}>Bus route<input value={filters.line ?? ''} onChange={event => setFilters({ ...filters, line: event.target.value })} /></label>
            return (
              <label key={index}>
                Line / route
                <select value={filters.line ?? ''} onChange={event => setFilters({ ...filters, line: event.target.value })}>
                  <option value="">All</option>
                  {railLines.map(line => <option key={line.code} value={line.code}>{line.name} ({line.code})</option>)}
                </select>
              </label>
            )
          case 'direction':
            if (filters.mode === 'bus') return null
            return (
              <label key={index}>
                Direction
                <select value={filters.direction ?? ''} onChange={event => setFilters({ ...filters, direction: event.target.value })}>
                  <option value="">All</option>
                  {directionOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
              </label>
            )
          case 'station':
            if (filters.mode === 'bus') return <label key={index}>Bus stop ID<input value={filters.station ?? ''} onChange={event => setFilters({ ...filters, station: event.target.value })} /></label>
            return (
              <label key={index}>
                Station / stop
                <select value={filters.station ?? ''} onChange={event => setFilters({ ...filters, station: event.target.value })}>
                  <option value="">All</option>
                  {stationOptions.map(station => <option key={station.id} value={stationKey(station.name)}>{station.name}</option>)}
                </select>
              </label>
            )
          case 'from':
            return (
              <label key={index}>
                From
                <input type="date" value={filters.from ?? ''} max={filters.to || undefined} onChange={event => setFilters({ ...filters, from: event.target.value })} />
              </label>
            )
          case 'to':
            return (
              <label key={index}>
                To
                <input type="date" value={filters.to ?? ''} min={filters.from || undefined} onChange={event => setFilters({ ...filters, to: event.target.value })} />
              </label>
            )
          case 'dateRange':
            return (
              <div key={index} className="filter-date-range">
                <label>
                  From
                  <input type="date" value={filters.from ?? ''} max={filters.to || undefined} onChange={event => setFilters({ ...filters, from: event.target.value })} />
                </label>
                <label>
                  To
                  <input type="date" value={filters.to ?? ''} min={filters.from || undefined} onChange={event => setFilters({ ...filters, to: event.target.value })} />
                </label>
              </div>
            )
          case 'custom':
            return <div key={index} className="filter-custom">{field.render({ filters, setFilters })}</div>
        }
      })}
      {rangeError && <p role="alert">{rangeError}</p>}
      <button className="board-button" type="submit" disabled={!!rangeError}>Apply filters</button>
      {showReset && isDirty && <button className="board-button" type="button" onClick={handleReset}>Reset</button>}
    </form>
  )
}
