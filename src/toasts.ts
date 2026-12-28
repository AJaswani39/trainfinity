import { useEffect, useState } from 'react'

interface Toast {
  id: number
  message: string
  severity: 'info' | 'warning' | 'error'
}

let nextId = 0
const listeners = new Set<(toasts: Toast[]) => void>()
let toasts: Toast[] = []

export function showToast(message: string, severity: Toast['severity'] = 'info') {
  const id = ++nextId
  toasts = [...toasts, { id, message, severity }]
  for (const listener of listeners) listener(toasts)
  setTimeout(() => {
    toasts = toasts.filter(t => t.id !== id)
    for (const listener of listeners) listener(toasts)
  }, 5_000)
}

export function useToasts() {
  const [items, setItems] = useState<Toast[]>(toasts)
  useEffect(() => {
    listeners.add(setItems)
    return () => { listeners.delete(setItems) }
  }, [])
  return items
}
