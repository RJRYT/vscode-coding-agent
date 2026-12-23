import * as path from 'node:path';
import { createHash } from 'node:crypto';
import * as vscode from 'vscode';
import {
  EXCLUDES,
  MAX_CREATE_CONTENT_CHARS,
  MAX_FILE_EDIT_BYTES,
  MAX_FILE_READ_BYTES,
  MAX_FILE_REPLACE_BYTES,
  MAX_READ_LINE_LIMIT,
  MAX_READ_OUTPUT_CHARS,
  MAX_SEARCH_FILES,
  MAX_SEARCH_FILE_BYTES,
  MAX_SEARCH_RESULT_LIMIT,
  MAX_SEARCH_TOTAL_BYTES,
} from './config';
import {
  assertSafeWorkspacePath,
  isSensitivePath,
  normalizeRelativePath,
  resolveWorkspaceTarget,
} from './security';
import {
  applyExactTextPatches,
  createFileUnifiedDiff,
  createPatchPreview,
  TextPatch,
} from './patchEngine';
import type { AgentLogger } from './logger';
import type { ApprovalDecision, AskApproval, EditProgress, ToolResult } from './tools';

export interface ReadFileOptions {
  startLine?: number;
  endLine?: number;
  lineNumbers?: boolean;
}

export interface SearchWorkspaceOptions {
  isRegex?: boolean;
  caseSensitive?: boolean;
  wholeWord?: boolean;
  contextLines?: number;
  filesOnly?: boolean;
}

const SEARCH_CONCURRENCY = 16;
const MAX_BATCH_READ_FILES = 10;

export function isFileNotFound(error: unknown): boolean {
  const e = error as { code?: string; name?: string; message?: string } | undefined;
  const message = String(e?.message || '');
  return (
    e?.code === 'FileNotFound' ||
    e?.code === 'ENOENT' ||
    e?.name === 'FileNotFound' ||
    /FileNotFound|ENOENT|no such file or directory/i.test(message)
  );
}

/** Detect binary content by null bytes or high concentration of non-text control bytes. */
function isBinaryBytes(bytes: Uint8Array): boolean {
  const sampleLen = Math.min(bytes.byteLength, 8192);
  if (bytes.includes(0)) return true;
  if (sampleLen === 0) return false;
  let suspicious = 0;
  for (let i = 0; i < sampleLen; i++) {
    const b = bytes[i];
    // Allow tab (9), LF (10), VT (11), FF (12), CR (13), ESC (27).
    if (b < 32 && b !== 9 && b !== 10 && b !== 11 && b !== 12 && b !== 13 && b !== 27) {
      suspicious++;
    }
  }
  return suspicious / sampleLen > 0.1;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeGlobPattern(glob?: string): string {
  const trimmed = typeof glob === 'string' ? glob.trim() : '';
  if (!trimmed) return '**/*';
  const normalized = trimmed.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  if (!normalized || normalized === '.') return '**/*';
  return /[*?{}[\]]/.test(normalized) ? normalized : `{${normalized},${normalized}/**/*}`;
}

function globToRegExp(pattern: string): RegExp {
  // Expand `{a,b}` alternatives cleanly (handling nested braces via top-level comma splitting).
  const expandBraces = (input: string): string[] => {
    const start = input.indexOf('{');
    if (start < 0) return [input];
    let depth = 0;
    let end = -1;
    const parts: string[] = [];
    let partStart = start + 1;
    for (let i = start; i < input.length; i++) {
      if (input[i] === '{') depth++;
      else if (input[i] === '}') {
        depth--;
        if (depth === 0) {
          parts.push(input.slice(partStart, i));
          end = i;
          break;
        }
      } else if (input[i] === ',' && depth === 1) {
        parts.push(input.slice(partStart, i));
        partStart = i + 1;
      }
    }
    if (end < 0) return [input];
    const prefix = input.slice(0, start);
    const suffix = input.slice(end + 1);
    return parts.flatMap((part) => expandBraces(prefix + part + suffix));
  };

  const singleToRegex = (glob: string): string =>
    glob
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*\*\//g, '::DBLSLASH::')
      .replace(/\*\*/g, '::DOUBLE::')
      .replace(/\*/g, '::STAR::')
      .replace(/\?/g, '.')
      .replace(/::STAR::/g, '[^/]*')
      .replace(/::DBLSLASH::/g, '(?:.*/)?')
      .replace(/::DOUBLE::/g, '.*');

  const alts = expandBraces(pattern).map(singleToRegex);
  return new RegExp(`^(?:${alts.join('|')})$`);
}

function normalizeSnapshotKey(displayPath: string, folderUri?: string): string {
  const normalized = displayPath.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  return folderUri ? `${folderUri}|${normalized}` : normalized;
}

/**
 * Modular workspace file manager providing discovery, bounded reading,
 * concurrent search, atomic anchor-based editing, and lifecycle operations.
 */
export class FileManager {
  // SHA-256 of the full text last returned to the model by read_file/read_files,
  // keyed by normalized workspace-relative path.
  private readonly readSnapshots = new Map<string, string>();

  constructor(
    private readonly askApproval: AskApproval,
    private readonly onEditProgress?: (progress: EditProgress) => void,
    private readonly logger?: AgentLogger,
    private readonly isAutoMode: () => boolean = () => false,
    private readonly isBackgroundEdit: () => boolean = () => true
  ) {}

  private hashText(text: string): string {
    return createHash('sha256').update(text).digest('hex');
  }

  private rememberReadSnapshot(displayPath: string, text: string, folderUri?: string): void {
    const key = normalizeSnapshotKey(displayPath, folderUri);
    if (this.readSnapshots.size >= 200) {
      const oldest = this.readSnapshots.keys().next().value;
      if (oldest !== undefined) this.readSnapshots.delete(oldest);
    }
    this.readSnapshots.delete(key);
    this.readSnapshots.set(key, this.hashText(text));
  }

  private forgetReadSnapshot(displayPath: string, recursive = false, folderUri?: string): void {
    const key = normalizeSnapshotKey(displayPath, folderUri);
    if (!recursive) {
      this.readSnapshots.delete(key);
      return;
    }
    const prefix = `${key}/`;
    for (const existing of [...this.readSnapshots.keys()]) {
      if (existing === key || existing.startsWith(prefix)) {
        this.readSnapshots.delete(existing);
      }
    }
  }

  private fileEditFreshnessHint(displayPath: string, currentText: string, folderUri?: string): string {
    const key = normalizeSnapshotKey(displayPath, folderUri);
    const lastReadHash = this.readSnapshots.get(key);
    if (lastReadHash === undefined) {
      return ` No read_file snapshot was recorded for ${displayPath} in this session. Call read_file on this exact path first, then rebuild every oldText anchor from its current contents.`;
    }
    if (lastReadHash !== this.hashText(currentText)) {
      return ` ${displayPath} changed since your last read_file, so the anchors are stale. Call read_file again and rebuild oldText from the latest contents before retrying.`;
    }
    return '';
  }

  private requireFolders(): readonly vscode.WorkspaceFolder[] {
    const folders = vscode.workspace.workspaceFolders;
    if (!folders?.length) throw new Error('No workspace folder is open.');
    return folders;
  }

  private requireTrusted(actionMessage: string): void {
    if (!vscode.workspace.isTrusted) {
      throw new Error(actionMessage);
    }
  }

  private requestApproval(
    payload: Parameters<AskApproval>[0],
    signal?: AbortSignal
  ): Promise<ApprovalDecision> {
    if (signal?.aborted) return Promise.resolve('cancel');
    if (this.isAutoMode()) return Promise.resolve('allowOnce');
    return this.askApproval(payload, signal);
  }

  private reportProgress(progress: EditProgress): void {
    this.onEditProgress?.(progress);
  }

  private async suggestSimilarPaths(relativePath: string): Promise<string[]> {
    const normalized = relativePath.replace(/\\/g, '/');
    const parent = path.posix.dirname(normalized);
    const siblings = await Promise.resolve(
      vscode.workspace.findFiles(parent === '.' ? '*' : `${parent}/*`, EXCLUDES, 30)
    ).catch(() => [] as vscode.Uri[]);
    const basenameToken = path.posix.basename(normalized).toLowerCase().split('.')[0];
    let suggestions = siblings
      .map((candidate: vscode.Uri) =>
        vscode.workspace.asRelativePath(candidate, false).replace(/\\/g, '/')
      )
      .filter(
        (candidate: string) =>
          !isSensitivePath(candidate) &&
          (!basenameToken || candidate.toLowerCase().includes(basenameToken))
      )
      .slice(0, 8);
    if (!suggestions.length && basenameToken) {
      const workspaceFiles = await Promise.resolve(
        vscode.workspace.findFiles('**/*', EXCLUDES, 2500)
      ).catch(() => [] as vscode.Uri[]);
      suggestions = workspaceFiles
        .map((candidate: vscode.Uri) =>
          vscode.workspace.asRelativePath(candidate, false).replace(/\\/g, '/')
        )
        .filter(
          (candidate) =>
            !isSensitivePath(candidate) && candidate.toLowerCase().includes(basenameToken)
        )
        .slice(0, 8);
    }
    return suggestions;
  }

  async listFiles(
    glob?: string,
    rawLimit?: number,
    rawOffset?: number,
    depth?: number
  ): Promise<ToolResult> {
    this.requireFolders();
    const pattern = normalizeGlobPattern(glob);
    const limit = Math.min(Math.max(Number(rawLimit) || 100, 1), 200);
    const offset = Math.max(0, Math.min(Number(rawOffset) || 0, 100_000));
    const maxDepth =
      depth !== undefined && Number.isInteger(depth) && depth >= 1
        ? Math.min(depth, 20)
        : undefined;

    const uris = await vscode.workspace.findFiles(pattern, EXCLUDES, MAX_SEARCH_FILES);
    const hitDiscoveryCap = uris.length >= MAX_SEARCH_FILES;

    const rawPaths = uris
      .map((uri) => vscode.workspace.asRelativePath(uri, false).replace(/\\/g, '/'))
      .filter((rel) => rel && !isSensitivePath(rel));

    let entries: string[];
    if (maxDepth !== undefined) {
      const collapsed = new Set<string>();
      for (const rel of rawPaths) {
        const parts = rel.split('/').filter(Boolean);
        if (parts.length <= maxDepth) {
          collapsed.add(rel);
        } else {
          collapsed.add(`${parts.slice(0, maxDepth).join('/')}/`);
        }
      }
      entries = [...collapsed];
    } else {
      entries = rawPaths;
    }

    entries.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const page = entries.slice(offset, offset + limit);
    if (!page.length) {
      return { content: 'No files matched at this offset.' };
    }

    const hasMore = entries.length > offset + page.length;
    const footerParts = [
      `Showing ${offset + 1}-${offset + page.length} of ${entries.length}${hitDiscoveryCap ? '+' : ''}`,
    ];
    if (hasMore) footerParts.push('use offset for the next page');
    if (hitDiscoveryCap)
      footerParts.push(
        `discovery capped at ${MAX_SEARCH_FILES.toLocaleString()} files; narrow glob`
      );

    return {
      content: `${page.join('\n')}\n\n[${footerParts.join('; ')}.]`,
    };
  }

  private async loadTextSnapshot(
    relativePath: string
  ): Promise<
    | { ok: true; text: string; sourceLabel: string; displayPath: string; folderUri: string }
    | { ok: false; result: ToolResult }
  > {
    const folders = this.requireFolders();
    const resolved = resolveWorkspaceTarget(relativePath, folders);
    await assertSafeWorkspacePath(
      resolved.uri,
      resolved.folder.uri,
      relativePath,
      'Reading environment files, private keys, and secret files is blocked.'
    );

    const openDocument = vscode.workspace.textDocuments.find(
      (document) => document.uri.toString() === resolved.uri.toString()
    );
    if (openDocument) {
      const text = openDocument.getText();
      if (Buffer.byteLength(text, 'utf8') > MAX_FILE_READ_BYTES) {
        throw new Error(
          'File is larger than 50 MB. Use workspace search to inspect a relevant section.'
        );
      }
      if (text.includes('\0')) {
        throw new Error(
          'This appears to be a binary file. Binary file reading is not supported yet.'
        );
      }
      return {
        ok: true,
        text,
        sourceLabel: openDocument.isDirty
          ? 'live editor buffer; includes unsaved changes'
          : 'open editor buffer',
        displayPath: resolved.displayPath,
        folderUri: resolved.folder.uri.toString(),
      };
    }

    let stat: vscode.FileStat;
    try {
      stat = await vscode.workspace.fs.stat(resolved.uri);
    } catch (error: unknown) {
      if (isFileNotFound(error)) {
        const suggestions = await this.suggestSimilarPaths(relativePath);
        const parent = path.posix.dirname(relativePath.replace(/\\/g, '/'));
        return {
          ok: false,
          result: {
            content: `File not found in the current workspace: ${relativePath}. This is a missing-path result, not a read failure. Do not retry this same path. Use list_workspace_files or search_workspace to discover the real filename. If this is a genuinely new file requested by the user, create it with propose_file_edit using createContent.\n${suggestions.length ? `Similar existing paths:\n${suggestions.join('\n')}` : `No similar files were found under ${parent}.`}`,
            isError: true,
            status: 'failed',
          },
        };
      }
      throw error;
    }

    if (stat.type & vscode.FileType.Directory) {
      throw new Error(
        `The requested path is a directory: ${relativePath}. Use list_workspace_files with this path to inspect its contents.`
      );
    }
    if (stat.size > MAX_FILE_READ_BYTES) {
      throw new Error(
        'File is larger than 50 MB. Use workspace search to inspect a relevant section.'
      );
    }

    const bytes = await vscode.workspace.fs.readFile(resolved.uri);
    if (bytes.byteLength > MAX_FILE_READ_BYTES) {
      throw new Error(
        'File is larger than 50 MB. Use workspace search to inspect a relevant section.'
      );
    }
    if (isBinaryBytes(bytes)) {
      throw new Error(
        'This appears to be a binary file. Binary file reading is not supported yet.'
      );
    }
    const text = Buffer.from(bytes).toString('utf8');
    return {
      ok: true,
      text,
      sourceLabel: 'disk snapshot',
      displayPath: resolved.displayPath,
      folderUri: resolved.folder.uri.toString(),
    };
  }

  private formatReadOutput(
    displayPath: string,
    text: string,
    sourceLabel: string,
    rawLimit?: number,
    rawOffset?: number,
    options?: ReadFileOptions,
    charBudget = MAX_READ_OUTPUT_CHARS,
    folderUri?: string
  ): ToolResult {
    this.rememberReadSnapshot(displayPath, text, folderUri);
    const allLines = text.split(/\r?\n/);

    let offset = 0;
    if (options?.startLine !== undefined) {
      offset = Math.max(0, Math.floor(options.startLine) - 1);
    } else if (rawOffset !== undefined) {
      offset = Math.max(0, Math.floor(Number(rawOffset) || 0));
    }

    if (offset >= allLines.length) {
      return {
        content: `--- ${displayPath} ---\nRequested starting line ${offset + 1} is past the end of the file (${allLines.length} total line${allLines.length === 1 ? '' : 's'}).`,
      };
    }

    let requestedLimit = MAX_READ_LINE_LIMIT;
    if (options?.endLine !== undefined) {
      const endLine = Math.max(offset + 1, Math.floor(options.endLine));
      requestedLimit = Math.min(endLine - offset, MAX_READ_LINE_LIMIT);
    } else if (rawLimit !== undefined) {
      requestedLimit = Math.max(
        1,
        Math.min(Math.floor(Number(rawLimit) || 2000), MAX_READ_LINE_LIMIT)
      );
    }

    const sliceEnd = Math.min(allLines.length, offset + requestedLimit);
    const selectedLines: string[] = [];
    let usedChars = 0;
    let charTruncated = false;

    const lineNumWidth = String(sliceEnd).length;
    for (let i = offset; i < sliceEnd; i++) {
      const rawLine = allLines[i];
      const formatted = options?.lineNumbers
        ? `${String(i + 1).padStart(lineNumWidth, ' ')} | ${rawLine}`
        : rawLine;
      const addition = formatted.length + (selectedLines.length ? 1 : 0);
      if (selectedLines.length > 0 && usedChars + addition > charBudget) {
        charTruncated = true;
        break;
      }
      if (selectedLines.length === 0 && formatted.length > charBudget) {
        selectedLines.push(
          `${formatted.slice(0, charBudget)}\n[Line ${i + 1} truncated at ${charBudget.toLocaleString()} characters]`
        );
        charTruncated = true;
        break;
      }
      selectedLines.push(formatted);
      usedChars += addition;
    }

    const returnedEndLine = offset + selectedLines.length;
    const paginated = offset > 0 || returnedEndLine < allLines.length || charTruncated;
    const eol = text.includes('\r\n') ? 'CRLF' : 'LF';
    const rangeNote = paginated
      ? ` (partial snapshot${charTruncated ? ', character budget reached' : ''}; request offset=${returnedEndLine} or startLine=${returnedEndLine + 1} for more)`
      : ' (complete snapshot)';

    return {
      content: `--- ${displayPath} ---\nSnapshot source: ${sourceLabel}\nCaptured: ${new Date().toISOString()}\nEOL: ${eol} · Lines: ${offset + 1}-${returnedEndLine} of ${allLines.length}${rangeNote}\n\n${selectedLines.join('\n')}`,
    };
  }

  async readFile(
    relativePath: string,
    rawLimit?: number,
    rawOffset?: number,
    options?: ReadFileOptions
  ): Promise<ToolResult> {
    const loaded = await this.loadTextSnapshot(relativePath);
    if (!loaded.ok) return loaded.result;
    return this.formatReadOutput(
      loaded.displayPath,
      loaded.text,
      loaded.sourceLabel,
      rawLimit,
      rawOffset,
      options,
      undefined,
      loaded.folderUri
    );
  }

  async readFiles(paths: string[]): Promise<ToolResult> {
    this.requireFolders();
    const unique = [...new Set(paths.map((p) => p.trim()).filter(Boolean))].slice(
      0,
      MAX_BATCH_READ_FILES
    );
    if (!unique.length) throw new Error('At least one file path is required.');

    const perFileBudget = Math.max(8_000, Math.floor(MAX_READ_OUTPUT_CHARS / unique.length));
    let remainingBudget = MAX_READ_OUTPUT_CHARS;
    const sections: string[] = [];

    for (const filePath of unique) {
      if (remainingBudget <= 0) {
        sections.push(`--- ${filePath} ---\nSkipped: combined batch read budget reached.`);
        continue;
      }
      try {
        const loaded = await this.loadTextSnapshot(filePath);
        if (!loaded.ok) {
          sections.push(`--- ${filePath} ---\nError: ${loaded.result.content}`);
          continue;
        }
        const budget = Math.min(perFileBudget, remainingBudget);
        const formatted = this.formatReadOutput(
          loaded.displayPath,
          loaded.text,
          loaded.sourceLabel,
          undefined,
          undefined,
          undefined,
          budget,
          loaded.folderUri
        );
        sections.push(formatted.content);
        remainingBudget -= formatted.content.length;
      } catch (error: unknown) {
        sections.push(
          `--- ${filePath} ---\nError: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    }

    return { content: sections.join('\n\n') };
  }

  getActiveEditorContext(): ToolResult {
    const editor = vscode.window.activeTextEditor;
    if (!editor) return { content: 'No active text editor.' };
    if (!vscode.workspace.getWorkspaceFolder(editor.document.uri)) {
      return { content: 'The active editor is outside the opened workspace.' };
    }
    const relativePath = vscode.workspace
      .asRelativePath(editor.document.uri, false)
      .replace(/\\/g, '/');
    const folder = vscode.workspace.getWorkspaceFolder(editor.document.uri);
    const folderUri = folder?.uri.toString();
    if (isSensitivePath(relativePath)) {
      return {
        content: 'The active file appears to contain secrets and is blocked from agent context.',
      };
    }
    const selection = editor.selection;
    if (!selection.isEmpty) {
      const selected = editor.document.getText(selection).slice(0, 30_000);
      return {
        content: `Active file: ${relativePath}\nLanguage: ${editor.document.languageId}\nSelected lines: ${selection.start.line + 1}-${selection.end.line + 1}\n\n${selected}`,
      };
    }
    const content = editor.document.getText();
    this.rememberReadSnapshot(relativePath, content, folderUri);
    return {
      content: `Active file: ${relativePath}\nLanguage: ${editor.document.languageId}\nTotal lines: ${editor.document.lineCount}\nDirty: ${editor.document.isDirty}\n\n${content.slice(0, 60_000)}${content.length > 60_000 ? '\n[File context truncated at 60 KB]' : ''}`,
    };
  }

  async searchWorkspace(
    query: string,
    glob?: string,
    rawLimit?: number,
    rawOffset?: number,
    options?: SearchWorkspaceOptions
  ): Promise<ToolResult> {
    this.requireFolders();
    const needle = query?.trim();
    if (!needle) throw new Error('Search query is empty.');

    const limit = Math.min(Math.max(Number(rawLimit) || 30, 1), MAX_SEARCH_RESULT_LIMIT);
    const offset = Math.max(0, Math.min(Number(rawOffset) || 0, 100_000));
    const contextLines = Math.max(0, Math.min(Number(options?.contextLines) || 0, 5));
    const includePattern = normalizeGlobPattern(glob);
    const includeRe = includePattern === '**/*' ? undefined : globToRegExp(includePattern);

    let regex: RegExp | undefined;
    const flags = options?.caseSensitive ? '' : 'i';
    if (options?.isRegex) {
      try {
        const pattern = options.wholeWord ? `\\b(?:${needle})\\b` : needle;
        regex = new RegExp(pattern, flags);
      } catch (error: unknown) {
        throw new Error(
          `Invalid search regular expression: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    } else if (options?.wholeWord) {
      regex = new RegExp(`\\b${escapeRegExp(needle)}\\b`, flags);
    }

    const normalizedNeedle = options?.caseSensitive ? needle : needle.toLocaleLowerCase();
    const lineMatches = (line: string): boolean => {
      if (regex) {
        regex.lastIndex = 0;
        return regex.test(line);
      }
      return options?.caseSensitive
        ? line.includes(normalizedNeedle)
        : line.toLocaleLowerCase().includes(normalizedNeedle);
    };

    const prefilterRegex = regex
      ? new RegExp(regex.source, regex.flags.includes('m') ? regex.flags : `${regex.flags}m`)
      : undefined;
    const textMayMatch = (text: string): boolean => {
      if (prefilterRegex) {
        prefilterRegex.lastIndex = 0;
        return prefilterRegex.test(text);
      }
      return options?.caseSensitive
        ? text.includes(normalizedNeedle)
        : text.toLocaleLowerCase().includes(normalizedNeedle);
    };

    const targetCount = offset + limit + 1;
    const results: string[] = [];
    let scannedBytes = 0;
    let scannedFiles = 0;
    let skippedLargeFiles = 0;

    const scanLines = (relativePath: string, lines: string[]): void => {
      if (options?.filesOnly) {
        let count = 0;
        for (const line of lines) {
          if (lineMatches(line)) count++;
        }
        if (count > 0) {
          results.push(`${relativePath} (${count} match${count === 1 ? '' : 'es'})`);
        }
        return;
      }

      if (contextLines === 0) {
        for (let index = 0; index < lines.length && results.length < targetCount; index++) {
          if (lineMatches(lines[index])) {
            results.push(`${relativePath}:${index + 1}: ${lines[index].trim().slice(0, 260)}`);
          }
        }
        return;
      }

      for (let index = 0; index < lines.length && results.length < targetCount; index++) {
        if (!lineMatches(lines[index])) continue;
        const start = Math.max(0, index - contextLines);
        const end = Math.min(lines.length - 1, index + contextLines);
        const block: string[] = [];
        for (let c = start; c <= end; c++) {
          const sep = c === index ? ':' : '-';
          block.push(`${relativePath}${sep}${c + 1}${sep} ${lines[c].trimEnd().slice(0, 260)}`);
        }
        results.push(block.join('\n'));
      }
    };

    // 1. Search open dirty workspace documents first so unsaved edits are visible.
    const dirtyDocsByUri = new Set<string>();
    for (const doc of vscode.workspace.textDocuments) {
      if (!doc.isDirty || !vscode.workspace.getWorkspaceFolder(doc.uri)) continue;
      const rel = vscode.workspace.asRelativePath(doc.uri, false).replace(/\\/g, '/');
      if (!rel || isSensitivePath(rel)) continue;
      if (includeRe && !includeRe.test(rel)) continue;
      dirtyDocsByUri.add(doc.uri.toString());
      const text = doc.getText();
      const byteLength = Buffer.byteLength(text, 'utf8');
      if (
        byteLength > MAX_SEARCH_FILE_BYTES ||
        scannedBytes + byteLength > MAX_SEARCH_TOTAL_BYTES
      ) {
        skippedLargeFiles++;
        continue;
      }
      if (text.includes('\0')) continue;
      scannedBytes += byteLength;
      scannedFiles++;
      if (textMayMatch(text)) {
        scanLines(rel, text.split(/\r?\n/));
      }
      if (results.length >= targetCount) break;
    }

    // 2. Discover disk files only if we haven't already filled the requested page.
    const uris =
      results.length >= targetCount
        ? []
        : await vscode.workspace.findFiles(includePattern, EXCLUDES, MAX_SEARCH_FILES);
    const candidates = uris
      .filter((uri) => !dirtyDocsByUri.has(uri.toString()))
      .map((uri) => ({
        uri,
        relativePath: vscode.workspace.asRelativePath(uri, false).replace(/\\/g, '/'),
      }))
      .filter((entry) => entry.relativePath && !isSensitivePath(entry.relativePath))
      .sort((a, b) =>
        a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0
      );

    // 3. Read & scan files with bounded concurrency, preserving deterministic output order.
    let cursor = 0;
    let stop = results.length >= targetCount || scannedBytes >= MAX_SEARCH_TOTAL_BYTES;

    interface FileScanOutcome {
      relativePath: string;
      lines?: string[];
      skippedLarge?: boolean;
      bytesRead?: number;
      error?: string;
    }

    const readCandidate = async (candidate: {
      uri: vscode.Uri;
      relativePath: string;
    }): Promise<FileScanOutcome> => {
      try {
        const stat = await vscode.workspace.fs.stat(candidate.uri);
        if (stat.size > MAX_SEARCH_FILE_BYTES) {
          return { relativePath: candidate.relativePath, skippedLarge: true };
        }
        const bytes = await vscode.workspace.fs.readFile(candidate.uri);
        if (bytes.byteLength > MAX_SEARCH_FILE_BYTES) {
          return { relativePath: candidate.relativePath, skippedLarge: true };
        }
        if (isBinaryBytes(bytes)) {
          return { relativePath: candidate.relativePath, bytesRead: bytes.byteLength };
        }
        const text = Buffer.from(bytes).toString('utf8');
        if (!textMayMatch(text)) {
          return {
            relativePath: candidate.relativePath,
            bytesRead: bytes.byteLength,
          };
        }
        return {
          relativePath: candidate.relativePath,
          lines: text.split(/\r?\n/),
          bytesRead: bytes.byteLength,
        };
      } catch (error: unknown) {
        return {
          relativePath: candidate.relativePath,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    };

    while (cursor < candidates.length && !stop) {
      const batch = candidates.slice(cursor, cursor + SEARCH_CONCURRENCY);
      cursor += batch.length;
      const outcomes = await Promise.all(batch.map(readCandidate));
      for (const outcome of outcomes) {
        if (outcome.error) {
          this.logger?.write({
            level: 'warn',
            event: 'workspace.search_file_skipped',
            details: { path: outcome.relativePath, reason: outcome.error },
          });
          continue;
        }
        if (outcome.skippedLarge) {
          skippedLargeFiles++;
          continue;
        }
        const bytesRead = outcome.bytesRead ?? 0;
        if (scannedBytes + bytesRead > MAX_SEARCH_TOTAL_BYTES) {
          skippedLargeFiles++;
          stop = true;
          break;
        }
        scannedBytes += bytesRead;
        scannedFiles++;
        if (outcome.lines) {
          scanLines(outcome.relativePath, outcome.lines);
          if (results.length >= targetCount) {
            stop = true;
            break;
          }
        }
      }
    }

    const hasMore = results.length > offset + limit;
    const pageResults = results.slice(offset, offset + limit);
    const fileLimitReached = uris.length >= MAX_SEARCH_FILES;
    const byteLimitReached = scannedBytes >= MAX_SEARCH_TOTAL_BYTES;
    const scanMayBeIncomplete = fileLimitReached || byteLimitReached || skippedLargeFiles > 0;

    if (!pageResults.length) {
      const incompleteNote = scanMayBeIncomplete
        ? ` Search was incomplete: scanned ${scannedFiles} readable files (${Math.round(scannedBytes / (1024 * 1024))} MB) and reached a safety limit. Increase the search scope or narrow the file glob; absence of a result is not conclusive.`
        : '';
      const skippedNote = skippedLargeFiles
        ? ` ${skippedLargeFiles} files larger than the per-file or remaining byte budget were skipped.`
        : '';
      return { content: `No matches found in the scanned files.${incompleteNote}${skippedNote}` };
    }

    const notes: string[] = [];
    if (hasMore) {
      notes.push(
        `Result page: ${offset + 1}-${offset + pageResults.length}; use offset=${offset + pageResults.length} for the next page.`
      );
    }
    if (fileLimitReached) {
      notes.push(
        `File scan reached its ${MAX_SEARCH_FILES.toLocaleString()}-file safety limit; results may be incomplete.`
      );
    }
    if (byteLimitReached) {
      notes.push(
        `Read budget reached ${Math.round(MAX_SEARCH_TOTAL_BYTES / (1024 * 1024))} MB; results may be incomplete.`
      );
    }
    if (skippedLargeFiles) notes.push(`${skippedLargeFiles} large files skipped.`);

    const separator = contextLines > 0 && !options?.filesOnly ? '\n--\n' : '\n';
    const body = pageResults.join(separator);
    return {
      content: notes.length ? `${body}\n\n[${notes.join(' ')}]` : body,
    };
  }

  async proposeFileEdit(
    relativePath: string,
    edits: TextPatch[] | undefined,
    createContent: string | undefined,
    summary: string,
    signal?: AbortSignal
  ): Promise<ToolResult> {
    const folders = this.requireFolders();
    this.requireTrusted(
      'File editing is disabled in an untrusted workspace. Trust this workspace first.'
    );
    const resolved = resolveWorkspaceTarget(relativePath, folders);
    await assertSafeWorkspacePath(
      resolved.uri,
      resolved.folder.uri,
      relativePath,
      'Editing environment files, private keys, and secret files is blocked.'
    );

    let exists = false;
    let existingStat: vscode.FileStat | undefined;
    try {
      existingStat = await vscode.workspace.fs.stat(resolved.uri);
      if (existingStat.type & vscode.FileType.Directory) {
        throw new Error('The requested path is a directory, not a file.');
      }
      exists = true;
    } catch (error: unknown) {
      if (!isFileNotFound(error)) throw error;
    }

    if (!exists) {
      return this.createNewFile(
        resolved.uri,
        resolved.folder.uri,
        resolved.displayPath,
        relativePath,
        createContent,
        summary,
        signal
      );
    }

    if (!Array.isArray(edits) || edits.length === 0) {
      throw new Error(
        'Full-file content replacement is blocked. Use edits: [{ oldText, newText }] with exact unique snippets.'
      );
    }
    if (existingStat && existingStat.size > MAX_FILE_REPLACE_BYTES) {
      throw new Error('Refusing to edit a file larger than 50 MB.');
    }

    const document = await vscode.workspace.openTextDocument(resolved.uri);
    const wasDirtyAtProposal = document.isDirty;
    const originalText = document.getText();
    const originalDiskBytes = Buffer.from(await vscode.workspace.fs.readFile(resolved.uri));
    const originalVersion = document.version;

    if (Buffer.byteLength(originalText, 'utf8') > MAX_FILE_REPLACE_BYTES) {
      throw new Error('Refusing to edit a file larger than 50 MB.');
    }
    if (originalText.includes('\0')) throw new Error('Refusing to edit a binary file.');

    let patchResult: ReturnType<typeof applyExactTextPatches>;
    try {
      patchResult = applyExactTextPatches(originalText, edits);
    } catch (error: unknown) {
      if (error instanceof Error && !/ambiguous/i.test(error.message)) {
        throw new Error(
          `${error.message}${this.fileEditFreshnessHint(resolved.displayPath, originalText, resolved.folder.uri.toString())}`
        );
      }
      throw error;
    }

    if (Buffer.byteLength(patchResult.text, 'utf8') > MAX_FILE_EDIT_BYTES) {
      throw new Error(
        'The resulting file would exceed the 50 MB edit limit. Split the change into smaller files.'
      );
    }

    const preview = createPatchPreview(patchResult.patches);
    const unifiedDiff = createFileUnifiedDiff(originalText, patchResult.patches);
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const decision = await this.requestApproval(
      {
        id,
        kind: 'file',
        title: `Apply ${patchResult.patches.length} targeted edit${patchResult.patches.length === 1 ? '' : 's'} to ${resolved.displayPath}`,
        summary:
          (summary ||
            'Targeted patch proposed by Nemotron. Unmatched file content will remain untouched.') +
          (wasDirtyAtProposal
            ? ' Existing unsaved editor changes are preserved and will also be saved when this approved patch is applied.'
            : ''),
        path: resolved.displayPath,
        oldPreview: preview.oldPreview,
        newPreview: preview.newPreview,
        diff: unifiedDiff,
        patchCount: patchResult.patches.length,
      },
      signal
    );

    if (decision === 'cancel' && signal?.aborted) {
      throw new Error('Request cancelled while waiting for patch approval.');
    }
    if (decision === 'cancel') {
      return {
        content: `User cancelled the targeted patch for ${resolved.displayPath}. Do not retry the same change.`,
        status: 'cancelled',
      };
    }
    if (signal?.aborted) {
      throw new Error('Request cancelled before the approved patch could be applied.');
    }

    const progress = (stage: EditProgress['stage'], current: number, message: string) =>
      this.reportProgress({
        id,
        path: resolved.displayPath,
        stage,
        current,
        total: patchResult.patches.length,
        message,
      });

    try {
      progress('preparing', 0, 'Rechecking the file before applying the approved patch…');
      await assertSafeWorkspacePath(
        resolved.uri,
        resolved.folder.uri,
        relativePath,
        'Editing environment files, private keys, and secret files is blocked.'
      );
      if (document.version !== originalVersion || document.getText() !== originalText) {
        throw new Error(
          'The file changed while approval was pending. Nothing was applied. Read the latest file and propose a fresh patch.'
        );
      }
      const currentDiskBytes = Buffer.from(await vscode.workspace.fs.readFile(resolved.uri));
      const currentDiskText = new TextDecoder('utf-8').decode(currentDiskBytes);
      const originalDiskText = new TextDecoder('utf-8').decode(originalDiskBytes);
      const diskChanged = wasDirtyAtProposal
        ? currentDiskText !== originalDiskText && currentDiskText !== originalText
        : !currentDiskBytes.equals(originalDiskBytes);
      if (diskChanged) {
        throw new Error(
          'The file changed on disk while approval was pending. Nothing was applied. Read the latest file and propose a fresh patch.'
        );
      }

      progress('applying', patchResult.patches.length, 'Applying the approved patch atomically…');
      const workspaceEdit = new vscode.WorkspaceEdit();
      for (const patch of patchResult.patches) {
        const start = document.positionAt(patch.start);
        const end = document.positionAt(patch.end);
        workspaceEdit.replace(resolved.uri, new vscode.Range(start, end), patch.newText);
      }
      const applied = await vscode.workspace.applyEdit(workspaceEdit);
      if (!applied) {
        throw new Error('VS Code could not apply the approved patch. The file was not changed.');
      }

      progress('saving', patchResult.patches.length, 'Saving the updated file…');
      const saved = await document.save();
      if (!saved) {
        if (document.getText() === patchResult.text) {
          const rollback = new vscode.WorkspaceEdit();
          rollback.replace(
            resolved.uri,
            new vscode.Range(
              document.positionAt(0),
              document.positionAt(document.getText().length)
            ),
            originalText
          );
          await vscode.workspace.applyEdit(rollback);
        }
        throw new Error(
          'VS Code could not save the approved patch. The editor was restored to its pre-edit snapshot when safe; review and save manually if the document was already dirty.'
        );
      }

      progress(
        'verifying',
        patchResult.patches.length,
        'Verifying the saved file against the approved result…'
      );
      const diskText = new TextDecoder('utf-8').decode(
        await vscode.workspace.fs.readFile(resolved.uri)
      );
      if (diskText !== patchResult.text || document.getText() !== patchResult.text) {
        throw new Error(
          'Post-save verification did not match the approved patch. The editor contents were preserved; inspect the file before continuing.'
        );
      }

      try {
        await vscode.window.showTextDocument(document, {
          preview: false,
          preserveFocus: this.isBackgroundEdit(),
        });
      } catch (error: unknown) {
        this.logger?.write({
          level: 'warn',
          event: 'workspace.open_edited_file_failed',
          details: {
            path: resolved.displayPath,
            reason: error instanceof Error ? error.message : String(error),
          },
        });
      }

      progress(
        'completed',
        patchResult.patches.length,
        `Saved and verified ${patchResult.patches.length} targeted change${patchResult.patches.length === 1 ? '' : 's'}.`
      );
      this.rememberReadSnapshot(resolved.displayPath, patchResult.text, resolved.folder.uri.toString());
      return {
        content: `Successfully applied and verified ${patchResult.patches.length} targeted edit${patchResult.patches.length === 1 ? '' : 's'} in ${resolved.displayPath}. All text outside the approved exact-match sections was preserved.`,
        status: 'success',
      };
    } catch (error: unknown) {
      this.logger?.write({
        level: 'error',
        event: 'workspace.file_edit_failed',
        details: {
          path: resolved.displayPath,
          reason: error instanceof Error ? error.message : String(error),
        },
      });
      progress('failed', 0, error instanceof Error ? error.message : String(error));
      throw error;
    }
  }

  private async createNewFile(
    uri: vscode.Uri,
    workspaceRoot: vscode.Uri,
    displayPath: string,
    rawRelativePath: string,
    createContent: string | undefined,
    summary: string,
    signal?: AbortSignal
  ): Promise<ToolResult> {
    if (typeof createContent !== 'string') {
      throw new Error(
        `File ${displayPath} does not exist. Use createContent only to create a new file.`
      );
    }
    if (
      createContent.length > MAX_CREATE_CONTENT_CHARS ||
      Buffer.byteLength(createContent, 'utf8') > MAX_FILE_EDIT_BYTES ||
      createContent.includes('\0')
    ) {
      throw new Error('New file content exceeds the 50 MB limit or contains binary data.');
    }

    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const decision = await this.requestApproval(
      {
        id,
        kind: 'file',
        title: `Create ${displayPath}`,
        summary: summary || 'New file proposed by Nemotron',
        path: displayPath,
        oldPreview: '(new file)',
        newPreview: createContent.slice(0, 12_000),
        diff: createFileUnifiedDiff('', [
          { start: 0, end: 0, oldText: '', newText: createContent },
        ]),
        patchCount: 1,
      },
      signal
    );

    if (decision === 'cancel' && signal?.aborted) {
      throw new Error('Request cancelled while waiting for file-creation approval.');
    }
    if (decision === 'cancel') {
      return {
        content: `User cancelled the creation of ${displayPath}. Do not retry the same change.`,
        status: 'cancelled',
      };
    }
    if (signal?.aborted) {
      throw new Error('Request cancelled before the approved file creation could be applied.');
    }

    let createdByAgent = false;
    try {
      this.reportProgress({
        id,
        path: displayPath,
        stage: 'preparing',
        current: 0,
        total: 1,
        message: 'Preparing new file…',
      });
      await assertSafeWorkspacePath(
        uri,
        workspaceRoot,
        rawRelativePath,
        'Editing environment files, private keys, and secret files is blocked.'
      );
      try {
        await vscode.workspace.fs.stat(uri);
        throw new Error(
          `The file ${displayPath} was created while approval was pending. Nothing was overwritten.`
        );
      } catch (error: unknown) {
        if (!isFileNotFound(error)) throw error;
      }

      this.reportProgress({
        id,
        path: displayPath,
        stage: 'applying',
        current: 1,
        total: 1,
        message: 'Writing approved new file…',
      });
      await vscode.workspace.fs.createDirectory(vscode.Uri.file(path.dirname(uri.fsPath)));
      await vscode.workspace.fs.writeFile(uri, Buffer.from(createContent, 'utf8'));
      createdByAgent = true;

      this.reportProgress({
        id,
        path: displayPath,
        stage: 'verifying',
        current: 1,
        total: 1,
        message: 'Verifying saved file…',
      });
      const saved = new TextDecoder('utf-8').decode(await vscode.workspace.fs.readFile(uri));
      if (saved !== createContent) {
        throw new Error(
          `Verification failed for ${displayPath}. The file was written but does not match the approved content.`
        );
      }

      const document = await vscode.workspace.openTextDocument(uri);
      try {
        await vscode.window.showTextDocument(document, {
          preview: false,
          preserveFocus: this.isBackgroundEdit(),
        });
      } catch (error: unknown) {
        this.logger?.write({
          level: 'warn',
          event: 'workspace.open_created_file_failed',
          details: {
            path: displayPath,
            reason: error instanceof Error ? error.message : String(error),
          },
        });
      }

      this.reportProgress({
        id,
        path: displayPath,
        stage: 'completed',
        current: 1,
        total: 1,
        message: 'New file saved and verified.',
      });
      this.rememberReadSnapshot(displayPath, createContent, workspaceRoot.toString());
      return {
        content: `Successfully created and verified ${displayPath}.`,
        status: 'success',
      };
    } catch (error: unknown) {
      if (createdByAgent) {
        try {
          const current = new TextDecoder('utf-8').decode(await vscode.workspace.fs.readFile(uri));
          if (current === createContent) await vscode.workspace.fs.delete(uri);
        } catch {
          /* Ignore cleanup failures when compensating failed creation. */
        }
      }
      this.logger?.write({
        level: 'error',
        event: 'workspace.file_create_failed',
        details: {
          path: displayPath,
          reason: error instanceof Error ? error.message : String(error),
        },
      });
      this.reportProgress({
        id,
        path: displayPath,
        stage: 'failed',
        current: 0,
        total: 1,
        message: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }

  async createFolder(
    relativePath: string,
    summary: string,
    signal?: AbortSignal
  ): Promise<ToolResult> {
    const folders = this.requireFolders();
    this.requireTrusted('Folder creation is disabled in an untrusted workspace.');
    const resolved = resolveWorkspaceTarget(relativePath, folders);
    await assertSafeWorkspacePath(
      resolved.uri,
      resolved.folder.uri,
      relativePath,
      'Creating folders inside protected secret directories is blocked.'
    );
    try {
      await vscode.workspace.fs.stat(resolved.uri);
      throw new Error(`The folder path already exists: ${resolved.displayPath}.`);
    } catch (error: unknown) {
      if (!isFileNotFound(error)) throw error;
    }

    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const decision = await this.requestApproval(
      {
        id,
        kind: 'file',
        title: `Create folder ${resolved.displayPath}`,
        summary: summary || 'Create workspace folder',
        path: resolved.displayPath,
        oldPreview: '(does not exist)',
        newPreview: `Directory: ${resolved.displayPath}`,
      },
      signal
    );

    if (decision === 'cancel' && signal?.aborted) {
      throw new Error('Request cancelled while waiting for folder-creation approval.');
    }
    if (decision === 'cancel') {
      return {
        content: `User cancelled folder creation: ${resolved.displayPath}. Do not retry the same operation.`,
        status: 'cancelled',
      };
    }
    if (signal?.aborted) throw new Error('Request cancelled before folder creation.');

    await assertSafeWorkspacePath(resolved.uri, resolved.folder.uri, relativePath);
    try {
      await vscode.workspace.fs.stat(resolved.uri);
      throw new Error(
        `The path appeared while approval was pending: ${resolved.displayPath}. Nothing was created.`
      );
    } catch (error: unknown) {
      if (!isFileNotFound(error)) throw error;
    }

    await vscode.workspace.fs.createDirectory(resolved.uri);
    const stat = await vscode.workspace.fs.stat(resolved.uri);
    if (!(stat.type & vscode.FileType.Directory)) {
      throw new Error(`Folder creation could not be verified: ${resolved.displayPath}.`);
    }
    return {
      content: `Successfully created and verified folder ${resolved.displayPath}.`,
      status: 'success',
    };
  }

  async deleteFile(
    relativePath: string,
    summary: string,
    signal?: AbortSignal
  ): Promise<ToolResult> {
    const folders = this.requireFolders();
    this.requireTrusted('File deletion is disabled in an untrusted workspace.');
    const resolved = resolveWorkspaceTarget(relativePath, folders);
    await assertSafeWorkspacePath(
      resolved.uri,
      resolved.folder.uri,
      relativePath,
      'Deleting environment files, private keys, and secret files is blocked.'
    );
    const before = await vscode.workspace.fs.stat(resolved.uri);
    if (before.type & vscode.FileType.Directory) {
      throw new Error('The target is a directory. Use delete_folder instead.');
    }

    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const decision = await this.requestApproval(
      {
        id,
        kind: 'file',
        title: `Delete file ${resolved.displayPath}`,
        summary: summary || 'Delete workspace file',
        path: resolved.displayPath,
        oldPreview: `File: ${resolved.displayPath}\nSize: ${before.size} bytes`,
        newPreview: '(file moved to trash, when supported)',
      },
      signal
    );

    if (decision === 'cancel' && signal?.aborted) {
      throw new Error('Request cancelled while waiting for file-deletion approval.');
    }
    if (decision === 'cancel') {
      return {
        content: `User cancelled deletion of ${resolved.displayPath}. Do not retry the same operation.`,
        status: 'cancelled',
      };
    }
    if (signal?.aborted) throw new Error('Request cancelled before file deletion.');

    await assertSafeWorkspacePath(
      resolved.uri,
      resolved.folder.uri,
      relativePath,
      'Deleting environment files, private keys, and secret files is blocked.'
    );
    const current = await vscode.workspace.fs.stat(resolved.uri);
    if (
      current.mtime !== before.mtime ||
      current.size !== before.size ||
      current.type !== before.type
    ) {
      throw new Error(
        'The file changed while approval was pending. Nothing was deleted; inspect it and retry with fresh context.'
      );
    }

    await vscode.workspace.fs.delete(resolved.uri, { useTrash: true });
    try {
      await vscode.workspace.fs.stat(resolved.uri);
      throw new Error(`Deletion verification failed: ${resolved.displayPath} still exists.`);
    } catch (error: unknown) {
      if (!isFileNotFound(error)) throw error;
    }

    this.forgetReadSnapshot(resolved.displayPath, false, resolved.folder.uri.toString());
    return {
      content: `Successfully deleted ${resolved.displayPath}${process.platform === 'win32' ? ' (trash behavior depends on the VS Code file-system provider)' : ''}.`,
      status: 'success',
    };
  }

  async deleteFolder(
    relativePath: string,
    summary: string,
    signal?: AbortSignal
  ): Promise<ToolResult> {
    const folders = this.requireFolders();
    this.requireTrusted('Folder deletion is disabled in an untrusted workspace.');
    const resolved = resolveWorkspaceTarget(relativePath, folders);
    await assertSafeWorkspacePath(
      resolved.uri,
      resolved.folder.uri,
      relativePath,
      'Deleting protected secret folders is blocked.'
    );

    for (const root of folders) {
      if (
        resolved.uri.toString() === root.uri.toString() ||
        path.resolve(resolved.uri.fsPath) === path.resolve(root.uri.fsPath)
      ) {
        throw new Error('Deleting the workspace root is blocked.');
      }
    }

    const before = await vscode.workspace.fs.stat(resolved.uri);
    if (!(before.type & vscode.FileType.Directory)) {
      throw new Error('The target is not a directory. Use delete_file for files.');
    }

    const inventory = await this.inventoryFolder(resolved.uri, 10_000);
    const sensitiveEntries = inventory.entries.filter((entry) =>
      isSensitivePath(path.posix.join(resolved.relativeToFolder.replace(/\\/g, '/'), entry))
    );
    if (sensitiveEntries.length) {
      throw new Error(
        `Folder deletion is blocked because it contains protected secret paths: ${sensitiveEntries.slice(0, 10).join(', ')}.`
      );
    }

    const preview = inventory.entries.slice(0, 80).join('\n') || '(empty folder)';
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const decision = await this.requestApproval(
      {
        id,
        kind: 'file',
        title: `Delete folder ${resolved.displayPath}`,
        summary: summary || 'Recursively delete workspace folder',
        path: resolved.displayPath,
        oldPreview: `${inventory.files} files, ${inventory.directories} subfolders\n${preview}${inventory.entries.length > 80 ? '\n… additional entries omitted …' : ''}`,
        newPreview: '(entire folder moved to trash, when supported)',
      },
      signal
    );

    if (decision === 'cancel' && signal?.aborted) {
      throw new Error('Request cancelled while waiting for folder-deletion approval.');
    }
    if (decision === 'cancel') {
      return {
        content: `User cancelled deletion of folder ${resolved.displayPath}. Do not retry the same operation.`,
        status: 'cancelled',
      };
    }
    if (signal?.aborted) throw new Error('Request cancelled before folder deletion.');

    await assertSafeWorkspacePath(
      resolved.uri,
      resolved.folder.uri,
      relativePath,
      'Deleting protected secret folders is blocked.'
    );
    const current = await vscode.workspace.fs.stat(resolved.uri);
    if (current.mtime !== before.mtime || current.type !== before.type) {
      throw new Error(
        'The folder changed while approval was pending. Nothing was deleted; inspect it and retry.'
      );
    }

    await vscode.workspace.fs.delete(resolved.uri, { recursive: true, useTrash: true });
    try {
      await vscode.workspace.fs.stat(resolved.uri);
      throw new Error(`Deletion verification failed: ${resolved.displayPath} still exists.`);
    } catch (error: unknown) {
      if (!isFileNotFound(error)) throw error;
    }

    this.forgetReadSnapshot(resolved.displayPath, true, resolved.folder.uri.toString());
    return {
      content: `Successfully deleted folder ${resolved.displayPath} (${inventory.files} files and ${inventory.directories} subfolders).`,
      status: 'success',
    };
  }

  async movePath(
    sourcePath: string,
    destinationPath: string,
    summary: string,
    overwrite = false,
    signal?: AbortSignal
  ): Promise<ToolResult> {
    const folders = this.requireFolders();
    this.requireTrusted('Moving or renaming files is disabled in an untrusted workspace.');

    const src = resolveWorkspaceTarget(sourcePath, folders);
    const dst = resolveWorkspaceTarget(destinationPath, folders);
    await assertSafeWorkspacePath(
      src.uri,
      src.folder.uri,
      sourcePath,
      'Moving environment files, private keys, and secret files is blocked.'
    );
    await assertSafeWorkspacePath(
      dst.uri,
      dst.folder.uri,
      destinationPath,
      'Moving files into protected secret paths is blocked.'
    );

    for (const root of folders) {
      if (
        src.uri.toString() === root.uri.toString() ||
        path.resolve(src.uri.fsPath) === path.resolve(root.uri.fsPath) ||
        dst.uri.toString() === root.uri.toString() ||
        path.resolve(dst.uri.fsPath) === path.resolve(root.uri.fsPath)
      ) {
        throw new Error('Moving or overwriting a workspace root folder is blocked.');
      }
    }

    const srcResolvedPath = path.resolve(src.uri.fsPath);
    const dstResolvedPath = path.resolve(dst.uri.fsPath);
    if (srcResolvedPath === dstResolvedPath) {
      throw new Error('Source and destination paths refer to the same location.');
    }
    const relIntoSrc = path.relative(srcResolvedPath, dstResolvedPath);
    if (relIntoSrc && !relIntoSrc.startsWith('..') && !path.isAbsolute(relIntoSrc)) {
      throw new Error('Cannot move a folder inside itself.');
    }

    const srcStat = await vscode.workspace.fs.stat(src.uri);
    const isDir = !!(srcStat.type & vscode.FileType.Directory);
    if (isDir) {
      const inventory = await this.inventoryFolder(src.uri, 10_000);
      const sensitiveEntries = inventory.entries.filter((entry) =>
        isSensitivePath(path.posix.join(src.relativeToFolder.replace(/\\/g, '/'), entry))
      );
      if (sensitiveEntries.length) {
        throw new Error(
          `Folder move is blocked because it contains protected secret paths: ${sensitiveEntries.slice(0, 10).join(', ')}.`
        );
      }
    }

    let dstExists = false;
    try {
      await vscode.workspace.fs.stat(dst.uri);
      dstExists = true;
    } catch (error: unknown) {
      if (!isFileNotFound(error)) throw error;
    }
    if (dstExists && !overwrite) {
      throw new Error(
        `Destination already exists: ${dst.displayPath}. Set overwrite: true if you intend to replace it.`
      );
    }

    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const decision = await this.requestApproval(
      {
        id,
        kind: 'file',
        title: `Move ${isDir ? 'folder' : 'file'} ${src.displayPath} → ${dst.displayPath}`,
        summary: summary || `Move ${src.displayPath} to ${dst.displayPath}`,
        path: dst.displayPath,
        oldPreview: `From: ${src.displayPath}${dstExists ? `\n(Will overwrite existing ${dst.displayPath})` : ''}`,
        newPreview: `To: ${dst.displayPath}`,
      },
      signal
    );

    if (decision === 'cancel' && signal?.aborted) {
      throw new Error('Request cancelled while waiting for move/rename approval.');
    }
    if (decision === 'cancel') {
      return {
        content: `User cancelled moving ${src.displayPath} to ${dst.displayPath}. Do not retry the same operation.`,
        status: 'cancelled',
      };
    }
    if (signal?.aborted) throw new Error('Request cancelled before move operation.');

    await assertSafeWorkspacePath(src.uri, src.folder.uri, sourcePath);
    await assertSafeWorkspacePath(dst.uri, dst.folder.uri, destinationPath);
    const currentSrcStat = await vscode.workspace.fs.stat(src.uri);
    if (currentSrcStat.mtime !== srcStat.mtime || currentSrcStat.type !== srcStat.type) {
      throw new Error('The source path changed while approval was pending. Nothing was moved.');
    }

    await vscode.workspace.fs.createDirectory(vscode.Uri.file(path.dirname(dst.uri.fsPath)));
    await vscode.workspace.fs.rename(src.uri, dst.uri, { overwrite });
    await vscode.workspace.fs.stat(dst.uri);

    const oldKey = normalizeSnapshotKey(src.displayPath);
    const newKey = normalizeSnapshotKey(dst.displayPath);
    if (isDir) {
      const oldPrefix = `${oldKey}/`;
      for (const [k, hash] of [...this.readSnapshots.entries()]) {
        if (k.startsWith(oldPrefix)) {
          this.readSnapshots.delete(k);
          this.readSnapshots.set(`${newKey}/${k.slice(oldPrefix.length)}`, hash);
        }
      }
    } else {
      const hash = this.readSnapshots.get(oldKey);
      this.readSnapshots.delete(oldKey);
      if (hash !== undefined) this.readSnapshots.set(newKey, hash);
    }

    return {
      content: `Successfully moved ${src.displayPath} to ${dst.displayPath}.`,
      status: 'success',
    };
  }

  private async inventoryFolder(
    uri: vscode.Uri,
    maxEntries: number
  ): Promise<{ files: number; directories: number; entries: string[] }> {
    const entries: string[] = [];
    let files = 0;
    let directories = 0;
    const queue: Array<{ uri: vscode.Uri; relative: string }> = [{ uri, relative: '' }];
    while (queue.length) {
      const current = queue.shift()!;
      for (const [name, type] of await vscode.workspace.fs.readDirectory(current.uri)) {
        if (entries.length >= maxEntries) {
          throw new Error(
            `Folder contains more than ${maxEntries} entries; refusing an unbounded recursive operation.`
          );
        }
        const relative = current.relative ? `${current.relative}/${name}` : name;
        const isSymlink = !!(type & vscode.FileType.SymbolicLink);
        if (!isSymlink && type & vscode.FileType.Directory) {
          directories++;
          entries.push(`${relative}/`);
          queue.push({ uri: vscode.Uri.joinPath(current.uri, name), relative });
        } else {
          files++;
          entries.push(relative);
        }
      }
    }
    return { files, directories, entries };
  }
}

export { normalizeRelativePath };
