import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ClipboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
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

const SLASH_COMMANDS: Array<{ command: string; label: string; prompt: string }> = [
  {
    command: '/explain',
    label: 'Explain code',
    prompt: 'Explain this code in detail. Describe what it does, how it works, key functions, and any important logic.',
  },
  {
    command: '/fix',
    label: 'Fix bugs',
    prompt: 'Review this code for bugs, edge cases, and runtime errors. Suggest focused fixes with code examples.',
  },
  {
    command: '/refactor',
    label: 'Refactor',
    prompt: 'Refactor this code to improve readability, maintainability, and performance. Follow project conventions.',
  },
  {
    command: '/test',
    label: 'Generate tests',
    prompt: 'Write focused automated tests for this code using the project\'s existing test framework. Include edge cases.',
  },
  {
    command: '/doc',
    label: 'Document code',
    prompt: 'Add concise documentation and usage examples for this code. Include parameter and return value descriptions.',
  },
  {
    command: '/review',
    label: 'Review code',
    prompt: 'Review this code for correctness, maintainability, performance, accessibility, and security. Prioritize actionable improvements.',
  },
  {
    command: '/commit-changes',
    label: 'Commit changes',
    prompt: 'Stage all changes and create a git commit with a descriptive message summarizing what was changed and why.',
  },
  {
    command: '/commit-staged',
    label: 'Commit staged changes',
    prompt: 'Create a git commit with the currently staged changes. Use a descriptive commit message following conventional commit format.',
  },
];

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (char) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] || char
  );
}

function markdownToHtml(value: string): string {
  return value
    .split('\n')
    .map((line) => {
      let html = escapeHtml(line);
      html = html.replace(/`([^`]+)`/g, '<code>$1</code>');
      html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
      html = html.replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>');
      html = html.replace(
        /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
        (_match, label: string, rawUrl: string) => {
          try {
            const url = new URL(rawUrl);
            if (url.protocol !== 'https:' && url.protocol !== 'http:') return label;
            return `<a href="${escapeHtml(url.toString())}" target="_blank" rel="noopener noreferrer">${label}</a>`;
          } catch {
            return label;
          }
        }
      );
      return html || '<br>';
    })
    .join('<br>');
}

function nodeToMarkdown(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent || '';
  if (!(node instanceof HTMLElement)) return '';
  const children = Array.from(node.childNodes).map(nodeToMarkdown).join('');
  switch (node.tagName) {
    case 'BR':
      return '\n';
    case 'B':
    case 'STRONG':
      return `**${children}**`;
    case 'I':
    case 'EM':
      return `*${children}*`;
    case 'CODE':
      return `\`${children}\``;
    case 'A': {
      const href = node.getAttribute('href') || '';
      return /^https?:\/\//i.test(href) ? `[${children}](${href})` : children;
    }
    case 'LI':
      return `- ${children.trim()}\n`;
    case 'P':
    case 'DIV':
      return `${children}\n`;
    case 'UL':
    case 'OL':
      return children;
    default:
      return children;
  }
}

function editorMarkdown(element: HTMLElement): string {
  return Array.from(element.childNodes)
    .map(nodeToMarkdown)
    .join('')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/\n$/, '');
}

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
  const [slashMenuOpen, setSlashMenuOpen] = useState(false);
  const [selectionMenu, setSelectionMenu] = useState<{ x: number; y: number; range: Range } | null>(
    null
  );
  const editor = useRef<HTMLDivElement>(null);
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
      if (editor.current) editor.current.innerHTML = markdownToHtml(text);
      requestAnimationFrame(() => {
        editor.current?.focus();
        placeCaretAtEnd(editor.current);
      });
    };
    window.addEventListener('nemotron:restorePrompt', restore);
        const onDocumentMouseDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement;
      const composer = document.querySelector('.composer');
      if (!composer || composer.contains(target)) return;
      setMenuOpen(false);
      setSlashMenuOpen(false);
    };
    document.addEventListener('mousedown', onDocumentMouseDown);
    return () => {
      window.removeEventListener('nemotron:restorePrompt', restore);
      document.removeEventListener('mousedown', onDocumentMouseDown);
    };
  }, []);

  useEffect(() => {
    post({ type: 'previewContext', contextOptions: contextOptions() });
  }, [state.selectedContexts, contextOptions, post]);

  const syncValue = () => {
    if (editor.current) setValue(editorMarkdown(editor.current));
  };
  const send = () => {
    const text = editor.current ? editorMarkdown(editor.current).trim() : value.trim();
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
    if (editor.current) editor.current.innerHTML = '';
    setMenuOpen(false);
    post({ type: 'send', text, contextOptions: options });
  };

  const addContext = (kind: string) => {
    toggleContext(kind);
    const tag = `@${kind.replace(/([A-Z])/g, ' $1').replace(/\s+/g, '')} `;
    editor.current?.focus();
    document.execCommand('insertText', false, tag);
    syncValue();
    setMenuOpen(false);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape' && selectionMenu) {
      setSelectionMenu(null);
      return;
    }
    if (event.key === 'Escape') {
      if (state.busy) post({ type: 'stop' });
      else setMenuOpen(false);
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      send();
    }
    if (event.key === 'Escape') {
      setSlashMenuOpen(false);
    }
  };

  const applySlashCommand = (command: string) => {
    const matched = SLASH_COMMANDS.find((c) => c.command === command);
    if (!matched) return;
    setSlashMenuOpen(false);
    const target = editor.current;
    if (!target) return;
    target.focus();
    document.execCommand('insertText', false, matched.prompt);
    syncValue();
  };

  const onPaste = (event: ClipboardEvent<HTMLDivElement>) => {
    event.preventDefault();
    const text = event.clipboardData.getData('text/plain');
    const target = editor.current;
    if (!target) return;

    target.focus();
    // execCommand preserves the native contentEditable undo stack in Chromium.
    const inserted = document.execCommand('insertText', false, text);
    if (!inserted) {
      // Fallback for webview builds where insertText is unavailable.
      const selection = window.getSelection();
      if (selection && selection.rangeCount > 0 && target.contains(selection.anchorNode)) {
        const range = selection.getRangeAt(0);
        range.deleteContents();
        const textNode = document.createTextNode(text);
        range.insertNode(textNode);
        range.setStartAfter(textNode);
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
      }
    }
    syncValue();
  };

  const onEditorContextMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || !editor.current?.contains(selection.anchorNode))
      return;
    event.preventDefault();
    setSelectionMenu({
      x: event.clientX,
      y: event.clientY,
      range: selection.getRangeAt(0).cloneRange(),
    });
  };

  const applySelectionFormat = (command: 'bold' | 'italic' | 'insertCode' | 'createLink') => {
    const target = editor.current;
    if (!target || !selectionMenu) return;
    target.focus();
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(selectionMenu.range);
    if (command === 'insertCode') {
      const selectedText = selection?.toString() || '';
      document.execCommand('insertHTML', false, `<code>${escapeHtml(selectedText)}</code>`);
    } else if (command === 'createLink') {
      const url = window.prompt('Enter link URL (https://…)');
      if (url && /^https?:\/\//i.test(url)) document.execCommand(command, false, url);
    } else document.execCommand(command, false);
    setSelectionMenu(null);
    syncValue();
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
      {slashMenuOpen && (
        <div className="contextMenu" role="listbox" aria-label="Slash commands">
          {SLASH_COMMANDS.map((cmd) => (
            <button
              type="button"
              className="contextMenuItem"
              key={cmd.command}
              onClick={() => applySlashCommand(cmd.command)}
            >
              <span>{cmd.command}</span>
              <span style={{ opacity: 0.6, marginLeft: 6 }}>{cmd.label}</span>
            </button>
          ))}
        </div>
      )}
      <div className="contextRow">
        <IconButton
          className="contextPickerButton"
          label="Add context"
          title="Add workspace context"
          aria-expanded={menuOpen}
          onClick={() => { setSlashMenuOpen(false); setMenuOpen((open) => !open); }}
        >
          <Icon name="plus" size={14} />
        </IconButton>
        <IconButton
          className="contextPickerButton"
          label="Slash commands"
          title="Slash commands"
          aria-expanded={slashMenuOpen}
          onClick={() => { setMenuOpen(false); setSlashMenuOpen((open) => !open); }}
        >
          <Icon name="list" size={14} />
        </IconButton>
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
        <div className="textareaWrap">
          <div
            ref={editor}
            id="prompt"
            className="richEditor"
            contentEditable={!state.busy}
            role="textbox"
            aria-multiline="true"
            aria-label="Message Nemotron"
            data-placeholder="Ask Nemotron to work on your code…"
            onInput={syncValue}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            onContextMenu={onEditorContextMenu}
          />
        </div>
        {selectionMenu && (
          <div
            className="editorSelectionMenu"
            style={{ left: selectionMenu.x, top: selectionMenu.y }}
            role="toolbar"
            aria-label="Format selected text"
            onMouseDown={(event) => event.preventDefault()}
          >
            <IconButton label="Bold" onClick={() => applySelectionFormat('bold')}>
              <Icon name="bold" size={14} />
            </IconButton>
            <IconButton label="Italic" onClick={() => applySelectionFormat('italic')}>
              <Icon name="italic" size={14} />
            </IconButton>
            <IconButton label="Inline code" onClick={() => applySelectionFormat('insertCode')}>
              <Icon name="code" size={14} />
            </IconButton>
            <IconButton label="Insert link" onClick={() => applySelectionFormat('createLink')}>
              <Icon name="link" size={14} />
            </IconButton>
          </div>
        )}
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
              title={`Auto mode ${state.config.autoMode ? 'enabled' : 'disabled'}`}
              aria-label={`Toggle Auto mode ${state.config.autoMode ? 'enabled' : 'disabled'}`}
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
              title={`Thinking mode ${state.config.reasoning ? 'enabled' : 'disabled'}`}
              aria-label={`Toggle Thinking mode ${state.config.reasoning ? 'enabled' : 'disabled'}`}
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

function placeCaretAtEnd(element: HTMLElement | null): void {
  if (!element) return;
  const range = document.createRange();
  range.selectNodeContents(element);
  range.collapse(false);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}
