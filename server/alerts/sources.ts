import { createHash } from 'node:crypto'
import { parse } from 'parse5'
import type { DefaultTreeAdapterTypes } from 'parse5'
import bindings from 'gtfs-realtime-bindings'
import type { transit_realtime } from 'gtfs-realtime-bindings'
import { atlantaDay, atlantaInstant, dayMs, parseMartaEvent, serviceDayStart } from '../../shared/atlantaTime.ts'
import { stationKey } from '../../shared/stationNames.ts'
import type { AlertCall, AlertCategory, AlertPeriod, AlertSeverity, RailAlert } from '../../shared/alerts.ts'
import { railStationFromStop, routeLine, stationNames, tripCalls, tripCallsInPeriod, tripLine, websiteCancellation } from './trips.ts'

const realtime = bindings.transit_realtime
export const website = 'https://itsmarta.com/default.aspx'
const serviceUpdates = 'https://itsmarta.com/ride/alerts'
const feedBase = 'https://gtfs-rt.itsmarta.com/TMGTFSRealTimeWebService/'
export const alertFeedUrl = feedBase + 'alert/alerts.pb'
export const tripFeedUrl = feedBase + 'tripupdate/tripupdates.pb'

export function officialLink(value?: string) {
  if (!value) return serviceUpdates
  try {
    const url = new URL(value, website)
    if (url.protocol === 'https:' && (url.hostname === 'itsmarta.com' || url.hostname.endsWith('.itsmarta.com')) && !url.username && !url.password) {
      url.search = ''
      return url.href
    }
  } catch (error) { console.error(error)
    // The published alert text remains available even without a valid URL.
  }
  return serviceUpdates
}

const uniq = (items: string[]) => [...new Set(items)].sort()
const identity = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 24)

function lineMentions(text: string) {
  const result: string[] = []
  for (const match of text.matchAll(/\b((?:red|gold|blue|green)(?:(?:\s*(?:,|\/|&|and|-)\s*)(?:red|gold|blue|green))*)\s+lines?\b/gi)) {
    result.push(...(match[1].toUpperCase().match(/RED|GOLD|BLUE|GREEN/g) ?? []))
  }
  return uniq(result)
}

const aliases = ['OMNI DOME', 'LINDBERGH', 'BROOKHAVEN', 'INMAN PARK', 'LAKEWOOD', 'NORTH AVENUE']
const knownStations = [...stationNames.keys(), ...aliases].sort((a, b) => b.length - a.length)
function mentions(text: string) {
  let terms = ' ' + text.toUpperCase().replace(/[^A-Z0-9]+/g, ' ') + ' '
  const stations: string[] = []
  for (const name of knownStations) {
    if (!terms.includes(' ' + name + ' ')) continue
    const key = name === 'NORTH AVENUE' ? 'NORTH AVE' : stationKey(name)
    stations.push(key)
    terms = terms.replaceAll(' ' + name + ' ', ' ')
  }
  return uniq(stations)
}

const monthNames = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const writtenDate = /\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+(\d{1,2})(?:,\s*(\d{4}))?\b/gi
const clockPattern = '(\\d{1,2})(?::([0-5]\\d))?\\s*([ap])\\.?m\\.?'
function clockSeconds(hour: string, minute: string | undefined, meridiem: string) {
  return +hour >= 1 && +hour <= 12 ? ((+hour % 12 + (meridiem.toLowerCase() === 'p' ? 12 : 0)) * 60 + +(minute ?? 0)) * 60 : undefined
}

function noticeDay(text: string, reference: number) {
  const dates = [...text.matchAll(writtenDate)]
  if (dates.length !== 1) return undefined
  const [, name, day, year] = dates[0]
  const month = monthNames.indexOf(name.slice(0, 3).toLowerCase())
  const nearbyYear = new Date(atlantaDay(reference)).getUTCFullYear()
  const choices = (year ? [+year] : [nearbyYear - 1, nearbyYear, nearbyYear + 1])
    .map(y => Date.UTC(y, month, +day)).filter(date => new Date(date).getUTCMonth() === month)
    .sort((a, b) => Math.abs(a - reference) - Math.abs(b - reference))
  return choices[0]
}

function noticePeriod(text: string, day: number | undefined, listingExpiresAt: number | null): {
  periods: AlertPeriod[]; periodBasis: RailAlert['periodBasis']
} {
  const time = new RegExp('\\bfrom\\s+' + clockPattern + '\\s+to\\s+' + clockPattern, 'i').exec(text)
  if (time && day !== undefined) {
    const start = clockSeconds(time[1], time[2], time[3])
    const end = clockSeconds(time[4], time[5], time[6])
    if (start !== undefined && end !== undefined && end !== start) {
      const from = atlantaInstant(day, start)
      const until = atlantaInstant(day + (end < start ? dayMs : 0), end)
      if (from !== undefined && until !== undefined) {
        return { periods: [{ start: from, end: until }], periodBasis: 'official notice' }
      }
    }
  }
  // A dated notice is not automatically in effect before that date.
  if (day !== undefined) {
    const start = atlantaInstant(day, 0) ?? null
    const end = listingExpiresAt !== null && start !== null && listingExpiresAt > start ? listingExpiresAt : null
    return { periods: [{ start, end }], periodBasis: end === null ? 'official notice' : 'website listing' }
  }
  return { periods: [{ start: null, end: listingExpiresAt }], periodBasis: 'website listing' }
}

function classifyText(text: string): AlertCategory {
  if (/\bcancell?ed\b/i.test(text) && !/\b(?:may|could|might|potentially)\s+be\s+cancell?ed\b/i.test(text)) return 'cancellation'
  if (/\bno trains? (?:will )?(?:serve|service|stop at)\b|\bstation (?:is|will be) closed\b/i.test(text)) return 'station closure'
  if (/\b(?:skip(?:ping)?|bypass(?:ing)?|pass through without stopping)\b/i.test(text)) return 'skipped stop'
  if (/\bdelay(?:s|ed)?\b/i.test(text)) return 'delay'
  return 'disruption'
}

const severityFor = (category: AlertCategory): AlertSeverity => category === 'cancellation' || category === 'station closure'
  ? 'severe' : category === 'delay' || category === 'skipped stop' ? 'warning' : 'info'

export function* walk(root: DefaultTreeAdapterTypes.Node) {
  const stack = [root]
  while (stack.length) {
    const node = stack.pop()!
    yield node
    if ('childNodes' in node) {
      for (let index = node.childNodes.length - 1; index >= 0; index--) stack.push(node.childNodes[index])
    }
  }
}

export function attribute(node: DefaultTreeAdapterTypes.Node, name: string) {
  return 'attrs' in node ? node.attrs.find(attr => attr.name === name)?.value : undefined
}

function hasClass(node: DefaultTreeAdapterTypes.Node, name: string) {
  return attribute(node, 'class')?.split(/\s+/).includes(name)
}

export function textContent(node: DefaultTreeAdapterTypes.Node) {
  return [...walk(node)].map(part => 'value' in part && part.nodeName === '#text' ? part.value : '').join('')
    .replace(/\s+/g, ' ').trim()
}

export function websiteAlertRows(html: string, mode: 'train' | 'bus') {
  const markers = [...walk(parse(html))].filter(node => hasClass(node, 'mini-service-updates__trigger-label--' + mode))
  if (markers.length !== 1) throw new Error('MARTA ' + mode + ' alert section missing')
  let rail: DefaultTreeAdapterTypes.Node | null = markers[0]
  while (rail && !hasClass(rail, 'mini-service-updates__item')) rail = 'parentNode' in rail ? rail.parentNode : null
  if (!rail) throw new Error('MARTA train alert listing missing')
  const contents = [...walk(rail)]
  const rows = contents.filter(node => node.nodeName === 'li' && hasClass(node, 'mini-service-updates__alert'))
  const count = contents.find(node => hasClass(node, 'mini-service-updates__alert-number'))
  if (!rows.length && !/no (?:service advisories|train alerts|bus alerts)/i.test(textContent(rail))
    && (!count || textContent(count) !== '0')) {
    throw new Error('MARTA ' + mode + ' alert listing could not be validated')
  }
  return rows.flatMap(row => {
    const descriptions = [...walk(row)].filter(node => hasClass(node, 'mini-service-updates__alert-description'))
    const details = descriptions[0]
    const text = details ? textContent(details) : ''
    if (!text && /no (?:service advisories|bus alerts|train alerts)/i.test(textContent(row))) return []
    if (!text) throw new Error('MARTA ' + mode + ' notice text missing')
    const expiry = descriptions.map(textContent).find(value => /^Expire at:/i.test(value))
    const anchor = details && [...walk(details)].find(node => node.nodeName === 'a' && !!attribute(node, 'href'))
    const link = (anchor && attribute(anchor, 'href'))
      ?? text.match(/\b(?:www\.)?itsmarta\.com\/[a-z0-9._/-]+/i)?.[0]
    const url = officialLink(link?.startsWith('http') || link?.startsWith('/') ? link : link && 'https://' + link.replace(/\.$/, ''))
    return { text, expiry, url }
  })
}

export function parseWebsiteAlerts(html: string, now: number): RailAlert[] {
  const parsed = websiteAlertRows(html, 'train').map(({ text, expiry, url }) => {
    const listingExpiresAt = (expiry && parseMartaEvent(expiry.replace(/^Expire at:\s*/i, ''), now)) || null
    const category = classifyText(text)
    const serviceText = text.split(/\bbus (?:shuttle|bridge)\b/i)[0]
    const stations = mentions(serviceText)
    const explicitLines = lineMentions(text)
    const lines = explicitLines.length ? explicitLines : uniq(stations.flatMap(station => stationNames.get(station)?.lines ?? []))
    const day = noticeDay(text, listingExpiresAt ?? now)
    let calls: AlertCall[] = []
    if (category === 'cancellation' && day !== undefined && explicitLines.length === 1) {
      const cancellation = new RegExp(clockPattern + '\\s*,?\\s*(north|south|east|west)bound departure from ([^,;]+?)\\s+(?:was|is|will be) cancell?ed', 'i').exec(text)
      const dateToken = [...text.matchAll(writtenDate)][0]
      const intervening = cancellation && dateToken
        ? dateToken.index < cancellation.index
          ? text.slice(dateToken.index + dateToken[0].length, cancellation.index)
          : text.slice(cancellation.index + cancellation[0].length, dateToken.index)
        : undefined
      if (cancellation && intervening !== undefined && !/[.!?](?:\s|$)/.test(intervening)) {
        const seconds = clockSeconds(cancellation[1], cancellation[2], cancellation[3])
        const time = seconds === undefined ? undefined : atlantaInstant(day, seconds)
        const station = mentions(cancellation[5])
        if (time !== undefined && station.length === 1) calls = websiteCancellation(station[0], explicitLines[0], cancellation[4][0].toUpperCase(), time)
      }
    }
    const segments: [string, string][] = []
    const between = /\bbetween\s+(.+?)\s+and\s+([^.;,]+)(?:[.;,]|$)/i.exec(serviceText)
    if (between) {
      const from = mentions(between[1])
      const to = mentions(between[2])
      if (from.length === 1 && to.length === 1 && from[0] !== to[0]) segments.push([from[0], to[0]])
    }
    return {
      id: 'web/' + identity(url === serviceUpdates ? text.toUpperCase() : url), source: 'MARTA website',
      sourceId: null, title: '', text, url, publishedAt: null, listingExpiresAt, ...noticePeriod(text, day, listingExpiresAt),
      sourceTimes: expiry ? { listingExpiration: expiry } : undefined,
      category, severity: severityFor(category), lines, stations, tripIds: uniq(calls.map(call => call.tripId)), segments, calls,
    } satisfies RailAlert
  })
  return parsed.map((alert, _, all) => all.filter(other => other.id === alert.id).length > 1
    ? { ...alert, id: alert.id + '/' + identity(alert.text) } : alert)
}

export function english(text?: transit_realtime.ITranslatedString | null) {
  const choices = text?.translation ?? []
  return (choices.find(item => item.language?.toLowerCase().startsWith('en')) ?? choices[0])?.text ?? ''
}

function millis(value: unknown) {
  const numeric = Number(value)
  return Number.isSafeInteger(numeric) && numeric > 0 && numeric < 8_640_000_000_000 ? numeric * 1000 : null
}

function decode(bytes: Uint8Array, now: number) {
  const feed = realtime.FeedMessage.decode(bytes)
  const timestamp = millis(feed.header.timestamp)
  if (feed.header.incrementality !== realtime.FeedHeader.Incrementality.FULL_DATASET
    || (timestamp !== null && Math.abs(timestamp - now) > 15 * 60_000)) throw new Error('MARTA GTFS snapshot is incomplete or old')
  return feed.entity.filter(entity => !entity.isDeleted)
}

function rawPeriods(periods?: transit_realtime.ITimeRange[] | null) {
  return periods?.map(period => ({
    start: Object.hasOwn(period, 'start') && period.start != null ? String(period.start) : null,
    end: Object.hasOwn(period, 'end') && period.end != null ? String(period.end) : null,
  }))
}

export function parseGtfsAlerts(bytes: Uint8Array, now: number): RailAlert[] {
  return decode(bytes, now).flatMap(entity => {
    const alert = entity.alert
    if (!alert) return []
    const periods = (alert.impactPeriod?.length ? alert.impactPeriod : alert.activePeriod ?? [])
      .map(period => ({ start: millis(period.start), end: millis(period.end) }))
      .filter(period => period.end === null || period.start === null || period.end > period.start)
    const lines: string[] = []
    const stations: string[] = []
    const tripIds: string[] = []
    const calls: AlertCall[] = []
    const tripImpacts: NonNullable<RailAlert['tripImpacts']> = []
    const selectors: NonNullable<RailAlert['selectors']> = []
    let rail = false
    const noService = alert.effect === realtime.Alert.Effect.NO_SERVICE
    for (const selector of alert.informedEntity ?? []) {
      const routeId = selector.routeId || selector.trip?.routeId
      const tripId = selector.trip?.tripId
      const indexedLine = tripLine(tripId)
      const line = routeId ? routeLine(routeId) : indexedLine
      if (routeId && !line && selector.routeType !== 1) continue
      if (selector.routeType != null && Object.hasOwn(selector, 'routeType') && selector.routeType !== 1 && !line) continue
      const railType = selector.routeType === 1
      const station = railStationFromStop(selector.stopId, !!line || railType)
      if (!line && !station && !railType) continue
      rail = true
      selectors.push({ routeId: routeId || undefined, tripId: tripId || undefined,
        stopId: selector.stopId || undefined, serviceDate: selector.trip?.startDate || undefined })
      if (line) lines.push(line)
      if (station) {
        stations.push(station)
        if (!line) lines.push(...(stationNames.get(station)?.lines ?? []))
      }
      if (!tripId) continue
      tripIds.push(tripId)
      if (!noService || !indexedLine || (routeId && indexedLine !== line) || (selector.stopId && !station)) continue
      const selectedStop = selector.stopId ? { stopId: selector.stopId } : undefined
      const kind = selectedStop ? 'skipped stop' : 'cancellation'
      if (selector.trip?.startDate) {
        calls.push(...tripCalls(tripId, selector.trip.startDate, kind, selectedStop))
        tripImpacts.push({ tripId, serviceDate: selector.trip.startDate, kind, stopId: selectedStop?.stopId })
      }
      else if (periods.length === 1) calls.push(...tripCallsInPeriod(tripId, periods[0], selectedStop))
    }
    if (!rail) return []
    const category: AlertCategory = noService
      ? calls.some(call => call.kind === 'cancellation') || (tripIds.length > 0 && stations.length === 0) ? 'cancellation'
        : calls.length ? 'skipped stop' : stations.length ? 'station closure' : 'disruption'
      : alert.effect === realtime.Alert.Effect.SIGNIFICANT_DELAYS ? 'delay' : 'disruption'
    const title = english(alert.headerText)
    const text = english(alert.descriptionText) || title
    const severity = alert.severityLevel === realtime.Alert.SeverityLevel.SEVERE ? 'severe'
      : alert.severityLevel === realtime.Alert.SeverityLevel.WARNING ? 'warning'
      : alert.severityLevel === realtime.Alert.SeverityLevel.INFO ? 'info' : noService ? 'severe' : severityFor(category)
    return [{ id: 'alert/' + entity.id, source: 'GTFS alerts', sourceId: entity.id, title, text,
      publishedAt: null, listingExpiresAt: null, url: officialLink(english(alert.url)),
      periods, category, severity, lines: uniq(lines), stations: uniq(stations),
      sourceTimes: { activePeriods: rawPeriods(alert.activePeriod), impactPeriods: rawPeriods(alert.impactPeriod) },
      tripIds: uniq(tripIds), segments: [], calls: uniqueCalls(calls), selectors, tripImpacts,
      effectCode: alert.effect ?? undefined, causeCode: alert.cause ?? undefined,
    }]
  })
}

function uniqueCalls(calls: AlertCall[]) {
  return [...new Map(calls.map(call => [JSON.stringify(call), call])).values()]
    .sort((first, second) => first.scheduledDeparture - second.scheduledDeparture || first.tripId.localeCompare(second.tripId))
}

export function parseGtfsTrips(bytes: Uint8Array, now: number): RailAlert[] {
  return decode(bytes, now).flatMap(entity => {
    const update = entity.tripUpdate
    const tripId = update?.trip.tripId
    const date = update?.trip.startDate
    const indexedLine = tripLine(tripId)
    const line = update?.trip.routeId ? routeLine(update.trip.routeId) : indexedLine
    if (!update || !tripId || !date || !line) return []
    const canceled = update.trip.scheduleRelationship === realtime.TripDescriptor.ScheduleRelationship.CANCELED
    const skipped = (update.stopTimeUpdate ?? []).filter(stop => stop.scheduleRelationship === realtime.TripUpdate.StopTimeUpdate.ScheduleRelationship.SKIPPED)
    if (!canceled && !skipped.length) return []
    const calls = indexedLine !== line ? [] : canceled ? tripCalls(tripId, date, 'cancellation')
      : uniqueCalls(skipped.flatMap(stop => tripCalls(tripId, date, 'skipped stop', {
        stopId: Object.hasOwn(stop, 'stopId') ? stop.stopId : undefined,
        sequence: Object.hasOwn(stop, 'stopSequence') ? stop.stopSequence : undefined,
      })))
    // A dated trip outside the cached timetable is still an official notice, but can't mark a board row.
    const serviceDay = Date.parse(date.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3') + 'T00:00:00Z')
    if (!Number.isFinite(serviceDay)) return []
    const end = calls.length ? Math.max(...calls.map(call => call.scheduledDeparture)) + 30 * 60_000
      : atlantaInstant(serviceDay + dayMs, 3 * 3600) ?? serviceDay + dayMs
    const stations = uniq(canceled ? calls.map(call => call.station) : [...calls.map(call => call.station),
      ...skipped.flatMap(stop => railStationFromStop(stop.stopId, true) ?? [])])
    const category = canceled ? 'cancellation' : 'skipped stop'
    const tripImpacts: NonNullable<RailAlert['tripImpacts']> = indexedLine !== line ? [] : canceled
      ? [{ tripId, serviceDate: date, kind: 'cancellation' }]
      : skipped.flatMap(stop => {
        const stopId = stop.stopId || undefined
        const sequence = Object.hasOwn(stop, 'stopSequence') ? stop.stopSequence ?? undefined : undefined
        return stopId || sequence !== undefined ? [{ tripId, serviceDate: date, kind: 'skipped stop', stopId, sequence }] : []
      })
    return [{ id: 'trip/' + entity.id + '/' + date, source: 'GTFS trip updates', sourceId: entity.id,
      title: canceled ? 'Trip canceled' : 'Stops skipped', text: '', url: serviceUpdates,
      publishedAt: millis(update.timestamp), listingExpiresAt: null, periods: [{ start: serviceDayStart(serviceDay), end }],
      periodBasis: 'trip tracking',
      sourceTimes: Object.hasOwn(update, 'timestamp') && update.timestamp != null ? { updateTimestamp: String(update.timestamp) } : undefined,
      category, severity: severityFor(category), lines: [line], stations, tripIds: [tripId], segments: [], calls, tripImpacts,
      selectors: [{ tripId, routeId: update.trip.routeId || undefined, serviceDate: date }] }]
  })
}
