export interface RenderSectionDiagnostics {
  id: string
  renders: number
  totalMs: number
  maxMs: number
}

export interface RenderDiagnostics {
  sections: RenderSectionDiagnostics[]
  calculations: { name: string; count: number }[]
  selectors: { name: string; recomputations: number }[]
}

const sections = new Map<string, RenderSectionDiagnostics>()
const calculations = new Map<string, number>()
const selectors = new Map<string, { recomputations: () => number }>()
const listeners = new Set<() => void>()

function buildSnapshot(): RenderDiagnostics {
  return {
    sections: [...sections.values()].map(section => ({ ...section, totalMs: Math.round(section.totalMs * 10) / 10, maxMs: Math.round(section.maxMs * 10) / 10 })),
    calculations: [...calculations].map(([name, count]) => ({ name, count })),
    selectors: [...selectors].map(([name, selector]) => ({ name, recomputations: selector.recomputations() })),
  }
}

let snapshot: RenderDiagnostics = buildSnapshot()
let enabled = import.meta.env?.DEV === true

export function setRenderDiagnosticsEnabled(value: boolean) { enabled = value }

function publish(notify = true) {
  snapshot = buildSnapshot()
  if (notify) for (const listener of listeners) listener()
}

export function refreshRenderDiagnostics() { publish(true) }

export const getRenderDiagnostics = () => snapshot

export function subscribeRenderDiagnostics(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function recordProfilerRender(id: string, durationMs: number) {
  if (!enabled) return
  const section = sections.get(id) ?? { id, renders: 0, totalMs: 0, maxMs: 0 }
  section.renders++
  section.totalMs += durationMs
  section.maxMs = Math.max(section.maxMs, durationMs)
  sections.set(id, section)
  snapshot = buildSnapshot()
}

export function recordCalculation(name: string) {
  if (!enabled) return
  calculations.set(name, (calculations.get(name) ?? 0) + 1)
  snapshot = buildSnapshot()
}

export function registerSelector(name: string, selector: { recomputations: () => number }) {
  selectors.set(name, selector)
}
