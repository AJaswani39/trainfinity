import { createHash } from 'node:crypto'
import bindings from 'gtfs-realtime-bindings'
import type { transit_realtime } from 'gtfs-realtime-bindings'
import { parse } from 'parse5'
import type { BusAlert, BusCatalog, BusTripUpdate, BusVehicle } from '../shared/bus.ts'
import { atlantaInstant, dayMs, parseMartaEvent } from '../shared/atlantaTime.ts'
import { alertFeedUrl, attribute, english, officialLink, textContent, tripFeedUrl, walk, website, websiteAlertRows } from './alerts/sources.ts'
import { officialBody } from './alerts/upstream.ts'

const { transit_realtime: gtfs } = bindings
const vehicleUrl = 'https://gtfs-rt.itsmarta.com/TMGTFSRealTimeWebService/vehicle/vehiclepositions.pb'
const rerouteUrl = 'https://itsmarta.com/bus-reroutes.aspx'
const mime = 'application/protocol-buffer'
const maxPositionAge = 5 * 60_000
const maxFeedAge = 10 * 60_000

function time(value: unknown) {
  const seconds = Number(value)
  return Number.isSafeInteger(seconds) && seconds > 0 && seconds < 8_640_000_000_000 ? seconds * 1000 : null
}

function fresh(at: number | null, now: number, maxAge: number) {
  return at !== null && at <= now + 60_000 && at >= now - maxAge
}

function ownNumber(object: object, key: string) {
  const value = Object.getOwnPropertyDescriptor(object, key)?.value
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

async function readFeed(url: string) {
  const decode = gtfs.FeedMessage.decode(new Uint8Array(await officialBody(url, mime)))
  const observedAt = time(decode.header.timestamp)
  if (!fresh(observedAt, Date.now(), maxFeedAge) || decode.header.incrementality !== gtfs.FeedHeader.Incrementality.FULL_DATASET) {
    throw new Error('MARTA bus feed was stale or incomplete')
  }
  return { at: observedAt!, entities: decode.entity.filter(entity => !entity.isDeleted) }
}

export function vehicleRecords(entities: transit_realtime.IFeedEntity[], now: number, catalog: BusCatalog) {
  const vehicles = new Map<string, BusVehicle>()
  for (const entity of entities) {
    const vehicle = entity.vehicle
    const id = vehicle?.vehicle?.id?.trim() || vehicle?.vehicle?.label?.trim()
    const position = vehicle?.position
    const observedAt = time(vehicle?.timestamp)
    const routeId = vehicle?.trip?.routeId ?? null
    // A route explicitly identified as outside the static bus network cannot be classified here.
    if (!vehicle || !id || !position || !fresh(observedAt, now, maxPositionAge)
      || routeId && !Object.hasOwn(catalog.routes, routeId)
      || !Number.isFinite(position.latitude) || !Number.isFinite(position.longitude)
      || Math.abs(position.latitude) > 90 || Math.abs(position.longitude) > 180) continue
    const bearing = ownNumber(position, 'bearing')
    const record: BusVehicle = { id, label: vehicle.vehicle?.label?.trim() || id, routeId,
      tripId: vehicle.trip?.tripId ?? null, serviceDate: vehicle.trip?.startDate ?? null,
      observedAt: observedAt!, latitude: position.latitude, longitude: position.longitude,
      bearing: bearing !== null && bearing >= 0 && bearing < 360 ? bearing : null, destination: null }
    if ((vehicles.get(id)?.observedAt ?? -Infinity) < observedAt!) vehicles.set(id, record)
  }
  return [...vehicles.values()]
}

export function tripRecords(entities: transit_realtime.IFeedEntity[], at: number, catalog: BusCatalog) {
  const trips = new Map<string, BusTripUpdate>()
  const ambiguous = new Set<string>()
  for (const entity of entities) {
    const update = entity.tripUpdate
    const trip = update?.trip
    const id = trip?.tripId
    const date = trip?.startDate
    const routeId = trip?.routeId ?? null
    const observedAt = time(update?.timestamp) ?? at
    if (!trip || !id || !date || !/^\d{8}$/.test(date) || !fresh(observedAt, at, maxFeedAge)
      || routeId && !Object.hasOwn(catalog.routes, routeId)) continue
    const relationships = gtfs.TripDescriptor.ScheduleRelationship
    if (trip.scheduleRelationship != null && trip.scheduleRelationship !== relationships.SCHEDULED
      && trip.scheduleRelationship !== relationships.CANCELED) continue
    const calls = (update.stopTimeUpdate ?? []).flatMap(call => {
      const sequence = ownNumber(call, 'stopSequence')
      const stopId = call.stopId || null
      if (!stopId && sequence === null) return []
      const relationship = gtfs.TripUpdate.StopTimeUpdate.ScheduleRelationship
      return [{ sequence, stopId, skipped: call.scheduleRelationship === relationship.SKIPPED,
        noData: call.scheduleRelationship === relationship.NO_DATA, arrival: time(call.arrival?.time),
        departure: time(call.departure?.time), arrivalDelay: call.arrival ? ownNumber(call.arrival, 'delay') : null,
        departureDelay: call.departure ? ownNumber(call.departure, 'delay') : null }]
    })
    if (!calls.length && trip.scheduleRelationship !== relationships.CANCELED) continue
    const key = date + '/' + id
    const record = { tripId: id, routeId, serviceDate: date, observedAt, canceled: trip.scheduleRelationship === relationships.CANCELED, calls }
    const previous = trips.get(key)
    if (!previous || observedAt > previous.observedAt) {
      trips.set(key, record)
      ambiguous.delete(key)
    } else if (previous.observedAt === observedAt && JSON.stringify(previous) !== JSON.stringify(record)) ambiguous.add(key)
  }
  return [...trips].filter(([key]) => !ambiguous.has(key)).map(([, update]) => update)
}

export function websiteBusAlerts(html: string, now: number, catalog: BusCatalog): BusAlert[] {
  const notices = new Map<string, Map<string, BusAlert>>()
  for (const { text, expiry, url } of websiteAlertRows(html, 'bus')) {
    const routeNumbers = new Set([...text.matchAll(/\b(?:routes?|rt\.?)\s*#?\s*(\d+[A-Z]?)(?:\b)/gi)]
      .map(match => match[1].toUpperCase()))
    const id = 'web/' + createHash('sha256').update(text).digest('hex').slice(0, 24)
    const endsAt = (expiry && parseMartaEvent(expiry.replace(/^Expire at:\s*/i, ''), now)) || null
    const variant = JSON.stringify([url, endsAt])
    const group = notices.get(id) ?? new Map<string, BusAlert>()
    group.set(variant, { id,
      routes: Object.entries(catalog.routes).filter(([, [number]]) => routeNumbers.has(number.toUpperCase())).map(([id]) => id),
      stops: [], text, url, startsAt: null, endsAt })
    notices.set(id, group)
  }
  return [...notices.values()].flatMap(group => [...group].map(([variant, alert]) =>
    group.size === 1 ? alert : { ...alert, id: alert.id + '/' + createHash('sha256').update(variant).digest('hex').slice(0, 24) }))
}

export function websiteReroutes(html: string, catalog: BusCatalog): BusAlert[] {
  const panels = [...walk(parse(html))].filter(node => attribute(node, 'role') === 'tabpanel' &&
    ['tab-1', 'tab-2'].includes(attribute(node, 'aria-labelledby') ?? ''))
  if (panels.length !== 2) throw new Error('MARTA bus reroute advisory panels missing')
  const records: BusAlert[] = []
  for (const panel of panels) {
    if (!('childNodes' in panel)) continue
    let lines: string[] = []
    function save() {
      if (!lines.length) return
      const heading = lines[0]
      const numbers = new Set([...heading.matchAll(/(?:#|\bRoutes?\s+)\s*(\d+[A-Z]?)(?=\b)/gi)]
        .map(match => match[1].toUpperCase()))
      const routes = Object.entries(catalog.routes).filter(([, [number]]) => numbers.has(number.toUpperCase())).map(([id]) => id)
      const when = lines.find(line => /^WHEN\s*:/i.test(line)) ?? ''
      const dates = [...when.matchAll(/\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.? \d{1,2},? \d{4}\b/gi)]
        .map(match => Date.parse(match[0] + ' UTC')).filter(Number.isFinite)
      const start = dates[0]
      const last = dates.at(-1)
      const singleDay = dates.length === 1 && !/until|through|[–—]|\d\s*-\s*\w/i.test(when)
      const end = dates.length > 1 || singleDay ? last! + dayMs : undefined
      const text = lines.join(' · ')
      if (routes.length) records.push({ id: 'reroute/' + createHash('sha256').update(text).digest('hex').slice(0, 24),
        text, url: rerouteUrl, routes, stops: [], startsAt: start === undefined ? null : atlantaInstant(start, 0) ?? null,
        endsAt: end === undefined ? null : atlantaInstant(end, 0) ?? null })
      lines = []
    }
    for (const child of panel.childNodes) {
      const text = textContent(child)
      if (child.nodeName === 'hr' || /^(?:REROUTE|DELAY)\s+ADVISORY\s*:/i.test(text)) {
        save()
        if (child.nodeName !== 'hr') lines.push(text)
      } else if (lines.length && text && !/^view bus reroute$/i.test(text)) lines.push(text)
    }
    save()
  }
  return records
}

function serviceAlerts(entities: transit_realtime.IFeedEntity[], catalog: BusCatalog): BusAlert[] {
  return entities.flatMap(entity => {
    const notice = entity.alert
    if (!notice) return []
    const relevant = (notice.informedEntity ?? []).filter(selector => {
      const route = selector.routeId || selector.trip?.routeId
      return route ? Object.hasOwn(catalog.routes, route) : selector.routeType === 3
        || selector.stopId && Object.hasOwn(catalog.stops, selector.stopId)
    })
    if (!relevant.length) return []
    const text = [english(notice.headerText), english(notice.descriptionText)].filter(Boolean).join(' · ')
    if (!text) return []
    const ranges = notice.impactPeriod?.length ? notice.impactPeriod : notice.activePeriod
    return (ranges?.length ? ranges : [{}]).map((range, index) => ({
      id: 'gtfs/' + entity.id + '/' + index,
      routes: [...new Set(relevant.flatMap(selector => selector.routeId || selector.trip?.routeId || []))],
      stops: [...new Set(relevant.flatMap(selector => selector.stopId || []))],
      text, url: officialLink(english(notice.url)), startsAt: time(range.start), endsAt: time(range.end),
    }))
  })
}

export async function getBusVehicles(catalog: BusCatalog) {
  const { at, entities } = await readFeed(vehicleUrl)
  return { at, data: vehicleRecords(entities, Date.now(), catalog) }
}

export async function getBusUpdates(catalog: BusCatalog) {
  const { at, entities } = await readFeed(tripFeedUrl)
  return { at, data: tripRecords(entities, at, catalog) }
}

export async function getBusAlerts(catalog: BusCatalog) {
  const { at, entities } = await readFeed(alertFeedUrl)
  return { at, data: serviceAlerts(entities, catalog) }
}

export async function getWebsiteBusAlerts(catalog: BusCatalog) {
  const resources = await Promise.allSettled([website, rerouteUrl].map(async (url, index) => {
    const text = new TextDecoder().decode(await officialBody(url, 'text/html'))
    return index === 0 ? websiteBusAlerts(text, Date.now(), catalog) : websiteReroutes(text, catalog)
  }))
  if (resources.every(result => result.status === 'rejected')) throw new Error('MARTA bus advisories unavailable')
  const at = Date.now()
  return { at, fresh: resources.every(result => result.status === 'fulfilled'),
    data: resources.flatMap(result => result.status === 'fulfilled' ? result.value : []) }
}
