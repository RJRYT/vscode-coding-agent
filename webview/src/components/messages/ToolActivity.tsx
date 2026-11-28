import { useState } from 'react';
import type { ToolItem } from '../../types/agent';
import { Icon } from '../shared/Icon';

const names: Record<string, string> = {
  search_workspace: 'Searching your workspace',
  read_file: 'Reading a file',
  list_files: 'Browsing project files',
  propose_file_edit: 'Preparing a code change',
  run_terminal_command: 'Running a terminal command',
  get_diagnostics: 'Checking code diagnostics',
  search_web: 'Searching the web',
};
export function ToolActivity({ item }: { item: ToolItem }) {
  const [open, setOpen] = useState(item.status === 'running');
  const label = names[item.name] || item.name.replace(/_/g, ' ');
  const detail =
    item.name === 'propose_file_edit'
      ? String(item.args.path || '')
      : item.name === 'run_terminal_command'
        ? String(item.args.command || '')
        : JSON.stringify(item.args || {});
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
