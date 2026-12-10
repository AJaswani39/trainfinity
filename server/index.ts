import { existsSync } from 'node:fs'
import { loadEnvFile } from 'node:process'
import express from 'express'
import { createApp } from './app.ts'
import { fetchMartaTrains } from './marta.ts'
import { apiPort } from './port.ts'

const port = apiPort()
if (existsSync('.env')) loadEnvFile('.env')

function readInterval(name: string): number {
  const seconds = Number(process.env[name] ?? 30)
  if (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > 86_400) {
    throw new Error(name + ' must be an integer from 1 to 86400')
  }
  return seconds
}

const app = createApp(
  fetchMartaTrains,
  readInterval('MARTA_CACHE_TTL_SECONDS') * 1_000,
  readInterval('RAIL_POLL_SECONDS'),
)
app.use('/api', (_request, response) => response.sendStatus(404))
app.use(express.static('dist'))
const host = process.argv.includes('--loopback') ? '127.0.0.1' : undefined
app.listen({ port, host }, (error?: Error) => {
  const address = host ?? 'all interfaces'
  if (error) {
    const code = (error as NodeJS.ErrnoException).code ?? 'UNKNOWN'
    console.error('trainFinity API could not bind to %s on port %d (%s)', address, port, code)
    process.exitCode = 1
    return
  }
  console.log('trainFinity API listening on %s, port %d', address, port)
})
