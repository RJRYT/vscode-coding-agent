import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

vi.mock('vscode', async () => {
  const nodeFs = await import('node:fs');
  const nodePath = await import('node:path');

  const state: {
    folders: Array<{ name: string; fsPath: string }>;
    isTrusted: boolean;
    textDocuments: Array<{
      uri: { fsPath: string; toString: () => string };
      isDirty: boolean;
      version: number;
      languageId: string;
      lineCount: number;
      getText: () => string;
      positionAt: (offset: number) => { line: number; character: number };
      save: () => Promise<boolean>;
    }>;
    openedEditors: string[];
  } = {
    folders: [],
    isTrusted: true,
    textDocuments: [],
    openedEditors: [],
  };

  const makeUri = (fsPath: string) => ({
    fsPath,
    toString: () => `file://${fsPath.replace(/\\/g, '/')}`,
  });

  const walk = (dir: string, root: string, out: string[] = []): string[] => {
    if (!nodeFs.existsSync(dir)) return out;
    for (const entry of nodeFs.readdirSync(dir, { withFileTypes: true })) {
      const full = nodePath.join(dir, entry.name);
      const rel = nodePath.relative(root, full).replace(/\\/g, '/');
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === '.git') continue;
        walk(full, root, out);
      } else {
        out.push(full);
      }
      void rel;
    }
    return out;
  };

  const globMatch = (pattern: string, rel: string): boolean => {
    const expand = (input: string): string[] => {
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
      return parts.flatMap((part) => expand(prefix + part + suffix));
    };
    return expand(pattern).some((single) => {
      const re = new RegExp(
        '^' +
          single
            .replace(/[.+^${}()|[\]\\]/g, '\\$&')
            .replace(/\*\*\//g, '::DBLSLASH::')
            .replace(/\*\*/g, '::DOUBLE::')
            .replace(/\*/g, '::STAR::')
            .replace(/\?/g, '.')
            .replace(/::STAR::/g, '[^/]*')
            .replace(/::DBLSLASH::/g, '(?:.*/)?')
            .replace(/::DOUBLE::/g, '.*') +
          '$'
      );
      return re.test(rel);
    });
  };

  class Range {
    constructor(
      public readonly start: { line: number; character: number },
      public readonly end: { line: number; character: number }
    ) {}
  }

  class WorkspaceEdit {
    readonly edits: Array<{ uri: { fsPath: string }; range: Range; newText: string }> = [];
    replace(uri: { fsPath: string }, range: Range, newText: string) {
      this.edits.push({ uri, range, newText });
    }
  }

  const offsetToPosition = (text: string, offset: number) => {
    const slice = text.slice(0, offset);
    const lines = slice.split('\n');
    return { line: lines.length - 1, character: lines[lines.length - 1].length };
  };

  const positionToOffset = (text: string, pos: { line: number; character: number }) => {
    const lines = text.split('\n');
    let offset = 0;
    for (let i = 0; i < pos.line && i < lines.length; i++) {
      offset += lines[i].length + 1;
    }
    return offset + pos.character;
  };

  const vscodeMock = {
    __state: state,
    FileType: { Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64 },
    Range,
    WorkspaceEdit,
    Uri: {
      file: (fsPath: string) => makeUri(fsPath),
      joinPath: (base: { fsPath: string }, rel: string) => makeUri(nodePath.join(base.fsPath, rel)),
    },
    window: {
      activeTextEditor: undefined,
      showTextDocument: async (doc: { uri: { fsPath: string } }) => {
        state.openedEditors.push(doc.uri.fsPath);
      },
    },
    workspace: {
      get workspaceFolders() {
        return state.folders.map((f) => ({ name: f.name, uri: makeUri(f.fsPath) }));
      },
      get isTrusted() {
        return state.isTrusted;
      },
      get textDocuments() {
        return state.textDocuments;
      },
      getWorkspaceFolder(uri: { fsPath: string }) {
        const hit = state.folders.find((f) => {
          const rel = nodePath.relative(f.fsPath, uri.fsPath);
          return rel !== '..' && !rel.startsWith(`..${nodePath.sep}`) && !nodePath.isAbsolute(rel);
        });
        return hit ? { name: hit.name, uri: makeUri(hit.fsPath) } : undefined;
      },
      asRelativePath(uri: { fsPath: string }) {
        const folder = state.folders.find((f) => {
          const rel = nodePath.relative(f.fsPath, uri.fsPath);
          return rel !== '..' && !rel.startsWith(`..${nodePath.sep}`) && !nodePath.isAbsolute(rel);
        });
        if (!folder) return uri.fsPath;
        const rel = nodePath.relative(folder.fsPath, uri.fsPath).replace(/\\/g, '/');
        return state.folders.length > 1 ? `${folder.name}/${rel}` : rel;
      },
      async findFiles(include: string, exclude?: string, maxResults = 10_000) {
        const uris: Array<{ fsPath: string; toString: () => string }> = [];
        for (const folder of state.folders) {
          for (const full of walk(folder.fsPath, folder.fsPath)) {
            const relToFolder = nodePath.relative(folder.fsPath, full).replace(/\\/g, '/');
            if (exclude && globMatch(exclude, relToFolder)) continue;
            if (!include || include === '**/*' || globMatch(include, relToFolder)) {
              uris.push(makeUri(full));
              if (uris.length >= maxResults) return uris;
            }
          }
        }
        return uris;
      },
      async openTextDocument(uri: { fsPath: string }) {
        const existing = state.textDocuments.find((d) => d.uri.fsPath === uri.fsPath);
        if (existing) return existing;
        let text = nodeFs.readFileSync(uri.fsPath, 'utf8');
        let version = 1;
        const doc = {
          uri: makeUri(uri.fsPath),
          isDirty: false,
          get version() {
            return version;
          },
          set version(v: number) {
            version = v;
          },
          languageId: 'typescript',
          get lineCount() {
            return text.split(/\r?\n/).length;
          },
          getText: () => text,
          positionAt: (offset: number) => offsetToPosition(text, offset),
          save: async () => {
            nodeFs.writeFileSync(uri.fsPath, text, 'utf8');
            doc.isDirty = false;
            return true;
          },
          __setText: (next: string) => {
            text = next;
            version += 1;
          },
        };
        state.textDocuments.push(doc);
        return doc;
      },
      async applyEdit(workspaceEdit: InstanceType<typeof WorkspaceEdit>) {
        for (const edit of workspaceEdit.edits) {
          const doc = state.textDocuments.find((d) => d.uri.fsPath === edit.uri.fsPath) as
            | ((typeof state.textDocuments)[number] & { __setText?: (t: string) => void })
            | undefined;
          if (!doc || !doc.__setText) return false;
          const current = doc.getText();
          const start = positionToOffset(current, edit.range.start);
          const end = positionToOffset(current, edit.range.end);
          // Apply in reverse or sequentially using original offsets? WorkspaceEdit in tests uses sorted non-overlapping;
          // apply from end to start when batched below.
          void start;
          void end;
        }
        // Group by file and apply sorted descending by start offset.
        const byFile = new Map<string, typeof workspaceEdit.edits>();
        for (const edit of workspaceEdit.edits) {
          const list = byFile.get(edit.uri.fsPath) ?? [];
          list.push(edit);
          byFile.set(edit.uri.fsPath, list);
        }
        for (const [fsPath, edits] of byFile) {
          const doc = state.textDocuments.find((d) => d.uri.fsPath === fsPath) as
            | ((typeof state.textDocuments)[number] & { __setText?: (t: string) => void })
            | undefined;
          if (!doc || !doc.__setText) return false;
          let text = doc.getText();
          const withOffsets = edits
            .map((e) => ({
              start: positionToOffset(text, e.range.start),
              end: positionToOffset(text, e.range.end),
              newText: e.newText,
            }))
            .sort((a, b) => b.start - a.start);
          for (const e of withOffsets) {
            text = text.slice(0, e.start) + e.newText + text.slice(e.end);
          }
          doc.__setText(text);
          doc.isDirty = true;
        }
        return true;
      },
      fs: {
        async stat(uri: { fsPath: string }) {
          const s = nodeFs.lstatSync(uri.fsPath);
          const type = s.isSymbolicLink()
            ? 64 | (nodeFs.statSync(uri.fsPath).isDirectory() ? 2 : 1)
            : s.isDirectory()
              ? 2
              : 1;
          return { type, size: s.size, mtime: s.mtimeMs, ctime: s.ctimeMs };
        },
        async readFile(uri: { fsPath: string }) {
          return nodeFs.readFileSync(uri.fsPath);
        },
        async writeFile(uri: { fsPath: string }, content: Uint8Array) {
          nodeFs.writeFileSync(uri.fsPath, content);
        },
        async createDirectory(uri: { fsPath: string }) {
          nodeFs.mkdirSync(uri.fsPath, { recursive: true });
        },
        async delete(uri: { fsPath: string }, options?: { recursive?: boolean }) {
          nodeFs.rmSync(uri.fsPath, { recursive: !!options?.recursive, force: false });
        },
        async rename(
          source: { fsPath: string },
          target: { fsPath: string },
          options?: { overwrite?: boolean }
        ) {
          if (!options?.overwrite && nodeFs.existsSync(target.fsPath)) {
            throw new Error('Target already exists');
          }
          if (options?.overwrite && nodeFs.existsSync(target.fsPath)) {
            nodeFs.rmSync(target.fsPath, { recursive: true, force: true });
          }
          nodeFs.renameSync(source.fsPath, target.fsPath);
        },
        async readDirectory(uri: { fsPath: string }) {
          return nodeFs.readdirSync(uri.fsPath, { withFileTypes: true }).map((entry) => {
            const t = entry.isSymbolicLink()
              ? 64 | (entry.isDirectory() ? 2 : 1)
              : entry.isDirectory()
                ? 2
                : 1;
            return [entry.name, t] as [string, number];
          });
        },
      },
    },
  };

  return { default: vscodeMock, ...vscodeMock };
});

import * as vscodeModule from 'vscode';
import { FileManager } from '../src/fileManager';
import type { ApprovalPayload } from '../src/config';

const mockState = (
  vscodeModule as unknown as {
    __state: {
      folders: Array<{ name: string; fsPath: string }>;
      isTrusted: boolean;
      textDocuments: Array<Record<string, unknown>>;
      openedEditors: string[];
    };
  }
).__state;

describe('FileManager', () => {
  let rootA: string;
  let rootB: string;
  let approvals: ApprovalPayload[];
  let manager: FileManager;

  beforeEach(() => {
    rootA = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-root-a-'));
    rootB = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-root-b-'));
    mockState.folders = [{ name: 'app', fsPath: rootA }];
    mockState.isTrusted = true;
    mockState.textDocuments = [];
    mockState.openedEditors = [];
    approvals = [];
    manager = new FileManager(async (payload) => {
      approvals.push(payload);
      return 'allowOnce';
    });
  });

  afterEach(() => {
    fs.rmSync(rootA, { recursive: true, force: true });
    fs.rmSync(rootB, { recursive: true, force: true });
  });

  it('lists files deterministically, supports depth collapsing, and hides sensitive files', async () => {
    fs.mkdirSync(path.join(rootA, 'src', 'nested'), { recursive: true });
    fs.writeFileSync(path.join(rootA, 'package.json'), '{}');
    fs.writeFileSync(path.join(rootA, '.env.local'), 'SECRET=1');
    fs.writeFileSync(path.join(rootA, 'src', 'b.ts'), 'export const b = 2;');
    fs.writeFileSync(path.join(rootA, 'src', 'a.ts'), 'export const a = 1;');
    fs.writeFileSync(path.join(rootA, 'src', 'nested', 'deep.ts'), 'export {};');

    const flat = await manager.listFiles();
    expect(flat.content).not.toContain('.env.local');
    const lines = flat.content.split('\n\n')[0].split('\n');
    expect(lines).toEqual(['package.json', 'src/a.ts', 'src/b.ts', 'src/nested/deep.ts']);

    const tree = await manager.listFiles(undefined, undefined, undefined, 1);
    const treeLines = tree.content.split('\n\n')[0].split('\n');
    expect(treeLines).toEqual(['package.json', 'src/']);
  });

  it('reads files with 1-based startLine/endLine, lineNumbers, and past-EOF reporting', async () => {
    fs.writeFileSync(path.join(rootA, 'demo.ts'), 'line1\nline2\nline3\nline4\n');
    const slice = await manager.readFile('./demo.ts', undefined, undefined, {
      startLine: 2,
      endLine: 3,
      lineNumbers: true,
    });
    expect(slice.content).toContain('Lines: 2-3 of 5');
    expect(slice.content).toContain('2 | line2\n3 | line3');

    const pastEof = await manager.readFile('demo.ts', undefined, undefined, { startLine: 99 });
    expect(pastEof.content).toContain('past the end of the file');
  });

  it('batch-reads multiple files and records snapshots for subsequent edits', async () => {
    fs.writeFileSync(path.join(rootA, 'one.ts'), 'export const one = 1;\n');
    fs.writeFileSync(path.join(rootA, 'two.ts'), 'export const two = 2;\n');

    const batch = await manager.readFiles(['one.ts', 'missing.ts', 'two.ts']);
    expect(batch.content).toContain('--- one.ts ---');
    expect(batch.content).toContain('export const one = 1;');
    expect(batch.content).toContain('missing.ts');
    expect(batch.content).toContain('export const two = 2;');

    const edit = await manager.proposeFileEdit(
      'two.ts',
      [{ oldText: 'const two = 2;', newText: 'const two = 20;' }],
      undefined,
      'update two'
    );
    expect(edit.status).toBe('success');
    expect(fs.readFileSync(path.join(rootA, 'two.ts'), 'utf8')).toBe('export const two = 20;\n');
  });

  it('applies atomic edits, verifies disk, and attaches contextual unified diffs to approvals', async () => {
    fs.writeFileSync(
      path.join(rootA, 'code.ts'),
      'const a = 1;\nconst b = 2;\nconst c = 3;\nconst d = 4;\nconst e = 5;\n'
    );
    await manager.readFile('code.ts');
    const result = await manager.proposeFileEdit(
      './code.ts',
      [{ oldText: 'const c = 3;', newText: 'const c = 30;' }],
      undefined,
      'bump c'
    );
    expect(result.status).toBe('success');
    expect(approvals).toHaveLength(1);
    expect(approvals[0].diff).toContain('@@ -1,5 +1,5 @@');
    expect(approvals[0].diff).toContain('- const c = 3;');
    expect(approvals[0].diff).toContain('+ const c = 30;');
  });

  it('supports regex, wholeWord, contextLines, filesOnly, and dirty buffers in searchWorkspace', async () => {
    fs.writeFileSync(
      path.join(rootA, 'alpha.ts'),
      'const foo = 1;\nconst foobar = 2;\nconst baz = foo;\n'
    );
    fs.writeFileSync(path.join(rootA, 'beta.ts'), 'const helper = true;\n');

    const whole = await manager.searchWorkspace('foo', '**/*.ts', undefined, undefined, {
      wholeWord: true,
    });
    expect(whole.content).toContain('alpha.ts:1:');
    expect(whole.content).toContain('alpha.ts:3:');
    expect(whole.content).not.toContain('foobar');

    const filesOnly = await manager.searchWorkspace('foo', '**/*.ts', undefined, undefined, {
      filesOnly: true,
    });
    expect(filesOnly.content).toBe('alpha.ts (3 matches)');

    const withCtx = await manager.searchWorkspace('helper', undefined, undefined, undefined, {
      contextLines: 1,
    });
    expect(withCtx.content).toContain('beta.ts:1: const helper = true;');

    // Dirty open buffer search
    mockState.textDocuments.push({
      uri: {
        fsPath: path.join(rootA, 'beta.ts'),
        toString: () => `file://${path.join(rootA, 'beta.ts').replace(/\\/g, '/')}`,
      },
      isDirty: true,
      version: 2,
      languageId: 'typescript',
      lineCount: 1,
      getText: () => 'const unsavedNeedle = 42;\n',
      positionAt: () => ({ line: 0, character: 0 }),
      save: async () => true,
    });
    const dirtyHit = await manager.searchWorkspace('unsavedNeedle');
    expect(dirtyHit.content).toContain('beta.ts:1: const unsavedNeedle = 42;');
  });

  it('moves and renames files and folders safely while updating read snapshots', async () => {
    fs.mkdirSync(path.join(rootA, 'src'), { recursive: true });
    fs.writeFileSync(path.join(rootA, 'src', 'old.ts'), 'export const x = 1;\n');
    await manager.readFile('src/old.ts');

    const moved = await manager.movePath('src/old.ts', 'lib/nested/new.ts', 'reorganize module');
    expect(moved.status).toBe('success');
    expect(fs.existsSync(path.join(rootA, 'src', 'old.ts'))).toBe(false);
    expect(fs.readFileSync(path.join(rootA, 'lib', 'nested', 'new.ts'), 'utf8')).toBe(
      'export const x = 1;\n'
    );

    // Moving a folder into itself is blocked
    await expect(manager.movePath('lib', 'lib/sub', 'bad move')).rejects.toThrow(/inside itself/);
  });

  it('resolves multi-root workspace paths across folders', async () => {
    fs.mkdirSync(path.join(rootA, 'src'), { recursive: true });
    fs.mkdirSync(path.join(rootB, 'src'), { recursive: true });
    fs.writeFileSync(path.join(rootA, 'src', 'a.ts'), 'root A');
    fs.writeFileSync(path.join(rootB, 'src', 'b.ts'), 'root B');
    mockState.folders = [
      { name: 'frontend', fsPath: rootA },
      { name: 'backend', fsPath: rootB },
    ];

    const res = await manager.readFile('backend/src/b.ts');
    expect(res.content).toContain('--- backend/src/b.ts ---');
    expect(res.content).toContain('root B');
  });

  it('blocks symlinks pointing to sensitive files inside the workspace', async () => {
    fs.writeFileSync(path.join(rootA, '.env'), 'API_KEY=secret');
    const linkPath = path.join(rootA, 'innocent.txt');
    try {
      fs.symlinkSync(path.join(rootA, '.env'), linkPath, 'file');
    } catch {
      // Windows without Developer Mode may forbid creating symlinks in temp dirs; skip cleanly.
      return;
    }
    await expect(manager.readFile('innocent.txt')).rejects.toThrow(/secret files is blocked/i);
  });
});
