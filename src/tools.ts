import * as path from 'node:path';
import * as child_process from 'node:child_process';
import * as http from 'node:http';
import * as https from 'node:https';
import { promisify } from 'node:util';
import * as vscode from 'vscode';
import {
  isSensitivePath,
  safeUri,
  assertPathInsideWorkspace,
  validateCommand,
  buildSafeCommand,
  isHighRiskCommand,
} from './security';
import {
  MAX_COMMAND_LENGTH,
  COMMAND_TIMEOUT_MS,
  COMMAND_MAX_BUFFER,
  DEFAULT_SEARXNG_PORT,
  DEFAULT_FETCH_MAX_BYTES,
  FETCH_BLOCKED_EXTENSIONS,
  FETCH_BLOCKED_MIME_TYPES,
} from './config';
import type { TextPatch } from './patchEngine';
import type { AgentLogger } from './logger';
import { FileManager, ReadFileOptions, SearchWorkspaceOptions } from './fileManager';
import { SearxngManager } from './searxngManager';
import { recordTerminalOutput } from './context';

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

export type AskQuestionHandler = (
  payload: {
    id: string;
    question: string;
    options: string[];
    multiSelect: boolean;
    allowCustom: boolean;
  },
  signal?: AbortSignal
) => Promise<{ answers: string[]; customText?: string; cancelled?: boolean }>;

export interface EditProgress {
  id: string;
  path: string;
  stage: 'preparing' | 'staging' | 'applying' | 'saving' | 'verifying' | 'completed' | 'failed';
  current: number;
  total: number;
  message: string;
}

export interface WorkspaceMemoryHandler {
  list(): string[];
  remember(fact: string): boolean;
  forget(fact: string): boolean;
  clear(): void;
}

export interface ToolRuntimeConfig {
  searxngPort?: number;
  webSearchEnabled?: boolean;
  fetchMaxBytes?: number;
  memoryEnabled?: boolean;
  terminalExecutionMode?: 'background' | 'vscode';
  shellIntegrationTimeout?: number;
  aggressiveTerminalReuse?: boolean;
  defaultTerminalProfile?: string;
  backgroundEdit?: boolean;
  featureTips?: boolean;
  checkpointsEnabled?: boolean;
  hooksEnabled?: boolean;
  agentMode?: 'act' | 'plan';
}

const PLAN_MODE_BLOCKED_TOOLS = new Set([
  'propose_file_edit',
  'create_folder',
  'delete_file',
  'delete_folder',
  'move_path',
  'run_terminal_command',
  'memory_manager',
]);

export class ToolRegistry {
  private readonly askApproval: AskApproval;
  private readonly fileManager: FileManager;
  private readonly getConfig: () => ToolRuntimeConfig;
  private readonly searxngManager: SearxngManager;

  constructor(
    askApproval: AskApproval,
    onEditProgress?: (progress: EditProgress) => void,
    private readonly logger?: AgentLogger,
    private readonly isAutoMode: () => boolean = () => false,
    config?: ToolRuntimeConfig | (() => ToolRuntimeConfig),
    searxngManager?: SearxngManager,
    private readonly onToolOutput?: (id: string, chunk: string) => void,
    private readonly askQuestionHandler?: AskQuestionHandler,
    private readonly memoryHandler?: WorkspaceMemoryHandler
  ) {
    this.askApproval = askApproval;
    this.fileManager = new FileManager(
      (payload, signal) => this.requestApproval(payload, signal),
      onEditProgress,
      logger,
      isAutoMode,
      () => this.getConfig().backgroundEdit !== false
    );
    this.getConfig = typeof config === 'function' ? config : () => config ?? {};
    this.searxngManager = searxngManager ?? new SearxngManager(undefined, logger);
  }

  toolDefinitions(): Array<{
    type: string;
    function: { name: string; description: string; parameters: object };
  }> {
    const tools = [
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
              timeout: {
                type: 'integer',
                description: 'Optional timeout in seconds (1-600) or milliseconds (up to 600000).',
              },
              limit: { type: 'integer' },
              offset: { type: 'integer' },
            },
            required: ['command'],
          },
        },
      },
      ...(this.getConfig().webSearchEnabled
        ? [
            {
              type: 'function',
              function: {
                name: 'websearch',
                description:
                  'Search the web using the managed local SearXNG instance (auto-started when nemotronAgent.webSearchEnabled is enabled). Returns direct answers, infoboxes, and ranked search results with titles, URLs, snippets, dates, and engines.',
                parameters: {
                  type: 'object',
                  properties: {
                    query: {
                      type: 'string',
                      description:
                        'The search query (supports SearXNG syntax such as site:, !engine, or :lang).',
                    },
                    categories: {
                      type: 'string',
                      description:
                        'Optional comma-separated SearXNG categories (e.g. general, it, science, news, q&a, packages, repos).',
                    },
                    engines: {
                      type: 'string',
                      description:
                        'Optional comma-separated engine names (e.g. google, duckduckgo, github, stackoverflow, wikipedia, npm, pypi, arxiv).',
                    },
                    language: {
                      type: 'string',
                      description: 'Optional locale/language tag (e.g. en, en-US, auto, all).',
                    },
                    timeRange: {
                      type: 'string',
                      enum: ['day', 'week', 'month', 'year'],
                      description: 'Optional recency filter: day, week, month, or year.',
                    },
                    page: {
                      type: 'integer',
                      description: 'Optional 1-based result page number (1-20).',
                    },
                    safeSearch: {
                      type: 'integer',
                      description: 'Optional SafeSearch level: 0 (off), 1 (moderate), or 2 (strict).',
                    },
                    limit: {
                      type: 'integer',
                      description: 'Maximum number of results to return (default 10, max 50).',
                    },
                  },
                  required: ['query'],
                },
              },
            },
            {
              type: 'function',
              function: {
                name: 'websearch_health',
                description:
                  'Check if the local SearXNG instance is running and reachable.',
                parameters: {
                  type: 'object',
                  properties: {
                    verbose: {
                      type: 'boolean',
                      description: 'Optional; include port and status details.',
                    },
                  },
                  required: [],
                },
              },
            },
          ]
        : []),
      {
        type: 'function',
        function: {
          name: 'fetch_public_url',
          description:
            'Fetch the contents of a public HTTP(S) URL and return the response body as text. Only public (non-private, non-localhost) URLs are allowed. Output is truncated to the configured fetchMaxBytes limit.',
          parameters: {
            type: 'object',
            properties: {
              url: {
                type: 'string',
                description: 'The public HTTP(S) URL to fetch.',
              },
              maxBytes: {
                type: 'integer',
                description:
                  'Optional maximum bytes to return (overrides nemotronAgent.fetchMaxBytes for this call).',
              },
            },
            required: ['url'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'ask_question',
          description:
            'Ask the user a structured clarifying question with selectable options before proceeding. Pauses until the user answers or cancels.',
          parameters: {
            type: 'object',
            properties: {
              question: {
                type: 'string',
                description: 'Clear, concise question for the user.',
              },
              options: {
                type: 'array',
                items: { type: 'string' },
                minItems: 2,
                maxItems: 8,
                description: 'Selectable answer options.',
              },
              multiSelect: {
                type: 'boolean',
                description: 'Allow selecting multiple options (default false).',
              },
              allowCustom: {
                type: 'boolean',
                description: 'Allow a custom free-text response (default true).',
              },
            },
            required: ['question', 'options'],
          },
        },
      },
      ...(this.getConfig().memoryEnabled && this.memoryHandler
        ? [
            {
              type: 'function',
              function: {
                name: 'memory_manager',
                description:
                  'Manage persistent workspace memory facts across chat sessions. Use remember to save durable user preferences or project conventions, list to inspect them, forget to remove one, or clear to reset.',
                parameters: {
                  type: 'object',
                  properties: {
                    action: {
                      type: 'string',
                      enum: ['list', 'remember', 'forget', 'clear'],
                      description: 'Memory operation to perform.',
                    },
                    fact: {
                      type: 'string',
                      description: 'Concise fact to remember or forget (required for remember/forget).',
                    },
                  },
                  required: ['action'],
                },
              },
            },
          ]
        : []),
    ];
    if (this.getConfig().agentMode === 'plan') {
      return tools.filter((t) => !PLAN_MODE_BLOCKED_TOOLS.has(t.function.name));
    }
    return tools;
  }

  memoryManager(args: { action: 'list' | 'remember' | 'forget' | 'clear'; fact?: string }): ToolResult {
    if (!this.getConfig().memoryEnabled || !this.memoryHandler) {
      return {
        content: 'Workspace memory is disabled in settings.',
        status: 'failed',
      };
    }
    switch (args.action) {
      case 'list': {
        const facts = this.memoryHandler.list();
        return {
          content: facts.length
            ? `Saved workspace memory facts (${facts.length}):\n${facts.map((f, i) => `${i + 1}. ${f}`).join('\n')}`
            : 'No workspace memory facts saved yet.',
          status: 'success',
        };
      }
      case 'remember': {
        const added = this.memoryHandler.remember(args.fact || '');
        return {
          content: added
            ? `Saved memory fact: "${args.fact}"`
            : `Memory fact already saved or empty: "${args.fact}"`,
          status: 'success',
        };
      }
      case 'forget': {
        const removed = this.memoryHandler.forget(args.fact || '');
        return {
          content: removed
            ? `Removed memory fact matching: "${args.fact}"`
            : `No saved memory fact matched: "${args.fact}"`,
          status: 'success',
        };
      }
      case 'clear': {
        this.memoryHandler.clear();
        return { content: 'Cleared all saved workspace memory facts.', status: 'success' };
      }
    }
  }

  async askQuestion(
    args: { question: string; options: string[]; multiSelect?: boolean; allowCustom?: boolean },
    signal?: AbortSignal
  ): Promise<ToolResult> {
    if (!this.askQuestionHandler) {
      return {
        content: 'Interactive question prompt is unavailable in this context.',
        isError: true,
        status: 'unsupported',
      };
    }
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const response = await this.askQuestionHandler(
      {
        id,
        question: args.question,
        options: args.options,
        multiSelect: args.multiSelect === true,
        allowCustom: args.allowCustom !== false,
      },
      signal
    );
    if (response.cancelled) {
      return {
        content: 'User skipped/cancelled the clarifying question.',
        status: 'cancelled',
      };
    }
    const chosen = [...response.answers];
    if (response.customText?.trim()) {
      chosen.push(`Other: ${response.customText.trim()}`);
    }
    if (chosen.length === 0) {
      return {
        content: 'User submitted no selection.',
        status: 'cancelled',
      };
    }
    return {
      content: `User answered "${args.question}":\n${chosen.map((item) => `- ${item}`).join('\n')}`,
      status: 'success',
    };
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
    if (
      this.isAutoMode() &&
      !(payload.kind === 'command' && payload.command && isHighRiskCommand(payload.command))
    ) {
      return Promise.resolve('allowOnce');
    }
    return this.askApproval(payload, signal);
  }

  async runCommand(
    command: string,
    reason: string,
    signal?: AbortSignal,
    cwdPath?: string,
    toolCallId?: string,
    timeoutMs?: number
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
    const safeCommand = buildSafeCommand(command);
    const cfg = this.getConfig();
    if (cfg.terminalExecutionMode === 'vscode') {
      return this.runInVscodeTerminal(command, safeCommand, cwd, cfg, signal, toolCallId);
    }
    const shell = process.platform === 'win32' ? true : '/bin/bash';
    return new Promise<ToolResult>((resolve) => {
      let stdout = '';
      let stderr = '';
      let settled = false;
      let timedOut = false;

      const child = child_process.spawn(safeCommand, [], {
        cwd,
        shell,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      const killProcessTree = () => {
        if (process.platform === 'win32' && child.pid !== undefined) {
          child_process.spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
            stdio: 'ignore',
            windowsHide: true,
          });
        } else {
          child.kill('SIGTERM');
        }
      };

      const timeoutHandle = setTimeout(() => {
        timedOut = true;
        killProcessTree();
      }, timeoutMs ?? COMMAND_TIMEOUT_MS);

      const onAbort = () => {
        killProcessTree();
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      const appendChunk = (target: 'stdout' | 'stderr', raw: Buffer | string) => {
        const text = typeof raw === 'string' ? raw : raw.toString('utf8');
        if (!text) return;
        if (target === 'stdout') {
          if (stdout.length < COMMAND_MAX_BUFFER) {
            stdout += text.slice(0, COMMAND_MAX_BUFFER - stdout.length);
          }
        } else if (stderr.length < COMMAND_MAX_BUFFER) {
          stderr += text.slice(0, COMMAND_MAX_BUFFER - stderr.length);
        }
        if (toolCallId) {
          this.onToolOutput?.(toolCallId, text);
        }
      };

      child.stdout?.on('data', (chunk: Buffer) => appendChunk('stdout', chunk));
      child.stderr?.on('data', (chunk: Buffer) => appendChunk('stderr', chunk));

      const finish = (code: number | null, errMessage?: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutHandle);
        signal?.removeEventListener('abort', onAbort);
        recordTerminalOutput('Nemotron Agent', command, [stdout, stderr].filter(Boolean).join('\n'));

        if (code === 0 && !timedOut && !signal?.aborted) {
          resolve({
            content: [
              'Command execution result: SUCCESS',
              `Command: ${command}`,
              `Working directory: ${cwd}`,
              'Exit code: 0',
              `Standard output:\n${(stdout || '(empty)').slice(0, 7000)}`,
              `Standard error:\n${(stderr || '(empty)').slice(0, 2000)}`,
              'Timed out: no',
            ].join('\n'),
            status: 'success',
          });
          return;
        }

        this.logger?.write({
          level: 'warn',
          event: 'terminal.command_failed',
          details: {
            command,
            cwd,
            code: String(code ?? 'unknown'),
            reason: errMessage ?? (timedOut ? 'timed out' : 'non-zero exit'),
          },
        });
        resolve({
          content: [
            'Command execution result: FAILURE',
            `Command: ${command}`,
            `Working directory: ${cwd}`,
            `Exit code: ${typeof code === 'number' ? code : 'unknown'}`,
            `Standard output:\n${(stdout || '(empty)').slice(0, 7000)}`,
            `Standard error:\n${(stderr || errMessage || '(empty)').slice(0, 2000)}`,
            `Timed out: ${timedOut ? 'yes' : 'no'}`,
          ].join('\n'),
          isError: true,
          status: signal?.aborted ? 'cancelled' : timedOut ? 'timeout' : 'failed',
        });
      };

      child.once('error', (err) => finish(null, err.message));
      child.once('close', (code) => finish(code));
    });
  }

  private resolveShellPath(profile?: string): string | undefined {
    switch (profile) {
      case 'PowerShell 7':
        return process.platform === 'win32' ? 'pwsh.exe' : 'pwsh';
      case 'Windows PowerShell':
        return process.platform === 'win32' ? 'powershell.exe' : undefined;
      case 'Command Prompt':
        return process.platform === 'win32' ? 'cmd.exe' : undefined;
      case 'WSL Bash':
        return process.platform === 'win32' ? 'wsl.exe' : undefined;
      case 'Git Bash':
        return process.platform === 'win32' ? 'C:\\Program Files\\Git\\bin\\bash.exe' : 'bash';
      default:
        return undefined;
    }
  }

  private async runInVscodeTerminal(
    rawCommand: string,
    safeCommand: string,
    cwd: string,
    cfg: ToolRuntimeConfig,
    signal?: AbortSignal,
    toolCallId?: string
  ): Promise<ToolResult> {
    const shellPath = this.resolveShellPath(cfg.defaultTerminalProfile);
    let terminal: vscode.Terminal | undefined;
    if (cfg.aggressiveTerminalReuse) {
      terminal =
        vscode.window.terminals.find((t) => t.name === 'Nemotron Agent') ??
        vscode.window.terminals[0];
    } else {
      terminal = vscode.window.terminals.find((t) => t.name === 'Nemotron Agent');
    }
    if (!terminal) {
      terminal = vscode.window.createTerminal({
        name: 'Nemotron Agent',
        cwd,
        ...(shellPath ? { shellPath } : {}),
      });
    }
    terminal.show(true);

    const waitMs = Math.max(2, cfg.shellIntegrationTimeout ?? 10) * 1000;
    if (!terminal.shellIntegration) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          disposable.dispose();
          resolve();
        }, waitMs);
        const disposable = vscode.window.onDidChangeTerminalShellIntegration((e) => {
          if (e.terminal === terminal && e.shellIntegration) {
            clearTimeout(timer);
            disposable.dispose();
            resolve();
          }
        });
      });
    }

    if (!terminal.shellIntegration) {
      terminal.sendText(safeCommand, true);
      return {
        content: [
          'Command sent to VS Code integrated terminal (shell integration did not activate within timeout, so exit code/output could not be captured).',
          `Command: ${rawCommand}`,
          `Working directory: ${cwd}`,
        ].join('\n'),
        status: 'success',
      };
    }

    const execution = terminal.shellIntegration.executeCommand(safeCommand);
    let output = '';
    const streamTask = (async () => {
      try {
        for await (const chunk of execution.read()) {
          if (signal?.aborted) break;
          output += chunk;
          if (toolCallId) this.onToolOutput?.(toolCallId, chunk);
        }
      } catch {
        // Stream ended or terminal closed.
      }
    })();

    const exitCode = await new Promise<number | undefined>((resolve) => {
      const disposable = vscode.window.onDidEndTerminalShellExecution((event) => {
        if (event.execution === execution) {
          disposable.dispose();
          resolve(event.exitCode);
        }
      });
      const onAbort = () => {
        disposable.dispose();
        resolve(undefined);
      };
      signal?.addEventListener('abort', onAbort, { once: true });
    });

    await streamTask;
    recordTerminalOutput(terminal.name, rawCommand, output);
    const ok = exitCode === 0 || exitCode === undefined;
    return {
      content: [
        `Command execution result: ${ok ? 'SUCCESS' : 'FAILURE'}`,
        `Command: ${rawCommand}`,
        `Working directory: ${cwd}`,
        `Exit code: ${exitCode ?? 'unknown'}`,
        `Output:\n${(output || '(empty)').slice(0, 7000)}`,
      ].join('\n'),
      ...(ok ? {} : { isError: true }),
      status: signal?.aborted ? 'cancelled' : ok ? 'success' : 'failed',
    };
  }

  async webSearch(
    args: {
      query: string;
      categories?: string;
      engines?: string;
      language?: string;
      timeRange?: 'day' | 'week' | 'month' | 'year';
      page?: number;
      safeSearch?: 0 | 1 | 2;
      limit?: number;
    },
    signal?: AbortSignal
  ): Promise<ToolResult> {
    if (typeof args.query !== 'string' || !args.query.trim())
      throw new Error('websearch requires a non-empty query.');
    if (!signal) throw new Error('websearch requires an AbortSignal.');
    const cfg = this.getConfig();
    if (!cfg.webSearchEnabled) {
      return {
        content: [
          'Web search is disabled.',
          '',
          'To enable: turn on "Enable web search" in Nemotron Agent Settings (or set nemotronAgent.webSearchEnabled = true). The web search service will start automatically.',
        ].join('\n'),
        status: 'failed',
      };
    }
    const limit = args.limit === undefined ? 10 : Math.max(1, Math.min(50, args.limit));
    const searxngPort = cfg.searxngPort ?? DEFAULT_SEARXNG_PORT;

    try {
      const response = await this.searxngManager.search(
        searxngPort,
        {
          q: args.query,
          ...(args.categories ? { categories: args.categories } : {}),
          ...(args.engines ? { engines: args.engines } : {}),
          ...(args.language ? { language: args.language } : {}),
          ...(args.timeRange ? { timeRange: args.timeRange } : {}),
          ...(args.page !== undefined ? { page: args.page } : {}),
          ...(args.safeSearch !== undefined ? { safeSearch: args.safeSearch } : {}),
        },
        signal
      );

      const sections: string[] = [];

      if (response.corrections?.length) {
        sections.push(`Did you mean: ${response.corrections.join(', ')}`);
      }

      if (response.answers?.length) {
        const answers = response.answers
          .slice(0, 3)
          .map((a) => `- ${a.answer}${a.url ? ` (${a.url})` : ''}${a.engine ? ` [${a.engine}]` : ''}`);
        sections.push(`Direct answers:\n${answers.join('\n')}`);
      }

      if (response.infoboxes?.length) {
        const boxes = response.infoboxes
          .slice(0, 2)
          .map((b) => {
            const body = b.content ? `: ${b.content.slice(0, 300).replace(/\s+/g, ' ').trim()}` : '';
            return `- ${b.infobox}${body}`;
          });
        sections.push(`Infoboxes:\n${boxes.join('\n')}`);
      }

      const results = response.results;
      if (results.length > 0) {
        const lines = results.slice(0, limit).map((r, i) => {
          const title = r.title || '(no title)';
          const link = r.url || '';
          const snippet = r.content.slice(0, 300).replace(/\s+/g, ' ').trim();
          const engineList = r.engines?.length ? r.engines.join(', ') : r.engine;
          const engine = engineList ? ` [${engineList}]` : '';
          const date = r.publishedDate ? ` (${r.publishedDate.slice(0, 10)})` : '';
          return `${i + 1}. ${title}${date}${engine}\n   ${link}\n   ${snippet}`;
        });
        sections.push(lines.join('\n\n'));
      }

      if (sections.length === 0) {
        return { content: 'No search results found.', status: 'success' };
      }

      if (response.suggestions?.length && results.length < 3) {
        sections.push(`Related suggestions: ${response.suggestions.slice(0, 5).join(', ')}`);
      }

      const activePort = this.searxngManager.runningPort ?? searxngPort;
      return {
        content: `Web search results for "${args.query}" (http://127.0.0.1:${activePort}):\n\n${sections.join('\n\n')}`,
        status: 'success',
      };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        content: [
          `Web search failed: ${message}`,
          '',
          `Attempted to start/query the web search service at http://127.0.0.1:${searxngPort}.`,
          'Run: websearch_health to verify connectivity.',
        ].join('\n'),
        isError: true,
        status: 'failed',
      };
    }
  }

  async websearchHealth(
    _args: Record<string, never>,
    signal?: AbortSignal
  ): Promise<ToolResult> {
    const cfg = this.getConfig();
    if (!cfg.webSearchEnabled) {
      return {
        content: [
          'Web search is disabled.',
          'Enable with: nemotronAgent.webSearchEnabled = true',
          'Web search port: ' + (cfg.searxngPort ?? DEFAULT_SEARXNG_PORT),
        ].join('\n'),
        status: 'failed',
      };
    }
    const searxngPort = cfg.searxngPort ?? DEFAULT_SEARXNG_PORT;
    const searxngUrl = 'http://127.0.0.1:' + searxngPort;
    const healthy = await this.searxngManager.checkHealth(searxngPort, signal);
    if (healthy) {
      return {
        content: `Web search service is reachable at ${searxngUrl}\nHealth: OK`,
        status: 'success',
      };
    }
    return {
      content: `Web search service is not reachable at ${searxngUrl}`,
      isError: true,
      status: 'failed',
    };
  }

  async fetchPublicUrl(
    args: { url: string; maxBytes?: number },
    signal?: AbortSignal
  ): Promise<ToolResult> {
    if (typeof args.url !== 'string' || !args.url.trim())
      throw new Error('fetch_public_url requires a non-empty url.');
    let targetUrl: URL;
    try {
      targetUrl = new URL(args.url);
    } catch {
      throw new Error(`Invalid URL: ${args.url}`);
    }
    if (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') {
      throw new Error('Only http: and https: URLs are allowed.');
    }
    if (targetUrl.username || targetUrl.password) {
      throw new Error('URLs with embedded credentials are not allowed.');
    }
    if (isPrivateUrl(targetUrl)) {
      throw new Error('Private or local URLs are not allowed (SSRF protection).');
    }

    const maxBytes =
      args.maxBytes !== undefined
        ? Math.max(1024, Math.min(10_485_760, args.maxBytes))
        : this.getConfig().fetchMaxBytes ?? DEFAULT_FETCH_MAX_BYTES;

    const decision = await this.requestApproval(
      {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        kind: 'command',
        title: 'Fetch public URL',
        summary: `Fetch ${targetUrl.href}`,
        command: `GET ${targetUrl.href}`,
      },
      signal
    );
    if (decision === 'cancel') {
      return {
        content: 'User cancelled the URL fetch. Do not retry it.',
        status: 'cancelled',
      };
    }
    if (signal?.aborted) throw new Error('Request cancelled before URL fetch.');

    try {
      const result = await this.fetchUrlData(targetUrl.href, maxBytes, signal);

      // Block dangerous file extensions
      const ext = path.extname(targetUrl.pathname).toLowerCase();
      if (FETCH_BLOCKED_EXTENSIONS.includes(ext as (typeof FETCH_BLOCKED_EXTENSIONS)[number])) {
        return {
          content: `Blocked fetch of ${targetUrl.href}: file extension .${ext.slice(1)} is not allowed for security reasons.`,
          isError: true,
          status: 'failed',
        };
      }

      // Block dangerous MIME types
      const contentType = result.contentType?.toLowerCase() ?? '';
      if (FETCH_BLOCKED_MIME_TYPES.includes(contentType as (typeof FETCH_BLOCKED_MIME_TYPES)[number])) {
        return {
          content: `Blocked fetch of ${targetUrl.href}: MIME type ${contentType} is not allowed for security reasons.`,
          isError: true,
          status: 'failed',
        };
      }

      if (result.isBinary) {
        const truncated = result.data.length > maxBytes;
        const notice = truncated ? `\n\n[Binary truncated at ${maxBytes} bytes]` : '';
        return {
          content: `Fetched ${targetUrl.href} (binary, base64-encoded):\n\n${result.data.slice(0, maxBytes)}${notice}`,
          status: 'success',
        };
      }

      const truncated = result.data.length > maxBytes;
      const notice = truncated ? `\n\n[Response truncated at ${maxBytes} bytes]` : '';
      return {
        content: `Fetched ${targetUrl.href}:\n\n${result.data.slice(0, maxBytes)}${notice}`,
        status: 'success',
      };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      return { content: `Fetch failed: ${message}`, isError: true, status: 'failed' };
    }
  }

  private async fetchUrlData(
    href: string,
    maxBytes: number,
    signal?: AbortSignal
  ): Promise<{ contentType: string | undefined; isBinary: boolean; data: string }> {
    return new Promise((resolve, reject) => {
      const parsed = new URL(href);
      const mod = parsed.protocol === 'https:' ? https : http;
      const req = mod.get(
        href,
        {
          headers: {
            'User-Agent': 'Nemotron-Agent/1.0',
            Accept: 'application/json, text/html, */*',
          },
          signal,
        },
        (res) => {
          if (res.statusCode === undefined || res.statusCode < 200 || res.statusCode >= 400) {
            res.resume();
            reject(new Error(`HTTP ${res.statusCode ?? 'unknown'} for ${href}`));
            return;
          }
          const contentType = res.headers['content-type'] as string | undefined;
          const isBinary = isBinaryContentType(contentType);
          const chunks: Buffer[] = [];
          let total = 0;
          res.on('data', (chunk: Buffer) => {
            total += chunk.length;
            if (total > maxBytes) {
              res.resume();
              reject(new Error(`Response exceeds ${maxBytes} byte limit.`));
              return;
            }
            chunks.push(chunk);
          });
          res.on('end', () => {
            const buffer = Buffer.concat(chunks);
            try {
              if (isBinary) {
                resolve({
                  contentType,
                  isBinary: true,
                  data: buffer.toString('base64'),
                });
              } else {
                resolve({
                  contentType,
                  isBinary: false,
                  data: buffer.toString('utf-8'),
                });
              }
            } catch (error: unknown) {
              reject(
                new Error(
                  `Failed to decode response: ${
                    error instanceof Error ? error.message : String(error)
                  }`
                )
              );
            }
          });
          res.on('error', reject);
        }
      );
      req.on('error', reject);
      req.on('aborted', () => {
        req.destroy(new Error('Request aborted.'));
      });
    });
  }
}

function isPrivateUrl(parsed: URL): boolean {
  const hostname = parsed.hostname.toLowerCase();
  if (hostname === 'localhost' || hostname === 'localhost.localdomain') return true;
  if (hostname.endsWith('.local')) return true;

  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 0) return true;
    return false;
  }

  if (hostname === '::1' || hostname === '::ffff:127.0.0.1') return true;
  if (hostname.startsWith('fe80:')) return true;
  if (hostname.startsWith('fc') || hostname.startsWith('fd')) return true;

  return false;
}

function isBinaryContentType(contentType?: string): boolean {
  if (!contentType) return false;
  const lower = contentType.toLowerCase().split(';')[0].trim();

  // Text types are safe to return as text
  const textTypes = [
    'text/plain',
    'text/html',
    'text/css',
    'text/csv',
    'text/markdown',
    'application/json',
    'application/xml',
    'application/xhtml+xml',
    'application/javascript',
    'text/javascript',
  ];
  if (textTypes.includes(lower)) return false;

  // Explicit binary types
  const binaryTypes = [
    'image/',
    'audio/',
    'video/',
    'application/pdf',
    'application/zip',
    'application/gzip',
    'application/x-tar',
    'application/x-7z-compressed',
    'application/x-rar-compressed',
    'application/x-bzip2',
    'application/x-bzip',
    'application/x-iso9660-image',
    'application/vnd.',
    'application/octet-stream',
  ];
  return binaryTypes.some((prefix) => lower.startsWith(prefix));
}
