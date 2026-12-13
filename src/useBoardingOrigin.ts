import { useMemo, useState } from 'react'
import { boardingOptions } from './location.ts'
import type { BoardingStop, NearbyStop } from './location.ts'

export function useBoardingOrigin(nearby: NearbyStop[], destination: string, mode?: BoardingStop['mode']) {
  const [enabled, setEnabled] = useState(false)
  const [selected, setChoice] = useState('')
  const [wheelchairOnly, setWheelchairOnly] = useState(false)
  const options = useMemo(() => boardingOptions(nearby, destination, wheelchairOnly, mode), [nearby, destination, wheelchairOnly, mode])
  const choice = enabled ? options.find(stop => stop.mode + '/' + stop.id === selected) : undefined
  return { enabled, setEnabled, options, choice, setChoice, wheelchairOnly, setWheelchairOnly }
}
