import * as path from 'node:path';
import { realpath } from 'node:fs/promises';
import * as vscode from 'vscode';

export class PathSecurityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PathSecurityError';
  }
}

const SENSITIVE_DIRS = new Set(['.ssh', '.aws', '.gnupg', '.kube']);
const SENSITIVE_NAMES = new Set([
  '.env',
  '.npmrc',
  '.netrc',
  '.pypirc',
  '.git-credentials',
  'credentials',
  'credentials.json',
  'secrets.json',
  '.secrets',
  'id_rsa',
  'id_ed25519',
  'id_ecdsa',
  'id_dsa',
]);
const SENSITIVE_EXTENSIONS = ['.pem', '.key', '.p12', '.pfx', '.p8', '.ppk', '.jks', '.keystore'];

export function isSensitivePath(relativePath: string): boolean {
  const normalized = relativePath.replace(/\\/g, '/').toLowerCase();
  const parts = normalized.split('/').filter(Boolean);
  const name = parts[parts.length - 1] || '';
  return (
    parts.some((part) => SENSITIVE_DIRS.has(part)) ||
    SENSITIVE_NAMES.has(name) ||
    name.startsWith('.env.') ||
    SENSITIVE_EXTENSIONS.some((ext) => name.endsWith(ext))
  );
}

/** Normalize a workspace-relative path and reject absolute paths, null bytes, or traversal. */
export function normalizeRelativePath(relativePath: string): string {
  if (typeof relativePath !== 'string' || !relativePath.trim()) {
    throw new PathSecurityError('A relative file path is required.');
  }
  if (relativePath.includes('\0')) {
    throw new PathSecurityError('Path contains a null byte.');
  }
  const trimmed = relativePath.trim();
  if (
    path.isAbsolute(trimmed) ||
    trimmed.startsWith('\\\\') ||
    trimmed.startsWith('//') ||
    /^[a-zA-Z]:/.test(trimmed)
  ) {
    throw new PathSecurityError('Absolute paths are not allowed.');
  }
  const portable = trimmed.replace(/\\/g, '/');
  const normalized = path.posix.normalize(portable).replace(/^\.\//, '').replace(/\/+$/, '');
  if (
    !normalized ||
    normalized === '.' ||
    path.posix.isAbsolute(normalized) ||
    normalized === '..' ||
    normalized.startsWith('../') ||
    normalized.split('/').includes('..')
  ) {
    throw new PathSecurityError('Path traversal is not allowed.');
  }
  return normalized;
}

export function safeUri(relativePath: string, workspaceRoot: vscode.Uri): vscode.Uri {
  const normalized = normalizeRelativePath(relativePath);
  return vscode.Uri.joinPath(workspaceRoot, normalized);
}

export interface ResolvedWorkspaceTarget {
  folder: vscode.WorkspaceFolder;
  uri: vscode.Uri;
  relativeToFolder: string;
  displayPath: string;
}

/**
 * Resolve a workspace-relative path across single-root or multi-root workspaces.
 * In multi-root workspaces, a leading `<folderName>/` segment selects that folder
 * (matching `vscode.workspace.asRelativePath(uri, false)`).
 */
export function resolveWorkspaceTarget(
  relativePath: string,
  folders: readonly vscode.WorkspaceFolder[] | undefined = vscode.workspace.workspaceFolders
): ResolvedWorkspaceTarget {
  if (!folders?.length) {
    throw new PathSecurityError('No workspace folder is open.');
  }
  const normalized = normalizeRelativePath(relativePath);
  if (folders.length === 1) {
    const folder = folders[0];
    return {
      folder,
      uri: vscode.Uri.joinPath(folder.uri, normalized),
      relativeToFolder: normalized,
      displayPath: normalized,
    };
  }

  const slash = normalized.indexOf('/');
  const firstSegment = slash >= 0 ? normalized.slice(0, slash) : normalized;
  const rest = slash >= 0 ? normalized.slice(slash + 1) : '';
  const matchFolder = folders.find((folder) =>
    process.platform === 'win32'
      ? folder.name.toLowerCase() === firstSegment.toLowerCase()
      : folder.name === firstSegment
  );
  if (matchFolder && rest) {
    return {
      folder: matchFolder,
      uri: vscode.Uri.joinPath(matchFolder.uri, rest),
      relativeToFolder: rest,
      displayPath: `${matchFolder.name}/${rest}`,
    };
  }

  const defaultFolder = folders[0];
  return {
    folder: defaultFolder,
    uri: vscode.Uri.joinPath(defaultFolder.uri, normalized),
    relativeToFolder: normalized,
    displayPath: `${defaultFolder.name}/${normalized}`,
  };
}

function isInsideRoot(rootPath: string, targetPath: string): boolean {
  const normalizedRoot = process.platform === 'win32' ? rootPath.toLowerCase() : rootPath;
  const normalizedTarget = process.platform === 'win32' ? targetPath.toLowerCase() : targetPath;
  const relative = path.relative(normalizedRoot, normalizedTarget);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/** Verify symlink-resolved real path stays inside `workspaceRoot` and return resolved paths. */
export async function resolveInsideWorkspace(
  uri: vscode.Uri,
  workspaceRoot: vscode.Uri
): Promise<{ rootRealPath: string; targetRealPath: string; relativeRealPath: string }> {
  const rootRealPath = await realpath(workspaceRoot.fsPath);
  let cursor = uri.fsPath;
  const missing: string[] = [];
  let targetRealPath = '';
  let done = false;
  while (!done) {
    try {
      const existing = await realpath(cursor);
      targetRealPath = path.join(existing, ...missing);
      done = true;
    } catch {
      const parent = path.dirname(cursor);
      if (parent === cursor) throw new PathSecurityError('Unable to verify this path.');
      missing.unshift(path.basename(cursor));
      cursor = parent;
    }
  }
  if (!isInsideRoot(rootRealPath, targetRealPath)) {
    throw new PathSecurityError('The requested path resolves outside the opened workspace.');
  }
  const relativeRealPath = path.relative(rootRealPath, targetRealPath).replace(/\\/g, '/');
  return { rootRealPath, targetRealPath, relativeRealPath };
}

export async function assertPathInsideWorkspace(
  uri: vscode.Uri,
  workspaceRoot: vscode.Uri
): Promise<void> {
  await resolveInsideWorkspace(uri, workspaceRoot);
}

/** Verify both workspace containment and sensitive-path protection (including symlink targets). */
export async function assertSafeWorkspacePath(
  uri: vscode.Uri,
  workspaceRoot: vscode.Uri,
  requestedRelativePath: string,
  blockedMessage = 'Access to environment files, private keys, and secret files is blocked.'
): Promise<void> {
  if (isSensitivePath(requestedRelativePath)) {
    throw new PathSecurityError(blockedMessage);
  }
  const { relativeRealPath } = await resolveInsideWorkspace(uri, workspaceRoot);
  if (relativeRealPath && isSensitivePath(relativeRealPath)) {
    throw new PathSecurityError(blockedMessage);
  }
}

export class CommandSecurityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CommandSecurityError';
  }
}

/**
 * Terminal commands are executed only after an explicit approval card in a
 * trusted VS Code workspace. Keep validation permissive so normal shell
 * composition (pipes, chaining, redirects, subshells and multiline scripts)
 * works. The approval UI is the authorization boundary.
 */
export function validateCommand(command: string): void {
  if (typeof command !== 'string' || !command.trim()) {
    throw new CommandSecurityError('Command is empty.');
  }
  if (command.length > 20_000) {
    throw new CommandSecurityError('Command exceeds the 20,000-character limit.');
  }
  if (command.includes('\0')) {
    throw new CommandSecurityError('Command contains a null byte.');
  }
}

export function buildSafeCommand(command: string): string {
  validateCommand(command);
  // The full shell expression is shown in the approval card before execution.
  return command.trim();
}

/**
 * Commands that remain gated behind explicit user approval even when Auto mode is enabled.
 */
export function isHighRiskCommand(command: string): boolean {
  const normalized = command.trim();
  const patterns = [
    /\brm\s+-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*\s+(?:\/|~|\$HOME\b|\$env:USERPROFILE\b|[A-Za-z]:\\?\s*$)/i,
    /\bmkfs(?:\.[a-z0-9]+)?\b/i,
    /\bdd\b[^\n]*\bof=\/dev\//i,
    /\bformat\s+[a-zA-Z]:/i,
    /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/,
    /\b(?:curl|wget)\b[^\n|]*\|\s*(?:ba)?sh\b/i,
    /\b(?:irm|Invoke-RestMethod|iwr|Invoke-WebRequest)\b[^\n|]*\|\s*(?:iex|Invoke-Expression)\b/i,
  ];
  return patterns.some((pattern) => pattern.test(normalized));
}

/** Redact common API keys and Bearer tokens from logs or user-facing error strings. */
export function redactSecrets(text: string): string {
  return text
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED]')
    .replace(/\bnvapi-[A-Za-z0-9_-]{8,}/g, 'nvapi-[REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]{12,}/g, 'sk-[REDACTED]');
}
