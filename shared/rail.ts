export interface Train {
  id: string
  line: string
  direction: string
  destination: string
  latitude: number
  longitude: number
}

export interface RailSnapshot {
  trains: Train[]
  status: 'connected' | 'stale'
  lastSuccessfulRefresh: string
}
