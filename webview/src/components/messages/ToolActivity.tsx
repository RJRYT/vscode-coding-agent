import { useState } from 'react';
import { friendlyToolName, type ToolItem } from '../../types/agent';
import { Icon } from '../shared/Icon';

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
    default:
      return JSON.stringify(args);
  }
}

export function ToolActivity({ item }: { item: ToolItem }) {
  const [open, setOpen] = useState(item.status !== 'running');
  const label = friendlyToolName(item.name);
  const detail = summarizeToolArgs(item);
  return (
    <details
      className="expandable tool"
      open={open}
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
        <span className="toolName" title={item.name}>
          {label}
        </span>
        <span className="args">{detail.slice(0, 220)}</span>
        {item.status !== 'running' && (
          <span className={`doneState ${item.status}`}>{item.status}</span>
        )}
      </summary>
      <pre className={`result ${item.status !== 'running' ? 'done' : ''}`}>
        {item.result || 'Running…'}
      </pre>
    </details>
  );
}
