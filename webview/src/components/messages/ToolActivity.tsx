import { useState } from 'react';
import { friendlyToolName, type ToolItem } from '../../types/agent';
import { Icon } from '../shared/Icon';
import { renderAnsiText } from '../../utils/ansi';

function summarizeToolArgs(item: ToolItem): string {
  const args = item.args || {};
  switch (item.name) {
    case 'propose_file_edit':
    case 'read_file':
    case 'create_folder':
    case 'delete_file':
    case 'delete_folder':
      return String(args.path || args.filePath || args.file_path || '');
    case 'read_files':
      return Array.isArray(args.paths) ? args.paths.join(', ') : '';
    case 'move_path':
      return args.sourcePath && args.destinationPath
        ? `${String(args.sourcePath)} → ${String(args.destinationPath)}`
        : JSON.stringify(args);
    case 'run_terminal_command':
      return String(args.command || '');
    case 'search_workspace':
    case 'websearch':
      return String(args.query || '');
    case 'fetch_public_url':
      return String(args.url || '');
    case 'git_manager':
      return String(args.action || '');
    case 'websearch_health':
      return '';
    default:
      return JSON.stringify(args);
  }
}

function toolCategoryIcon(name: string): string {
  switch (name) {
    case 'read_file':
    case 'read_files':
    case 'get_active_editor_context':
      return 'file';
    case 'list_workspace_files':
    case 'create_folder':
    case 'delete_folder':
    case 'move_path':
      return 'folder';
    case 'search_workspace':
      return 'search';
    case 'propose_file_edit':
      return 'edit';
    case 'delete_file':
      return 'trash';
    case 'git_manager':
      return 'git';
    case 'run_terminal_command':
      return 'terminal';
    case 'websearch':
    case 'websearch_health':
    case 'fetch_public_url':
      return 'globe';
    case 'ask_question':
      return 'question';
    case 'memory_manager':
      return 'memory';
    default:
      return 'tool';
  }
}

export function ToolActivity({ item }: { item: ToolItem }) {
  const [open, setOpen] = useState(
    item.status !== 'running' || (item.name === 'run_terminal_command' && !!item.result)
  );
  const label = friendlyToolName(item.name);
  const detail = summarizeToolArgs(item);
  const isOpen = open || (item.status === 'running' && item.name === 'run_terminal_command' && !!item.result);
  return (
    <details
      className="expandable tool"
      open={isOpen}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        <span className={`toolIcon ${item.status === 'running' ? 'running' : item.status}`}>
          {item.status === 'running' ? (
            <span className="toolSpin" />
          ) : item.status === 'success' ? (
            <Icon name="check" size={12} />
          ) : (
            <Icon name="close" size={12} />
          )}
        </span>
        <span className="toolCategoryIcon">
          <Icon name={toolCategoryIcon(item.name)} size={13} />
        </span>
        <span className="toolName" title={item.name}>
          {label}
        </span>
        <span className="args">{detail.slice(0, 220)}</span>
        {item.status !== 'running' && (
          <span className={`doneState ${item.status}`}>{item.status}</span>
        )}
      </summary>
      <pre className={`result ${item.status !== 'running' ? 'done' : ''}`}>
        {item.result ? renderAnsiText(item.result) : 'Running…'}
      </pre>
    </details>
  );
}
