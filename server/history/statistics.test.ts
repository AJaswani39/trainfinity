import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  descriptiveStats,
  percentile,
  wilsonInterval,
  onTimeRate,
  evidenceSufficiency,
  standardError,
} from './statistics.ts'

test('empty sample', () => {
  const d = descriptiveStats([])
  assert.equal(d.count, 0)
  assert.equal(d.mean, null)
  assert.equal(d.median, null)
})

test('single observation', () => {
  const d = descriptiveStats([5])
  assert.equal(d.count, 1)
  assert.equal(d.mean, 5)
  assert.equal(d.median, 5)
  assert.equal(d.sampleStdDev, null)
  assert.equal(d.variance, null)
})

test('known values', () => {
  const d = descriptiveStats([1, 2, 3, 4, 5])
  assert.equal(d.mean, 3)
  assert.equal(d.median, 3)
  assert.equal(d.min, 1)
  assert.equal(d.max, 5)
  assert.ok(Math.abs((d.sampleStdDev ?? 0) - Math.sqrt(2.5)) < 1e-9)
  assert.equal(d.p25, 2)
  assert.equal(d.p75, 4)
})

test('percentile linear', () => {
  assert.equal(percentile([1, 2, 3, 4], 0.5), 2.5)
})

test('wilson interval bounds', () => {
  const w = wilsonInterval(50, 100)
  assert.ok(w !== null)
  assert.ok(w!.lower > 0 && w!.upper < 1)
})

test('on-time rate', () => {
  assert.equal(onTimeRate([0, 1000, -1000, 100000], 60000), 0.75)
})

test('sufficiency none', () => {
  assert.equal(evidenceSufficiency({ uniqueEvents: 0, distinctDays: 0, coveragePct: null, minUniqueEvents: 10, minDistinctDays: 3, minCoveragePct: 50 }), 'none')
})

test('standard error', () => {
  const se = standardError([1, 2, 3, 4, 5])
  assert.ok(se !== null && se > 0)
})
