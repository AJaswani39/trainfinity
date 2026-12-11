export interface Train {
  id: string
  line: string
  direction: string
  destination: string
  latitude: number
  longitude: number
  observedAt?: number
}

export interface RailArrival {
  id: string
  station: string
  line: string
  direction: string
  destination: string
  trainId: string | null
  arrivalAt: number
  observedAt: number
  realtime: boolean
  delaySeconds?: number
}

export interface RailData {
  trains: Train[] | null
  arrivals: RailArrival[]
}

export interface RailSnapshot extends Omit<RailData, 'trains'> {
  trains: Train[]
  positionsStale?: boolean
  lastSuccessfulPositionRefresh?: string
  status: 'connected' | 'stale'
  lastSuccessfulRefresh: string
}
