import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Provider } from 'react-redux'
import 'leaflet/dist/leaflet.css'
import './index.css'
import App from './App.tsx'
import { store } from './store.ts'
import { androidBuild } from './transitApi.ts'

if (androidBuild) {
  document.documentElement.classList.add('native-android')
  void import('./androidLifecycle.ts').then(module => module.initializeAndroid())
    .catch(() => console.warn('Android lifecycle could not be initialized'))
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Provider store={store}><App /></Provider>
  </StrictMode>,
)
