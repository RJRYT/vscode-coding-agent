import type { CSSProperties, ReactNode } from 'react';

interface AnsiStyleState {
  fg?: string;
  bg?: string;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
}

const ANSI_FG: Record<number, string> = {
  30: 'var(--vscode-terminal-ansiBlack, #000000)',
  31: 'var(--vscode-terminal-ansiRed, #cd3131)',
  32: 'var(--vscode-terminal-ansiGreen, #0dbc79)',
  33: 'var(--vscode-terminal-ansiYellow, #e5e510)',
  34: 'var(--vscode-terminal-ansiBlue, #2472c8)',
  35: 'var(--vscode-terminal-ansiMagenta, #bc3fbc)',
  36: 'var(--vscode-terminal-ansiCyan, #11a8cd)',
  37: 'var(--vscode-terminal-ansiWhite, #e5e5e5)',
  90: 'var(--vscode-terminal-ansiBrightBlack, #666666)',
  91: 'var(--vscode-terminal-ansiBrightRed, #f14c4c)',
  92: 'var(--vscode-terminal-ansiBrightGreen, #23d18b)',
  93: 'var(--vscode-terminal-ansiBrightYellow, #f5f543)',
  94: 'var(--vscode-terminal-ansiBrightBlue, #3b8eea)',
  95: 'var(--vscode-terminal-ansiBrightMagenta, #d670d6)',
  96: 'var(--vscode-terminal-ansiBrightCyan, #29b8db)',
  97: 'var(--vscode-terminal-ansiBrightWhite, #ffffff)',
};

const ANSI_BG: Record<number, string> = {
  40: 'var(--vscode-terminal-ansiBlack, #000000)',
  41: 'var(--vscode-terminal-ansiRed, #cd3131)',
  42: 'var(--vscode-terminal-ansiGreen, #0dbc79)',
  43: 'var(--vscode-terminal-ansiYellow, #e5e510)',
  44: 'var(--vscode-terminal-ansiBlue, #2472c8)',
  45: 'var(--vscode-terminal-ansiMagenta, #bc3fbc)',
  46: 'var(--vscode-terminal-ansiCyan, #11a8cd)',
  47: 'var(--vscode-terminal-ansiWhite, #e5e5e5)',
  100: 'var(--vscode-terminal-ansiBrightBlack, #666666)',
  101: 'var(--vscode-terminal-ansiBrightRed, #f14c4c)',
  102: 'var(--vscode-terminal-ansiBrightGreen, #23d18b)',
  103: 'var(--vscode-terminal-ansiBrightYellow, #f5f543)',
  104: 'var(--vscode-terminal-ansiBrightBlue, #3b8eea)',
  105: 'var(--vscode-terminal-ansiBrightMagenta, #d670d6)',
  106: 'var(--vscode-terminal-ansiBrightCyan, #29b8db)',
  107: 'var(--vscode-terminal-ansiBrightWhite, #ffffff)',
};

function xterm256Color(index: number): string {
  if (index < 8) return ANSI_FG[30 + index] ?? '#cccccc';
  if (index < 16) return ANSI_FG[90 + (index - 8)] ?? '#ffffff';
  if (index >= 232) {
    const gray = 8 + (index - 232) * 10;
    return `rgb(${gray}, ${gray}, ${gray})`;
  }
  const n = index - 16;
  const r = Math.floor(n / 36);
  const g = Math.floor((n % 36) / 6);
  const b = n % 6;
  const toVal = (c: number) => (c === 0 ? 0 : 55 + c * 40);
  return `rgb(${toVal(r)}, ${toVal(g)}, ${toVal(b)})`;
}

function applySgrCodes(state: AnsiStyleState, params: number[]): AnsiStyleState {
  if (params.length === 0) return {};
  const next: AnsiStyleState = { ...state };
  for (let i = 0; i < params.length; i++) {
    const code = params[i];
    if (code === 0) {
      return {};
    } else if (code === 1) {
      next.bold = true;
    } else if (code === 2) {
      next.dim = true;
    } else if (code === 3) {
      next.italic = true;
    } else if (code === 4) {
      next.underline = true;
    } else if (code === 22) {
      next.bold = false;
      next.dim = false;
    } else if (code === 23) {
      next.italic = false;
    } else if (code === 24) {
      next.underline = false;
    } else if (code === 39) {
      delete next.fg;
    } else if (code === 49) {
      delete next.bg;
    } else if (ANSI_FG[code]) {
      next.fg = ANSI_FG[code];
    } else if (ANSI_BG[code]) {
      next.bg = ANSI_BG[code];
    } else if ((code === 38 || code === 48) && params[i + 1] !== undefined) {
      const isBg = code === 48;
      const mode = params[i + 1];
      if (mode === 5 && params[i + 2] !== undefined) {
        const color = xterm256Color(Math.max(0, Math.min(255, params[i + 2])));
        if (isBg) next.bg = color;
        else next.fg = color;
        i += 2;
      } else if (mode === 2 && params[i + 4] !== undefined) {
        const color = `rgb(${params[i + 2]}, ${params[i + 3]}, ${params[i + 4]})`;
        if (isBg) next.bg = color;
        else next.fg = color;
        i += 4;
      }
    }
  }
  return next;
}

function toReactStyle(state: AnsiStyleState): CSSProperties | undefined {
  const style: CSSProperties = {};
  if (state.fg) style.color = state.fg;
  if (state.bg) style.backgroundColor = state.bg;
  if (state.bold) style.fontWeight = 600;
  if (state.dim) style.opacity = 0.7;
  if (state.italic) style.fontStyle = 'italic';
  if (state.underline) style.textDecoration = 'underline';
  return Object.keys(style).length ? style : undefined;
}

/** Normalize carriage-return progress overwrites (`\r`) while keeping `\r\n` newlines. */
export function normalizeTerminalText(raw: string): string {
  const normalizedNewlines = raw.replace(/\r\n/g, '\n');
  return normalizedNewlines
    .split('\n')
    .map((line) => {
      if (!line.includes('\r')) return line;
      const parts = line.split('\r');
      return parts[parts.length - 1];
    })
    .join('\n');
}

/**
 * Parses ANSI escape sequences into styled React nodes and strips non-SGR
 * terminal control sequences (cursor movement, line-erase, OSC).
 */
export function renderAnsiText(raw: string): ReactNode[] {
  const input = normalizeTerminalText(raw);
  // Match CSI sequences (\x1b[...<final>) or OSC sequences (\x1b]...\x07 or \x1b]...\x1b\\)
  // eslint-disable-next-line no-control-regex
  const pattern = /\x1b(?:\[([0-9;]*)([@-~])|\][^\x07\x1b]*(?:\x07|\x1b\\))/g;

  const nodes: ReactNode[] = [];
  let state: AnsiStyleState = {};
  let lastIndex = 0;
  let key = 0;

  let match: RegExpExecArray | null;
  while ((match = pattern.exec(input)) !== null) {
    if (match.index > lastIndex) {
      const chunk = input.slice(lastIndex, match.index);
      const style = toReactStyle(state);
      nodes.push(
        style ? (
          <span key={key++} style={style}>
            {chunk}
          </span>
        ) : (
          chunk
        )
      );
    }
    const rawParams = match[1];
    const finalByte = match[2];
    if (finalByte === 'm') {
      const params = rawParams
        ? rawParams.split(';').map((p) => (p === '' ? 0 : Number(p)))
        : [0];
      state = applySgrCodes(state, params);
    }
    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < input.length) {
    const tail = input.slice(lastIndex);
    const style = toReactStyle(state);
    nodes.push(
      style ? (
        <span key={key++} style={style}>
          {tail}
        </span>
      ) : (
        tail
      )
    );
  }

  return nodes;
}
