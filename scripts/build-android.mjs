import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const windows = process.platform === 'win32'
const androidDir = fileURLToPath(new URL('../android/', import.meta.url))
const gradlew = windows
  ? fileURLToPath(new URL('../android/gradlew.bat', import.meta.url))
  : fileURLToPath(new URL('../android/gradlew', import.meta.url))
const result = spawnSync(gradlew, windows ? ['assembleDebug'] : ['assembleDebug'], {
  cwd: androidDir,
  shell: windows,
  stdio: 'inherit',
})
if (result.error) console.error(result.error.message)
process.exitCode = result.status ?? 1
