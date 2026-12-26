import type { ReactNode } from 'react'

export function HistorySection({ title, className, children }: {
  title: ReactNode
  className: string
  children: ReactNode
}) {
  return <section className={className}>
    <h3>{title}</h3>
    {children}
  </section>
}

export function HistoryTable({ className, children }: { className?: string; children: ReactNode }) {
  return <div className="history-table-wrap">
    <table className={className}>{children}</table>
  </div>
}
