import { performance } from 'node:perf_hooks'

/** Emit one compact phase breakdown only when the operation exceeds one second. */
export function historyTiming(operation: string) {
  const started = performance.now()
  let previous = started
  const phasesMs: Record<string, number> = {}
  return {
    mark(phase: string) {
      const now = performance.now()
      phasesMs[phase] = Math.round((now - previous) * 10) / 10
      previous = now
    },
    finish(context: Record<string, unknown> = {}) {
      const elapsedMs = Math.round(performance.now() - started)
      if (elapsedMs > 1000) console.warn('[history] slow phases', {
        at: new Date().toISOString(), operation, elapsedMs, phasesMs, ...context,
      })
    },
  }
}
