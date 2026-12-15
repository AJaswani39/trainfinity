import { existsSync } from 'node:fs'
import { loadEnvFile } from 'node:process'
import { resolve } from 'node:path'
import express from 'express'
import { createApp } from './app.ts'
import { fetchMartaRail } from './marta.ts'
import { apiPort } from './port.ts'
import { HistoryService } from './history/service.ts'

const port = apiPort()
if (existsSync('.env')) loadEnvFile('.env')

function readInterval(name: string, fallback = 30): number {
  const seconds = Number(process.env[name] ?? fallback)
  if (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > 86_400) {
    throw new Error(name + ' must be an integer from 1 to 86400')
  }
  return seconds
}

const ttl = readInterval('MARTA_CACHE_TTL_SECONDS') * 1_000
const poll = readInterval('RAIL_POLL_SECONDS')
const alertsTtl = readInterval('MARTA_ALERT_TTL_SECONDS', 120) * 1000
const alertRenewalWindow = readInterval('MARTA_ALERT_RENEWAL_WINDOW_SECONDS', 1800) * 1000
const busTtl = readInterval('MARTA_BUS_TTL_SECONDS', 30) * 1000
const storageBudget = Number(process.env.HISTORY_STORAGE_BUDGET_MB ?? 128)
if (!Number.isSafeInteger(storageBudget) || storageBudget < 1 || storageBudget > 16_384) {
  throw new Error('HISTORY_STORAGE_BUDGET_MB must be an integer from 1 to 16384')
}
const retentionDays = Number(process.env.HISTORY_RETENTION_DAYS ?? 30)
if (!Number.isSafeInteger(retentionDays) || retentionDays < 1 || retentionDays > 3650) {
  throw new Error('HISTORY_RETENTION_DAYS must be an integer from 1 to 3650')
}
const history = new HistoryService(resolve(process.env.HISTORY_DB_PATH || '.trainfinity/history.sqlite'), retentionDays,
  Math.max(ttl, poll * 1000) * 2 + 10_000, alertsTtl * 2 + 10_000, alertRenewalWindow, storageBudget * 1024 * 1024)
const app = createApp(fetchMartaRail, ttl, poll, history, alertsTtl, busTtl)
app.use('/api', (_request, response) => response.sendStatus(404))
app.use(express.static('dist'))
const host = '127.0.0.1'
const server = app.listen({ port, host }, (error?: Error) => {
  const address = host
  if (error) {
    const code = (error as NodeJS.ErrnoException).code ?? 'UNKNOWN'
    console.error('trainFinity API could not bind to %s on port %d (%s)', address, port, code)
    process.exitCode = 1
    return
  }
  console.log('trainFinity API listening on %s, port %d', address, port)
})

let shuttingDown = false
async function shutdown() {
  if (shuttingDown) return
  shuttingDown = true
  const force = setTimeout(() => process.exit(1), 10_000)
  force.unref()
  await new Promise<void>(resolve => server.close(() => resolve()))
  await history.close()
  clearTimeout(force)
  process.exit(0)
}
process.once('SIGINT', () => void shutdown())
process.once('SIGTERM', () => void shutdown())
