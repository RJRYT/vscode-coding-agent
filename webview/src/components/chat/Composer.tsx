import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useAgent } from '../../context/AgentContext';
import { Icon } from '../shared/Icon';
import { ConfirmDialog } from '../shared/ConfirmDialog';

const builtInSources = [
  { id: 'activeEditor', label: '@ActiveFile' },
  { id: 'selectedCode', label: '@SelectedCode' },
  { id: 'problems', label: '@Problems' },
];
export function Composer() {
  const {
    state,
    post,
    dispatchMessage,
    contextOptions,
    toggleContext,
    rememberPrompt,
    appendUser,
    setToast,
  } = useAgent();
  const [value, setValue] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmAuto, setConfirmAuto] = useState(false);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const contextKinds = useMemo(
    () => [
      ...builtInSources,
      ...state.contextSources
        .filter((source) => !builtInSources.some((base) => base.id === source.id))
        .map((source) => ({ ...source, label: `@${source.label.replace(/^@/, '')}` })),
    ],
    [state.contextSources]
  );
  const selected = contextKinds.filter((source) => state.selectedContexts.includes(source.id));

  useEffect(() => {
    const restore = (event: Event) => {
      const text = (event as CustomEvent<string>).detail;
      setValue(text);
      requestAnimationFrame(() => {
        textarea.current?.focus();
        textarea.current?.setSelectionRange(text.length, text.length);
      });
    };
    window.addEventListener('nemotron:restorePrompt', restore);
    return () => window.removeEventListener('nemotron:restorePrompt', restore);
  }, []);
  useEffect(() => {
    const options = contextOptions();
    post({ type: 'previewContext', contextOptions: options });
  }, [state.selectedContexts, contextOptions, post]);
  const send = (override?: string, retry = false) => {
    const text = String(override ?? value).trim();
    if (!text || state.busy) return;
    const options = retry ? state.lastContextOptions : contextOptions();
    rememberPrompt(text, options);
    if (!retry) appendUser(text);
    dispatchMessage({
      type: '__busy',
      value: true,
      status: 'Request sent · preparing workspace context…',
    });
    setValue('');
    setMenuOpen(false);
    post({ type: 'send', text, contextOptions: options });
  };
  const addContext = (kind: string) => {
    toggleContext(kind);
    const source = contextKinds.find((entry) => entry.id === kind);
    const tag = `@${kind
      .replace(/([A-Z])/g, ' $1')
      .trim()
      .replace(/\s+/g, '')
      .replace(/\s/g, '')} `;
    const input = textarea.current;
    if (input) {
      const start = input.selectionStart ?? value.length;
      const end = input.selectionEnd ?? value.length;
      const next = value.slice(0, start) + tag + value.slice(end);
      setValue(next);
      requestAnimationFrame(() => {
        input.focus();
        input.setSelectionRange(start + tag.length, start + tag.length);
      });
    }
    setMenuOpen(false);
    if (!source) setToast('Context source unavailable.', 'info');
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Escape') {
      if (state.busy) {
        post({ type: 'stop' });
      } else setMenuOpen(false);
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      send();
    }
  };
  return (
    <div className="composer flex shrink-0 flex-col gap-2">
      <div className="textareaWrap">
        <textarea
          ref={textarea}
          id="prompt"
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
            setMenuOpen(
              event.target.value.slice(
                Math.max(0, event.target.selectionStart - 1),
                event.target.selectionStart
              ) === '@'
            );
          }}
          onKeyDown={onKeyDown}
          placeholder="Ask Nemotron to work on your code… (Enter to send, Shift+Enter for newline, Esc to stop)"
          aria-label="Message Nemotron"
        />
      </div>
      {menuOpen && (
        <div className="contextMenu" role="listbox" aria-label="Add context">
          {contextKinds.map((source) => (
            <button
              type="button"
              className="contextMenuItem"
              key={source.id}
              onClick={() => addContext(source.id)}
            >
              {source.label}
            </button>
          ))}
        </div>
      )}
      <div className="contextRow">
        <div className="contextPills">
          {selected.map((source) => (
            <span className="contextPill" key={source.id}>
              <span>{source.label}</span>
              <button
                className="remove"
                aria-label={`Remove ${source.label}`}
                onClick={() => toggleContext(source.id)}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      </div>
      {state.contextPreview && state.selectedContexts.length > 0 && (
        <div
          className="contextPreview"
          title={[...state.contextPreview.included, ...state.contextPreview.unavailable].join('\n')}
        >
          {state.contextPreview.included.length} context source(s) ready
          {state.contextPreview.unavailable.length
            ? ` · ${state.contextPreview.unavailable.length} unavailable`
            : ''}
        </div>
      )}
      <div className="composerFoot">
        <div
          className={`status ${state.busy ? 'working' : ''}`}
          role="status"
          aria-live="polite"
          aria-atomic="true"
        >
          {state.status}
        </div>
        <div className="actions" id="composerActions">
          <button
            type="button"
            className={`toggle toggleIcon ${state.config.autoMode ? 'on' : ''}`}
            title="Auto mode: skip approval prompts"
            aria-label="Toggle auto mode"
            aria-pressed={!!state.config.autoMode}
            onClick={() => {
              if (!state.config.autoMode) setConfirmAuto(true);
              else post({ type: 'toggleAutoMode', enabled: false });
            }}
          >
            <Icon name="bolt" />
          </button>
          <button
            type="button"
            className={`toggle toggleIcon ${state.config.reasoning ? 'on' : ''}`}
            title="Thinking mode on/off"
            aria-label="Toggle thinking mode"
            aria-pressed={!!state.config.reasoning}
            onClick={() => post({ type: 'toggleReasoning', enabled: !state.config.reasoning })}
          >
            <Icon name="brain" />
          </button>
          {state.busy ? (
            <button
              type="button"
              id="stopBtn"
              className="danger"
              title="Stop generating"
              aria-label="Stop generating"
              onClick={() => post({ type: 'stop' })}
            >
              <Icon name="stop" />
            </button>
          ) : (
            <button
              type="button"
              id="sendBtn"
              className="primary send"
              title="Send message"
              aria-label="Send message"
              disabled={!value.trim()}
              onClick={() => send()}
            >
              <Icon name="send" />
            </button>
          )}
        </div>
      </div>
      {confirmAuto && (
        <ConfirmDialog
          title="Enable Auto mode?"
          description="Auto mode skips approval prompts for file operations, terminal commands, and Git mutations. Enable it only in workspaces you trust."
          confirmLabel="Enable Auto mode"
          onCancel={() => setConfirmAuto(false)}
          onConfirm={() => {
            post({ type: 'toggleAutoMode', enabled: true });
            setConfirmAuto(false);
          }}
        />
      )}
    </div>
  );
}
