import { useAgent } from '../../context/AgentContext';
import { SettingsView } from '../settings/SettingsView';
import { MessageFeed } from './MessageFeed';
import { Composer } from './Composer';

export function ChatWorkspace() {
  const { state } = useAgent();
  return (
    <section className="chatAppView flex min-h-0 flex-1 flex-col">
      {state.screen === 'settings' ? (
        <SettingsView />
      ) : (
        <>
          <MessageFeed />
          <Composer />
        </>
      )}
    </section>
  );
}
