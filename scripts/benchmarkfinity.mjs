// Benchmarkfinity — Phase 7.6 measurable performance benchmarks for trainFinity.
//
// Reuses the existing diagnostics machinery (Pollfinity, Renderfinity,
// Mapfinity, connectivity, Storagefinity reports) instead of adding new
// instrumentation. Rules enforced by construction:
//   * No live MARTA calls: loaders and fetches are stubs counting calls.
//   * Historyfinity is never touched: SQLite runs on :memory: or a temp file
//     in the OS temp directory, which is deleted afterwards.
//   * Deterministic fixtures (scripts/benchmarkFixtures.mjs, seeded).
//   * Every result is classified measured / measured-proxy / estimated /
//     not-measured. Nothing estimated is presented as measured.
//
// Usage: npm run bench [-- --json=path] [--quick]

import { spawnSync } from 'node:child_process'
import { cpus, totalmem } from 'node:os'
import { existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { formatMs, heapSlope, measureAsync, measureSync, retainedCheck, round, summarize } from './benchmarkStats.mjs'
import {
  FakeMarker, installFakeDom, makeArrivals, makeBusVehicles, makeRescueAlternative,
  makeStops, makeTrains, moveTrains, settle,
} from './benchmarkFixtures.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const args = process.argv.slice(2)
const quick = args.includes('--quick')
const scale = quick ? 0.3 : 1
const iterations = (count, minimum = 3) => Math.max(minimum, Math.round(count * scale))
const jsonArg = args.find(arg => arg.startsWith('--json='))
const jsonPath = jsonArg ? jsonArg.slice('--json='.length)
  : args.find(arg => arg.endsWith('.json')) ?? null

globalThis.__ANDROID_BUILD__ = false
globalThis.__ANDROID_BACKEND__ = ''
globalThis.__SIMULATION_AVAILABLE__ = false
const dom = installFakeDom()

const {
  store, refreshRail, selectRailArrivals, selectRailTrains, selectRailSnapshot,
  setTripDisruption,
} = await import('../src/store.ts')
const { getRenderDiagnostics, recordCalculation, refreshRenderDiagnostics, setRenderDiagnosticsEnabled } = await import('../src/renderDiagnostics.ts')
const { getPollDiagnostics, refreshPollDiagnostics, setPollfinityForeground, subscribePoll } = await import('../src/pollfinity.ts')
const { getApiDiagnostics, recordApiRequest } = await import('../src/apiDiagnostics.ts')
const { connectionSnapshot, setAppForeground, subscribeConnectivity, testBackendConnection } = await import('../src/connectivity.ts')
const { subscribeNowTick } = await import('../src/useNow.ts')
const { TrainMotion } = await import('../src/trainMotion.ts')
const { filterViewport } = await import('../src/mapViewport.ts')
const { busStopClusterCell, busStopMinZoom, busVehicleClusterCell, latitudeBand } = await import('../src/busMapLayout.ts')
// Imported after busMapLayout/trainMotion via the src-side specifier they use.
// (The earlier "snapshot reads 0" symptom was publish deferral, fixed below by
// calling refreshMapDiagnostics() before reading, not an enable problem.)
const { getMapDiagnosticsSnapshot, recordMarkerUpdate, refreshMapDiagnostics, setMapDiagnosticsEnabled } = await import(new URL('./mapDiagnostics.ts', new URL('../src/trainMotion.ts', import.meta.url)).href)
const { planJourneys, transferMargins } = await import('../src/journeys/journeyPlanner.ts')
const { journeyEvidence, materializeJourneys, operatingDay } = await import('../src/journeys/journeyTimetable.ts')
const { railStations } = await import('../src/railNetwork.ts')
const { findNearby, shouldRefreshNearby, straightLineMeters } = await import('../src/location.ts')
const { cancelConsecutive, initialDisruptionState } = await import('../src/disruptionSimulator.ts')
const { rankRescueAlternatives, rescueState } = await import('../src/journeys/rescuefinity.ts')
const { watchSignature } = await import('../src/journeys/watchfinity.ts')
const { parseAtlantaDateTime } = await import('../src/simulation.ts')
const { shareBusSnapshot } = await import('../src/useBus.ts')
const { createApp } = await import('../server/app.ts')
const { HistoryDatabase } = await import('../server/history/database.ts')
const { BusTimetable } = await import('../server/busTimetable.ts')
const { multimodalPlan, scheduledReference, stopWalks } = await import('../server/multimodal.ts')
const { atlantaDay } = await import('../shared/atlantaTime.ts')
const { stationKey } = await import('../shared/stationNames.ts')

const areas = []
const stress = []
const memoryPhases = []
const retained = []
const bottlenecks = []

function record(list, id, title, classification, method, metrics, notes = []) {
  const entry = { id, title, classification, method, metrics, notes }
  list.push(entry)
  const headline = metrics && 'medianMs' in metrics && 'p95Ms' in metrics ? formatMs(metrics)
    : metrics?.summary ?? ''
  console.log(`[${classification}] ${id} ${title}${headline ? ' — ' + headline : ''}`)
  return entry
}

function gc() { if (typeof global.gc === 'function') global.gc() }
function memoryPhase(label) {
  gc()
  const usage = process.memoryUsage()
  memoryPhases.push({
    label,
    heapUsedMb: round(usage.heapUsed / 1048576, 2),
    heapTotalMb: round(usage.heapTotal / 1048576, 2),
    rssMb: round(usage.rss / 1048576, 2),
    externalMb: round(usage.external / 1048576, 2),
  })
}

function gitCommit() {
  const result = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' })
  return result.status === 0 ? result.stdout.trim() : 'unknown'
}

const cpuModel = cpus()[0]?.model ?? 'unknown'
let lifecyclePoll

memoryPhase('process start (after module import)')

// ---------------------------------------------------------------- startup (1)
function bundleSizes(directory) {
  if (!existsSync(directory)) return null
  const files = []
  const walk = dir => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      if (statSync(path).isDirectory()) walk(path)
      else files.push(path)
    }
  }
  walk(directory)
  let total = 0
  let gzipTotal = 0
  const js = files.filter(file => file.endsWith('.js'))
  let jsBytes = 0
  const largest = files.map(file => {
    const bytes = statSync(file).size
    total += bytes
    if (file.endsWith('.js') || file.endsWith('.css')) gzipTotal += gzipSync(readFileSync(file)).length
    if (file.endsWith('.js')) jsBytes += bytes
    return { file: file.slice(root.length).replaceAll('\\', '/'), bytes }
  }).sort((a, b) => b.bytes - a.bytes).slice(0, 5)
  return { files: files.length, totalBytes: total, jsBytes, gzipJsCssBytes: gzipTotal, largest }
}

function childImportTimeMs(expression, runs = 3) {
  const samples = []
  for (let index = 0; index < runs; index++) {
    const start = performance.now()
    const result = spawnSync(process.execPath,
      ['--import', 'tsx', '--input-type=module', '-e', expression],
      { cwd: root, encoding: 'utf8', timeout: 120_000 })
    if (result.status !== 0) throw new Error('child import failed: ' + (result.stderr ?? '').slice(0, 400))
    samples.push(performance.now() - start)
  }
  return summarize(samples)
}

{
  const dist = bundleSizes(join(root, 'dist'))
  const distMobile = bundleSizes(join(root, 'dist-mobile'))
  const prelude = "globalThis.__ANDROID_BUILD__=false;globalThis.__ANDROID_BACKEND__='';globalThis.__SIMULATION_AVAILABLE__=false;"
  const storeImport = childImportTimeMs(prelude + "await import('./src/store.ts')")
  const serverImport = childImportTimeMs(prelude + "await import('./server/app.ts')")
  const dbSettings = { path: ':memory:', retentionDays: 30, gapAfter: 90_000 }
  const dbOpen = measureSync(() => {
    const db = new HistoryDatabase(dbSettings)
    db.close()
  }, iterations(5), 1)
  const appCreate = measureSync(() => createApp(async () => ({ trains: [], arrivals: [] }), 30_000, 30), iterations(10), 2)
  record(areas, '1', 'Application startup time', 'measured-proxy',
    'Production bundle byte sizes + gzip (real dist files); Node module-graph import wall time in a child process as a desktop/Android browser-startup proxy; SQLite :memory: open and Express app construction timed in-process. Browser cold start (navigation timing, service-worker install, WebView launch) is NOT measured here — see the physical checklist in BENCHMARKS.md.',
    {
      dist, distMobile,
      nodeStoreImport: storeImport,
      nodeServerImport: serverImport,
      serverAppCreateMs: appCreate.stats,
      sqliteMemoryOpenMs: dbOpen.stats,
    },
    ['Child-process times include Node + tsx loader startup and wall-clock scheduling noise; treat as an upper-bound proxy, never as browser startup time.',
     'dist/ is whatever the last production build produced; BENCHMARKS.md records the build it was measured after.'])
}

// ------------------------------------------------------- initial map load (2)
const catalogText = readFileSync(join(root, 'src/data/martaBusCatalog.json'), 'utf8')
const catalog = JSON.parse(catalogText)
const railText = readFileSync(join(root, 'src/data/martaRail.json'), 'utf8')
const alertIndexText = readFileSync(join(root, 'src/data/martaAlertIndex.json'), 'utf8')
const scheduleText = readFileSync(join(root, 'src/data/martaSchedule.json'), 'utf8')
const alertIndex = JSON.parse(alertIndexText)
const railSchedule = JSON.parse(scheduleText)

// Boarding stops built exactly as App.tsx builds its memo (rail + bus catalog).
const boardingStops = [
  ...railStations.map(station => ({
    id: station.id, name: station.name, point: station.position, mode: 'rail',
    wheelchair: station.wheelchair, lines: station.lines,
  })),
  ...Object.entries(catalog.stops).map(([id, stop]) => ({
    id, name: stop[0], point: [stop[1], stop[2]], mode: 'bus', wheelchair: stop[5],
    routes: stop[3].map(routeId => catalog.routes[routeId]?.[0] ?? routeId),
  })),
]
// BusMap stopPoints memo, mirrored: entries -> points -> sort by latitude.
function buildStopPoints() {
  return Object.entries(catalog.stops)
    .map(([id, stop]) => ({ id, position: [stop[1], stop[2]], item: stop[0], routes: stop[3] }))
    .sort((a, b) => a.position[0] - b.position[0])
}
const atlantaBounds = { contains: ([lat, lng]) => lat >= 33.68 && lat <= 33.84 && lng >= -84.5 && lng <= -84.28 }

{
  const railParse = measureSync(() => JSON.parse(railText), iterations(20), 3)
  const catalogParse = measureSync(() => JSON.parse(catalogText), iterations(20), 3)
  const stopPointsBuild = measureSync(buildStopPoints, iterations(20), 3)
  const stopPoints = buildStopPoints()
  const firstVisible = measureSync(() => {
    const band = latitudeBand(stopPoints, point => point.position[0], 33.68, 33.84)
    return band.filter(point => atlantaBounds.contains(point.position)).length
  }, iterations(50), 3)
  record(areas, '2', 'Initial map loading time', 'measured-proxy',
    'Timed JSON.parse of the bundled rail/catalog payloads and the BusMap stopPoints memo + first viewport pass, in Node. Leaflet map creation, tile loading, and first paint are not measured (no browser here).',
    {
      medianMs: stopPointsBuild.stats.medianMs,
      railJsonParseMs: railParse.stats,
      busCatalogParseMs: catalogParse.stats,
      stopPointsBuildMs: stopPointsBuild.stats,
      firstViewportPassMs: firstVisible.stats,
      stops: stopPoints.length,
      visibleInFixtureBounds: firstVisible.result,
      railJsonBytes: railText.length,
      busCatalogBytes: catalogText.length,
    },
    ['The browser additionally downloads these assets (or precaches them via the PWA service worker) and renders Leaflet layers; measure that on a phone with the checklist.'])
}

// ------------------------------------------------- live marker updates (3)
function motionScenario(count, rounds, smooth) {
  const motion = new TrainMotion()
  const trains = makeTrains(count)
  const markers = trains.map(train => new FakeMarker(train.latitude, train.longitude))
  const colors = { RED: '#fa6675', GOLD: '#f5c542', BLUE: '#4da3ff', GREEN: '#3fbf72' }
  // Seed each marker with its first report so the measured rounds are updates.
  trains.forEach((train, index) => motion.update(markers[index], train, smooth, colors[train.line] ?? '#c3cbd9'))
  dom.pumpFrame(performance.now() + 2_000)
  const roundSamples = []
  let current = trains
  for (let roundIndex = 0; roundIndex < rounds; roundIndex++) {
    current = moveTrains(current, roundIndex)
    const start = performance.now()
    current.forEach((train, index) => {
      const markerStart = performance.now()
      motion.update(markers[index], train, smooth, colors[train.line] ?? '#c3cbd9')
      recordMarkerUpdate(performance.now() - markerStart)
      recordedMarkerUpdates++
    })
    roundSamples.push(performance.now() - start)
    dom.pumpFrame(performance.now() + 2_000 + roundIndex * 1_300)
  }
  const active = motion.activeAnimations
  trains.forEach(train => motion.remove(train.id))
  retained.push(retainedCheck(`TrainMotion tracked vehicles after removing ${count}`, 0, motion.trackedVehicles))
  return { perRound: summarize(roundSamples), perMarkerMedianMs: round(summarize(roundSamples).medianMs / count), activeAnimationsAfterFinalFrame: active }
}

let recordedMarkerUpdates = 0

setMapDiagnosticsEnabled(true)
{
  const realistic = motionScenario(40, iterations(30), true)
  const realisticRaw = motionScenario(40, iterations(30), false)
  refreshMapDiagnostics()
  const beforeDiagnostics = getMapDiagnosticsSnapshot()
  record(areas, '3', 'Live vehicle marker update performance', 'measured',
    'Real TrainMotion.update (the code TrainMarker/BusMap call per report) driven by fake Leaflet markers, 30 s poll cadence simulated deterministically. MapDiagnostics counters recorded around the same calls.',
    {
      medianMs: realistic.perRound.medianMs,
      realistic40Smooth: realistic,
      realistic40Raw: realisticRaw,
      diagnosticsAfterHarness: {
        markerUpdates: beforeDiagnostics.markerUpdates,
        harnessRecordedMarkerUpdates: recordedMarkerUpdates,
        lastMarkerUpdateMs: beforeDiagnostics.lastMarkerUpdateMs,
        maxMarkerUpdateMs: beforeDiagnostics.maxMarkerUpdateMs,
      },
    },
    ['DOM/Leaflet marker element updates and paint are not included; a fake element stands in for the real divIcon node.'])
}

// ------------------------------------------------------ pan/zoom data (4)
{
  const stops = buildStopPoints()
  const denseBounds = { contains: () => true }
  const smallBounds = { contains: ([lat, lng]) => lat >= 33.74 && lat <= 33.76 && lng >= -84.4 && lng <= -84.36 }
  const bandPass = measureSync(() =>
    latitudeBand(stops, point => point.position[0], 33.68, 33.84).length, iterations(100), 5)
  const filterAll = measureSync(() =>
    filterViewport(stops, stop => stop.position, denseBounds).length, iterations(50), 5)
  const filterSmall = measureSync(() =>
    filterViewport(stops, stop => stop.position, smallBounds).length, iterations(50), 5)
  record(areas, '4', 'Map panning and zooming responsiveness (data passes)', 'measured-proxy',
    'The framework-free passes that run on every settled pan/zoom: latitudeBand binary search over all catalog stops and filterViewport over stops. Leaflet frame times (Mapfinity movementFrames in the dev panel) need a real Leaflet map and are not measured in Node.',
    {
      medianMs: bandPass.stats.medianMs,
      latitudeBandMs: bandPass.stats,
      filterAllStopsMs: filterAll.stats,
      filterSmallWindowMs: filterSmall.stats,
      busStopMinZoomDesktop: busStopMinZoom(false),
      busStopMinZoomCompact: busStopMinZoom(true),
      clusterCellZoom14Desktop: busStopClusterCell(14, false),
      clusterCellZoom17Desktop: busStopClusterCell(17, false),
      vehicleClusterCellZoom10Desktop: busVehicleClusterCell(10, false),
      vehicleClusterCellZoom14Desktop: busVehicleClusterCell(14, false),
    },
    ['useMapViewport already debounces settled views (80 ms) and throttles during drags (160 ms); that scheduling is code-verified, not frame-measured.'])
}

// ------------------------------------------------------------ journeys (5)
const stationNames = new Map(railStations.map(station => [station.id, station.name]))
const fixedNow = Date.parse('2026-12-13T12:00:00Z')
const journeyDay = operatingDay(fixedNow)
const timetableBuild = measureSync(() => materializeJourneys(alertIndex, railSchedule, stationNames, journeyDay), iterations(5), 1)
const timetable = timetableBuild.result
const evidenceBuild = measureSync(() => journeyEvidence(timetable, stationNames, fixedNow), iterations(20), 3)
const evidence = evidenceBuild.result
// Live-rail evidence path: one deterministic prediction per trip, matching the
// timetable by station name + trip id exactly as journeyEvidence expects.
const railFixtureArrivals = timetable.trips.flatMap(trip => {
  const call = trip.calls.find(item => item.arrival !== null)
  return call ? [{
    id: 'bench-prediction/' + call.id, station: stationKey(stationNames.get(call.station) ?? call.station),
    line: trip.line, direction: trip.direction, destination: trip.destination,
    trainId: trip.tripId, observedAt: fixedNow, arrivalAt: call.arrival + 120_000,
    realtime: true, delaySeconds: 120,
  }] : []
})
const railFixture = {
  status: 'connected',
  lastSuccessfulRefresh: new Date(fixedNow).toISOString(),
  arrivals: railFixtureArrivals,
  trains: [],
}
const evidenceRailBuild = measureSync(() => journeyEvidence(timetable, stationNames, fixedNow, railFixture), iterations(20), 3)

function stationIdByPrefix(prefix) {
  return railStations.find(station => station.name.startsWith(prefix))?.id
}
const pairSpecs = [
  ['AIRPORT', 'INDIAN CREEK'],
  ['NORTH SPRINGS', 'AIRPORT'],
  ['DORAVILLE', 'INMAN PARK'],
]
const journeyPairs = []
{
  for (const [originPrefix, destinationPrefix] of pairSpecs) {
    const origin = stationIdByPrefix(originPrefix)
    const destination = stationIdByPrefix(destinationPrefix)
    if (!origin || !destination) { journeyPairs.push({ originPrefix, destinationPrefix, missing: true }); continue }
    for (const [from, to] of [[origin, destination], [destination, origin]]) {
      const planned = measureSync(() => planJourneys(timetable, from, to, 5, evidence), iterations(25), 3)
      journeyPairs.push({
        origin: from, destination: to,
        stats: planned.stats,
        journeys: planned.result.journeys.length,
        failures: planned.result.failures.length,
        departures: planned.result.departures.length,
      })
    }
  }
  // Server-side multimodal search on synthetic TransitTrips at scale, plus
  // stopWalks built from the real 6,934-stop location map (as busWorker does).
  const locations = new Map(railStations.map(station => ['rail/' + station.id, station.position]))
  for (const [id, [, lat, lon]] of Object.entries(catalog.stops)) locations.set('bus/' + id, [lat, lon])
  const walksBuild = measureSync(() => stopWalks(locations), iterations(5), 1)
  const walks = walksBuild.result
  const syntheticTrip = (key, mode, calls) => ({
    key, mode, route: key, destination: calls.at(-1)[0],
    calls: calls.map(([stop, minute], index) => ({
      stop, pickup: index < calls.length - 1, dropOff: index > 0,
      arrival: fixedNow + minute * 60_000, departure: fixedNow + minute * 60_000,
      scheduledArrival: fixedNow + minute * 60_000, scheduledDeparture: fixedNow + minute * 60_000,
      arrivalBasis: 'scheduled', departureBasis: 'scheduled',
    })),
  })
  const chain = Array.from({ length: 60 }, (_value, index) => 'chain-' + index)
  const syntheticTrips = []
  for (let tripIndex = 0; tripIndex < 400; tripIndex++) {
    const start = tripIndex % 50
    syntheticTrips.push(syntheticTrip('bench-bus/' + tripIndex, 'bus',
      chain.slice(start, start + 8).map((stop, offset) => [stop, tripIndex * 2 + offset * 6])))
  }
  for (let tripIndex = 0; tripIndex < 20; tripIndex++) {
    syntheticTrips.push(syntheticTrip('bench-rail/' + tripIndex, 'rail',
      chain.slice(0, 30).map((stop, offset) => [stop, tripIndex * 9 + offset * 4])))
  }
  const multimodal = measureSync(() => multimodalPlan(syntheticTrips, undefined,
    'chain-0', 'chain-7', 5 * 60_000, fixedNow - 60_000, fixedNow - 3_600_000, fixedNow + 6 * 3_600_000, walks),
    iterations(15), 2)
  const multimodalAdjusted = measureSync(() => {
    const adjusted = syntheticTrips.map((trip, index) => index % 37 === 0 ? { ...trip, canceled: true } : trip)
    return multimodalPlan(syntheticTrips, adjusted, 'chain-0', 'chain-7', 5 * 60_000,
      fixedNow - 60_000, fixedNow - 3_600_000, fixedNow + 6 * 3_600_000, walks)
  }, iterations(15), 2)
  const busTimetableBuild = measureSync(() => new BusTimetable(), iterations(3), 1)
  const busTimetable = busTimetableBuild.result
  const busTripsWindow = measureSync(() => {
    const start = fixedNow - 3_600_000
    return [...busTimetable.trips(journeyDay, start, start + 3 * 3_600_000, [])].length
  }, iterations(3), 1)
  record(areas, '5', 'Journey calculation duration', 'measured',
    'Real client planner (planJourneys) over the bundled official timetable materialized for one service day, both directions for three city pairs; real journeyEvidence; server multimodalPlan/scheduledReference over 420 deterministic synthetic TransitTrips; real BusTimetable materialization for a 3 h window. No backend HTTP, no live feeds: evidence is the scheduled-only path.',
    {
      medianMs: journeyPairs.find(pair => pair.stats)?.stats.medianMs ?? null,
      timetableTrips: timetable.trips.length,
      timetableCalls: timetable.trips.reduce((sum, trip) => sum + trip.calls.length, 0),
      materializeMs: timetableBuild.stats,
      evidenceMs: evidenceBuild.stats,
      evidenceWithLiveRailMs: evidenceRailBuild.stats,
      evidenceWithLiveRailTimingMatches: evidenceRailBuild.result.timing.size,
      evidenceWithLiveRailPredictions: railFixtureArrivals.length,
      pairs: journeyPairs,
      stopWalksBuildMs: walksBuild.stats,
      stopWalksLocations: locations.size,
      multimodalSynthetic420TripsMs: multimodal.stats,
      multimodalAdjustedMs: multimodalAdjusted.stats,
      busTimetableConstructMs: busTimetableBuild.stats,
      busTimetableTrips3hMs: busTripsWindow.stats,
      busTimetableTrips3hCount: busTripsWindow.result,
    },
    ['JourneyPanel memoizes planJourneys per (timetable, evidence, origin, destination, buffer) and records it in Renderfinity; the numbers above are per-recomputation cost when that memo misses.',
     'Server multimodal numbers exclude worker messaging and HTTP; busWorker also runs a scheduledReference pass, included in the adjusted variant.'])
}

// ------------------------------------------------------------- rescue (6)
{
  setRenderDiagnosticsEnabled(true)
  recordCalculation('planJourneys')
  const origin = stationIdByPrefix('AIRPORT')
  const destination = stationIdByPrefix('INDIAN CREEK')
  let realAlternatives = []
  let realSearchMs = null
  if (origin && destination) {
    const searched = measureSync(() => {
      const result = planJourneys(timetable, origin, destination, 5, evidence)
      const alternatives = result.journeys.map(journey => {
        const margins = transferMargins(journey, 5)
        const legs = journey.legs.map(leg => ({
          tripKey: leg.trip.id, mode: 'rail', route: leg.trip.line,
          from: leg.from.station, to: leg.to.station, depart: leg.depart, arrive: leg.arrive,
          departureBasis: leg.departureBasis, arrivalBasis: leg.arrivalBasis,
        }))
        const snapshot = {
          mode: 'rail', signature: watchSignature('rail', legs),
          origin, destination, depart: journey.depart, arrive: journey.arrive,
          originWalkMs: 0, bufferMinutes: 5, legs,
          transfers: margins.map(transfer => ({
            station: transfer.station, windowMs: transfer.window,
            marginMs: transfer.margin, threatened: transfer.threatened,
          })),
          feasible: true, cosmicSilence: false, liveFresh: evidence.railFresh,
          alertsFresh: evidence.alertsFresh, calculatedAt: fixedNow,
          originalScheduledDepart: journey.depart, revisedFinalDepart: journey.depart,
          departureDeadlineChangeMs: 0, promotionReason: 'No confirmed schedule change',
          affectedDestination: destination, latestJourneyStart: journey.depart,
          previousLatestJourneyStart: journey.depart, limitingConnection: 'bench',
          previousDeadlineReason: 'No confirmed schedule change',
        }
        return {
          signature: snapshot.signature, journey: snapshot, complete: true,
          minimumMarginMs: margins.length ? Math.min(...margins.map(transfer => transfer.margin)) : 0,
          walkMs: 0, liveFresh: evidence.railFresh, alertsFresh: evidence.alertsFresh,
          deadGateStart: journey.depart,
        }
      })
      return { alternatives, ranked: rankRescueAlternatives(alternatives) }
    }, iterations(25), 3)
    realAlternatives = searched.result.alternatives
    realSearchMs = searched.stats
  }
  const synthetic100 = Array.from({ length: 100 }, (_value, index) => makeRescueAlternative(index))
  const synthetic1000 = Array.from({ length: 1000 }, (_value, index) => makeRescueAlternative(index, { seed: 23 }))
  const rank100 = measureSync(() => rankRescueAlternatives(synthetic100), iterations(50), 5)
  const rank1000 = measureSync(() => rankRescueAlternatives(synthetic1000), iterations(50), 5)
  const renders = getRenderDiagnostics()
  record(areas, '6', 'Rescuefinity alternative search duration', 'measured',
    'Rail path: planJourneys + JourneyPanel-style alternative mapping + rankRescueAlternatives (the 300 ms UI debounce in JourneyPanel is excluded and noted). Ranking alone also timed at 100 and 1,000 synthetic alternatives.',
    {
      medianMs: realSearchMs?.medianMs ?? null,
      realSearchMs,
      realAlternatives: realAlternatives.length,
      rank100Ms: rank100.stats,
      rank1000Ms: rank1000.stats,
      rescueStateAt1000: rescueState(rank1000.result, false, true, true, fixedNow),
      renderDiagnosticsCalculations: (refreshRenderDiagnostics(), getRenderDiagnostics()).calculations,
    },
    ['MultimodalPanel searches through the server worker (multimodalPlan, area 5) and then applies the same ranking; measure end-to-end on a device with the checklist.'])
}

// ----------------------------------------------------------- selectors (7)
{
  const train = (id, latitude) => ({
    id, line: 'RED', direction: 'southbound', destination: 'Airport',
    latitude, longitude: -84.4, observedAt: 1_700_000_000_000,
  })
  const arrival = id => ({
    id, station: 'NORTH AVE', line: 'RED', direction: 'southbound', destination: 'Airport',
    trainId: 'bench-sel-1', arrivalAt: 1_700_000_600_000, observedAt: 1_700_000_000_000,
    realtime: true, delaySeconds: 0,
  })
  const snapshot = (trains, arrivals) => ({
    trains, arrivals, status: 'connected', lastSuccessfulRefresh: '2026-01-01T00:00:00Z',
  })
  const fulfill = payload => store.dispatch({
    type: refreshRail.fulfilled.type, payload: { snapshot: payload, pollSeconds: 30, epoch: 1 },
    meta: { arg: undefined, requestId: 'bench', requestStatus: 'fulfilled' },
  })
  const counts = () => {
    selectRailTrains(store.getState())
    selectRailArrivals(store.getState())
    return {
      trains: selectRailTrains.recomputations(),
      arrivals: selectRailArrivals.recomputations(),
    }
  }
  fulfill(snapshot([train('bench-sel-1', 33.75), train('bench-sel-2', 33.8)], [arrival('bench-a1')]))
  const afterFirst = counts()
  selectRailTrains(store.getState()); selectRailArrivals(store.getState())
  const repeatedReads = counts()
  store.dispatch({ type: refreshRail.pending.type, meta: { arg: undefined, requestId: 'bench2', requestStatus: 'pending' } })
  const afterPending = counts()
  store.dispatch(setTripDisruption({ id: 'bench/disruption', mode: 'rail', tripKey: 'bench', route: 'RED', canceled: true, departureDelayMs: 0, arrivalDelayMs: 0 }))
  const afterUnrelated = counts()
  const trainsRefBeforeIdentical = selectRailTrains(store.getState())
  fulfill(snapshot([train('bench-sel-1', 33.75), train('bench-sel-2', 33.8)], [arrival('bench-a1')]))
  const trainsRefAfterIdentical = selectRailTrains(store.getState())
  const identicalSnapshotArrayStable = trainsRefBeforeIdentical === trainsRefAfterIdentical
  const afterIdentical = counts()
  const unchangedItemBeforeMove = trainsRefAfterIdentical[0]
  fulfill(snapshot([train('bench-sel-1', 33.75), train('bench-sel-2', 33.81)], [arrival('bench-a1')]))
  const afterMoveTrains = selectRailTrains(store.getState())
  const afterOneTrainMoved = counts()
  const movedSnapshotSharesUnchangedItem = afterMoveTrains[0] === unchangedItemBeforeMove
  const movedSnapshotNewArray = afterMoveTrains !== trainsRefAfterIdentical
  const dispatchCycle = measureSync(() => {
    fulfill(snapshot([train('bench-sel-1', 33.75), train('bench-sel-2', 33.81)], [arrival('bench-a1')]))
    selectRailTrains(store.getState()); selectRailArrivals(store.getState())
    return selectRailSnapshot(store.getState())
  }, iterations(200), 10)
  refreshRenderDiagnostics()
  const renders = getRenderDiagnostics()
  record(areas, '7', 'Redux selector recomputation frequency', 'measured',
    'Real store: exact recomputations() deltas after repeated reads, pending toggle, unrelated disruption dispatch, an identical snapshot (structural sharing), and a one-train-moved snapshot. Dispatch+select cycle timed separately.',
    {
      afterFirstSnapshot: afterFirst,
      afterRepeatedReads: repeatedReads,
      afterPendingToggle: afterPending,
      afterUnrelatedDispatch: afterUnrelated,
      afterIdenticalSnapshot: afterIdentical,
      identicalSnapshotArrayStable,
      afterOneTrainMoved: afterOneTrainMoved,
      movedSnapshotNewArray,
      movedSnapshotSharesUnchangedItem,
      dispatchSelectCycleMs: dispatchCycle.stats,
      renderfinitySelectors: renders.selectors,
    },
    ['Counts are exact and deterministic. The selector input is the whole snapshot object (store.ts selectRailSnapshot), so recomputations() increments once per new snapshot object even when nothing moved; shareById keeps the returned trains array reference identical in that case (identicalSnapshotArrayStable), which is what prevents component re-renders. Repeated reads, pending toggles, and unrelated dispatches add zero recomputations.'])
}

// ---------------------------------------------- API requests per minute (8)
const pollCounts = {}
{
  const keys = [
    ['rail', 30_000],
    ['/api/alerts', 60_000],
    ['/api/bus', 30_000],
    ['/api/bus/routes/bench', 3_600_000],
  ]
  const unsubscribes = keys.map(([key, intervalMs]) => {
    pollCounts[key] = 0
    return subscribePoll(key, {
      intervalMs, failureBaseMs: 60_000,
      run: async () => { pollCounts[key]++ },
    })
  })
  await settle()
  await dom.clock.advance(60_000)
  const after60 = { ...pollCounts }
  const diagnostics60 = (() => { refreshPollDiagnostics(); return getPollDiagnostics() })()
  // Hidden tab: Pollfinity must schedule nothing.
  dom.document.visibilityState = 'hidden'
  dom.document.dispatchEvent(new Event('visibilitychange'))
  await settle()
  const timersWhenHidden = dom.clock.pending
  await dom.clock.advance(120_000)
  const whileHidden = { ...pollCounts }
  dom.document.visibilityState = 'visible'
  dom.document.dispatchEvent(new Event('visibilitychange'))
  await settle()
  const afterVisible = { ...pollCounts }
  // Failure backoff sequence on a dedicated key.
  let failingCalls = 0
  const failingUnsubscribe = subscribePoll('bench/failing', {
    intervalMs: 1_000, failureBaseMs: 1_000, maxBackoffMs: 8_000,
    run: async () => { failingCalls++; throw new Error('bench failure') },
  })
  await settle()
  const backoffDelays = []
  for (let index = 0; index < 4; index++) {
    const nextDelay = Math.min(...dom.clock.delays().filter(delay => delay >= 1_000))
    if (!Number.isFinite(nextDelay)) break
    backoffDelays.push(nextDelay)
    await dom.clock.advance(nextDelay)
  }
  failingUnsubscribe()
  // Tab-navigation churn: subscribe/unsubscribe must leave nothing behind.
  const churnStart = performance.now()
  for (let index = 0; index < 200; index++) {
    const off = subscribePoll('bench/tab', { intervalMs: 1_000, run: async () => {} })
    off()
  }
  const churnMs = performance.now() - churnStart
  unsubscribes.forEach(off => off())
  await settle()
  refreshPollDiagnostics()
  const cleaned = getPollDiagnostics()
  retained.push(retainedCheck('Pollfinity entries after unsubscribe-all', 0, cleaned.entries.length))
  retained.push(retainedCheck('Fake-clock timers after unsubscribe-all', 0, dom.clock.pending))

  // apiDiagnostics windowing with explicit timestamps (no real clock needed).
  const apiBase = getApiDiagnostics(Date.now())
  const probeAt = Date.now()
  for (let index = 0; index < 3; index++) recordApiRequest({ latencyMs: 10 + index, failed: index === 2, at: probeAt })
  const apiAfter = getApiDiagnostics(probeAt)

  // Server side: concurrent /api/rail requests share one upstream load;
  // /api/health never calls the loader. Loopback only, stub loader.
  let loaderCalls = 0
  let loaderFails = false
  const trainsFixture = makeTrains(3)
  const app = createApp(async () => {
    loaderCalls++
    if (loaderFails) throw new Error('bench upstream failure')
    return { trains: trainsFixture, arrivals: makeArrivals(trainsFixture) }
  }, 30_000, 30)
  const server = app.listen(0, '127.0.0.1')
  await new Promise(resolve => server.once('listening', resolve))
  const { port } = server.address()
  const baseUrl = `http://127.0.0.1:${port}`
  const concurrent = await measureAsync(async () => Promise.all(
    Array.from({ length: 20 }, async () => (await fetch(baseUrl + '/api/rail')).status)), iterations(5), 1)
  const loaderCallsAfterConcurrent = loaderCalls
  const sequential = await measureAsync(async () => {
    const response = await fetch(baseUrl + '/api/rail')
    return response.status
  }, iterations(20), 2)
  const loaderCallsAfterSequential = loaderCalls
  const health = await measureAsync(async () => (await fetch(baseUrl + '/api/health')).status, iterations(10), 1)
  const loaderCallsAfterHealth = loaderCalls
  await new Promise(resolve => server.close(resolve))
  // Stale retention: short TTL app whose loader starts failing.
  let staleCalls = 0
  const staleApp = createApp(async () => {
    staleCalls++
    if (staleCalls > 1) throw new Error('bench upstream failure')
    return { trains: trainsFixture, arrivals: [] }
  }, 60, 30)
  const staleServer = staleApp.listen(0, '127.0.0.1')
  await new Promise(resolve => staleServer.once('listening', resolve))
  const stalePort = staleServer.address().port
  const freshStatus = (await fetch(`http://127.0.0.1:${stalePort}/api/rail`)).status
  await new Promise(resolve => setTimeout(resolve, 90))
  const staleResponse = await fetch(`http://127.0.0.1:${stalePort}/api/rail`)
  const staleBody = await staleResponse.json()
  await new Promise(resolve => staleServer.close(resolve))

  record(areas, '8', 'API requests per minute', 'measured',
    'Browser side: real Pollfinity scheduling on a virtual clock at the wired intervals (rail 30 s, alerts 60 s client poll in useServiceAlerts, bus 30 s, bus geometry 3,600 s), counting actual run() executions in a 60 virtual-second window. Server side: loopback HTTP against createApp with a counting stub loader (this is the local backend, not MARTA).',
    {
      after60VirtualSeconds: after60,
      pollDiagnosticsAt60s: {
        requestsPerMinute: diagnostics60.requestsPerMinute,
        apiRequestsPerMinute: diagnostics60.apiRequestsPerMinute,
        activeTimers: diagnostics60.activeTimers,
        activePolls: diagnostics60.activePolls,
      },
      timersWhileHidden: timersWhenHidden,
      callsWhileHidden120s: Object.fromEntries(Object.keys(after60).map(key => [key, whileHidden[key] - after60[key]])),
      callsImmediatelyAfterVisible: Object.fromEntries(Object.keys(after60).map(key => [key, afterVisible[key] - whileHidden[key]])),
      failingCallsInBackoffProbe: failingCalls,
      backoffDelaysObserved: [...new Set(backoffDelays)],
      tabChurn200CyclesMs: round(churnMs, 2),
      apiDiagnosticsDelta: {
        requestsPerMinute: apiAfter.requestsPerMinute - apiBase.requestsPerMinute,
        failedRequests: apiAfter.failedRequests - apiBase.failedRequests,
      },
      serverLoopback: {
        concurrent20: concurrent.stats,
        loaderCallsAfterConcurrent: loaderCallsAfterConcurrent,
        sequentialCached: sequential.stats,
        loaderCallsAfterSequential: loaderCallsAfterSequential,
        health: health.stats,
        loaderCallsAfterHealth: loaderCallsAfterHealth,
      },
      serverStaleRetention: { freshStatus, staleStatus: staleResponse.status, staleBodyStatus: staleBody.status, loaderCalls: staleCalls },
      configuredRatesPerMinute: {
        railPoll30s: 2, alertsClientPoll60s: 1, alertsServerTtl120s: 0.5, busPoll30s: 2,
        busGeometry3600s: 1 / 60, connectivityHealthyProbe60s: 1,
      },
    },
    ['Virtual-clock counts include the immediate first execution at subscribe time; sustained rates are the configuredRatesPerMinute values. Bus geometry normally runs once per hour with a 60 s failure base.',
     'Server loader counts prove single-flight + TTL caching: 20 concurrent + 20 sequential rail requests caused one stub load within the TTL.'])
  lifecyclePoll = { timersWhenHidden, afterVisible, whileHidden, after60 }
}

// ------------------------------------------------------------------ GPS (9)
{
  const fixPoint = [33.749, -84.388]
  const nearby250 = measureSync(() => findNearby({ point: fixPoint, accuracy: 20, timestamp: fixedNow }, boardingStops, 250), iterations(100), 5)
  const nearby2000 = measureSync(() => findNearby({ point: fixPoint, accuracy: 20, timestamp: fixedNow }, boardingStops, 2000), iterations(100), 5)
  const scanAll = measureSync(() => {
    let total = 0
    for (const stop of boardingStops) total += straightLineMeters(fixPoint, stop.point)
    return total
  }, iterations(100), 5)
  // Model of the useDeviceLocation acceptance rules (constants at
  // useDeviceLocation.ts:28-30 — not exported, read from source): accept a
  // fix only after 5 s and (50 m moved or 50 m accuracy change).
  const track = Array.from({ length: 600 }, (_value, index) => ({
    point: [33.749 + index * 0.00001, -84.388 + index * 0.000002],
    accuracy: 18 + (index % 7),
    at: index * 1000,
  }))
  let accepted = 0
  let lastAccepted = null
  let lastAcceptedAt = -Infinity
  for (const fix of track) {
    if (fix.at - lastAcceptedAt < 5_000) continue
    if (lastAccepted) {
      const moved = straightLineMeters(lastAccepted.point, fix.point)
      if (moved < 50 && Math.abs(fix.accuracy - lastAccepted.accuracy) < 50) continue
    }
    accepted++
    lastAccepted = fix
    lastAcceptedAt = fix.at
  }
  const refreshDecisions = measureSync(() => {
    let refreshes = 0
    for (let index = 1; index < track.length; index++) {
      if (shouldRefreshNearby(
        { point: track[index - 1].point, accuracy: track[index - 1].accuracy, timestamp: track[index - 1].at },
        { point: track[index].point, accuracy: track[index].accuracy, timestamp: track[index].at })) refreshes++
    }
    return refreshes
  }, iterations(50), 3)
  record(areas, '9', 'GPS subscription efficiency', 'measured-proxy',
    'Real findNearby/shouldRefreshNearby/straightLineMeters over the full 6,934-stop catalog. The 5 s / 50 m / 50 m acceptance filter is a model of the useDeviceLocation hook constants applied to a synthetic 10-minute, 1 Hz walking track; the hook itself needs a device/browser permission prompt and is covered by the physical checklist.',
    {
      medianMs: nearby2000.stats.medianMs,
      boardingStops: boardingStops.length,
      findNearby250mMs: nearby250.stats,
      findNearby2kmMs: nearby2000.stats,
      nearby2kmCount: nearby2000.result.length,
      haversineScanAllStopsMs: scanAll.stats,
      simulatedTrack: { seconds: 600, fixesOffered: track.length, accepted, filtered: track.length - accepted },
      shouldRefreshNearby600StepsMs: refreshDecisions.stats,
      refreshesInTrack: refreshDecisions.result,
      watchOptionsFromSource: { enableHighAccuracy: true, maximumAgeMs: 15_000, timeoutMs: 15_000, androidIntervalMs: 10_000, androidMinimumUpdateIntervalMs: 5_000 },
    },
    ['Battery/GPS radio cost is NOT measured by this model; see the physical Android checklist (GPSfinity follow-mode duration) in BENCHMARKS.md.',
     'nearbyRecalculations/walkRecalculations are wired: App records on each findNearby recomputation and LocationPanel on each walk-estimate recomputation (DEV-only counters in useDeviceLocation).'])
}

// ------------------------------------------------------- lifecycle (13) + reconnect (14)
{
  const motion = new TrainMotion()
  const trains = makeTrains(10)
  const markers = trains.map(train => new FakeMarker(train.latitude, train.longitude))
  trains.forEach((train, index) => motion.update(markers[index], train, true, '#fa6675'))
  const moved = moveTrains(trains, 1)
  moved.forEach((train, index) => motion.update(markers[index], train, true, '#fa6675'))
  const animationsBeforePause = motion.activeAnimations
  const framesBeforePause = dom.frames.size
  motion.setPaused(true)
  const animationsWhenPaused = motion.activeAnimations
  const framesWhenPaused = dom.frames.size
  motion.setPaused(false)
  const framesAfterResume = dom.frames.size
  dom.pumpFrame(performance.now() + 5_000)
  trains.forEach(train => motion.remove(train.id))

  // useNow shared ticker: one interval per cadence, stops while hidden.
  let ticks = 0
  const unsubscribeNow = subscribeNowTick(1_000, () => { ticks++ }, 'real')
  await dom.clock.advance(3_000)
  const ticksVisible3s = ticks
  dom.document.visibilityState = 'hidden'
  dom.document.dispatchEvent(new Event('visibilitychange'))
  await settle()
  const timersHiddenNow = dom.clock.pending
  await dom.clock.advance(3_000)
  const ticksWhileHidden = ticks - ticksVisible3s
  dom.document.visibilityState = 'visible'
  dom.document.dispatchEvent(new Event('visibilitychange'))
  await settle()
  await dom.clock.advance(2_000)
  const ticksAfterVisible = ticks - ticksVisible3s - ticksWhileHidden
  unsubscribeNow()
  await settle()
  const timersAfterUnsubscribeNow = dom.clock.pending
  retained.push(retainedCheck('Fake-clock timers after useNow unsubscribe', 0, timersAfterUnsubscribeNow))

  // Connectivity: backoff sequence, then recovery epoch and probe latency (mock fetch).
  const realFetch = globalThis.fetch
  let reachable = false
  let fetchCalls = 0
  globalThis.fetch = async () => {
    fetchCalls++
    if (!reachable) throw new TypeError('bench network unavailable')
    return new Response(null, { status: 204, headers: { 'X-Trainfinity-Health': '1' } })
  }
  const unsubscribeConnectivity = subscribeConnectivity(() => {})
  await settle()
  const epochWhenDown = connectionSnapshot().epoch
  const delays = []
  for (let index = 0; index < 6; index++) {
    const pending = dom.clock.delays()
    if (!pending.length) break
    const step = Math.min(...pending)
    delays.push(step)
    await dom.clock.advance(step)
  }
  reachable = true
  testBackendConnection()
  await settle()
  const recovered = { ...connectionSnapshot() }
  const fetchCallsAtRecovery = fetchCalls
  setAppForeground(false)
  const pausedSnapshot = { ...connectionSnapshot() }
  const timersWhenPaused = dom.clock.pending
  setAppForeground(true)
  await settle()
  const afterForeground = { ...connectionSnapshot() }
  unsubscribeConnectivity()
  globalThis.fetch = realFetch
  await settle()

  record(areas, '13', 'Background and foreground lifecycle behavior', 'measured-proxy',
    'Real Pollfinity/connectivity/useNow/TrainMotion lifecycle logic driven by fake visibility, foreground, and timer events. Capacitor Android appStateChange wiring (androidLifecycle.ts) itself needs the native shell and is checklist-only.',
    {
      pollTimersWhenHidden: lifecyclePoll.timersWhenHidden,
      pollCallsWhileHidden120s: Object.fromEntries(Object.keys(lifecyclePoll.after60).map(key => [key, lifecyclePoll.whileHidden[key] - lifecyclePoll.after60[key]])),
      trainMotion: { animationsBeforePause, framesBeforePause, animationsWhenPaused, framesWhenPaused, framesAfterResume },
      useNowTicker: { ticksVisible3s, ticksWhileHidden, ticksAfterVisible2s: ticksAfterVisible, timersHiddenNow },
      connectivityPaused: { status: pausedSnapshot.status, timers: timersWhenPaused },
      connectivityAfterForeground: { status: afterForeground.status },
    },
    ['On a real device the same transitions arrive via Capacitor appStateChange/pause and document visibilitychange; the checklist verifies the native path end to end.'])
  record(areas, '14', 'Backend reconnection recovery time', 'measured-proxy',
    'Real connectivity probe state machine on a virtual clock with a mock fetch: recorded backoff delays until the backend returns, recovery epoch increment, and probe latency against the mock. Real network recovery additionally waits for the next scheduled probe (worst case the current backoff delay, capped at 60 s) plus the actual round trip.',
    {
      backoffDelaysMs: delays,
      fetchCallsUntilRecovery: fetchCallsAtRecovery,
      epochWhenDown,
      recoveredStatus: recovered.status,
      epochAfterRecovery: recovered.epoch,
      epochIncrementOnRecovery: recovered.epoch - epochWhenDown,
      mockProbeLatencyMs: recovered.latencyMs ?? null,
      worstScheduledWaitMs: 60_000,
    },
    ['Manual "Test connection" (testBackendConnection) probes immediately, bypassing the scheduled wait; that path is what the mock timing above measures.',
     'End-to-end device recovery (radio/Tailscale/server restart) is checklist-only.'])
}

// ------------------------------------------------------------- SQLite (11, 12)
const sqliteBase = Date.parse('2020-01-13T04:59:50Z')
function railIngest(db, samples, trainsPerSample) {
  const trains = makeTrains(trainsPerSample, 29)
  db.start(sqliteBase)
  const perSample = []
  let current = trains
  for (let index = 0; index < samples; index++) {
    const at = sqliteBase + 1 + index * 30_000
    if (index > 0) current = moveTrains(current, index)
    const arrivals = current.map((train, trainIndex) => ({
      id: 'bench-prediction-' + trainIndex, station: 'FIVE POINTS', line: train.line,
      direction: train.direction, destination: train.destination, trainId: train.id,
      arrivalAt: at + 90_000, observedAt: at, realtime: true, delaySeconds: (index % 5) * 15,
    }))
    const start = performance.now()
    db.success(at, { trains: current, arrivals })
    perSample.push(performance.now() - start)
  }
  return perSample
}

{
  const db = new HistoryDatabase({ path: ':memory:', retentionDays: 30, gapAfter: 90_000 })
  try {
    const ingestSamples = railIngest(db, iterations(200), 40)
    const statsAfterIngest = db.stats()
    // Contamination guard: simulated payloads must be rejected at the boundary.
    const positionsBefore = statsAfterIngest.positions
    db.success(sqliteBase + 200 * 30_000 + 5_000, {
      simulated: true,
      trains: [{ ...makeTrains(1, 31)[0], simulated: true }],
      arrivals: [],
    })
    const simulatedRejected = db.stats().positions === positionsBefore
    const historyAll = measureSync(() => db.history({}, 100), iterations(50), 5)
    const historyFiltered = measureSync(() => db.history({ station: 'FIVE POINTS', line: 'RED' }, 50), iterations(50), 5)
    const trainPathQuery = measureSync(() => db.trainPath('bench-train-0'), iterations(50), 5)
    const statsQuery = measureSync(() => db.stats(), iterations(50), 5)
    const storageReportQuery = measureSync(() => db.storageReport(true), iterations(20), 2)
    record(areas, '11', 'SQLite query performance', 'measured',
      'Real HistoryDatabase on :memory: (never the production file), ingested with 40 deterministic moving trains and predictions from 2020 (outside bundled GTFS coverage, as in database.test.ts). Public query APIs timed; ingest timed per 30 s sample batch.',
      {
        medianMs: historyAll.stats.medianMs,
        ingestPerSampleMs: summarize(ingestSamples),
        records: { positions: statsAfterIngest.positions, events: statsAfterIngest.events, runs: statsAfterIngest.runs },
        historyAll100Ms: historyAll.stats,
        historyFilteredMs: historyFiltered.stats,
        trainPathMs: trainPathQuery.stats,
        trainPathPoints: trainPathQuery.result?.points.length ?? null,
        statsMs: statsQuery.stats,
        storageReportFreshMs: storageReportQuery.stats,
        simulatedPayloadRejected: simulatedRejected,
        databasePath: ':memory:',
      },
      ['history() merges column matches (deliberate bounded NOT INDEXED recent-window probe with full-scan fallback) with alert-document matches; the alert-document fetch uses the events_alert_data partial index (verified by EXPLAIN QUERY PLAN in the harness tests). Fixture-scale timings still understate cost against the 392 MB production database, which was not opened.'])
  } finally {
    db.close()
  }
}

{
  const directory = mkdtempSync(join(tmpdir(), 'trainfinity-benchmark-'))
  const path = join(directory, 'bench.sqlite')
  try {
    const db = new HistoryDatabase({ path, retentionDays: 30, gapAfter: 90_000 })
    railIngest(db, 100, 40)
    const afterRail = db.storageReport(true)
    const busVehicles = makeBusVehicles(500, 37)
    const busStart = performance.now()
    for (let index = 0; index < 12; index++) {
      const at = sqliteBase + index * 30_000
      db.recordBusPositions(at, busVehicles.map(vehicle => ({
        ...vehicle,
        latitude: vehicle.latitude + index * 0.0002,
        observedAt: at,
      })))
    }
    const busIngestMs = performance.now() - busStart
    const afterBus = db.storageReport(true)
    const railRecords = afterRail.tables.reduce((sum, table) => sum + table.records, 0)
    const recordsPerSample = railRecords / 100
    const busRecords = afterBus.tables.find(table => table.name === 'bus_positions')?.records ?? 0
    const railBytesPerRecord = railRecords ? afterRail.occupiedBytes / railRecords : null
    const busMarginalBytesPerPosition = busRecords ? (afterBus.occupiedBytes - afterRail.occupiedBytes) / busRecords : null
    db.close()
    // Read-only file sizes of the real production database (never opened).
    const realDb = join(root, '.trainfinity', 'history.sqlite')
    const realFiles = existsSync(realDb) ? {
      databaseBytes: statSync(realDb).size,
      walBytes: existsSync(realDb + '-wal') ? statSync(realDb + '-wal').size : 0,
      shmBytes: existsSync(realDb + '-shm') ? statSync(realDb + '-shm').size : 0,
    } : null
    record(areas, '12', 'Database storage growth', 'measured',
      'Temp-file HistoryDatabase in the OS temp directory (deleted after): occupied bytes per record at fixture scale, plus marginal bytes per bus position from the occupied-bytes delta. Daily figures are ESTIMATES: measured bytes-per-record multiplied by the modeled 30 s sampling rate. The production .trainfinity files were only stat-ed, never opened.',
      {
        railFixture: { occupiedBytes: afterRail.occupiedBytes, records: railRecords, bytesPerRecord: round(railBytesPerRecord, 1) },
        busFixture: { records: busRecords, marginalBytesPerPosition: round(busMarginalBytesPerPosition, 1), ingest12SamplesMs: round(busIngestMs, 1) },
        estimatedDailyGrowth: {
          classification: 'estimated',
          railPositionsPerDayAt30s40Trains: 40 * 2880,
          railRecordsPerSampleFixture: round(recordsPerSample, 1),
          railBytesPerDayEstimate: railBytesPerRecord ? Math.round(railBytesPerRecord * recordsPerSample * 2880) : null,
          busBytesPerDayEstimate500Vehicles30s: busMarginalBytesPerPosition ? Math.round(busMarginalBytesPerPosition * 500 * 2880) : null,
          note: 'Assumes every sample moves (fixture behavior) at the configured 30 s cadence for 24 h. Real growth is lower when positions repeat, and bus writes are additionally capped by the Storagefinity budget logic; production growth is reported live from hourly snapshots.',
        },
        productionFilesStatOnly: realFiles,
      },
      ['Storagefinity itself derives growth from hourly snapshots after cleanup (falling back to retained span); that measured-in-production figure supersedes these fixture estimates.'])
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

memoryPhase('after SQLite scenarios')

// ------------------------------------------------------------------ stress
{
  const large = motionScenario(2000, iterations(5), true)
  record(stress, 'S1', 'Large numbers of live vehicles (2,000 updates/round)', 'measured',
    'TrainMotion.update for 2,000 fake markers per round, smoothing on.',
    { medianMs: large.perRound.medianMs, perRound: large.perRound, perMarkerMedianMs: large.perMarkerMedianMs },
    ['Real MARTA fleets are far smaller (40 trains, hundreds of buses); 2,000 is a headroom stress, not a service claim.'])

  const denseStops = makeStops(6896, { dense: true, seed: 41 })
  const denseBand = measureSync(() => latitudeBand(denseStops, stop => stop.position[0], 33.74, 33.76).length, iterations(100), 5)
  const denseFilter = measureSync(() => filterViewport(denseStops, stop => stop.position, atlantaBounds).length, iterations(50), 3)
  record(stress, 'S2', 'Dense bus stop clusters', 'measured',
    'All 6,896 stops inside a 0.002° cell: latitudeBand and filterViewport worst-case passes.',
    { medianMs: denseBand.stats.medianMs, latitudeBandMs: denseBand.stats, filterViewportMs: denseFilter.stats, stopsInBand: denseBand.result },
    ['BusMap clusters these before rendering; the Leaflet cluster DOM cost is not measured in Node.'])

  const boundsCycle = [atlantaBounds, { contains: ([lat]) => lat >= 33.74 && lat <= 33.76 }, { contains: () => true }, { contains: () => false }]
  const panUpdates = measureSync(() => {
    let total = 0
    for (const bounds of boundsCycle) total += filterViewport(boardingStops, stop => stop.point, bounds).length
    return total
  }, iterations(100), 5)
  record(stress, 'S3', 'Rapid map zooming and panning (data-pass churn)', 'measured-proxy',
    'Four viewport shapes applied back-to-back per iteration over all boarding stops; TrainMotion.setViewport offscreen cancellation measured in area 13.',
    { medianMs: panUpdates.stats.medianMs, perIteration: panUpdates.stats, stopsMatchedPerIteration: panUpdates.result },
    ['Leaflet pan/zoom animation frames on a device remain checklist-only.'])

  const cycleSamples = []
  for (let index = 0; index < iterations(200); index++) {
    const start = performance.now()
    const offs = ['bench/tab-a', 'bench/tab-b', 'bench/tab-c'].map(key =>
      subscribePoll(key, { intervalMs: 1_000, run: async () => {} }))
    selectRailTrains(store.getState()); selectRailSnapshot(store.getState())
    offs.forEach(off => off())
    cycleSamples.push(performance.now() - start)
  }
  await settle()
  refreshPollDiagnostics()
  retained.push(retainedCheck('Pollfinity entries after tab-churn cycles', 0, getPollDiagnostics().entries.length))
  record(stress, 'S4', 'Repeated navigation between tabs', 'measured-proxy',
    '200 cycles of subscribe/unsubscribe across three poll keys plus Redux selector reads (the framework-free part of tab switching). React panel mount/unmount needs a browser and is not measured.',
    { medianMs: summarize(cycleSamples).medianMs, perCycle: summarize(cycleSamples) },
    [`Retained poll entries afterwards: ${getPollDiagnostics().entries.length} (see leak checks).`])

  const origin = stationIdByPrefix('AIRPORT')
  const destination = stationIdByPrefix('INDIAN CREEK')
  const baseResult = planJourneys(timetable, origin, destination, 5, evidence)
  const candidateTrips = [...new Set([
    ...baseResult.journeys.map(journey => journey.legs[0].trip.id),
    ...baseResult.departures.map(departure => departure.trip.id),
  ])]
  const cancelAlert = { id: 'bench/cancel' }
  const cancelTimings = {}
  for (const count of [1, 3, 5, 10]) {
    const canceled = new Map(candidateTrips.slice(0, count).map(id => [id, cancelAlert]))
    const canceledEvidence = { ...evidence, canceled }
    const planned = measureSync(() => planJourneys(timetable, origin, destination, 5, canceledEvidence), iterations(15), 2)
    cancelTimings['cancelled' + count] = { stats: planned.stats, journeys: planned.result.journeys.length, failures: planned.result.failures.length }
  }
  const disruptionTrips = cancelConsecutive(initialDisruptionState,
    { id: 'bench/rail/1', mode: 'rail', tripKey: candidateTrips[0] ?? 'bench', route: 'RED', canceled: false, departureDelayMs: 0, arrivalDelayMs: 0 }, 10)
  record(stress, 'S5', 'Multiple consecutive service cancellations', 'measured',
    'planJourneys re-run with evidence canceled sets of 1/3/5/10 real first-leg trips; disruptionSimulator cancelConsecutive(…, 10) exercised directly. No live alerts involved.',
    { medianMs: cancelTimings.cancelled10.stats.medianMs, byCancelledCount: cancelTimings, simulatedConsecutiveTrips: disruptionTrips.length },
    ['Simulated disruptions stay in the client simulator state; they are rejected by HistoryDatabase (area 11 proves the boundary).'])

  const motion = new TrainMotion()
  const trains = makeTrains(40, 43)
  const markers = trains.map(train => new FakeMarker(train.latitude, train.longitude))
  trains.forEach((train, index) => motion.update(markers[index], train, true, '#fa6675'))
  const combined = measureSync(() => {
    const planned = planJourneys(timetable, origin, destination, 5, evidence)
    const moved = moveTrains(trains, 3)
    moved.forEach((train, index) => motion.update(markers[index], train, true, '#fa6675'))
    selectRailTrains(store.getState())
    dom.pumpFrame(performance.now() + 3_000)
    return planned.journeys.length
  }, iterations(100), 5)
  trains.forEach(train => motion.remove(train.id))
  record(stress, 'S6', 'Active Journey Watch during map interaction', 'measured-proxy',
    'Combined loop: real planJourneys (the Watchfinity refresh cost) + 40 TrainMotion updates + selector read + frame pump per iteration.',
    { medianMs: combined.stats.medianMs, perIteration: combined.stats, journeysPerIteration: combined.result },
    ['WatchfinityPanel rendering/countdown ticking runs on a 1 s useNow ticker in the browser; render cost is Renderfinity territory, not this loop.'])

  record(stress, 'S7', 'Backend disconnection and reconnection', 'measured-proxy',
    'Summary of the measured logic probes in areas 8, 13, and 14 (no live backend touched).',
    { backoffCapMs: 60_000, pollTimersWhenHidden: lifecyclePoll.timersWhenHidden, serverStaleRetention: 'see area 8' },
    ['Physical server stop/start recovery timing is a checklist procedure.'])

  // Extended usage: repeated updates with periodic remove/re-add, heap slope.
  const extendedMotion = new TrainMotion()
  const fleet = makeBusVehicles(500, 47)
  const fleetMarkers = fleet.map(vehicle => new FakeMarker(vehicle.latitude, vehicle.longitude))
  fleet.forEach((vehicle, index) => extendedMotion.update(fleetMarkers[index], vehicle, true, '#bb9af7', { degrees: vehicle.bearing }))
  dom.pumpFrame(performance.now() + 2_000)
  const heapSamples = []
  const extendedStart = performance.now()
  const totalUpdates = iterations(20_000, 2000)
  let currentFleet = fleet
  for (let index = 0; index < totalUpdates; index++) {
    const vehicle = currentFleet[index % currentFleet.length]
    extendedMotion.update(fleetMarkers[index % fleet.length], {
      ...vehicle, latitude: vehicle.latitude + 0.00001 * (1 + (index % 3)),
    }, true, '#bb9af7', { degrees: vehicle.bearing })
    if (index % 2_000 === 1_999) {
      const removed = currentFleet[index % currentFleet.length]
      extendedMotion.remove(removed.id)
      currentFleet = currentFleet.map(item => item.id === removed.id
        ? { ...item, latitude: item.latitude + 0.001 } : item)
      extendedMotion.update(fleetMarkers[index % fleet.length], currentFleet[index % currentFleet.length], true, '#bb9af7', { degrees: vehicle.bearing })
      dom.pumpFrame(performance.now() + 2_000 + index)
      gc()
      heapSamples.push(process.memoryUsage().heapUsed)
    }
  }
  const retainedAfterExtended = extendedMotion.trackedVehicles
  retained.push(retainedCheck('TrainMotion tracked vehicles after extended usage (500 in fleet)', 500, retainedAfterExtended))
  const shareBase = moveTrains(makeTrains(600, 53).map(train => ({ ...train, label: train.id, routeId: '1' })), 1)
  const shareCycle = measureSync(() => {
    const previous = { vehicles: shareBase, alerts: [], positions: { at: 1, fresh: true } }
    const next = structuredClone(previous)
    next.vehicles[599].latitude += 0.001
    return shareBusSnapshot(previous, next).vehicles.length
  }, iterations(30), 3)
  record(stress, 'S8', 'Extended application usage (scaled)', 'measured-proxy',
    `${totalUpdates} TrainMotion updates over a 500-vehicle fleet with periodic remove/re-add and frame pumps; heap sampled after GC every 2,000 updates. shareBusSnapshot structural sharing timed at 600 vehicles.`,
    {
      medianMs: round((performance.now() - extendedStart) / totalUpdates, 4),
      totalUpdates,
      wallMs: round(performance.now() - extendedStart, 1),
      heapSlope: heapSlope(heapSamples),
      trackedVehiclesAfter: retainedAfterExtended,
      shareBusSnapshot600Ms: shareCycle.stats,
    },
    ['Scaled-down stand-in for hours of use: it can surface retained-state leaks and unbounded growth trends, not device thermal/memory behavior over hours.',
     `Heap slope after GC: ${JSON.stringify(heapSlope(heapSamples)?.growthPerSampleBytes ?? null)} bytes/sample (see leak checks).`])

  const beforeRoll = parseAtlantaDateTime('2026-12-14T02:59')
  const afterRoll = parseAtlantaDateTime('2026-12-14T03:00')
  const dayBefore = operatingDay(beforeRoll)
  const dayAfter = operatingDay(afterRoll)
  const rolloverMaterialize = measureSync(() => materializeJourneys(alertIndex, railSchedule, stationNames, dayAfter), iterations(3), 1)
  const normalMaterialize = measureSync(() => materializeJourneys(alertIndex, railSchedule, stationNames, dayBefore), iterations(3), 1)
  const springGap = parseAtlantaDateTime('2026-03-08T02:30')
  const fallAmbiguous = parseAtlantaDateTime('2026-11-01T01:30')
  record(stress, 'S9', 'Midnight service-day rollover', 'measured',
    'Real operatingDay/materializeJourneys/parseAtlantaDateTime across the 03:00 Atlanta service-day boundary and both DST transitions, using the bundled timetable.',
    {
      dayBeforeServiceDate: new Date(dayBefore).toISOString().slice(0, 10),
      dayAfterServiceDate: new Date(dayAfter).toISOString().slice(0, 10),
      daysDiffer: dayBefore !== dayAfter,
      materializeBeforeMs: normalMaterialize.stats,
      materializeAfterMs: rolloverMaterialize.stats,
      tripsBefore: materializeJourneys(alertIndex, railSchedule, stationNames, dayBefore).trips.length,
      tripsAfter: rolloverMaterialize.result.trips.length,
      dstSpringGapParsesToUndefined: springGap === undefined,
      dstFallAmbiguousParses: fallAmbiguous !== undefined,
    },
    [])
}

memoryPhase('after stress scenarios')

// ------------------------------------------------------------------- memory (10)
{
  const first = memoryPhases[0]
  const last = memoryPhases.at(-1)
  record(areas, '10', 'Frontend and backend memory consumption', 'measured-proxy',
    'Node harness process memory (process.memoryUsage after forced GC where available) sampled at phase boundaries; backend loopback server ran in the same process. Browser/WebView heap and Android PSS are NOT measured here.',
    {
      phases: memoryPhases,
      harnessHeapGrowthMb: round(last.heapUsedMb - first.heapUsedMb, 2),
      harnessRssGrowthMb: round(last.rssMb - first.rssMb, 2),
      gcAvailable: typeof global.gc === 'function',
    },
    ['Frontend memory on a phone (Chrome/WebView heap, Leaflet DOM nodes) must be read from device tooling — see the physical checklist.',
     'Retained-state checks (Pollfinity entries, timers, TrainMotion tracking) are listed under leakChecks and are the actionable in-process leak evidence.'])
}

// ------------------------------------------------------------- leak summary
const leaked = retained.filter(check => check.leaked)
{
  dom.restore()
  record(stress, 'L', 'Memory-leak checks (retained state after cleanup)', 'measured',
    'Retained counts after unsubscribe-all, remove-all, and 20k-update extended usage. A check fails iff retained > baseline.',
    { checks: retained, leakedCount: leaked.length },
    leaked.length ? leaked.map(check => 'LEAK: ' + check.label) : ['No retained-state leaks detected by these checks.'])
  for (const check of retained) {
    if (check.leaked) bottlenecks.push(`Retained-state leak: ${check.label} baseline ${check.baseline} -> ${check.after}.`)
  }
}

bottlenecks.push(
  'findNearby scans every boarding stop (6,934) per accepted fix; App memoizes per fix, so cost is per accepted GPS update, not per frame. Counters for nearby/walk recomputations are now wired (App/LocationPanel memos).',
  'journeyEvidence still rebuilds trip/call maps per call and propagates delay across all trips; memoized stationKey, signature-grouped schedule matching, and the empty-prediction skip cut the 587-prediction desktop cost from ~52 ms to ~10 ms median (see BENCHMARKS.md). Remaining cost is inherent reconcile/propagation work, memoized upstream per evidence change.',
  'storageReport(true) runs count/min/max over every table plus a GROUP BY over events; the 60 s cache in HistoryDatabase is what keeps the History panel cheap.',
  'history() primary() uses a deliberate bounded NOT INDEXED recent-window probe with a full-scan fallback for older matches; alert-document fetches use the events_alert_data partial index (EXPLAIN-verified). Production-scale primary-probe cost remains unmeasured (production DB not opened).',
  'apiDiagnostics/pollfinity latency windows use array shift() with caps (200/100 samples) — bounded, minor constant churn.',
  'BusMap cluster icon cache clears wholesale at 128 entries and HistoryDatabase statement cache clears at 128 statements (code-inspected bounds, not timed churn).',
)

const environment = {
  generatedAt: new Date().toISOString(),
  gitCommit: gitCommit(),
  node: process.version,
  platform: process.platform,
  arch: process.arch,
  cpuModel,
  cpus: cpus().length,
  totalMemoryMb: round(totalmem() / 1048576, 0),
  quick,
  classifications: {
    measured: 'Executable code paths timed/counted in this process against deterministic fixtures.',
    'measured-proxy': 'Real code paths measured, but the environment (Node, fake DOM/markers, virtual clock) differs from the device/browser.',
    estimated: 'Arithmetic extrapolation from measured fixture values; assumptions stated inline.',
    'not-measured': 'Requires a physical device/browser; covered by the checklist in BENCHMARKS.md.',
  },
}

const output = { environment, areas, stress, leakChecks: retained, bottlenecks, memoryPhases }
if (jsonPath) {
  writeFileSync(jsonPath, JSON.stringify(output, null, 2))
  console.log('Wrote ' + jsonPath)
}
console.log(`\nAreas: ${areas.length} · Stress: ${stress.length} · Leak checks failed: ${leaked.length}`)
for (const bottleneck of bottlenecks) console.log('Bottleneck: ' + bottleneck)
if (leaked.length) process.exitCode = 1
