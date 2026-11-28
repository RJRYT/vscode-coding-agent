import { useAgent } from '../../context/AgentContext';
import { Icon } from '../shared/Icon';

export function AppHeader() {
  const { state, post, setScreen } = useAgent();
  return (
    <header className="top flex h-11 shrink-0 items-center justify-between gap-3 border-b px-3">
      {state.screen !== 'list' && state.screen !== 'onboarding' && (
        <button
          className="icon"
          title="Back to chats"
          aria-label="Back to chats"
          onClick={() => setScreen('list')}
        >
          <Icon name="back" />
        </button>
      )}
      <div className="brandBlock">
        <div className="brand">Nemotron Agent</div>
        <div className="sub">Workspace coding assistant</div>
      </div>
      <div className="controls">
        <button
          className="icon"
          title="Refresh chats"
          aria-label="Refresh chats"
          onClick={() => post({ type: 'refreshChats' })}
        >
          <Icon name="refresh" />
        </button>
        <button
          className="icon"
          title="New chat"
          aria-label="New chat"
          onClick={() => {
            setScreen('chat');
            post({ type: 'newChat' });
          }}
        >
          <Icon name="plus" />
        </button>
        <button
          className="icon"
          title="Settings"
          aria-label="Settings"
          onClick={() => setScreen('settings')}
        >
          <Icon name="settings" />
        </button>
      </div>
    </header>
  );
}
