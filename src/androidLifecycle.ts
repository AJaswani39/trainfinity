import { App } from '@capacitor/app'
import { setAppForeground } from './connectivity.ts'
import { setPollfinityForeground } from './pollfinity.ts'
import { setLocationForeground } from './useDeviceLocation.ts'

function updateForeground(active: boolean) {
  setLocationForeground(active)
  setAppForeground(active)
  setPollfinityForeground(active)
}

export async function initializeAndroid() {
  let initializedByEvent = false
  await App.addListener('appStateChange', ({ isActive }) => {
    initializedByEvent = true
    updateForeground(isActive)
  })
  await App.addListener('pause', () => {
    initializedByEvent = true
    updateForeground(false)
  })
  const state = await App.getState()
  if (!initializedByEvent) updateForeground(state.isActive)

  await App.addListener('backButton', ({ canGoBack }) => {
    if (!window.dispatchEvent(new Event('trainfinity:android-back', { cancelable: true }))) return
    if (canGoBack) window.history.back()
    else void App.minimizeApp()
  })
}
