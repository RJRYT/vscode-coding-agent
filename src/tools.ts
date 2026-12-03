import * as path from 'node:path';
import * as child_process from 'node:child_process';
import { promisify } from 'node:util';
import * as vscode from 'vscode';
import {
  isSensitivePath,
  safeUri,
  assertPathInsideWorkspace,
  validateCommand,
  buildSafeCommand,
} from './security';
import { MAX_COMMAND_LENGTH, COMMAND_TIMEOUT_MS, COMMAND_MAX_BUFFER } from './config';
import type { TextPatch } from './patchEngine';
import type { AgentLogger } from './logger';
import { FileManager, ReadFileOptions, SearchWorkspaceOptions } from './fileManager';

const execAsync = promisify(child_process.exec);
const execFileAsync = promisify(child_process.execFile);

export interface ToolResult {
  content: string;
  isError?: boolean;
  status?:
    | 'success'
    | 'failed'
    | 'rejected'
    | 'timeout'
    | 'cancelled'
    | 'invalid'
    | 'unsupported'
    | 'stale';
}

export type ApprovalDecision = 'allow' | 'allowOnce' | 'cancel';

export type AskApproval = (
  payload: {
    id: string;
    kind: 'file' | 'command';
    title: string;
    summary: string;
    path?: string;
    oldPreview?: string;
    newPreview?: string;
    command?: string;
    patchCount?: number;
    diff?: string;
  },
  signal?: AbortSignal
) => Promise<ApprovalDecision>;

export interface EditProgress {
  id: string;
  path: string;
  stage: 'preparing' | 'staging' | 'applying' | 'saving' | 'verifying' | 'completed' | 'failed';
  current: number;
  total: number;
  message: string;
}

export class ToolRegistry {
  private readonly askApproval: AskApproval;
  private readonly fileManager: FileManager;

  constructor(
    askApproval: AskApproval,
    onEditProgress?: (progress: EditProgress) => void,
    private readonly logger?: AgentLogger,
    private readonly isAutoMode: () => boolean = () => false
  ) {
    this.askApproval = askApproval;
    this.fileManager = new FileManager(
      (payload, signal) => this.requestApproval(payload, signal),
      onEditProgress,
      logger,
      isAutoMode
    );
  }

  toolDefinitions(): Array<{
    type: string;
    function: { name: string; description: string; parameters: object };
  }> {
    return [
      {
        type: 'function',
        function: {
          name: 'list_workspace_files',
          description:
            'List files (or a bounded directory tree with depth) in the opened workspace, sorted deterministically. Use glob such as **/*.tsx or a folder path prefix.',
          parameters: {
            type: 'object',
            properties: {
              glob: {
                type: 'string',
                description: 'Optional glob pattern or folder prefix; defaults to **/*.',
              },
              path: {
                type: 'string',
                description: 'Alias for glob; may be a workspace-relative folder prefix.',
              },
              limit: { type: 'integer', description: 'Maximum number of entries (1-200).' },
              offset: { type: 'integer', description: 'Optional zero-based pagination offset.' },
              depth: {
                type: 'integer',
                description:
                  'Optional directory tree depth (1-20). Collapses deeper paths into folder/ entries.',
              },
            },
            required: [],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'read_file',
          description:
            'Read a UTF-8 text file from the workspace (prefers live unsaved editor buffers when open). Paths must be relative to the workspace root.',
          parameters: {
            type: 'object',
            properties: {
              path: { type: 'string' },
              filePath: { type: 'string' },
              file_path: { type: 'string' },
              file: { type: 'string' },
              limit: {
                type: 'integer',
                description: 'Optional maximum number of lines to return (1-2000).',
              },
              offset: { type: 'integer', description: 'Optional zero-based starting line offset.' },
              startLine: {
                type: 'integer',
                description: 'Optional 1-based starting line number (alternative to offset).',
              },
              endLine: {
                type: 'integer',
                description: 'Optional 1-based inclusive ending line number.',
              },
              lineNumbers: {
                type: 'boolean',
                description:
                  'Optional; prefix returned lines with line numbers for inspection (omit when copying anchors for propose_file_edit).',
              },
            },
            required: [],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'read_files',
          description:
            'Batch-read 1 to 10 workspace-relative text files in a single tool call, sharing a 120 KB budget and recording snapshots for subsequent edits.',
          parameters: {
            type: 'object',
            properties: {
              paths: {
                type: 'array',
                items: { type: 'string' },
                minItems: 1,
                maxItems: 10,
                description: 'Workspace-relative file paths to read.',
              },
            },
            required: ['paths'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'get_active_editor_context',
          description:
            'Get the active editor file and selected text (or nearby file contents when there is no selection). Useful when the user refers to the currently open file or selected code.',
          parameters: {
            type: 'object',
            properties: {
              path: {
                type: 'string',
                description:
                  'Optional workspace-relative file to inspect instead of the active editor.',
              },
              limit: { type: 'integer' },
              offset: { type: 'integer' },
            },
            required: [],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'search_workspace',
          description:
            'Search workspace files (including dirty open editor buffers) using literal text or regular expressions with optional context lines or files-only summary.',
          parameters: {
            type: 'object',
            properties: {
              query: { type: 'string', description: 'Search text or regex pattern.' },
              glob: {
                type: 'string',
                description: 'Optional file glob, for example **/*.{ts,tsx}.',
              },
              path: { type: 'string', description: 'Alias for the file glob or path prefix.' },
              limit: { type: 'integer', description: 'Maximum matches per page (1-200).' },
              offset: { type: 'integer', description: 'Optional zero-based pagination offset.' },
              isRegex: { type: 'boolean', description: 'Treat query as a JavaScript RegExp.' },
              caseSensitive: { type: 'boolean', description: 'Match case-sensitively.' },
              wholeWord: { type: 'boolean', description: 'Match whole words only.' },
              contextLines: {
                type: 'integer',
                description: 'Optional surrounding lines (0-5) around each match.',
              },
              filesOnly: {
                type: 'boolean',
                description: 'Return matching file paths with match counts only.',
              },
            },
            required: ['query'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'propose_file_edit',
          description:
            'Propose an edit to an existing workspace file using exact text anchors. Read the latest file first. Each edit must contain oldText AND replacement text (prefer newText). Copy literal source text from read_file; never send JSON-escaped source quotes. It may be a focused section or the complete current file snapshot for a deliberate full-file rewrite. Large edits are supported up to 50 million characters per field, subject to a 50 million character combined request budget. To create a new file only, use createContent.',
          parameters: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'Workspace-relative path.' },
              filePath: { type: 'string' },
              file_path: { type: 'string' },
              file: { type: 'string' },
              summary: { type: 'string', description: 'Short explanation of the change.' },
              description: { type: 'string' },
              reason: { type: 'string' },
              oldText: {
                type: 'string',
                description: 'Single-edit compatibility anchor. Prefer edits[0].oldText.',
              },
              newText: {
                type: 'string',
                description:
                  'For a single edit, compatibility replacement fallback. Prefer edits[0].newText. Must be a plain JSON string; null is rejected.',
              },
              edits: {
                type: 'array',
                maxItems: 20,
                description:
                  'Exact replacements for an existing file. Use focused anchors where practical; a full-file oldText is allowed only when it exactly matches the current file snapshot.',
                items: {
                  type: 'object',
                  properties: {
                    oldText: {
                      type: 'string',
                      description:
                        'Exact source text copied from read_file. Do not JSON-escape source quotes.',
                    },
                    newText: {
                      type: 'string',
                      description:
                        'Required replacement source, as a plain JSON string. Use an empty string only for intentional deletion; null is rejected.',
                    },
                  },
                  required: ['oldText', 'newText'],
                },
              },
              createContent: {
                type: 'string',
                description:
                  'Complete content for a brand-new file only. Existing files must use edits with exact oldText anchors.',
              },
            },
            required: [],
          },
        },
      },
      ...(['create_folder', 'delete_file', 'delete_folder'] as const).map((name) => ({
        type: 'function',
        function: {
          name,
          description:
            name === 'create_folder'
              ? 'Create a new workspace folder (including missing parent folders). Requires approval unless Auto mode is enabled.'
              : name === 'delete_file'
                ? 'Delete a workspace file using the operating-system trash when supported. Requires approval unless Auto mode is enabled.'
                : 'Recursively delete a workspace folder using the operating-system trash when supported. Never target the workspace root. Requires approval unless Auto mode is enabled.',
          parameters: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'Workspace-relative folder or file path.' },
              filePath: { type: 'string' },
              file_path: { type: 'string' },
              file: { type: 'string' },
              summary: { type: 'string', description: 'Why this operation is needed.' },
              description: { type: 'string' },
              reason: { type: 'string' },
            },
            required: [],
          },
        },
      })),
      {
        type: 'function',
        function: {
          name: 'move_path',
          description:
            'Move or rename a workspace file or folder (automatically creating missing destination parent folders). Requires approval unless Auto mode is enabled.',
          parameters: {
            type: 'object',
            properties: {
              sourcePath: { type: 'string', description: 'Existing workspace-relative path.' },
              destinationPath: {
                type: 'string',
                description: 'New workspace-relative path.',
              },
              summary: { type: 'string', description: 'Why this move or rename is needed.' },
              overwrite: {
                type: 'boolean',
                description: 'Set true only when intentionally replacing an existing destination.',
              },
            },
            required: ['sourcePath', 'destinationPath'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'git_manager',
          description:
            'Manage Git safely. Read actions: status, diff, diff_staged, log, branch_list, remote_list, tag_list, show, stash_list, blame. Mutating actions require approval unless Auto mode is enabled: stage, unstage, commit, push, pull, fetch, branch_create, branch_switch, branch_delete, branch_rename, merge, merge_abort, stash, stash_pop, stash_apply, stash_drop, tag_create, tag_delete, remote_add, remote_remove, remote_set_url, remote_prune, tag_push, push_tags, rebase, rebase_abort, cherry_pick, revert, reset_soft, reset_mixed, reset_hard, clean_preview, clean, worktree_list, worktree_add, worktree_remove, init. Use paths for file-scoped actions, branch/newBranch for branch actions, message for commit/stash/tag messages, remote/url for remote actions, ref for show/stash/tag references. Git arguments are passed without a shell.',
          parameters: {
            type: 'object',
            properties: {
              action: {
                type: 'string',
                enum: [
                  'status',
                  'diff',
                  'diff_staged',
                  'log',
                  'branch_list',
                  'remote_list',
                  'tag_list',
                  'show',
                  'stash_list',
                  'blame',
                  'stage',
                  'unstage',
                  'commit',
                  'push',
                  'pull',
                  'fetch',
                  'branch_create',
                  'branch_switch',
                  'branch_delete',
                  'branch_rename',
                  'merge',
                  'merge_abort',
                  'stash',
                  'stash_pop',
                  'stash_apply',
                  'stash_drop',
                  'tag_create',
                  'tag_delete',
                  'remote_add',
                  'remote_remove',
                  'remote_set_url',
                  'remote_prune',
                  'tag_push',
                  'push_tags',
                  'rebase',
                  'rebase_abort',
                  'cherry_pick',
                  'revert',
                  'reset_soft',
                  'reset_mixed',
                  'reset_hard',
                  'clean_preview',
                  'clean',
                  'worktree_list',
                  'worktree_add',
                  'worktree_remove',
                  'init',
                ],
              },
              path: {
                type: 'string',
                description: 'Optional workspace-relative path for blame or a single pathspec.',
              },
              paths: {
                type: 'array',
                items: { type: 'string' },
                description: 'Workspace-relative pathspecs for stage, unstage, diff, and blame.',
              },
              branch: { type: 'string' },
              newBranch: { type: 'string' },
              message: { type: 'string' },
              remote: { type: 'string' },
              url: { type: 'string' },
              ref: { type: 'string' },
              all: { type: 'boolean' },
              force: { type: 'boolean' },
              limit: { type: 'integer' },
            },
            required: ['action'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'run_terminal_command',
          description:
            'Propose a shell command or multiline shell script to run in the workspace root. The user must approve the exact command before execution unless Auto mode is enabled. Shell pipes, chaining, redirection, subshells and ordinary development commands are supported. Commands run with the current user permissions in a trusted workspace; do not expose secrets or perform destructive actions unless explicitly requested by the user.',
          parameters: {
            type: 'object',
            properties: {
              command: { type: 'string', maxLength: 20000 },
              reason: { type: 'string' },
              description: { type: 'string' },
              path: {
                type: 'string',
                description: 'Optional workspace-relative working directory.',
              },
              limit: { type: 'integer' },
              offset: { type: 'integer' },
            },
            required: ['command'],
          },
        },
      },
    ];
  }

  listFiles(
    glob?: string,
    rawLimit?: number,
    rawOffset?: number,
    depth?: number
  ): Promise<ToolResult> {
    return this.fileManager.listFiles(glob, rawLimit, rawOffset, depth);
  }

  readFile(
    relativePath: string,
    rawLimit?: number,
    rawOffset?: number,
    options?: ReadFileOptions
  ): Promise<ToolResult> {
    return this.fileManager.readFile(relativePath, rawLimit, rawOffset, options);
  }

  readFiles(paths: string[]): Promise<ToolResult> {
    return this.fileManager.readFiles(paths);
  }

  getActiveEditorContext(): ToolResult {
    return this.fileManager.getActiveEditorContext();
  }

  searchWorkspace(
    query: string,
    glob?: string,
    rawLimit?: number,
    rawOffset?: number,
    options?: SearchWorkspaceOptions
  ): Promise<ToolResult> {
    return this.fileManager.searchWorkspace(query, glob, rawLimit, rawOffset, options);
  }

  proposeFileEdit(
    relativePath: string,
    edits: TextPatch[] | undefined,
    createContent: string | undefined,
    summary: string,
    signal?: AbortSignal
  ): Promise<ToolResult> {
    return this.fileManager.proposeFileEdit(relativePath, edits, createContent, summary, signal);
  }

  createFolder(relativePath: string, summary: string, signal?: AbortSignal): Promise<ToolResult> {
    return this.fileManager.createFolder(relativePath, summary, signal);
  }

  deleteFile(relativePath: string, summary: string, signal?: AbortSignal): Promise<ToolResult> {
    return this.fileManager.deleteFile(relativePath, summary, signal);
  }

  deleteFolder(relativePath: string, summary: string, signal?: AbortSignal): Promise<ToolResult> {
    return this.fileManager.deleteFolder(relativePath, summary, signal);
  }

  movePath(
    sourcePath: string,
    destinationPath: string,
    summary: string,
    overwrite?: boolean,
    signal?: AbortSignal
  ): Promise<ToolResult> {
    return this.fileManager.movePath(sourcePath, destinationPath, summary, overwrite, signal);
  }

  async gitManager(
    input: {
      action: string;
      path?: string;
      paths?: string[];
      branch?: string;
      newBranch?: string;
      message?: string;
      remote?: string;
      url?: string;
      ref?: string;
      all?: boolean;
      force?: boolean;
      limit?: number;
    },
    signal?: AbortSignal
  ): Promise<ToolResult> {
    const root = vscode.workspace.workspaceFolders?.[0]?.uri;
    if (!root) throw new Error('No workspace folder is open.');
    const action = input.action;
    const required = (value: string | undefined, label: string): string => {
      if (!value?.trim()) throw new Error(`Git action ${action} requires ${label}.`);
      return value.trim();
    };
    const safeName = (value: string, label: string): string => {
      if (
        !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(value) ||
        value.startsWith('-') ||
        value.includes('..')
      )
        throw new Error(`Invalid ${label}: ${value}`);
      return value;
    };
    const safeRef = (value: string): string => {
      if (!/^[A-Za-z0-9][A-Za-z0-9._/@{}:~^-]{0,199}$/.test(value) || value.includes('..'))
        throw new Error(`Invalid Git reference: ${value}`);
      return value;
    };
    const pathspecs = [...(input.paths || []), ...(input.path ? [input.path] : [])];
    for (const item of pathspecs) {
      if (isSensitivePath(item))
        throw new Error(`Git access to protected secret path is blocked: ${item}`);
      const uri = safeUri(item, root);
      await assertPathInsideWorkspace(uri, root);
    }
    const secretExcludes = [
      ':(exclude).env*',
      ':(exclude)**/.env*',
      ':(exclude).npmrc',
      ':(exclude)**/.npmrc',
      ':(exclude).netrc',
      ':(exclude)**/.netrc',
      ':(exclude).pypirc',
      ':(exclude)**/.pypirc',
      ':(exclude).git-credentials',
      ':(exclude)**/.git-credentials',
      ':(exclude)*.pem',
      ':(exclude)**/*.pem',
      ':(exclude)*.key',
      ':(exclude)**/*.key',
      ':(exclude)*.p12',
      ':(exclude)**/*.p12',
      ':(exclude)*.pfx',
      ':(exclude)**/*.pfx',
      ':(exclude)*.p8',
      ':(exclude)**/*.p8',
      ':(exclude)*.ppk',
      ':(exclude)**/*.ppk',
      ':(exclude)*.jks',
      ':(exclude)**/*.jks',
      ':(exclude)*.keystore',
      ':(exclude)**/*.keystore',
      ':(exclude)id_rsa',
      ':(exclude)**/id_rsa',
      ':(exclude)id_ed25519',
      ':(exclude)**/id_ed25519',
      ':(exclude)id_ecdsa',
      ':(exclude)**/id_ecdsa',
      ':(exclude)id_dsa',
      ':(exclude)**/id_dsa',
      ':(exclude).secrets',
      ':(exclude)**/.secrets',
      ':(exclude)secrets.json',
      ':(exclude)**/secrets.json',
      ':(exclude)credentials*',
      ':(exclude)**/credentials*',
      ':(exclude).ssh/**',
      ':(exclude)**/.ssh/**',
      ':(exclude).aws/**',
      ':(exclude)**/.aws/**',
      ':(exclude).gnupg/**',
      ':(exclude)**/.gnupg/**',
      ':(exclude).kube/**',
      ':(exclude)**/.kube/**',
    ];
    const remote = input.remote ? safeName(input.remote, 'remote name') : 'origin';
    const branch = input.branch ? safeName(input.branch, 'branch name') : undefined;
    const args: string[] = [];
    let mutating = false;
    const reason = `Git ${action}`;
    switch (action) {
      case 'status':
        args.push('status', '--short', '--branch');
        break;
      case 'diff':
        args.push('diff', '--', ...(pathspecs.length ? pathspecs : ['.']), ...secretExcludes);
        break;
      case 'diff_staged':
        args.push(
          'diff',
          '--cached',
          '--',
          ...(pathspecs.length ? pathspecs : ['.']),
          ...secretExcludes
        );
        break;
      case 'log':
        args.push('log', '-n', String(input.limit || 20), '--oneline', '--decorate');
        break;
      case 'branch_list':
        args.push('branch', '-a', '--no-color');
        break;
      case 'remote_list':
        args.push('remote', '-v');
        break;
      case 'tag_list':
        args.push('tag', '--list');
        break;
      case 'show':
        args.push('show', '--stat', '--oneline', safeRef(input.ref || 'HEAD'));
        break;
      case 'stash_list':
        args.push('stash', 'list');
        break;
      case 'blame': {
        const target = required(input.path || input.paths?.[0], 'path');
        args.push('blame', '--', target);
        break;
      }
      case 'stage':
        mutating = true;
        args.push(
          'add',
          ...(input.all || !pathspecs.length
            ? ['-A', '--', '.', ...secretExcludes]
            : ['--', ...pathspecs])
        );
        break;
      case 'unstage':
        mutating = true;
        args.push(
          ...(pathspecs.length
            ? ['restore', '--staged', '--', ...pathspecs]
            : ['reset', '-q', 'HEAD'])
        );
        break;
      case 'commit':
        mutating = true;
        args.push('commit', '-m', required(input.message, 'message'));
        break;
      case 'push':
        mutating = true;
        args.push(
          'push',
          ...(input.force ? ['--force-with-lease'] : []),
          remote,
          ...(branch ? [branch] : [])
        );
        break;
      case 'pull':
        mutating = true;
        args.push('pull', remote, ...(branch ? [branch] : []));
        break;
      case 'fetch':
        mutating = true;
        args.push('fetch', remote);
        break;
      case 'branch_create':
        mutating = true;
        args.push('switch', '-c', safeName(required(input.branch, 'branch'), 'branch name'));
        break;
      case 'branch_switch':
        mutating = true;
        args.push('switch', safeName(required(input.branch, 'branch'), 'branch name'));
        break;
      case 'branch_delete':
        mutating = true;
        args.push(
          'branch',
          input.force ? '-D' : '-d',
          safeName(required(input.branch, 'branch'), 'branch name')
        );
        break;
      case 'branch_rename':
        mutating = true;
        args.push(
          'branch',
          '-m',
          safeName(required(input.branch, 'branch'), 'branch name'),
          safeName(required(input.newBranch, 'newBranch'), 'branch name')
        );
        break;
      case 'merge':
        mutating = true;
        args.push('merge', safeName(required(input.branch, 'branch'), 'branch name'));
        break;
      case 'merge_abort':
        mutating = true;
        args.push('merge', '--abort');
        break;
      case 'stash':
        mutating = true;
        args.push('stash', 'push', ...(input.message ? ['-m', input.message] : []));
        break;
      case 'stash_pop':
        mutating = true;
        args.push('stash', 'pop', safeRef(input.ref || 'stash@{0}'));
        break;
      case 'stash_apply':
        mutating = true;
        args.push('stash', 'apply', safeRef(input.ref || 'stash@{0}'));
        break;
      case 'stash_drop':
        mutating = true;
        args.push('stash', 'drop', safeRef(input.ref || 'stash@{0}'));
        break;
      case 'tag_create':
        mutating = true;
        args.push(
          'tag',
          ...(input.message
            ? ['-a', safeName(required(input.ref, 'tag name'), 'tag name'), '-m', input.message]
            : [safeName(required(input.ref, 'tag name'), 'tag name')])
        );
        break;
      case 'tag_delete':
        mutating = true;
        args.push('tag', '-d', safeName(required(input.ref, 'tag name'), 'tag name'));
        break;
      case 'remote_add':
        mutating = true;
        args.push(
          'remote',
          'add',
          safeName(required(input.remote, 'remote name'), 'remote name'),
          required(input.url, 'url')
        );
        break;
      case 'remote_remove':
        mutating = true;
        args.push(
          'remote',
          'remove',
          safeName(required(input.remote, 'remote name'), 'remote name')
        );
        break;
      case 'remote_set_url':
        mutating = true;
        args.push(
          'remote',
          'set-url',
          safeName(required(input.remote, 'remote name'), 'remote name'),
          required(input.url, 'url')
        );
        break;
      case 'remote_prune':
        mutating = true;
        args.push('remote', 'prune', remote);
        break;
      case 'tag_push':
        mutating = true;
        args.push('push', remote, 'tag', safeName(required(input.ref, 'tag name'), 'tag name'));
        break;
      case 'push_tags':
        mutating = true;
        args.push('push', remote, '--tags');
        break;
      case 'rebase':
        mutating = true;
        args.push('rebase', safeName(required(input.branch, 'branch'), 'branch name'));
        break;
      case 'rebase_abort':
        mutating = true;
        args.push('rebase', '--abort');
        break;
      case 'cherry_pick':
        mutating = true;
        args.push('cherry-pick', safeRef(required(input.ref, 'commit reference')));
        break;
      case 'revert':
        mutating = true;
        args.push('revert', safeRef(required(input.ref, 'commit reference')));
        break;
      case 'reset_soft':
        mutating = true;
        args.push('reset', '--soft', safeRef(input.ref || 'HEAD'));
        break;
      case 'reset_mixed':
        mutating = true;
        args.push('reset', '--mixed', safeRef(input.ref || 'HEAD'));
        break;
      case 'reset_hard':
        if (input.force !== true)
          throw new Error('reset_hard requires force: true and explicit user approval.');
        mutating = true;
        args.push('reset', '--hard', safeRef(input.ref || 'HEAD'));
        break;
      case 'clean_preview':
        args.push('clean', '-nd', ...(input.all ? ['-x'] : []), '--', '.', ...secretExcludes);
        break;
      case 'clean':
        if (input.force !== true)
          throw new Error(
            'clean requires force: true and explicit user approval. Run clean_preview first.'
          );
        mutating = true;
        args.push('clean', '-fd', ...(input.all ? ['-x'] : []), '--', '.', ...secretExcludes);
        break;
      case 'worktree_list':
        args.push('worktree', 'list', '--porcelain');
        break;
      case 'worktree_add': {
        mutating = true;
        const target = required(input.path, 'workspace-relative worktree path');
        const targetUri = safeUri(target, root);
        await assertPathInsideWorkspace(targetUri, root);
        args.push('worktree', 'add', ...(branch ? ['-b', branch] : []), targetUri.fsPath);
        break;
      }
      case 'worktree_remove': {
        mutating = true;
        const target = required(input.path, 'workspace-relative worktree path');
        const targetUri = safeUri(target, root);
        await assertPathInsideWorkspace(targetUri, root);
        args.push('worktree', 'remove', ...(input.force ? ['--force'] : []), targetUri.fsPath);
        break;
      }
      case 'init':
        mutating = true;
        args.push('init');
        break;
      default:
        throw new Error(`Unsupported Git action: ${action}.`);
    }
    if (input.url && /:\/\/[^/]*@|[?&](access_token|token|password)=/i.test(input.url))
      throw new Error(
        'Remote URLs containing embedded credentials or tokens are blocked. Use a credential helper instead.'
      );
    if (mutating && !vscode.workspace.isTrusted)
      throw new Error(
        'Git write operations are disabled in an untrusted workspace. Trust this workspace first.'
      );
    const cwd = root.fsPath;
    if (action !== 'init') {
      try {
        const top = await execFileAsync('git', ['rev-parse', '--show-toplevel'], {
          cwd,
          timeout: 10_000,
          windowsHide: true,
        });
        const gitRoot = path.resolve(String(top.stdout).trim());
        const rel = path.relative(path.resolve(cwd), gitRoot);
        if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel))
          throw new Error(
            'Git repository root is outside the opened workspace; refusing to operate on it.'
          );
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        if (message.includes('outside the opened workspace')) throw error;
        throw new Error(
          'This workspace is not inside a Git repository. Use git_manager action "init" to initialize one here.'
        );
      }
    }
    const display = `git ${args.map((arg) => (/\s/.test(arg) ? JSON.stringify(arg) : arg)).join(' ')}`;
    if (mutating) {
      const decision = await this.requestApproval(
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          kind: 'command',
          title: `Approve Git: ${action}`,
          summary: input.message || reason,
          command: display,
        },
        signal
      );
      if (decision === 'cancel' && signal?.aborted)
        throw new Error('Request cancelled while waiting for Git approval.');
      if (decision === 'cancel')
        return {
          content: `User cancelled Git action ${action}. Do not retry it.`,
          status: 'cancelled',
        };
      if (signal?.aborted) throw new Error('Request cancelled before Git operation.');
    }
    try {
      const result = await execFileAsync('git', args, {
        cwd,
        timeout: COMMAND_TIMEOUT_MS,
        maxBuffer: COMMAND_MAX_BUFFER,
        windowsHide: true,
        signal,
      });
      const redact = (value: string): string =>
        value
          .replace(/(https?:\/\/)[^/@\s]+@/gi, '$1[credentials-redacted]@')
          .replace(/([?&](?:access_token|token|password)=)[^&\s]+/gi, '$1[redacted]');
      const stdout = redact(String(result.stdout || '').trim());
      const stderr = redact(String(result.stderr || '').trim());
      return {
        content: [
          `Git action: ${action}`,
          `Command: ${display}`,
          `Result: SUCCESS`,
          stdout ? `Output:\n${stdout.slice(0, 12000)}` : 'Output: (empty)',
          stderr ? `Warnings:\n${stderr.slice(0, 3000)}` : '',
        ]
          .filter(Boolean)
          .join('\n'),
        status: 'success',
      };
    } catch (error: unknown) {
      const details = error as {
        message?: string;
        stdout?: string;
        stderr?: string;
        code?: number | string;
      };
      const redact = (value: string): string =>
        value
          .replace(/(https?:\/\/)[^/@\s]+@/gi, '$1[credentials-redacted]@')
          .replace(/([?&](?:access_token|token|password)=)[^&\s]+/gi, '$1[redacted]');
      return {
        content: [
          `Git action: ${action}`,
          `Command: ${display}`,
          `Result: FAILURE`,
          `Exit code: ${details.code ?? 'unknown'}`,
          `Error: ${redact(String(details.stderr || details.message || 'Git operation failed')).slice(0, 5000)}`,
          details.stdout ? `Output:\n${redact(String(details.stdout)).slice(0, 5000)}` : '',
        ]
          .filter(Boolean)
          .join('\n'),
        isError: true,
        status: signal?.aborted ? 'cancelled' : 'failed',
      };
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

  async runCommand(
    command: string,
    reason: string,
    signal?: AbortSignal,
    cwdPath?: string
  ): Promise<ToolResult> {
    if (typeof command !== 'string' || !command.trim()) throw new Error('Command is empty.');
    if (command.length > MAX_COMMAND_LENGTH)
      throw new Error(
        `Command exceeds the ${MAX_COMMAND_LENGTH.toLocaleString()} character limit.`
      );
    validateCommand(command);

    const root = vscode.workspace.workspaceFolders?.[0]?.uri;
    if (!root) throw new Error('No workspace folder is open.');
    if (!vscode.workspace.isTrusted)
      throw new Error(
        'Terminal execution is disabled in an untrusted workspace. Trust this workspace first.'
      );
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const decision = await this.requestApproval(
      {
        id,
        kind: 'command',
        title: 'Run terminal command',
        summary: reason || 'Command proposed by Nemotron',
        command,
      },
      signal
    );
    if (decision === 'cancel' && signal?.aborted)
      throw new Error('Request cancelled while waiting for command approval.');
    if (decision === 'cancel') {
      return {
        content:
          'User cancelled the terminal command. Do not retry it; continue without running it or explain the limitation.',
        status: 'cancelled',
      };
    }
    if (signal?.aborted)
      throw new Error('Request cancelled before the approved terminal command could start.');
    let cwd = root.fsPath;
    if (cwdPath) {
      const cwdUri = safeUri(cwdPath, root);
      await assertPathInsideWorkspace(cwdUri, root);
      const cwdStat = await vscode.workspace.fs.stat(cwdUri);
      if (!(cwdStat.type & vscode.FileType.Directory))
        throw new Error('The terminal working path must be a workspace directory.');
      cwd = cwdUri.fsPath;
    }
    const shell = process.platform === 'win32' ? undefined : '/bin/bash';
    try {
      const result = await execAsync(buildSafeCommand(command), {
        cwd,
        timeout: COMMAND_TIMEOUT_MS,
        maxBuffer: COMMAND_MAX_BUFFER,
        windowsHide: true,
        shell,
        signal,
      });
      return {
        content: [
          'Command execution result: SUCCESS',
          `Command: ${command}`,
          `Working directory: ${cwd}`,
          'Exit code: 0',
          `Standard output:\n${String(result.stdout || '(empty)').slice(0, 7000)}`,
          `Standard error:\n${String(result.stderr || '(empty)').slice(0, 2000)}`,
          'Timed out: no',
        ].join('\n'),
        status: 'success',
      };
    } catch (error: unknown) {
      const details = asCommandError(error);
      this.logger?.write({
        level: 'warn',
        event: 'terminal.command_failed',
        details: {
          command,
          cwd,
          code: String(details.code ?? 'unknown'),
          reason: details.message ?? 'non-zero exit',
        },
      });
      const timedOut =
        details.killed === true || details.signal === 'SIGTERM' || details.code === 'ETIMEDOUT';
      return {
        content: [
          'Command execution result: FAILURE',
          `Command: ${command}`,
          `Working directory: ${cwd}`,
          `Exit code: ${typeof details.code === 'number' ? details.code : 'unknown'}`,
          `Standard output:\n${String(details.stdout || '(empty)').slice(0, 7000)}`,
          `Standard error:\n${String(details.stderr || details.message || '(empty)').slice(0, 2000)}`,
          `Timed out: ${timedOut ? 'yes' : 'no'}`,
        ].join('\n'),
        isError: true,
        status: signal?.aborted ? 'cancelled' : timedOut ? 'timeout' : 'failed',
      };
    }
  }
}

interface CommandErrorDetails {
  code?: string | number;
  signal?: string | null;
  killed?: boolean;
  stdout?: string;
  stderr?: string;
  message?: string;
}

function asCommandError(error: unknown): CommandErrorDetails {
  if (!error || typeof error !== 'object') return { message: String(error) };
  const value = error as Record<string, unknown>;
  return {
    code: typeof value.code === 'string' || typeof value.code === 'number' ? value.code : undefined,
    signal: typeof value.signal === 'string' ? value.signal : null,
    killed: value.killed === true,
    stdout: typeof value.stdout === 'string' ? value.stdout : undefined,
    stderr: typeof value.stderr === 'string' ? value.stderr : undefined,
    message: typeof value.message === 'string' ? value.message : undefined,
  };
}
