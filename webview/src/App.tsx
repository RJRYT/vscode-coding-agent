import { useEffect } from 'react';
import { useAgent } from './context/AgentContext';
import { AppHeader } from './components/layout/AppHeader';
import { OnboardingView } from './components/layout/OnboardingView';
import { ChatListView } from './components/chat/ChatListView';
import { ChatWorkspace } from './components/chat/ChatWorkspace';

export default function App() {
  const { state, post, dispatchMessage } = useAgent();
  useEffect(() => {
    if (!state.toast) return;
    const timer = window.setTimeout(() => dispatchMessage({ type: '__toastClear' }), 3200);
    return () => window.clearTimeout(timer);
  }, [state.toast, dispatchMessage]);
  return (
    <div
      className="shell h-screen w-full overflow-hidden"
      data-extension-connection={state.ready ? 'ready' : 'connecting'}
      aria-label="Nemotron Coding Agent"
    >
      <main className="panel">
        {state.toast && (
          <div className={`toast ${state.toast.kind}`} role="status">
            {state.toast.message}
          </div>
        )}
        {!state.ready ? (
          <div
            id="bootOverlay"
            className={state.bootError ? 'bootError' : ''}
            role="status"
            aria-live="polite"
          >
            <div className="bootSpinner" aria-hidden="true" />
            <div className="bootTitle">Nemotron Agent</div>
            <div className="bootText">{state.bootError || 'Loading your workspace…'}</div>
            {state.bootError && (
              <button
                className="primary"
                onClick={() => {
                  post({ type: 'ready' });
                }}
              >
                Retry
              </button>
            )}
          </div>
        ) : (
          <>
            <AppHeader />
            {state.screen === 'onboarding' && <OnboardingView />}
            {state.screen === 'list' && <ChatListView />}
            {(state.screen === 'chat' || state.screen === 'settings') && <ChatWorkspace />}
          </>
        )}
      </main>
    </div>
  );
}
