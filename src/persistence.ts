import type { RailSnapshot } from '../shared/rail.ts'
import type { BusSnapshot } from '../shared/bus.ts'
import type { AlertSnapshot } from '../shared/alerts.ts'
import type { HistoryEvent } from '../shared/history.ts'
import { fetchApi } from './transitApi.ts'

interface BusCancellation {
  id: string
  route: string
  stopId: string
  scheduled: number
  expected: number
  status: 'canceled' | 'skipped' | 'alert-affected'
  alertText?: string
  savedAt: number
}

const DB_NAME = 'trainfinity'
const DB_VERSION = 1

const STORE_RAIL = 'rail-snapshots'
const STORE_BUS = 'bus-snapshots'
const STORE_ALERTS = 'alerts'
const STORE_BUS_CANCELLATIONS = 'bus-cancellations'
const STORE_HISTORY = 'history-events'

let dbPromise: Promise<IDBDatabase> | null = null

function requestPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'))
  })
}

function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onerror = () => reject(request.error)
    request.onsuccess = () => resolve(request.result)
    request.onupgradeneeded = (event: IDBVersionChangeEvent) => {
      const db = (event.target as IDBOpenDBRequest).result
      if (!db.objectStoreNames.contains(STORE_RAIL)) db.createObjectStore(STORE_RAIL, { keyPath: 'id' })
      if (!db.objectStoreNames.contains(STORE_BUS)) db.createObjectStore(STORE_BUS, { keyPath: 'id' })
      if (!db.objectStoreNames.contains(STORE_ALERTS)) db.createObjectStore(STORE_ALERTS, { keyPath: 'id' })
      if (!db.objectStoreNames.contains(STORE_BUS_CANCELLATIONS)) db.createObjectStore(STORE_BUS_CANCELLATIONS, { keyPath: 'id' })
      if (!db.objectStoreNames.contains(STORE_HISTORY)) db.createObjectStore(STORE_HISTORY, { keyPath: 'id' })
    }
  })
  return dbPromise
}

async function transact(storeName: string, mode: IDBTransactionMode, work: (store: IDBObjectStore) => void): Promise<void> {
  const db = await openDB()
  const tx = db.transaction(storeName, mode)
  const store = tx.objectStore(storeName)
  work(store)
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'))
    tx.onabort = () => reject(new Error('IndexedDB transaction aborted'))
  })
}

export async function saveRailSnapshot(snapshot: RailSnapshot): Promise<void> {
  try {
    await transact(STORE_RAIL, 'readwrite', store =>
      store.put({ ...snapshot, id: 'latest', savedAt: Date.now() })
    )
  } catch (error) { console.error('Failed to persist rail snapshot', error) }
}

export async function getRailSnapshot(): Promise<RailSnapshot | null> {
  try {
    const db = await openDB()
    const tx = db.transaction(STORE_RAIL, 'readonly')
    const store = tx.objectStore(STORE_RAIL)
    return requestPromise(store.get('latest'))
  } catch (error) { console.error('Failed to read rail snapshot', error); return null }
}

export async function saveBusSnapshot(snapshot: BusSnapshot): Promise<void> {
  try {
    await transact(STORE_BUS, 'readwrite', store =>
      store.put({ ...snapshot, id: 'latest', savedAt: Date.now() })
    )
  } catch (error) { console.error('Failed to persist bus snapshot', error) }
}

export async function getBusSnapshot(): Promise<BusSnapshot | null> {
  try {
    const db = await openDB()
    const tx = db.transaction(STORE_BUS, 'readonly')
    const store = tx.objectStore(STORE_BUS)
    return requestPromise(store.get('latest'))
  } catch (error) { console.error('Failed to read bus snapshot', error); return null }
}

export async function saveAlerts(snapshot: AlertSnapshot): Promise<void> {
  try {
    await transact(STORE_ALERTS, 'readwrite', store =>
      store.put({ ...snapshot, id: 'latest', savedAt: Date.now() })
    )
  } catch (error) { console.error('Failed to persist alerts', error) }
}

export async function getAlerts(): Promise<AlertSnapshot | null> {
  try {
    const db = await openDB()
    const tx = db.transaction(STORE_ALERTS, 'readonly')
    const store = tx.objectStore(STORE_ALERTS)
    return requestPromise(store.get('latest'))
  } catch (error) { console.error('Failed to read alerts', error); return null }
}

export async function saveHistoryEvents(events: HistoryEvent[]): Promise<void> {
  try {
    await transact(STORE_HISTORY, 'readwrite', store => {
      for (const event of events) {
        store.put(event)
      }
    })
  } catch (error) { console.error('Failed to persist history events', error) }
}

export async function getHistoryEvents(id?: number): Promise<HistoryEvent[] | null> {
  try {
    const db = await openDB()
    const tx = db.transaction(STORE_HISTORY, 'readonly')
    const store = tx.objectStore(STORE_HISTORY)
    if (id !== undefined) return requestPromise(store.get(id))
    const events: HistoryEvent[] = []
    return new Promise((resolve, reject) => {
      const request = store.openCursor()
      request.onsuccess = (event) => {
        const cursor = (event.target as IDBRequest<IDBCursorWithValue>).result
        if (cursor) { events.push(cursor.value); cursor.continue() }
        else resolve(events)
      }
      request.onerror = () => reject(request.error)
    })
  } catch (error) { console.error('Failed to read history events', error); return null }
}

export async function saveBusCancellations(cancellations: BusCancellation[]): Promise<void> {
  try {
    await transact(STORE_BUS_CANCELLATIONS, 'readwrite', store => {
      for (const c of cancellations) {
        store.put(c)
      }
    })
  } catch (error) { console.error('Failed to persist bus cancellations', error) }
}

export async function getBusCancellations(): Promise<BusCancellation[]> {
  try {
    const db = await openDB()
    const tx = db.transaction(STORE_BUS_CANCELLATIONS, 'readonly')
    const store = tx.objectStore(STORE_BUS_CANCELLATIONS)
    const cancellations: BusCancellation[] = []
    return new Promise((resolve, reject) => {
      const request = store.openCursor()
      request.onsuccess = (event) => {
        const cursor = (event.target as IDBRequest<IDBCursorWithValue>).result
        if (cursor) { cancellations.push(cursor.value); cursor.continue() }
        else resolve(cancellations)
      }
      request.onerror = () => reject(request.error)
    })
  } catch (error) { console.error('Failed to read bus cancellations', error); return [] }
}

export async function syncBusCancellations(): Promise<void> {
  try {
    const cancellations = await getBusCancellations()
    if (!cancellations.length) return
    await fetchApi('/api/bus/cancellations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(cancellations),
    })
  } catch (error) { console.error('Failed to sync bus cancellations to server', error) }
}
