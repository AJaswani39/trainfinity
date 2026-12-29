export function buildQuery(params: Record<string, string>): string {
  return new URLSearchParams(
    Object.fromEntries(Object.entries(params).sort(([a], [b]) => a.localeCompare(b)).filter(([, value]) => value !== undefined && value !== null && value !== ''))
  ).toString()
}
