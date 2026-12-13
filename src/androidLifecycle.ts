import { App } from '@capacitor/app'
import { setAppForeground } from './connectivity.ts'

export async function initializeAndroid() {
  let initializedByEvent = false
  await App.addListener('appStateChange', ({ isActive }) => {
    initializedByEvent = true
    setAppForeground(isActive)
  })
  await App.addListener('pause', () => {
    initializedByEvent = true
    setAppForeground(false)
  })
  const state = await App.getState()
  if (!initializedByEvent) setAppForeground(state.isActive)

  await App.addListener('backButton', ({ canGoBack }) => {
    if (!window.dispatchEvent(new Event('trainfinity:android-back', { cancelable: true }))) return
    if (canGoBack) window.history.back()
    else void App.minimizeApp()
  })
}
