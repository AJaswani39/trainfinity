import { spawn } from 'node:child_process'

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
const env = {
  ...process.env,
  NODE_ENV: 'development',
  TRAINFINITY_DISRUPTION_SIMULATION: 'true',
}

const api = spawn(npm, ['run', 'dev:server'], { env, stdio: 'inherit', shell: process.platform === 'win32' })
const web = spawn(npm, ['run', 'dev:client', '--', '--bypass-lock'], { env, stdio: 'inherit', shell: process.platform === 'win32' })

function stop() {
  api.kill()
  web.kill()
}
api.on('exit', code => { if (code !== null && code !== 0) stop(); if (code !== null) process.exitCode = code })
web.on('exit', code => { if (code !== null && code !== 0) stop(); if (code !== null) process.exitCode = code })
