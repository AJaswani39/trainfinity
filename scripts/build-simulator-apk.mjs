import { spawnSync } from 'node:child_process'

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
const result = spawnSync(npm, ['run', 'mobile:apk'], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: { ...process.env, VITE_ENABLE_SIMULATION: 'true' },
})
if (result.error) console.error(result.error.message)
process.exitCode = result.status ?? 1
