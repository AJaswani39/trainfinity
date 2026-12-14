import { useEffect, useMemo, useState } from 'react'
import { boardingOptions } from './location.ts'
import type { BoardingStop, NearbyStop } from './location.ts'

export function useBoardingOrigin(nearby: NearbyStop[], destination: string, mode?: BoardingStop['mode']) {
  const [enabled, setEnabled] = useState(false)
  const [selected, setChoice] = useState('')
  const [wheelchairOnly, setWheelchairOnly] = useState(false)
  const options = useMemo(() => boardingOptions(nearby, destination, wheelchairOnly, mode), [nearby, destination, wheelchairOnly, mode])
  const choice = enabled ? options.find(stop => stop.mode + '/' + stop.id === selected) : undefined
  useEffect(() => {
    if (!enabled) return
    if (!options.length) { if (selected) setChoice(''); return }
    if (!options.some(stop => stop.mode + '/' + stop.id === selected)) {
      setChoice(options[0].mode + '/' + options[0].id)
    }
  }, [enabled, options, selected])
  return { enabled, setEnabled, options, choice, setChoice, wheelchairOnly, setWheelchairOnly }
}
