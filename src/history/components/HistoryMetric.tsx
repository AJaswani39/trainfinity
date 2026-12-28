import type { ReactNode } from 'react'

export function HistoryMetric({ label, value, note, variant, icon }: {
  label: string
  value: ReactNode
  note?: string
  variant?: 'coverage' | 'prediction' | 'promotion' | 'reliability'
  icon?: ReactNode
}) {
  const base = variant ? `${variant}-metric` : 'coverage-metric'
  return (
    <div className={base}>
      {icon ? (
        <div className={`${base}-header`}>
          <span className={`${base}-icon`}>{icon}</span>
          <div>
            <div className={`${base}-value`}>{value}</div>
            <div className={`${base}-label`}>{label}</div>
          </div>
        </div>
      ) : (
        <div>
          <div className={`${base}-value`}>{value}</div>
          <div className={`${base}-label`}>{label}</div>
        </div>
      )}
      {note && <div className={`${base}-note`}>{note}</div>}
    </div>
  )
}
