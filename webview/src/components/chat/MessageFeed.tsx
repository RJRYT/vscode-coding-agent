import { useEffect, useRef } from 'react';
import { useAgent } from '../../context/AgentContext';
import { MessageItem } from '../messages/MessageItem';

export function MessageFeed() {
  const { state } = useAgent();
  const feed = useRef<HTMLDivElement>(null);
  const latestAssistantId = [...state.timeline]
    .reverse()
    .find((item) => item.kind === 'assistant')?.id;
  useEffect(() => {
    const node = feed.current;
    if (!node) return;
    const nearBottom = node.scrollHeight - node.scrollTop - node.clientHeight < 180;
    if (nearBottom || state.busy) node.scrollTo({ top: node.scrollHeight, behavior: 'smooth' });
  }, [state.timeline, state.busy]);
  return (
    <div
      className="feed flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto"
      id="feed"
      ref={feed}
      aria-live="off"
    >
      {state.timeline.length === 0 ? (
        <div className="welcome" id="welcome">
          <h2>What are we building?</h2>
          <p>
            Ask me to understand your codebase, fix bugs, implement features, or run checks. I’ll
            ask before editing files or running commands.
          </p>
          <div className="suggestions">
            <button
              onClick={() =>
                window.dispatchEvent(
                  new CustomEvent('nemotron:restorePrompt', {
                    detail: 'Explore this codebase and explain its architecture.',
                  })
                )
              }
            >
              Explore codebase
            </button>
            <button
              onClick={() =>
                window.dispatchEvent(
                  new CustomEvent('nemotron:restorePrompt', {
                    detail: 'Find likely bugs and suggest fixes. Do not change files yet.',
                  })
                )
              }
            >
              Find bugs
            </button>
            <button
              onClick={() =>
                window.dispatchEvent(
                  new CustomEvent('nemotron:restorePrompt', {
                    detail: 'Review this project and identify the most important improvements.',
                  })
                )
              }
            >
              Review project
            </button>
          </div>
        </div>
      ) : (
        state.timeline.map((item) => (
          <MessageItem key={item.id} item={item} latestAssistantId={latestAssistantId} />
        ))
      )}
    </div>
  );
}
