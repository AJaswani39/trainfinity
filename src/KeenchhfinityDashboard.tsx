import { AlertsPanel } from './AlertsPanel.tsx'
import CancellationDashboard from './CancellationDashboard.tsx'
import { useServiceAlerts } from './useServiceAlerts.ts'

export default function KeenchhfinityDashboard() {
  const { snapshot, unavailable, now } = useServiceAlerts()
  return <>
    <AlertsPanel snapshot={snapshot} unavailable={unavailable} now={now} />
    <CancellationDashboard />
  </>
}
