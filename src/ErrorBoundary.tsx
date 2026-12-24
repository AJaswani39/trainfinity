import { Component, type ErrorInfo, type ReactNode } from 'react'

interface Props { children: ReactNode; fallback?: ReactNode }
interface State { hasError: boolean; error: Error | null; componentStack: string | null }

export default class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, error: null, componentStack: null }
  static getDerivedStateFromError(error: Error): Partial<State> { return { hasError: true, error } }
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('ErrorBoundary caught:', error, info)
    this.setState({ componentStack: info.componentStack ?? null })
  }
  render() {
    if (this.state.hasError) {
      return this.props.fallback ?? (
        <section className="panel" role="alert" style={{ whiteSpace: 'pre-wrap', overflow: 'auto', maxHeight: '60vh' }}>
          <h2>Something went wrong</h2>
          <p><strong>{this.state.error?.name}: {this.state.error?.message}</strong></p>
          {this.state.error?.stack && <pre style={{ fontSize: 11, opacity: 0.8 }}>{this.state.error.stack}</pre>}
          {this.state.componentStack && <pre style={{ fontSize: 11, opacity: 0.7 }}>{this.state.componentStack}</pre>}
          <button onClick={() => this.setState({ hasError: false, error: null, componentStack: null })}>Retry</button>
        </section>
      )
    }
    return this.props.children
  }
}
