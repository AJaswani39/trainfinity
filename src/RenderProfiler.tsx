import { Profiler } from 'react'
import type { ReactNode } from 'react'
import { recordProfilerRender } from './renderDiagnostics.ts'

export default function RenderProfiler({ id, children }: { id: string; children: ReactNode }) {
  if (!import.meta.env.DEV) return <>{children}</>
  return <Profiler id={id} onRender={(_id, _phase, actualDuration) => recordProfilerRender(id, actualDuration)}>{children}</Profiler>
}
