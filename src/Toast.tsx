import { useToasts } from './toasts.ts'

export function ToastContainer() {
  const items = useToasts()
  if (!items.length) return null
  return (
    <div className="toast-container" role="status" aria-live="polite">
      {items.map(item => (
        <div key={item.id} className={`toast toast-${item.severity}`}>{item.message}</div>
      ))}
    </div>
  )
}
