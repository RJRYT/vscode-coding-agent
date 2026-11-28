import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
}
interface State {
  error: string | null;
}
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };
  static getDerivedStateFromError(error: Error): State {
    return { error: error.message || 'Unexpected interface error.' };
  }
  componentDidCatch(error: Error, info: ErrorInfo) {
    window.__nemotronVSCodeApi?.postMessage({
      type: 'clientError',
      text: `${error.message}\n${info.componentStack || ''}`,
    });
  }
  render() {
    if (this.state.error)
      return (
        <main className="fatalError" role="alert">
          <b>Nemotron interface error</b>
          <p>{this.state.error}</p>
          <button className="primary" onClick={() => this.setState({ error: null })}>
            Try again
          </button>
        </main>
      );
    return this.props.children;
  }
}
