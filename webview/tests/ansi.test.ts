import { isValidElement } from 'react';
import { describe, expect, it } from 'vitest';
import { normalizeTerminalText, renderAnsiText } from '../src/utils/ansi';

describe('ANSI terminal output renderer', () => {
  it('normalizes carriage-return progress overwrites while keeping CRLF newlines', () => {
    expect(normalizeTerminalText('loading 10%\rloading 100%\r\ndone')).toBe('loading 100%\ndone');
  });

  it('renders SGR color/bold spans and strips non-SGR CSI sequences', () => {
    const nodes = renderAnsiText('\x1b[2K\x1b[1;32mPASS\x1b[0m tests');
    expect(nodes).toHaveLength(2);
    expect(isValidElement(nodes[0])).toBe(true);
    const first = nodes[0] as React.ReactElement<{ style?: React.CSSProperties; children?: string }>;
    expect(first.props.children).toBe('PASS');
    expect(first.props.style?.fontWeight).toBe(600);
    expect(first.props.style?.color).toContain('--vscode-terminal-ansiGreen');
    expect(nodes[1]).toBe(' tests');
  });
});
