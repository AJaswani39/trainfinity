import { createContext, useContext } from 'react'

// Hidden panels retain their UI state while their network subscriptions are suspended.
export const PanelActivity = createContext(true)
export const usePanelActive = () => useContext(PanelActivity)
