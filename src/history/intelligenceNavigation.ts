import { unifiedDefaults } from './filterState.ts'

export const intelligenceGroups = [
  { id: 'performance', title: 'Service performance', description: 'Delays, prediction accuracy and connection reliability.' },
  { id: 'disruptions', title: 'Disruptions', description: 'Live alerts, cancellations and changes to final service.' },
  { id: 'trends', title: 'Trends', description: 'Historical comparisons and recurring patterns.' },
  { id: 'data', title: 'Data & history', description: 'Coverage, archived evidence and storage diagnostics.' },
] as const
export const intelligenceReports = [
  { id: 'delay', group: 'performance', slug: 'delays', title: 'Delays' },
  { id: 'prediction', group: 'performance', slug: 'predictions', title: 'Prediction accuracy' },
  { id: 'reliability', group: 'performance', slug: 'reliability', title: 'Connection reliability' },
  { id: 'alerts', group: 'disruptions', slug: 'alerts', title: 'Live alerts' },
  { id: 'cancellations', group: 'disruptions', slug: 'cancellations', title: 'Cancellation history' },
  { id: 'promotion', group: 'disruptions', slug: 'final-service', title: 'Final service changes' },
  { id: 'trends', group: 'trends', slug: '', title: 'Historical trends' },
  { id: 'coverage', group: 'data', slug: 'coverage', title: 'Coverage & data quality' },
  { id: 'archive', group: 'data', slug: 'archive', title: 'Service archive' },
  { id: 'lifecycle', group: 'data', slug: 'alert-lifecycle', title: 'Alert lifecycle' },
  { id: 'storage', group: 'data', slug: 'storage', title: 'Storage' },
] as const
export type IntelligencePage = 'home' | typeof intelligenceReports[number]['id']
const legacyPages: Record<string, IntelligencePage> = {
  '#network': 'coverage', '#prediction': 'prediction', '#connection': 'reliability', '#delays': 'delay',
  '#service': 'alerts', '#final': 'promotion', '#trends': 'trends', '#archive': 'archive', '#lifecycle': 'lifecycle',
}
const pathFor = (page: IntelligencePage) => {
  const report = intelligenceReports.find(report => report.id === page)
  return report ? '/intelligence/' + report.group + (report.slug ? '/' + report.slug : '') : '/intelligence'
}

export function parseIntelligenceHash(hash: string) {
  const legacy = legacyPages[hash]
  const [path, query = ''] = hash.replace(/^#/, '').split('?')
  const matched = !!legacy || path === '/intelligence' || path.startsWith('/intelligence/')
  const report = intelligenceReports.find(report => pathFor(report.id) === path)
  const page: IntelligencePage = legacy ?? report?.id ?? 'home'
  const params = new URLSearchParams(query)
  const filters = { ...unifiedDefaults }
  if (matched) for (const key of Object.keys(filters)) if (params.has(key)) filters[key] = (params.get(key) ?? '').trim().slice(0, 120)
  if (filters.mode !== 'bus') filters.mode = 'rail'
  filters.latestServiceDay = filters.from || filters.to ? '' : '1'
  return { page, filters, matched, invalid: matched && !legacy && !report && path !== '/intelligence' }
}

export function intelligenceHref(page: IntelligencePage, filters: Record<string, string>) {
  const query = new URLSearchParams()
  for (const key of Object.keys(unifiedDefaults).sort()) {
    const value = filters[key]
    if (value !== undefined && value !== '') query.set(key, value)
  }
  return '#' + pathFor(page) + (query.size ? '?' + query.toString() : '')
}
