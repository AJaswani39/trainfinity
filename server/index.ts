import { existsSync } from 'node:fs'
import { loadEnvFile } from 'node:process'
import express from 'express'
import { createApp } from './app.ts'
import { fetchMartaTrains } from './marta.ts'

if (existsSync('.env')) loadEnvFile('.env')

const seconds = Number(process.env.MARTA_CACHE_TTL_SECONDS ?? 30)
if (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > 86_400) {
  throw new Error('MARTA_CACHE_TTL_SECONDS must be an integer from 1 to 86400')
}

const app = createApp(fetchMartaTrains, seconds * 1_000)
app.use('/api', (_request, response) => response.sendStatus(404))
app.use(express.static('dist'))
app.listen(Number(process.env.API_PORT ?? 3001), () => console.log('trainFinity API listening'))
