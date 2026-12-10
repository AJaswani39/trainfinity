import { existsSync, readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'

export function apiPort(): number {
  const fileEnv = existsSync('.env') ? parseEnv(readFileSync('.env', 'utf8')) : {}
  const port = Number(
    process.env.API_PORT ?? fileEnv.API_PORT ?? process.env.PORT ?? fileEnv.PORT ?? 3001,
  )
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('API_PORT or PORT must be an integer from 1 to 65535')
  }
  return port
}
