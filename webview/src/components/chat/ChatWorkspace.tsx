import { useAgent } from '../../context/AgentContext';
import { SettingsView } from '../settings/SettingsView';
import { MessageFeed } from './MessageFeed';
import { Composer } from './Composer';

export function ChatWorkspace() {
  const { state } = useAgent();
  return (
    <section className="chatAppView">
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
