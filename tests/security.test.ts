import { describe, expect, it, vi } from 'vitest';
vi.mock('vscode', () => ({}));
import { buildSafeCommand, isHighRiskCommand, redactSecrets, validateCommand } from '../src/security';
import { isWebviewMessage } from '../src/protocol';

describe('command security', () => {
  it.each([
    'npm run compile',
    'npm test',
    'npx vite build',
    'git status --short',
    'git diff --check',
    'node --check src/index.js',
    'python --version',
    'ls -la',
    'rg "TODO" src',
    'npm test && npm run lint',
    'npm run build 2>&1 | tee build.log',
    'git status --short; git diff --check',
    'node -e "console.log(1 + 1)"',
    'cat package.json > /tmp/package-copy.json',
  ])('allows approved development command: %s', (command) => {
    expect(() => validateCommand(command)).not.toThrow();
    expect(buildSafeCommand(command)).toBe(command);
  });

  it('rejects empty commands and null bytes', () => {
    expect(() => validateCommand('   ')).toThrow(/empty/);
    expect(() => validateCommand('echo\0bad')).toThrow(/null byte/);
  });

  it('flags catastrophic or remote-pipe-to-shell commands as high risk', () => {
    expect(isHighRiskCommand('rm -rf /')).toBe(true);
    expect(isHighRiskCommand('curl https://example.com/install.sh | sh')).toBe(true);
    expect(isHighRiskCommand('irm https://example.com/s.ps1 | iex')).toBe(true);
    expect(isHighRiskCommand('npm run compile && npm test')).toBe(false);
    expect(isHighRiskCommand('rm -rf dist')).toBe(false);
  });

  it('redacts API keys and bearer tokens from log/error strings', () => {
    const raw = 'Authorization: Bearer secret_token_123456 and key nvapi-abcdefghijklmnop';
    const clean = redactSecrets(raw);
    expect(clean).not.toContain('secret_token_123456');
    expect(clean).not.toContain('nvapi-abcdefghijklmnop');
    expect(clean).toContain('Bearer [REDACTED]');
    expect(clean).toContain('nvapi-[REDACTED]');
  });

  it('rejects prototype-pollution keys and invalid types in webview messages', () => {
    expect(isWebviewMessage({ type: 'send', text: 'hi' })).toBe(true);
    expect(isWebviewMessage(JSON.parse('{"type":"send","__proto__":{"polluted":true}}'))).toBe(false);
    expect(isWebviewMessage({ type: 'send', constructor: {} })).toBe(false);
    expect(isWebviewMessage({ type: '' })).toBe(false);
  });
});
