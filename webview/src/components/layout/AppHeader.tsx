import { useAgent } from '../../context/AgentContext';
import { Icon } from '../shared/Icon';
import { IconButton } from '../ui/IconButton';

export function AppHeader() {
  const { state, post, navigate, goBack, refreshCurrentView } = useAgent();
  const showBack = state.screen !== 'list' && state.screen !== 'onboarding';
  return (
    <header className="top appHeader flex h-11 shrink-0 items-center justify-between gap-3 border-b px-3">
      <div className="headerLeading">
        {showBack && (
          <IconButton label="Go back" title="Go back" onClick={goBack}>
            <Icon name="back" />
          </IconButton>
        )}
        <div className="brandBlock">
          <div className="brand">Nemotron Agent</div>
          <div className="sub">
            {state.screen === 'settings'
              ? 'Settings'
              : state.screen === 'list'
                ? 'Your workspace'
                : 'Workspace coding assistant'}
          </div>
        </div>
      </div>
      <div className="controls">
        <IconButton
          label={state.screen === 'list' ? 'Refresh chat list' : 'Refresh current view'}
          title={state.screen === 'list' ? 'Refresh chats' : 'Refresh view'}
          onClick={refreshCurrentView}
          disabled={state.chatsLoading || state.chatRefreshing}
        >
          <Icon
            name="refresh"
            className={state.chatsLoading || state.chatRefreshing ? 'animate-spin' : ''}
          />
        </IconButton>
        <IconButton
          label="New chat"
          title={
            state.busy
              ? 'Wait for the active request to finish before starting another chat'
              : 'New chat'
          }
          disabled={state.busy}
          onClick={() => {
            navigate('chat');
            post({ type: 'newChat' });
          }}
        >
          <Icon name="plus" />
        </IconButton>
        <IconButton label="Settings" title="Settings" onClick={() => navigate('settings')}>
          <Icon name="settings" />
        </IconButton>
      </div>
    </header>
  );
}
