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
  { id: 'activeEditor', label: '@ActiveFile', desc: 'Currently open editor file' },
  { id: 'selectedCode', label: '@SelectedCode', desc: 'Highlighted code selection' },
  { id: 'problems', label: '@Problems', desc: 'Workspace errors & warnings' },
  { id: 'openTabs', label: '@OpenTabs', desc: 'All open editor tabs' },
  { id: 'gitChanges', label: '@GitDiff', desc: 'Staged & unstaged Git diff' },
  { id: 'terminalOutput', label: '@Terminal', desc: 'Recent terminal command output' },
];

const SLASH_COMMANDS: Array<{ command: string; label: string; desc: string }> = [
  { command: '/plan', label: 'Plan changes', desc: 'Design a step-by-step plan before editing' },
  { command: '/explain', label: 'Explain code', desc: 'Break down logic, flow, and key functions' },
  { command: '/fix', label: 'Fix bugs', desc: 'Diagnose issues and propose focused fixes' },
  { command: '/refactor', label: 'Refactor', desc: 'Improve structure without changing behavior' },
  { command: '/test', label: 'Write tests', desc: 'Add unit tests matching project framework' },
  { command: '/doc', label: 'Document', desc: 'Add concise docstrings and usage examples' },
  { command: '/review', label: 'Review code', desc: 'Audit correctness, security, and performance' },
  { command: '/commit-changes', label: 'Commit all', desc: 'Stage and commit working tree changes' },
  { command: '/commit-staged', label: 'Commit staged', desc: 'Commit currently staged changes' },
];

const FEATURE_TIPS = [
  'Tip: Type @ to attach @ActiveFile, @SelectedCode, @Problems, @GitDiff, or @Terminal.',
  'Tip: Type / for quick commands like /plan, /explain, /fix, /refactor, /test, or /review.',
  'Tip: Switch between Plan mode (read-only analysis) and Act mode (edits & commands) anytime.',
  'Tip: Use ↑/↓ and Enter or Tab to pick items quickly in the @ context and / command menus.',
  'Tip: Click the edit icon on any sent prompt to tweak it inline and resend.',
  'Tip: Press Escape anytime to stop an active generation.',
  'Tip: Toggle Think in the composer to enable or disable step-by-step reasoning.',
  'Tip: Enable Auto mode for hands-free file edits and terminal commands in trusted workspaces.',
  'Tip: Your unsent input drafts are automatically saved per chat across reloads.',
  'Tip: Use /commit-changes or /commit-staged to review diffs and commit directly from chat.',
  'Tip: Right-click selected code in the editor and choose "Ask About Selection" to send it here.',
  'Tip: Use the Source Control title bar button to generate a Git commit message from your diff.',
  'Tip: Enable built-in Web Search or Workspace Memory in Settings for live docs and persistent context.',
  'Tip: Use the floating scroll buttons to jump to top, bottom, or between your sent prompts.',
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
      html = html.replace(
        /(^|\s)(\/[a-z-]+)(?=\s|$)/gi,
        '$1<span class="inlineToken slashToken" contenteditable="false" data-token="$2">$2</span>'
      );
      html = html.replace(
        /(^|\s)(@[A-Za-z0-9_./-]+)(?=\s|$)/g,
        '$1<span class="inlineToken contextToken" contenteditable="false" data-token="$2">$2</span>'
      );
      return html;
    })
    .join('<br>');
}

function nodeToMarkdown(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent || '';
  if (!(node instanceof HTMLElement)) return '';
  if (node instanceof HTMLElement && node.dataset.token) {
    return node.dataset.token;
  }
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
    rememberPrompt,
    appendUser,
  } = useAgent();
  const [value, setValue] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const [contextQuery, setContextQuery] = useState('');
  const [contextIndex, setContextIndex] = useState(0);
  const [confirmAuto, setConfirmAuto] = useState(false);
  const [slashMenuOpen, setSlashMenuOpen] = useState(false);
  const [slashQuery, setSlashQuery] = useState('');
  const [slashIndex, setSlashIndex] = useState(0);
  const [tipIndex, setTipIndex] = useState(0);
  const [selectionMenu, setSelectionMenu] = useState<{ x: number; y: number; range: Range } | null>(
    null
  );

  useEffect(() => {
    if (!state.busy || state.config.featureTips === false) return;
    const timer = window.setInterval(() => {
      setTipIndex((i) => (i + 1) % FEATURE_TIPS.length);
    }, 12000);
    return () => window.clearInterval(timer);
  }, [state.busy, state.config.featureTips]);
  const editor = useRef<HTMLDivElement>(null);
  const contextKinds = useMemo(
    () => [
      ...builtInSources,
      ...state.contextSources
        .filter((source) => !builtInSources.some((base) => base.id === source.id))
        .map((source) => ({
          ...source,
          label: `@${source.label.replace(/^@/, '')}`,
          desc: 'Workspace context',
        })),
    ],
    [state.contextSources]
  );
  const resolveInlineContextOptions = (text: string) => {
    const tokens = new Set(
      (text.match(/(?:^|\s)@([A-Za-z0-9_./-]+)/g) ?? []).map((t) => t.trim().slice(1))
    );
    const knownLabelToId = new Map<string, string>();
    for (const s of contextKinds) {
      knownLabelToId.set(s.label.replace(/^@/, '').toLowerCase(), s.id);
    }
    const opts: Record<string, boolean | string[] | undefined> = {
      activeEditor: false,
      selectedCode: false,
      problems: false,
    };
    const files: string[] = [];
    for (const token of tokens) {
      const matchedId = knownLabelToId.get(token.toLowerCase());
      if (matchedId) {
        opts[matchedId] = true;
      } else if (token.includes('/') || token.includes('.')) {
        files.push(token);
      }
    }
    if (files.length) opts.files = files.slice(0, 6);
    return opts;
  };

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
    setValue(state.draft);
    if (editor.current) {
      editor.current.innerHTML = state.draft ? markdownToHtml(state.draft) : '';
    }
  }, [state.draft, state.draftVersion]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      post({ type: 'saveDraft', chatId: state.currentChatId, text: value });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [value, state.currentChatId, post]);

  useEffect(() => {
    post({ type: 'previewContext', contextOptions: resolveInlineContextOptions(value) });
  }, [value, contextKinds, post]);

  useEffect(() => {
    if (!menuOpen) {
      setContextQuery('');
      setContextIndex(0);
      return;
    }
    post({ type: 'searchContextFiles', query: contextQuery });
  }, [menuOpen, contextQuery, post]);

  const filteredContextKinds = useMemo(
    () =>
      contextKinds.filter(
        (s) =>
          !contextQuery ||
          `${s.label} ${s.desc || ''}`.toLowerCase().includes(contextQuery.toLowerCase())
      ),
    [contextKinds, contextQuery]
  );

  const contextItems = useMemo(
    () => [
      ...filteredContextKinds.map((s) => ({ kind: 'source' as const, id: s.id })),
      ...state.contextFiles.map((f) => ({ kind: 'file' as const, path: f.path })),
    ],
    [filteredContextKinds, state.contextFiles]
  );

  const selectContextItem = (index: number) => {
    const item = contextItems[index] ?? contextItems[0];
    if (!item) return;
    if (item.kind === 'source') addContext(item.id);
    else addFileContext(item.path);
  };

  const filteredSlashCommands = useMemo(
    () =>
      SLASH_COMMANDS.filter(
        (cmd) =>
          !slashQuery ||
          cmd.command.toLowerCase().includes(`/${slashQuery.toLowerCase()}`) ||
          cmd.label.toLowerCase().includes(slashQuery.toLowerCase())
      ),
    [slashQuery]
  );

  const syncValue = () => {
    if (!editor.current) return;
    const text = editorMarkdown(editor.current);
    setValue(text);
    const atMatch = text.match(/(?:^|\s)@([^\s]*)$/);
    if (atMatch) {
      setSlashMenuOpen(false);
      setMenuOpen(true);
      setContextQuery(atMatch[1] || '');
      setContextIndex(0);
      return;
    }
    if (menuOpen) {
      setMenuOpen(false);
      setContextQuery('');
    }
    const slashMatch = text.match(/(?:^|\s)\/([a-z-]*)$/i);
    if (slashMatch) {
      setMenuOpen(false);
      setSlashMenuOpen(true);
      setSlashQuery(slashMatch[1] || '');
      setSlashIndex(0);
    } else if (slashMenuOpen) {
      setSlashMenuOpen(false);
      setSlashQuery('');
    }
  };
  const send = () => {
    const text = editor.current ? editorMarkdown(editor.current).trim() : value.trim();
    if (!text || state.busy) return;
    const options = resolveInlineContextOptions(text);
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
    post({ type: 'saveDraft', chatId: state.currentChatId, text: '' });
    post({ type: 'send', text, contextOptions: options });
  };

  const insertInlineToken = (token: string) => {
    if (!editor.current) return;
    const current = editorMarkdown(editor.current);
    const stripped = current.replace(/(^|\s)@[^\s]*$/, '$1');
    const prefix = stripped && !/\s$/.test(stripped) ? `${stripped} ` : stripped;
    const nextText = `${prefix}${token} `;
    editor.current.innerHTML = markdownToHtml(nextText);
    setValue(nextText);
    setContextQuery('');
    setMenuOpen(false);
    requestAnimationFrame(() => {
      editor.current?.focus();
      placeCaretAtEnd(editor.current);
    });
  };

  const addContext = (kind: string) => {
    const found = contextKinds.find((c) => c.id === kind);
    insertInlineToken(found ? found.label : `@${kind}`);
  };

  const addFileContext = (filePath: string) => {
    insertInlineToken(`@${filePath}`);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape' && selectionMenu) {
      setSelectionMenu(null);
      return;
    }
    if (menuOpen && contextItems.length > 0) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setContextIndex((i) => (i + 1) % contextItems.length);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setContextIndex((i) => (i - 1 + contextItems.length) % contextItems.length);
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        selectContextItem(contextIndex);
        return;
      }
    }
    if (slashMenuOpen && filteredSlashCommands.length > 0) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setSlashIndex((i) => (i + 1) % filteredSlashCommands.length);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setSlashIndex((i) => (i - 1 + filteredSlashCommands.length) % filteredSlashCommands.length);
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        applySlashCommand(filteredSlashCommands[slashIndex]?.command || filteredSlashCommands[0].command);
        return;
      }
    }
    if (event.key === 'Escape') {
      if (state.busy) post({ type: 'stop' });
      else {
        setMenuOpen(false);
        setSlashMenuOpen(false);
      }
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      send();
    }
  };

  const applySlashCommand = (command: string) => {
    const matched = SLASH_COMMANDS.find((c) => c.command === command);
    if (!matched || !editor.current) return;
    setSlashMenuOpen(false);
    setSlashQuery('');
    const current = editorMarkdown(editor.current);
    const replaced = current.replace(/(^|\s)\/[a-z-]*$/i, '$1');
    const prefix = replaced && !/\s$/.test(replaced) ? `${replaced} ` : replaced;
    const nextText = `${prefix}${matched.command} `;
    editor.current.innerHTML = markdownToHtml(nextText);
    setValue(nextText);
    requestAnimationFrame(() => {
      editor.current?.focus();
      placeCaretAtEnd(editor.current);
    });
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
    <div className="composer richComposer">
      {menuOpen && (
        <div className="contextMenu contextPopover" role="listbox" aria-label="Add context">
          <div className="contextSearchWrap">
            <input
              type="text"
              className="contextSearchInput"
              placeholder="Filter contexts or workspace files…"
              value={contextQuery}
              onChange={(e) => {
                setContextQuery(e.target.value);
                setContextIndex(0);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setMenuOpen(false);
                  editor.current?.focus();
                } else if (e.key === 'ArrowDown' && contextItems.length > 0) {
                  e.preventDefault();
                  setContextIndex((i) => (i + 1) % contextItems.length);
                } else if (e.key === 'ArrowUp' && contextItems.length > 0) {
                  e.preventDefault();
                  setContextIndex((i) => (i - 1 + contextItems.length) % contextItems.length);
                } else if ((e.key === 'Enter' || e.key === 'Tab') && contextItems.length > 0) {
                  e.preventDefault();
                  selectContextItem(contextIndex);
                }
              }}
            />
          </div>
          <div className="contextMenuSection">Context Sources</div>
          {filteredContextKinds.map((source, idx) => {
            const attached = new RegExp(`(?:^|\\s)${source.label}(?=\\s|$)`, 'i').test(value);
            const highlighted = idx === contextIndex;
            return (
              <button
                type="button"
                role="option"
                aria-selected={highlighted}
                className={`contextMenuItem ${highlighted ? 'active' : ''}`}
                key={source.id}
                onMouseEnter={() => setContextIndex(idx)}
                onClick={() => addContext(source.id)}
              >
                <span className="contextMenuLabel">{source.label}</span>
                <span className="contextMenuDesc">{source.desc}</span>
                {attached && <span className="contextMenuCheck">✓</span>}
              </button>
            );
          })}
          {state.contextFiles.length > 0 && (
            <>
              <div className="contextMenuSection">Workspace Files</div>
              {state.contextFiles.map((file, fileIdx) => {
                const flatIdx = filteredContextKinds.length + fileIdx;
                const attached = value.includes(`@${file.path}`);
                const highlighted = flatIdx === contextIndex;
                return (
                  <button
                    type="button"
                    role="option"
                    aria-selected={highlighted}
                    className={`contextMenuItem ${highlighted ? 'active' : ''}`}
                    key={file.path}
                    onMouseEnter={() => setContextIndex(flatIdx)}
                    onClick={() => addFileContext(file.path)}
                  >
                    <span className="contextMenuLabel">{file.name}</span>
                    <span className="contextMenuDesc">{file.path}</span>
                    {attached && <span className="contextMenuCheck">✓</span>}
                  </button>
                );
              })}
            </>
          )}
        </div>
      )}
      {slashMenuOpen && (
        <div className="contextMenu contextPopover" role="listbox" aria-label="Slash commands">
          <div className="contextMenuSection">Slash Commands</div>
          {filteredSlashCommands.length === 0 ? (
            <div className="contextMenuDesc" style={{ padding: '6px 8px' }}>
              No matching commands
            </div>
          ) : (
            filteredSlashCommands.map((cmd, idx) => (
              <button
                type="button"
                role="option"
                aria-selected={idx === slashIndex}
                className={`contextMenuItem ${idx === slashIndex ? 'active' : ''}`}
                key={cmd.command}
                onMouseEnter={() => setSlashIndex(idx)}
                onClick={() => applySlashCommand(cmd.command)}
              >
                <span className="contextMenuLabel slashLabel">{cmd.command}</span>
                <span className="contextMenuDesc">{cmd.desc}</span>
              </button>
            ))
          )}
        </div>
      )}
      <div className="contextRow">
        <IconButton
          className="contextPickerButton"
          label="Add context"
          title="Add workspace context (@)"
          aria-expanded={menuOpen}
          onClick={() => { setSlashMenuOpen(false); setMenuOpen((open) => !open); }}
        >
          <Icon name="plus" size={14} />
        </IconButton>
        <IconButton
          className="contextPickerButton"
          label="Slash commands"
          title="Slash commands (/)"
          aria-expanded={slashMenuOpen}
          onClick={() => { setMenuOpen(false); setSlashMenuOpen((open) => !open); }}
        >
          <Icon name="list" size={14} />
        </IconButton>
        {state.contextPreview && state.contextPreview.details.length > 0 && (
          <div className="contextPreview" title={state.contextPreview.details.join(' · ')}>
            {state.contextPreview.details.join(' · ')}
          </div>
        )}
      </div>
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
            title={state.busy && state.config.featureTips !== false ? FEATURE_TIPS[tipIndex] : undefined}
          >
            {state.busy && state.config.featureTips !== false
              ? `${state.status || 'Thinking…'} · ${FEATURE_TIPS[tipIndex]}`
              : state.status}
          </div>
          <div className="inputActions">
            <Button
              type="button"
              variant="ghost"
              className={`modeButton ${state.config.agentMode === 'plan' ? 'active' : ''}`}
              title={
                state.config.agentMode === 'plan'
                  ? 'Plan mode (read-only) · Click to switch to Act mode'
                  : 'Act mode (full access) · Click to switch to Plan mode'
              }
              aria-label={`Agent mode: ${state.config.agentMode === 'plan' ? 'Plan' : 'Act'}`}
              aria-pressed={state.config.agentMode === 'plan'}
              onClick={() =>
                post({
                  type: 'toggleAgentMode',
                  mode: state.config.agentMode === 'plan' ? 'act' : 'plan',
                })
              }
            >
              <Icon name={state.config.agentMode === 'plan' ? 'list' : 'tool'} />
              <span>{state.config.agentMode === 'plan' ? 'Plan' : 'Act'}</span>
            </Button>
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
