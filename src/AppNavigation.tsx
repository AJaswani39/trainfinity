import { appHref, appPages, navigateApp, type AppPage } from './appNavigation.ts'

export function AppNavigation({ page }: { page: AppPage }) {
  return <nav className="app-navigation" aria-label="Main navigation">
    {appPages.map(item => <a key={item.id} href={appHref(item.id)} aria-current={page === item.id ? 'page' : undefined}
      onClick={event => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        navigateApp(item.id)
      }}>{item.title}</a>)}
  </nav>
}
