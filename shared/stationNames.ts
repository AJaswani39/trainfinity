const stationAliases = new Map([
  ['OMNI DOME', 'SEC DISTRICT'],
  ['LINDBERGH', 'LINDBERGH CENTER'],
  ['BROOKHAVEN', 'BROOKHAVEN OGLETHORPE'],
  ['INMAN PARK', 'INMAN PARK REYNOLDSTOWN'],
  ['LAKEWOOD', 'LAKEWOOD FT MCPHERSON'],
])

const keyCache = new Map<string, string>()

export function stationKey(value: string) {
  const cached = keyCache.get(value)
  if (cached !== undefined) return cached
  const normalized = value.toUpperCase().replace(/\./g, '').replace(/[^A-Z0-9]+/g, ' ').trim().replace(/ STATION$/, '')
  const key = stationAliases.get(normalized) ?? normalized
  // Pure-function memo: station/destination vocabularies are tiny, but feed
  // strings are unbounded, so clear wholesale like the other bounded caches.
  if (keyCache.size >= 512) keyCache.clear()
  keyCache.set(value, key)
  return key
}

export const directionNames: Readonly<Record<string, string>> = {
  N: 'Northbound', S: 'Southbound', E: 'Eastbound', W: 'Westbound',
}
