import { useState, type FormEvent } from 'react'
import { stationKey } from '../../../shared/stationNames.ts'
import { railLines, railStations } from '../../railNetwork.ts'

export type HistoryFilterField =
  | { type: 'mode' }
  | { type: 'line' }
  | { type: 'direction' }
  | { type: 'station' }
  | { type: 'from' }
  | { type: 'to' }
  | { type: 'dateRange' }
  | { type: 'custom'; render: (ctx: { filters: Record<string, string>; setFilters: (next: Record<string, string>) => void }) => React.ReactNode }

interface HistoryFiltersProps {
  fields: HistoryFilterField[]
  initialFilters: Record<string, string>
  appliedFilters?: Record<string, string>
  onApply: (filters: Record<string, string>) => void
  showReset?: boolean
  className?: string
}

export function HistoryFilters({ fields, initialFilters, appliedFilters, onApply, showReset = true, className }: HistoryFiltersProps) {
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

  const isDirty = JSON.stringify(applied) !== JSON.stringify(filters)

  const handleApply = (event: FormEvent) => {
    event.preventDefault()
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
  const stationOptions = [...railStations].sort((first, second) => first.name.localeCompare(second.name))

  return (
    <form className={className} onSubmit={handleApply}>
      {fields.map((field, index) => {
        switch (field.type) {
          case 'mode':
            return (
              <label key={index}>
                Mode
                <select value={filters.mode ?? ''} onChange={event => setFilters({ ...filters, mode: event.target.value })}>
                  {modeOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
              </label>
            )
          case 'line':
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
      <button className="board-button" type="submit">Apply filters</button>
      {showReset && isDirty && <button className="board-button" type="button" onClick={handleReset}>Reset</button>}
    </form>
  )
}
