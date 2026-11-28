import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useAgent } from '../../context/AgentContext';
import { Icon } from '../shared/Icon';
import { ConfirmDialog } from '../shared/ConfirmDialog';
import { IconButton } from '../ui/IconButton';
import { Button } from '../ui/Button';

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
    post({ type: 'previewContext', contextOptions: contextOptions() });
  }, [state.selectedContexts, contextOptions, post]);
  const send = () => {
    const text = value.trim();
    if (!text || state.busy) return;
    const options = contextOptions();
    rememberPrompt(text, options);
    appendUser(text);
    dispatchMessage({
      type: '__busy',
      value: true,
      status: 'Request sent · preparing workspace context…',
    });
    setValue('');
    setMenuOpen(false);
    post({ type: 'send', text, contextOptions: options });
  };
  const format = (before: string, after = before) => {
    const el = textarea.current;
    if (!el) return;
    const start = el.selectionStart,
      end = el.selectionEnd;
    const selectedText = value.slice(start, end);
    const replacement = `${before}${selectedText || 'text'}${after}`;
    const next = value.slice(0, start) + replacement + value.slice(end);
    setValue(next);
    requestAnimationFrame(() => {
      el.focus();
      const a = start + before.length,
        b = a + (selectedText || 'text').length;
      el.setSelectionRange(a, b);
    });
  };
  const addContext = (kind: string) => {
    toggleContext(kind);
    const tag = `@${kind.replace(/([A-Z])/g, ' $1').replace(/\s+/g, '')} `;
    const el = textarea.current;
    if (el) {
      const start = el.selectionStart ?? value.length,
        end = el.selectionEnd ?? value.length;
      setValue(value.slice(0, start) + tag + value.slice(end));
      requestAnimationFrame(() => {
        el.focus();
        el.setSelectionRange(start + tag.length, start + tag.length);
      });
    }
    setMenuOpen(false);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Escape') {
      if (state.busy) post({ type: 'stop' });
      else setMenuOpen(false);
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      send();
    }
  };
  return (
    <div className="composer richComposer flex shrink-0 flex-col gap-2">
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
        <div className="contextPreview">
          {state.contextPreview.included.length} context source(s) ready
          {state.contextPreview.unavailable.length
            ? ` · ${state.contextPreview.unavailable.length} unavailable`
            : ''}
        </div>
      )}
      <div className="richInputShell">
        <div className="formatToolbar" aria-label="Formatting toolbar">
          <IconButton label="Bold" title="Bold" onClick={() => format('**')}>
            <Icon name="bold" />
          </IconButton>
          <IconButton label="Italic" title="Italic" onClick={() => format('_')}>
            <Icon name="italic" />
          </IconButton>
          <IconButton label="Inline code" title="Inline code" onClick={() => format('`')}>
            <Icon name="code" />
          </IconButton>
          <IconButton label="Bulleted list" title="Bulleted list" onClick={() => format('- ', '')}>
            <Icon name="list" />
          </IconButton>
          <IconButton
            label="Insert link"
            title="Insert link"
            onClick={() => format('[', '](https://)')}
          >
            <Icon name="link" />
          </IconButton>
          <span className="formatHint">Markdown supported</span>
        </div>
        <div className="textareaWrap">
          <textarea
            ref={textarea}
            id="prompt"
            value={value}
            onChange={(event) => {
              setValue(event.target.value);
              const cursor = event.target.selectionStart;
              setMenuOpen(event.target.value.slice(Math.max(0, cursor - 1), cursor) === '@');
            }}
            onKeyDown={onKeyDown}
            placeholder="Ask Nemotron to work on your code…"
            aria-label="Message Nemotron"
            rows={3}
          />
        </div>
        <div className="composerInputFoot">
          <div
            className={`status ${state.busy ? 'working' : ''}`}
            role="status"
            aria-live="polite"
            aria-atomic="true"
          >
            {state.status}
          </div>
          <div className="inputActions">
            <Button
              type="button"
              variant="ghost"
              className={`modeButton ${state.config.autoMode ? 'active' : ''}`}
              title="Auto mode"
              aria-label="Toggle Auto mode"
              aria-pressed={!!state.config.autoMode}
              onClick={() => {
                if (!state.config.autoMode) setConfirmAuto(true);
                else post({ type: 'toggleAutoMode', enabled: false });
              }}
            >
              <Icon name="bolt" />
              <span>Auto</span>
            </Button>
            <Button
              type="button"
              variant="ghost"
              className={`modeButton ${state.config.reasoning ? 'active' : ''}`}
              title="Thinking mode"
              aria-label="Toggle thinking mode"
              aria-pressed={!!state.config.reasoning}
              onClick={() => post({ type: 'toggleReasoning', enabled: !state.config.reasoning })}
            >
              <Icon name="brain" />
              <span>Think</span>
            </Button>
            {state.busy ? (
              <Button
                type="button"
                variant="danger"
                className="sendControl cancelControl"
                title="Cancel generation"
                aria-label="Cancel generation"
                onClick={() => post({ type: 'stop' })}
              >
                <Icon name="stop" />
                <span>Stop</span>
              </Button>
            ) : (
              <Button
                type="button"
                variant="primary"
                className="sendControl"
                title="Send message"
                aria-label="Send message"
                disabled={!value.trim()}
                onClick={send}
              >
                <Icon name="send" />
                <span>Send</span>
              </Button>
            )}
          </div>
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
