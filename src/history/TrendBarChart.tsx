/** @jsxRuntime automatic */
export function BarChart({ labels, current, previous, ariaLabel, unitLabel }: {
  labels: string[]
  current: number[]
  previous: number[]
  ariaLabel: string
  unitLabel: string
}) {
  const width = 680
  const height = 260
  const padding = 34
  const chartWidth = width - padding * 2
  const chartHeight = height - padding * 2
  // Delay and prediction-bias metrics may be negative (early running).
  const min = Math.min(0, ...current, ...previous)
  const max = Math.max(min === 0 ? 1 : 0, ...current, ...previous)
  const range = max - min || 1
  const valueY = (value: number) => padding + (max - value) / range * chartHeight
  const zeroY = valueY(0)
  const groupWidth = chartWidth / Math.max(1, labels.length)
  const barWidth = Math.max(2, Math.min(24, groupWidth * 0.3))
  return (
    <figure>
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={ariaLabel} className="trend-chart">
        <title>{ariaLabel}</title>
        {[0, 0.25, 0.5, 0.75, 1].map(step => (
          <line key={step} x1={padding} x2={width - padding} y1={padding + chartHeight * (1 - step)} y2={padding + chartHeight * (1 - step)} stroke="#263344" strokeWidth="1" />
        ))}
        <line x1={padding} x2={width - padding} y1={zeroY} y2={zeroY} stroke="#a6b5c8" strokeWidth="1" />
        <text x={padding - 4} y={zeroY + 4} textAnchor="end" fill="#a6b5c8" fontSize="10">0</text>
        {labels.map((label, index) => {
          const center = padding + groupWidth * index + groupWidth / 2
          const currentY = valueY(current[index] ?? 0)
          const previousY = valueY(previous[index] ?? 0)
          return (
            <g key={`${label}-${index}`}>
              <rect x={center - barWidth * 1.35} y={Math.min(zeroY, currentY)} width={barWidth} height={Math.abs(currentY - zeroY)} fill="#4f9dd9">
                <title>{`${label}: current ${current[index] ?? 0} ${unitLabel}`}</title>
              </rect>
              <rect x={center + 2} y={Math.min(zeroY, previousY)} width={barWidth} height={Math.abs(previousY - zeroY)} fill="#d99a4f">
                <title>{`${label}: previous ${previous[index] ?? 0} ${unitLabel}`}</title>
              </rect>
              <text x={center} y={height - 8} textAnchor="middle" fill="#a6b5c8" fontSize="10">{label.length > 18 ? `${label.slice(0, 16)}…` : label}</text>
            </g>
          )
        })}
      </svg>
      <figcaption>Current (blue) versus previous (orange). Values: {unitLabel}.</figcaption>
    </figure>
  )
}
