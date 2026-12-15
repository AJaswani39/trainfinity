import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { androidBuild } from './transitApi.ts'
import { fixLifetime, locationError, readFix, straightLineMeters } from './location.ts'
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

const MIN_UPDATE_INTERVAL_MS = 5000
const MIN_DISTANCE_METERS = 50
const ACCURACY_CHANGE_THRESHOLD = 50

interface LocationMetrics {
  activeSubscriptions: number
  updatesReceived: number
  updatesFiltered: number
  lastAccuracy: number | null
  nearbyRecalculations: number
  walkRecalculations: number
  lastFixAgeMs: number | null
}

const globalMetrics: LocationMetrics = {
  activeSubscriptions: 0,
  updatesReceived: 0,
  updatesFiltered: 0,
  lastAccuracy: null,
  nearbyRecalculations: 0,
  walkRecalculations: 0,
  lastFixAgeMs: null,
}

function getMetrics(): LocationMetrics {
  return import.meta.env.DEV ? globalMetrics : {
    activeSubscriptions: 0,
    updatesReceived: 0,
    updatesFiltered: 0,
    lastAccuracy: null,
    nearbyRecalculations: 0,
    walkRecalculations: 0,
    lastFixAgeMs: null,
  }
}

function incrementActiveSubscriptions() {
  if (import.meta.env.DEV) globalMetrics.activeSubscriptions++
}

function decrementActiveSubscriptions() {
  if (import.meta.env.DEV) globalMetrics.activeSubscriptions = Math.max(0, globalMetrics.activeSubscriptions - 1)
}

function recordUpdateReceived(accuracy: number) {
  if (import.meta.env.DEV) {
    globalMetrics.updatesReceived++
    globalMetrics.lastAccuracy = accuracy
    globalMetrics.lastFixAgeMs = 0
  }
}

function recordUpdateFiltered() {
  if (import.meta.env.DEV) globalMetrics.updatesFiltered++
}

/** Called by App's nearby memo whenever findNearby actually recomputes. */
export function recordNearbyRecalculation() {
  if (import.meta.env.DEV) globalMetrics.nearbyRecalculations++
}

/** Called by LocationPanel's walk memo whenever walk estimates actually recompute. */
export function recordWalkRecalculation() {
  if (import.meta.env.DEV) globalMetrics.walkRecalculations++
}

setInterval(() => {
  if (import.meta.env.DEV && globalMetrics.lastFixAgeMs !== null) {
    globalMetrics.lastFixAgeMs += 1000
  }
}, 1000)

type WatchId = string | number

export function useDeviceLocation() {
  const active = useSyncExternalStore(subscribe, visible)
  const [fix, setFix] = useState<LocationFix>()
  const [lastKnownFix, setLastKnownFix] = useState<LocationFix>()
  const [following, setFollowing] = useState(false)
  const [privateMap, setPrivateMap] = useState(false)
  const [focus, setFocus] = useState(0)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [permissionStatus, setPermissionStatus] = useState<'prompt' | 'granted' | 'denied' | 'unknown'>('unknown')

  const request = useRef<symbol | null>(null)
  const watchIdRef = useRef<WatchId | null>(null)
  const stoppedRef = useRef(false)
  const lastUpdateRef = useRef(0)
  const lastFixRef = useRef<LocationFix | null>(null)
  const followingRef = useRef(following)
  const activeRef = useRef(active)

  useEffect(() => {
    followingRef.current = following
    activeRef.current = active
  }, [following, active])

  useEffect(() => {
    if (androidBuild) {
      import('@capacitor/geolocation').then(({ Geolocation }) => {
        Geolocation.checkPermissions().then(status => {
          if (status.location === 'granted' || status.coarseLocation === 'granted') {
            setPermissionStatus('granted')
          } else if (status.location === 'denied' || status.coarseLocation === 'denied') {
            setPermissionStatus('denied')
          } else {
            setPermissionStatus('prompt')
          }
        })
      })
    } else {
      if (!window.isSecureContext || !navigator.geolocation) {
        setTimeout(() => setPermissionStatus('denied'), 0)
      } else if (navigator.permissions) {
        navigator.permissions.query({ name: 'geolocation' }).then(result => {
          setTimeout(() => setPermissionStatus(result.state as 'prompt' | 'granted' | 'denied'), 0)
          result.onchange = () => setTimeout(() => setPermissionStatus(result.state as 'prompt' | 'granted' | 'denied'), 0)
        }).catch(() => setTimeout(() => setPermissionStatus('unknown'), 0))
      } else {
        setTimeout(() => setPermissionStatus('unknown'), 0)
      }
    }
  }, [])

  const shouldAcceptFix = useCallback((next: LocationFix): boolean => {
    const previous = lastFixRef.current
    if (!previous) return true

    const distance = straightLineMeters(previous.point, next.point)
    const accuracyChange = Math.abs(next.accuracy - previous.accuracy)

    if (distance < MIN_DISTANCE_METERS && accuracyChange < ACCURACY_CHANGE_THRESHOLD) {
      recordUpdateFiltered()
      return false
    }
    return true
  }, [])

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
            if (granted.location !== 'granted' && granted.coarseLocation !== 'granted') {
              setPermissionStatus('denied')
              throw { code: 1 }
            }
            setPermissionStatus('granted')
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
      if (!shouldAcceptFix(next)) return
      setPrivateMap(true)
      setFix(next)
      setLastKnownFix(next)
      lastFixRef.current = next
      recordUpdateReceived(next.accuracy)
      if (recenter) setFocus(value => value + 1)
    } catch (error) {
      if (request.current !== token) return
      const code = (error as { code?: unknown } | undefined)?.code
      if (code === 1 || code === 'OS-PLUG-GLOC-0003' || code === 'OS-PLUG-GLOC-0008') {
        setPermissionStatus('denied')
      }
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
  }, [shouldAcceptFix])

  const clear = useCallback(() => {
    request.current = null
    stoppedRef.current = true
    if (watchIdRef.current) {
      if (androidBuild) {
        import('@capacitor/geolocation').then(({ Geolocation }) => {
          void Geolocation.clearWatch({ id: watchIdRef.current as string }).catch(() => {})
        })
      } else {
        navigator.geolocation.clearWatch(watchIdRef.current as number)
      }
      watchIdRef.current = null
      decrementActiveSubscriptions()
    }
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
    if (!following || !active) {
      if (watchIdRef.current) {
        if (androidBuild) {
          import('@capacitor/geolocation').then(({ Geolocation }) => {
            void Geolocation.clearWatch({ id: watchIdRef.current as string }).catch(() => {})
          })
        } else {
          navigator.geolocation.clearWatch(watchIdRef.current as number)
        }
        watchIdRef.current = null
        decrementActiveSubscriptions()
      }
      stoppedRef.current = true
      return
    }

    stoppedRef.current = false
    lastUpdateRef.current = 0

    function failed(error: unknown) {
      if (stoppedRef.current || !visible()) return
      const code = (error as { code?: unknown } | undefined)?.code
      setMessage(locationError(error))
      if (code === 1 || code === 'OS-PLUG-GLOC-0003' || code === 'OS-PLUG-GLOC-0008') {
        setPermissionStatus('denied')
      }
      if (code !== 3 && code !== 'OS-PLUG-GLOC-0010') {
        setFix(undefined)
        setFollowing(false)
      }
    }

    function received(position: DevicePosition) {
      const now = Date.now()
      if (stoppedRef.current || !visible() || now - lastUpdateRef.current < MIN_UPDATE_INTERVAL_MS) return
      const next = readFix(position, now)
      if (!next) return
      if (!shouldAcceptFix(next)) return
      lastUpdateRef.current = now
      setMessage('')
      setFix(current => {
        if (current && current.timestamp > next.timestamp) return current
        setLastKnownFix(next)
        lastFixRef.current = next
        recordUpdateReceived(next.accuracy)
        return next
      })
    }

    if (androidBuild) {
      incrementActiveSubscriptions()
      void (async () => {
        const { Geolocation } = await import('@capacitor/geolocation')
        if (stoppedRef.current || !visible()) {
          decrementActiveSubscriptions()
          return
        }
        const id = await Geolocation.watchPosition(
          { ...options, interval: 10_000, minimumUpdateInterval: 5000 },
          (position, error) => { if (position) received(position); else if (error) failed(error) }
        )
        if (stoppedRef.current) {
          void Geolocation.clearWatch({ id }).catch(() => {})
          decrementActiveSubscriptions()
          return
        }
        watchIdRef.current = id
      })().catch(failed)
    } else {
      incrementActiveSubscriptions()
      const id = navigator.geolocation.watchPosition(received, failed, { ...options, enableHighAccuracy: true })
      watchIdRef.current = id
    }

    return () => {
      stoppedRef.current = true
      if (watchIdRef.current) {
        if (androidBuild) {
          import('@capacitor/geolocation').then(({ Geolocation }) => {
            void Geolocation.clearWatch({ id: watchIdRef.current as string }).catch(() => {})
          })
        } else {
          navigator.geolocation.clearWatch(watchIdRef.current as number)
        }
        watchIdRef.current = null
        decrementActiveSubscriptions()
      }
    }
  }, [active, following, shouldAcceptFix])

  useEffect(() => {
    if (!active || !following) return
    const handleForeground = () => {
      if (visible() && followingRef.current && activeRef.current) {
        void locate(true)
      }
    }
    window.addEventListener(lifecycleEvent, handleForeground)
    document.addEventListener('visibilitychange', handleForeground)
    return () => {
      window.removeEventListener(lifecycleEvent, handleForeground)
      document.removeEventListener('visibilitychange', handleForeground)
    }
  }, [active, following, locate])

  const visibleFix = active ? fix : undefined
  const metrics = getMetrics()

  return useMemo(() => ({
    fix: visibleFix,
    lastKnownFix,
    active,
    privateMap,
    following,
    setFollowing,
    locate,
    clear,
    focus,
    busy,
    message,
    permissionStatus,
    metrics: import.meta.env.DEV ? metrics : undefined,
  }), [visibleFix, lastKnownFix, active, privateMap, following, setFollowing, locate, clear, focus, busy, message, permissionStatus, metrics])
}

export type { LocationMetrics }