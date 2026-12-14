import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { androidBuild } from './transitApi.ts'
import { fixLifetime, locationError, readFix } from './location.ts'
import type { DevicePosition, LocationFix } from './location.ts'

const options = { enableHighAccuracy: true, maximumAge: 15_000, timeout: 15_000 }
const lifecycleEvent = 'trainfinity:location-foreground'
let foreground = true

export function setLocationForeground(active: boolean) {
  foreground = active
  window.dispatchEvent(new Event(lifecycleEvent))
}

function visible() {
  return foreground && document.visibilityState === 'visible'
}

function subscribe(listener: () => void) {
  window.addEventListener(lifecycleEvent, listener)
  document.addEventListener('visibilitychange', listener)
  return () => {
    window.removeEventListener(lifecycleEvent, listener)
    document.removeEventListener('visibilitychange', listener)
  }
}

export function useDeviceLocation() {
  const active = useSyncExternalStore(subscribe, visible)
  const [fix, setFix] = useState<LocationFix>()
  const [following, setFollowing] = useState(false)
  const [privateMap, setPrivateMap] = useState(false)
  const [focus, setFocus] = useState(0)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const request = useRef<symbol | null>(null)

  const locate = useCallback(async (recenter = false) => {
    if (!visible() || request.current) return
    const token = Symbol()
    request.current = token
    setBusy(true)
    setMessage('')
    try {
      const position = androidBuild
        ? await (async () => {
          const { Geolocation } = await import('@capacitor/geolocation')
          const status = await Geolocation.checkPermissions()
          if (status.location !== 'granted' && status.coarseLocation !== 'granted') {
            const granted = await Geolocation.requestPermissions({ permissions: ['location'] })
            if (granted.location !== 'granted' && granted.coarseLocation !== 'granted') throw { code: 1 }
          }
          if (request.current !== token) return
          return Geolocation.getCurrentPosition(options)
        })()
        : await new Promise<GeolocationPosition>((resolve, reject) => {
          if (!window.isSecureContext || !navigator.geolocation) {
            reject(Error('secure-origin'))
            return
          }
          navigator.geolocation.getCurrentPosition(resolve, reject, options)
        })
      if (request.current !== token || !position || !visible()) return
      const next = readFix(position, Date.now())
      if (!next) throw Error('invalid-fix')
      setPrivateMap(true)
      setFix(next)
      if (recenter) setFocus(value => value + 1)
    } catch (error) {
      if (request.current !== token) return
      setMessage(error instanceof Error && error.message === 'secure-origin'
        ? 'Location requires HTTPS or localhost in your browser.' : locationError(error))
      setFix(undefined)
      setFollowing(false)
    } finally {
      if (request.current === token) {
        request.current = null
        setBusy(false)
      }
    }
  }, [])

  const clear = useCallback(() => {
    request.current = null
    setBusy(false)
    setFollowing(false)
    setFix(undefined)
    setMessage('')
  }, [])

  useEffect(() => () => { request.current = null }, [])
  useEffect(() => {
    if (!fix) return
    const timer = window.setTimeout(() => {
      setFix(current => current === fix ? undefined : current)
      setMessage('Location expired. Refresh it to update nearby stops.')
    }, Math.max(0, fix.timestamp + fixLifetime - Date.now()))
    return () => window.clearTimeout(timer)
  }, [fix, active])

  useEffect(() => {
    if (!following || !active) return
    let stopped = false
    let cleanup: (() => void) | undefined
    let lastUpdate = 0
    function failed(error: unknown) {
      if (stopped || !visible()) return
      const code = (error as { code?: unknown } | undefined)?.code
      setMessage(locationError(error))
      if (code !== 3 && code !== 'OS-PLUG-GLOC-0010') {
        setFix(undefined)
        setFollowing(false)
      }
    }
    function received(position: DevicePosition) {
      const now = Date.now()
      if (stopped || !visible() || now - lastUpdate < 5000) return
      const next = readFix(position, now)
      if (!next) return
      lastUpdate = now
      setMessage('')
      setFix(current => current && current.timestamp > next.timestamp ? current : next)
    }
    if (androidBuild) void (async () => {
      const { Geolocation } = await import('@capacitor/geolocation')
      if (stopped || !visible()) return
      const id = await Geolocation.watchPosition({ ...options, interval: 10_000, minimumUpdateInterval: 5000 },
        (position, error) => { if (position) received(position); else if (error) failed(error) })
      const stop = () => { void Geolocation.clearWatch({ id }).catch(() => {}) }
      if (stopped) stop()
      else cleanup = stop
    })().catch(failed)
    else {
      const id = navigator.geolocation.watchPosition(received, failed, { ...options, enableHighAccuracy: false })
      cleanup = () => navigator.geolocation.clearWatch(id)
    }
    return () => { stopped = true; cleanup?.() }
  }, [active, following])

  const visibleFix = active ? fix : undefined
  return useMemo(() => ({
    fix: visibleFix, active, privateMap, following, setFollowing, locate, clear, focus, busy, message,
  }), [visibleFix, active, privateMap, following, setFollowing, locate, clear, focus, busy, message])
}
