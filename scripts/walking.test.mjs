import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assessArrivals, classifyDeparture, defaultWalkFactor, estimateWalk, isWalkingSpeedKmh, isWalkFactor } from '../src/walking.ts'

test('estimates walking distance with the adjustment factor and duration from the selected speed', () => {
  assert.deepEqual(estimateWalk(1000, 0, 4.5, 1.3), { distanceMeters: 1300, durationMs: 1_040_000 })
  assert.deepEqual(estimateWalk(1000, 0, 3, 1), { distanceMeters: 1000, durationMs: 1_200_000 })
  assert.equal(estimateWalk(1000, 0, 5.5, 1.6).distanceMeters, 1600)
  assert.ok(estimateWalk(1000, 0, 3, 1.3).durationMs > estimateWalk(1000, 0, 5.5, 1.3).durationMs)
  assert.equal(defaultWalkFactor, 1.3)
  assert.equal(estimateWalk(-50, -10, 4.5, 1.3).durationMs, 0)
})

test('walking duration includes the location accuracy allowance', () => {
  assert.ok(estimateWalk(1000, 120, 4.5, 1.3).durationMs > estimateWalk(1000, 0, 4.5, 1.3).durationMs)
})

test('validates persisted walking preferences', () => {
  assert.ok(isWalkingSpeedKmh(3) && isWalkingSpeedKmh(4.5) && isWalkingSpeedKmh(5.5))
  assert.equal(isWalkingSpeedKmh(6), false)
  assert.equal(isWalkingSpeedKmh('4.5'), false)
  assert.ok(isWalkFactor(1) && isWalkFactor(1.3) && isWalkFactor(1.6) && isWalkFactor(2))
  assert.equal(isWalkFactor(1.25), false)
})

test('classifies reachability against buffered arrival time', () => {
  const walk = 600_000
  const buffer = 300_000
  const arrival = walk + buffer
  assert.equal(classifyDeparture(walk, buffer, 0, arrival + 600_000), 'Likely reachable')
  assert.equal(classifyDeparture(walk, buffer, 0, arrival + 120_000), 'Tight')
  assert.equal(classifyDeparture(walk, buffer, 0, arrival), 'Tight')
  assert.equal(classifyDeparture(walk, buffer, 0, arrival - 1), 'Unlikely to reach')
})

test('assessment selects the first reachable upcoming departure or reports unverified', () => {
  const walk = 600_000
  const buffer = 300_000
  const arrival = walk + buffer
  assert.deepEqual(assessArrivals(walk, buffer, 0, []), { status: 'Unverified' })
  assert.deepEqual(assessArrivals(walk, buffer, 0, [-1000]), { status: 'Unverified' })
  assert.deepEqual(assessArrivals(walk, buffer, 0, [arrival - 60_000, arrival + 120_000, arrival + 900_000]),
    { status: 'Tight', departureMs: arrival + 120_000 })
  assert.deepEqual(assessArrivals(walk, buffer, 0, [arrival + 900_000, arrival - 60_000]),
    { status: 'Likely reachable', departureMs: arrival + 900_000 })
  assert.deepEqual(assessArrivals(walk, buffer, 0, [arrival - 60_000]),
    { status: 'Unlikely to reach', departureMs: arrival - 60_000 })
})
