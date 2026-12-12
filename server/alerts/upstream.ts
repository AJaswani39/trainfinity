const requests = new Map<string, { until: number; body: Promise<ArrayBuffer> }>()

/** Share the official response between rail and bus consumers that poll around the same time. */
export function officialBody(url: string, accept: string) {
  const cached = requests.get(url)
  if (cached && Date.now() < cached.until) return cached.body
  const body = fetch(url, { signal: AbortSignal.timeout(8_000), redirect: 'error',
    headers: { Accept: accept, 'User-Agent': 'Mozilla/5.0 (trainFinity transit data)' } }).then(response => {
    if (!response.ok) throw new Error('MARTA upstream unavailable')
    return response.arrayBuffer()
  }).catch(error => {
    if (requests.get(url)?.body === body) requests.delete(url)
    throw error
  })
  requests.set(url, { until: Date.now() + 20_000, body })
  return body
}
