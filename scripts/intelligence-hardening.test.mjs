import assert from 'node:assert/strict'
import { test } from 'node:test'
import { clearReportModeFilters, projectReportFilters, sameFilters, trendRangeError } from '../src/history/filterState.ts'
import { historyRangeError, historyServiceDate, validHistoryDate } from '../shared/historyDate.ts'

test('shared report projection preserves supported scope and separates hour/category semantics', () => {
  const initial = { mode: 'rail', line: '', station: '', direction: '', from: '', to: '', latestServiceDay: '1', timeOfDay: '', finalTripsOnly: 'false' }
  const shared = { ...initial, mode: 'bus', line: '84', station: '123', direction: 'N', timeOfDay: 'morning', reliabilityHour: '0', from: '2026-12-01', to: '2026-12-03', latestServiceDay: '' }
  for (const kind of ['delay', 'cancellations', 'promotions', 'predictions', 'reliability', 'trends']) {
    const projected = projectReportFilters(initial, initial, shared, kind)
    assert.equal(projected.mode, 'bus'); assert.equal(projected.line, '84'); assert.equal(projected.station, '123')
    assert.equal(projected.from, '2026-12-01'); assert.equal(projected.latestServiceDay, '')
    assert.equal(projected.finalTripsOnly, 'false')
    if (kind === 'reliability') assert.equal(projected.timeOfDay, '0')
    if (kind === 'trends') assert.equal(projected.timeOfDay, 'morning')
    if (kind !== 'promotions') assert.equal(projected.direction, '')
  }
  assert.equal(projectReportFilters(initial, initial, undefined, 'predictions'), initial)
})

test('changing mode clears incompatible local filters without losing evidence/final-trip choices', () => {
  const initial = { mode: 'rail', destination: '', transferStation: '', incomingRoute: '', connectingRoute: '', transferMode: '', finalTripsOnly: 'false', evidenceQuality: 'all' }
  const selected = { ...initial, destination: 'AIRPORT', transferStation: 'FIVE POINTS', incomingRoute: 'RED', connectingRoute: 'BLUE', transferMode: 'rail-to-rail', evidenceQuality: 'observed', finalTripsOnly: 'true' }
  const bus = clearReportModeFilters(selected, initial, 'bus')
  for (const key of ['destination', 'transferStation', 'incomingRoute', 'connectingRoute', 'transferMode']) assert.equal(bus[key], '')
  assert.equal(bus.evidenceQuality, 'observed'); assert.equal(bus.finalTripsOnly, 'true')
  assert.equal(clearReportModeFilters(bus, initial, 'rail').incomingRoute, '')
  assert.equal(clearReportModeFilters(selected, initial, 'rail'), selected)
  assert.ok(sameFilters({ mode: 'rail', line: '' }, { line: '', mode: 'rail' }))
  assert.ok(!sameFilters({ line: 'RED' }, { line: 'GOLD' }))
})

test('calendar boundaries are validated without normalizing invalid dates or service-day labels', () => {
  assert.ok(validHistoryDate('2028-02-29')); assert.ok(!validHistoryDate('2026-02-29'))
  assert.ok(!validHistoryDate('2026-02-30')); assert.ok(!validHistoryDate('2026-13-01'))
  assert.ok(!validHistoryDate('2026-12-01junk'))
  assert.equal(historyRangeError('2026-12-01', '2026-12-01'), undefined)
  assert.ok(historyRangeError('2026-12-03', '2026-12-01'))
  assert.equal(historyRangeError('2026-12-01', ''), undefined)
  assert.ok(trendRangeError({ from: '2026-12-01', to: '' }))
  assert.equal(trendRangeError({ from: '2026-01-01', to: '2026-03-31' }), undefined)
  assert.ok(trendRangeError({ from: '2026-01-01', to: '2026-04-01' }))
})

test('Atlanta history days roll at 03:00 and preserve the existing DST rules', () => {
  for (const [time, day] of [
    ['2026-12-29T07:59:59Z', '2026-12-28'], ['2026-12-29T08:00:00Z', '2026-12-29'],
    ['2026-07-29T06:59:59Z', '2026-07-28'], ['2026-07-29T07:00:00Z', '2026-07-29'],
    ['2026-11-01T05:30:00Z', '2026-10-31'], ['2026-11-01T06:30:00Z', '2026-10-31'],
    ['2026-03-08T06:59:59Z', '2026-03-07'], ['2026-03-08T07:00:00Z', '2026-03-08'],
    ['2026-11-01T07:59:59Z', '2026-10-31'], ['2026-11-01T08:00:00Z', '2026-11-01'],
  ]) assert.equal(historyServiceDate(Date.parse(time)), day, time)
})
