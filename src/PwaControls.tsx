import { useEffect, useRef, useState } from 'react'
import { Download, RotateCw } from 'lucide-react'
import { registerSW } from 'virtual:pwa-register'

interface InstallPrompt extends Event {
  prompt(): Promise<unknown>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

export function PwaControls({ placement }: { placement: 'settings' | 'header' }) {
  if (placement === 'header') return <PwaUpdate />
  return <PwaInstallation />
}

function PwaUpdate() {
  const registration = useRef<ServiceWorkerRegistration | undefined>(undefined)
  const applyUpdate = useRef<ReturnType<typeof registerSW> | undefined>(undefined)
  const [needRefresh, setNeedRefresh] = useState(false)

  useEffect(() => {
    applyUpdate.current ??= registerSW({
      immediate: true,
      onRegisteredSW: (_url, worker) => { registration.current = worker },
      onNeedRefresh: () => setNeedRefresh(true),
    })
    // Browsers also check on navigation. Check open tabs on visibility changes and once per hour.
    let lastCheck = 0
    function check() {
      if (document.visibilityState !== 'visible' || !navigator.onLine || !registration.current || Date.now() - lastCheck < 60_000) return
      lastCheck = Date.now()
      void registration.current.update().catch(() => { /* the current version remains available */ })
    }
    document.addEventListener('visibilitychange', check)
    window.addEventListener('online', check)
    const timer = window.setInterval(check, 60 * 60_000)
    return () => {
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('online', check)
      window.clearInterval(timer)
    }
  }, [])

  return <>
    <span className="visually-hidden" role="status">{needRefresh ? 'An update to trainFinity is ready.' : ''}</span>
    {needRefresh && <button type="button" className="pwa-update board-button" aria-label="Update available. Reload trainFinity"
      onClick={() => void applyUpdate.current?.(true)}>
      <RotateCw size={15} aria-hidden="true" /> Update available
    </button>}
  </>
}

function standalone() {
  return window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
}

function PwaInstallation() {
  const [prompt, setPrompt] = useState<InstallPrompt>()
  const [installed, setInstalled] = useState(standalone)
  useEffect(() => {
    const display = window.matchMedia('(display-mode: standalone)')
    function onPrompt(event: Event) {
      event.preventDefault()
      setPrompt(event as InstallPrompt)
    }
    function onInstalled() {
      setPrompt(undefined)
      setInstalled(true)
    }
    function onDisplayChange() { setInstalled(standalone()) }
    window.addEventListener('beforeinstallprompt', onPrompt)
    window.addEventListener('appinstalled', onInstalled)
    display.addEventListener('change', onDisplayChange)
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt)
      window.removeEventListener('appinstalled', onInstalled)
      display.removeEventListener('change', onDisplayChange)
    }
  }, [])

  async function install() {
    if (!prompt) return
    setPrompt(undefined)
    try {
      await prompt.prompt()
      if ((await prompt.userChoice).outcome === 'accepted') setInstalled(true)
    } catch (error) { console.error(error) /* browser menu instructions remain available */ }
  }

  return <section className="panel pwa-panel" data-panel="more" aria-label="App installation">
    <h2><Download size={17} aria-hidden="true" /> trainFinity app</h2>
    {installed ? <p>trainFinity is installed.</p> : <>
      {prompt && <button type="button" className="board-button" onClick={() => void install()}>Install trainFinity</button>}
      <details>
        <summary>Installation instructions</summary>
        <p><strong>iPhone or iPad</strong> · In Safari, open Share, choose Add to Home Screen, and enable Open as Web App if offered.</p>
        <p><strong>Android</strong> · In Chrome, open the menu, choose Install app or Add to Home screen, then confirm.</p>
        {!window.isSecureContext && <p>Open this app over HTTPS to install it.</p>}
      </details>
    </>}
  </section>
}
