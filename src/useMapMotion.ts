import { useEffect } from 'react'
import { useMap } from 'react-leaflet'
import { bindTrainMotionVisibility } from './trainMotion.ts'
import type { TrainMotion } from './trainMotion.ts'
import { observeMapMotion } from './mapDiagnostics.ts'

export function useMapMotion(motion: TrainMotion, foreground: boolean, compact: boolean) {
  const map = useMap()
  useEffect(() => {
    motion.setFrameInterval(compact ? 1_000 / 30 - 1 : 0)
  }, [motion, compact])
  useEffect(() => {
    let moving = false
    function updateViewport() {
      const bounds = map.getBounds()
      motion.setViewport(point => bounds.contains(point))
    }
    function start() {
      moving = true
      motion.setPaused(true)
    }
    function end() {
      moving = false
      updateViewport()
      motion.setPaused(!foreground || document.visibilityState === 'hidden')
    }
    const events = { movestart: start, moveend: end, resize: updateViewport }
    const unobserve = observeMapMotion(map, motion)
    map.on(events)
    updateViewport()
    const unbindVisibility = bindTrainMotionVisibility(motion, () => foreground && !moving)
    return () => {
      map.off(events)
      unbindVisibility()
      unobserve()
      motion.setViewport()
    }
  }, [map, motion, foreground])
}
