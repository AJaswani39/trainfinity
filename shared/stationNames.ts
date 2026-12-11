const stationAliases = new Map([
  ['OMNI DOME', 'SEC DISTRICT'],
  ['LINDBERGH', 'LINDBERGH CENTER'],
  ['BROOKHAVEN', 'BROOKHAVEN OGLETHORPE'],
  ['INMAN PARK', 'INMAN PARK REYNOLDSTOWN'],
  ['LAKEWOOD', 'LAKEWOOD FT MCPHERSON'],
])

export function stationKey(value: string) {
  const normalized = value.toUpperCase().replace(/\./g, '').replace(/[^A-Z0-9]+/g, ' ').trim().replace(/ STATION$/, '')
  return stationAliases.get(normalized) ?? normalized
}

export const directionNames: Readonly<Record<string, string>> = {
  N: 'Northbound', S: 'Southbound', E: 'Eastbound', W: 'Westbound',
}
