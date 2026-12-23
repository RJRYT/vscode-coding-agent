import { useState } from 'react';
import type { TimelineItem } from '../../types/agent';
import { useAgent } from '../../context/AgentContext';
import { MarkdownContent } from './MarkdownContent';
import { ToolActivity } from './ToolActivity';
import { ApprovalCard } from './ApprovalCard';
import { QuestionCard } from './QuestionCard';
import { Icon } from '../shared/Icon';
import { IconButton } from '../ui/IconButton';
import { Button } from '../ui/Button';
import { writeClipboardText } from '../../utils/clipboard';

export function MessageItem({
  item,
  latestAssistantId,
}: {
  item: TimelineItem;
  latestAssistantId?: string;
}) {
  const {
    state,
    post,
    dispatchMessage,
    contextOptions,
    rememberPrompt,
    appendUser,
    setToast,
  } = useAgent();
  const [reasoningOpen, setReasoningOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const copy = async (text: string) => {
    const copied = await writeClipboardText(text);
    setToast(
      copied ? 'Copied to clipboard.' : 'Unable to copy. Check webview clipboard permissions.',
      copied ? 'success' : 'error'
    );
  };

  const handleApplyToEditor = () => {
    if (item.kind !== 'assistant') {
      setToast('No code block found in response.', 'error');
      return;
    }
    if (!item.content) {
      setToast('No code block found in response.', 'error');
      return;
    }
    const codeBlock = extractFirstCodeBlock(item.content);
    if (!codeBlock) {
      setToast('No code block found in response.', 'error');
      return;
    }
    post({
      type: 'applyCodeToEditor',
      code: codeBlock.code,
      language: codeBlock.language,
    });
  };

  function extractFirstCodeBlock(markdown: string): { code: string; language: string } | null {
    const match = markdown.match(/```(\w*)\n([\s\S]*?)```/);
    if (!match) return null;
    return { language: match[1] || '', code: match[2] };
  }

  if (item.kind === 'user') {
    const submitEdit = () => {
      const next = draft.trim();
      if (!next || state.busy) return;
      const options = contextOptions();
      setEditing(false);
      rememberPrompt(next, options);
      appendUser(next);
      dispatchMessage({
        type: '__busy',
        value: true,
        status: 'Sending edited prompt…',
      });
      post({ type: 'send', text: next, contextOptions: options });
    };
    return (
      <article className={`message user ${editing ? 'editing' : ''}`} data-user-prompt={item.id}>
        {editing ? (
          <div className="inlineEditForm">
            <textarea
              className="inlineEditInput"
              value={draft}
              autoFocus
              aria-label="Edit prompt"
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setEditing(false);
                } else if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  submitEdit();
                }
              }}
            />
            <div className="inlineEditActions">
              <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
                Cancel
              </Button>
              <Button
                size="sm"
                variant="primary"
                disabled={!draft.trim() || state.busy}
                onClick={submitEdit}
              >
                Send
              </Button>
            </div>
          </div>
        ) : (
          <>
            <div className="content">{item.content}</div>
            <div className="msgCopyRow">
              <IconButton
                className="copyBtn"
                label="Edit prompt"
                disabled={state.busy}
                onClick={() => {
                  setDraft(item.content);
                  setEditing(true);
                }}
              >
                <Icon name="edit" size={13} />
              </IconButton>
              <IconButton
                className="copyBtn"
                label="Copy prompt"
                onClick={() => void copy(item.content)}
              >
                <Icon name="copy" size={13} />
              </IconButton>
            </div>
          </>
        )}
      </article>
    );
  }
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
          </div>
        )}
        <div className="msgCopyRow assistantActions">
          {state.lastPrompt && item.id === latestAssistantId && (
            <IconButton
              className="copyBtn"
              label="Retry request"
              disabled={state.busy}
              onClick={() => {
                rememberPrompt(state.lastPrompt, state.lastContextOptions);
                appendUser(state.lastPrompt);
                dispatchMessage({ type: '__busy', value: true, status: 'Retrying request…' });
                post({
                  type: 'send',
                  text: state.lastPrompt,
                  contextOptions: state.lastContextOptions,
                });
              }}
            >
              <Icon name="retry" size={13} />
            </IconButton>
          )}
          <IconButton
            className="copyBtn"
            label="Copy response"
            onClick={() => void copy(item.content)}
          >
            <Icon name="copy" size={13} />
          </IconButton>
          <IconButton
            className="copyBtn"
            label="Apply to editor"
            title="Apply code to editor"
            onClick={handleApplyToEditor}
          >
            <Icon name="edit" size={13} />
          </IconButton>
          {item.checkpointId && (
            <Button
              size="sm"
              variant="ghost"
              disabled={state.busy || item.checkpointRestored}
              title={`Restore pre-turn snapshot (${item.checkpointFiles?.join(', ') || 'files'})`}
              onClick={() => post({ type: 'restoreCheckpoint', id: item.checkpointId })}
            >
              {item.checkpointRestored ? 'Restored' : 'Restore checkpoint'}
            </Button>
          )}
        </div>
      </article>
    );
  if (item.kind === 'tool') return <ToolActivity item={item} />;
  if (item.kind === 'approval') return <ApprovalCard item={item} />;
  if (item.kind === 'question') return <QuestionCard item={item} />;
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
