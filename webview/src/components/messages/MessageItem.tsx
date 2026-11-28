import { useState } from 'react';
import type { TimelineItem } from '../../types/agent';
import { useAgent } from '../../context/AgentContext';
import { MarkdownContent } from './MarkdownContent';
import { ToolActivity } from './ToolActivity';
import { ApprovalCard } from './ApprovalCard';
import { Icon } from '../shared/Icon';

export function MessageItem({ item }: { item: TimelineItem }) {
  const { state, post, dispatchMessage, setScreen } = useAgent();
  const [reasoningOpen, setReasoningOpen] = useState(false);
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      /* clipboard may be unavailable in restricted webviews */
    }
  };
  if (item.kind === 'user')
    return (
      <article className="message user">
        <div className="content">{item.content}</div>
        <div className="msgCopyRow">
          <button className="copyBtn" onClick={() => void copy(item.content)}>
            <Icon name="copy" size={13} /> Copy
          </button>
        </div>
      </article>
    );
  if (item.kind === 'assistant')
    return (
      <article className="message assistant">
        <div className="label">Nemotron</div>
        {item.reasoning && (
          <details
            className="expandable reasoning"
            open={reasoningOpen}
            onToggle={(e) => setReasoningOpen(e.currentTarget.open)}
          >
            <summary>Reasoning / Thinking</summary>
            <pre>{item.reasoning}</pre>
          </details>
        )}
        <div className="content">
          {item.content ? (
            <MarkdownContent content={item.content} />
          ) : (
            <div className="loadingState">
              Preparing response{' '}
              <span className="loadingDots">
                <i />
                <i />
                <i />
              </span>
            </div>
          )}
        </div>
        {item.error && (
          <div className="msgError" role="alert">
            <div className="errorMessage">{item.error}</div>
            {state.lastPrompt && (
              <div className="errorActions">
                <button
                  className="primary"
                  disabled={state.busy}
                  onClick={() => {
                    dispatchMessage({ type: '__busy', value: true, status: 'Retrying request…' });
                    post({
                      type: 'send',
                      text: state.lastPrompt,
                      contextOptions: state.lastContextOptions,
                    });
                  }}
                >
                  Retry request
                </button>
                <button
                  onClick={() => {
                    setScreen('chat');
                    window.dispatchEvent(
                      new CustomEvent('nemotron:restorePrompt', { detail: state.lastPrompt })
                    );
                  }}
                >
                  Edit prompt
                </button>
              </div>
            )}
          </div>
        )}
        <div className="msgCopyRow">
          <button className="copyBtn" onClick={() => void copy(item.content)}>
            <Icon name="copy" size={13} /> Copy
          </button>
        </div>
      </article>
    );
  if (item.kind === 'tool') return <ToolActivity item={item} />;
  if (item.kind === 'approval') return <ApprovalCard item={item} />;
  if (state.config.autoMode && item.stage === 'completed') return null;
  return (
    <div
      className={`edit-progress ${item.stage === 'completed' || item.stage === 'failed' ? 'done' : ''}`}
      role="status"
      aria-live="polite"
    >
      <div className="line">
        <span className="spinner">
          {item.stage === 'completed' ? '✓' : item.stage === 'failed' ? '!' : ''}
        </span>
        <span className="progressText">{item.message}</span>
      </div>
      <div className="progressTrack">
        <span
          style={{
            width: `${item.stage === 'completed' ? 100 : item.total ? Math.max(4, Math.round(((item.current || 0) / item.total) * 82)) : 4}%`,
          }}
        />
      </div>
    </div>
  );
}
