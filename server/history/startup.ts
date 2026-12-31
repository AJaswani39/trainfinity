export interface HistoryStartupProgress {
  phase: 'opening' | 'backup' | 'migration' | 'commit' | 'monitor'
  state: 'started' | 'completed'
  version?: number
  targetVersion?: number
  elapsedMs?: number
}

export class HistoryInitializingError extends Error {
  readonly code = 'history-initializing'
  readonly phase: HistoryStartupProgress['phase']

  constructor(phase: HistoryStartupProgress['phase']) {
    super(`History is still initializing (${phase}); retry shortly`)
    this.name = 'HistoryInitializingError'
    this.phase = phase
  }
}
