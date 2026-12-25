export const androidOrigin = 'https://app.trainfinity.local'

export function validateBackend(value: string) {
  try {
    const url = new URL(value.trim())
    return url.protocol === 'https:' && !url.username && !url.password && url.pathname === '/'
      && !url.search && !url.hash && url.origin !== androidOrigin ? url.origin : undefined
  } catch (error) { console.error(error); return undefined }
}
