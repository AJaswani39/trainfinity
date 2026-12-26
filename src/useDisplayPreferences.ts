import { useEffect, useState, useSyncExternalStore } from 'react'

const compactScreen = '(max-width: 1024px)'

function subscribeToLayout(listener: () => void) {
  const media = window.matchMedia(compactScreen)
  media.addEventListener('change', listener)
  return () => media.removeEventListener('change', listener)
}

export function useCompactLayout() {
  return useSyncExternalStore(subscribeToLayout, () => window.matchMedia(compactScreen).matches)
}

export type ThemePreference = 'system' | 'light' | 'dark'
export type ResolvedTheme = 'light' | 'dark'

export const isThemePreference = (value: unknown): value is ThemePreference =>
  value === 'system' || value === 'light' || value === 'dark'

function systemTheme(): ResolvedTheme {
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'
}

export function useTheme(): readonly [ThemePreference, (theme: ThemePreference) => void, ResolvedTheme] {
  const [preference, setPreference] = useDisplayPreference<ThemePreference>('theme', 'system', isThemePreference)
  const resolved = useSyncExternalStore(
    listener => {
      const media = window.matchMedia('(prefers-color-scheme: light)')
      media.addEventListener('change', listener)
      return () => media.removeEventListener('change', listener)
    },
    systemTheme,
  )
  const current = preference === 'system' ? resolved : preference

  useEffect(() => {
    document.documentElement.dataset.theme = current
    document.documentElement.style.colorScheme = current
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', current === 'dark' ? '#0b1018' : '#eef3f8')
  }, [current])

  return [preference, setPreference, current] as const
}

export function useDisplayPreference<T>(name: string, initial: T | (() => T), valid: (value: unknown) => value is T) {
  const key = 'trainfinity.display.' + name
  const [value, setValue] = useState<T>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? 'null') as unknown
      if (valid(saved)) return saved
    } catch (error) { console.error(error) /* use the default when storage is unavailable */ }
    return typeof initial === 'function' ? (initial as () => T)() : initial
  })
  useEffect(() => {
    try { localStorage.setItem(key, JSON.stringify(value)) } catch (error) { console.error(error) /* preferences still work for the session */ }
  }, [key, value])
  return [value, setValue] as const
}

export const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean'
export const isSmallString = (value: unknown): value is string => typeof value === 'string' && value.length <= 100
export const isTransferBuffer = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 30

export function preferLightweightMotion() {
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches || !!connection?.saveData
    || (window.matchMedia('(pointer: coarse)').matches && navigator.hardwareConcurrency <= 4)
}

export function useKeyboardViewport(enabled: boolean) {
  useEffect(() => {
    const viewport = window.visualViewport
    if (!enabled || !viewport) return
    const root = document.documentElement
    function update() {
      const focused = document.activeElement
      const editing = focused instanceof HTMLInputElement && ['search', 'text', 'number', 'date', 'url', 'email', 'tel', 'password'].includes(focused.type)
        || focused instanceof HTMLTextAreaElement
      if (editing && viewport && viewport.scale === 1 && window.innerHeight - viewport.height > 80) {
        root.style.setProperty('--keyboard-viewport', viewport.height + 'px')
      } else root.style.removeProperty('--keyboard-viewport')
    }
    viewport.addEventListener('resize', update)
    document.addEventListener('focusin', update)
    document.addEventListener('focusout', update)
    return () => {
      viewport.removeEventListener('resize', update)
      document.removeEventListener('focusin', update)
      document.removeEventListener('focusout', update)
      root.style.removeProperty('--keyboard-viewport')
    }
  }, [enabled])
}
