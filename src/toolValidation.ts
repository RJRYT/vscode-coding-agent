import {
  MAX_PATCH_TEXT_CHARS,
  MAX_PATCH_TOTAL_CHARS,
  MAX_CREATE_CONTENT_CHARS,
  MAX_COMMAND_LENGTH,
} from './limits';

export type ToolName =
  | 'list_workspace_files'
  | 'read_file'
  | 'read_files'
  | 'get_active_editor_context'
  | 'search_workspace'
  | 'propose_file_edit'
  | 'create_folder'
  | 'delete_file'
  | 'delete_folder'
  | 'move_path'
  | 'git_manager'
  | 'run_terminal_command'
  | 'websearch'
  | 'fetch_public_url'
  | 'websearch_health'
  | 'ask_question'
  | 'memory_manager';

export interface ValidatedEdit {
  oldText: string;
  newText: string;
}
export type ToolArguments = Record<string, unknown>;

const OLD_KEYS = [
  'oldText',
  'oldtext',
  'old_text',
  'originalText',
  'original_text',
  'original',
  'search',
  'find',
  'old_content',
  'old_code',
  'before',
  'old',
];
const NEW_KEYS = [
  'newText',
  'newtext',
  'new_text',
  'replacement',
  'replacementText',
  'replacement_text',
  'replacement_content',
  'replacementContent',
  'updatedText',
  'updated_text',
  'newContent',
  'new_content',
  'replaceWith',
  'replace_with',
  'replace',
  'afterText',
  'after_text',
  'after',
  'insertText',
  'insert_text',
  'insert',
  'value',
  'text',
  'content',
  'body',
  'replacementValue',
  'new_value',
  'new',
];
const PATH_KEYS = ['path', 'filePath', 'file_path', 'targetPath', 'target_path', 'file'];
const SUMMARY_KEYS = ['summary', 'description', 'reason', 'message'];
const GIT_ACTIONS = [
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
] as const;

function isRecord(value: unknown): value is ToolArguments {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function record(value: unknown): ToolArguments {
  if (!isRecord(value)) throw new Error('Tool arguments must be a JSON object.');
  return value;
}
function firstString(
  args: ToolArguments,
  keys: string[],
  max = 20_000,
  required = false
): string | undefined {
  for (const key of keys)
    if (typeof args[key] === 'string') {
      const value = args[key] as string;
      if (value.length > max)
        throw new Error(`Argument ${key} exceeds the ${max}-character limit.`);
      if (value.trim() || value === '') return value;
    }
  if (required) throw new Error(`Missing or invalid required argument: ${keys[0]}.`);
  return undefined;
}
function optionalLimit(args: ToolArguments, key: string, max: number): number | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (!Number.isInteger(value) || Number(value) < 1 || Number(value) > max)
    throw new Error(`Argument ${key} must be an integer between 1 and ${max}.`);
  return Number(value);
}
function optionalBoundedInt(
  args: ToolArguments,
  key: string,
  min: number,
  max: number
): number | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (!Number.isInteger(value) || Number(value) < min || Number(value) > max)
    throw new Error(`Argument ${key} must be an integer between ${min} and ${max}.`);
  return Number(value);
}
function optionalBoolean(args: ToolArguments, key: string): boolean | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'boolean') throw new Error(`Argument ${key} must be a boolean.`);
  return value;
}
function optionalOffset(args: ToolArguments, key: string): number | undefined {
  return optionalBoundedInt(args, key, 0, 100_000);
}
function assertKeys(args: ToolArguments, allowed: string[]): void {
  // Compatible OpenAI gateways sometimes attach generic metadata or pagination
  // fields to tools that do not consume them. Ignore only these harmless keys;
  // all operation-specific unknown arguments remain errors.
  const harmlessProtocolExtras = new Set([
    'description',
    'summary',
    'reason',
    'limit',
    'offset',
    'oldText',
    'newText',
  ]);
  const unexpected = Object.keys(args).filter(
    (key) => !allowed.includes(key) && !harmlessProtocolExtras.has(key)
  );
  if (unexpected.length) throw new Error(`Unexpected tool argument(s): ${unexpected.join(', ')}.`);
}
function nestedString(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (isRecord(value))
    for (const key of ['text', 'content', 'value', 'code'])
      if (typeof value[key] === 'string') return value[key] as string;
  return undefined;
}
function normalizeEdit(item: ToolArguments, index: number, inherited?: string): ValidatedEdit {
  let oldText: string | undefined;
  let newText: string | undefined;
  for (const key of OLD_KEYS) {
    const v = nestedString(item[key]);
    if (v !== undefined) {
      oldText = v;
      break;
    }
  }
  for (const key of NEW_KEYS) {
    const v = nestedString(item[key]);
    if (v !== undefined) {
      newText = v;
      break;
    }
  }
  if (newText === undefined) newText = inherited;
  // Providers commonly emit newText: null (or a nested object without a usable
  // string) when the model truncates the payload. That must fail with a distinct,
  // self-explanatory message instead of the generic "missing replacement text".
  const nullReplacementKeys = NEW_KEYS.filter((key) => item[key] === null);
  if (newText === undefined && nullReplacementKeys.length > 0)
    throw new Error(
      `Edit ${index + 1} sets ${nullReplacementKeys.join(', ')} to null. Replacement text must be a plain JSON string; use "" (empty string) for an intentional deletion. The extension will not guess replacement code.`
    );
  if (oldText === undefined || oldText.length === 0)
    throw new Error(
      `Edit ${index + 1} is missing its original text anchor. Use oldText. Received keys: ${Object.keys(item).join(', ') || '(none)'}.`
    );
  if (newText === undefined)
    throw new Error(
      `Edit ${index + 1} is missing replacement text. Supply newText (an empty string means intentional deletion). The extension will not guess replacement code. Received edit keys: ${Object.keys(item).join(', ') || '(none)'}.`
    );
  return { oldText, newText };
}

/**
 * JSON requires control characters inside strings (including literal line
 * breaks copied from source code) to be escaped. Some compatible model
 * gateways return an otherwise JSON-shaped edits string with those raw
 * characters. Repair only control characters while inside quoted strings;
 * leave all other source characters untouched and let JSON.parse validate the
 * resulting structure.
 */
function escapeRawJsonStringControls(input: string): string {
  let output = '';
  let inString = false;
  let escaped = false;

  for (let index = 0; index < input.length; index++) {
    const char = input[index];
    const code = input.charCodeAt(index);

    if (inString && !escaped && code < 0x20) {
      if (char === '\n') output += '\\n';
      else if (char === '\r') output += '\\r';
      else if (char === '\t') output += '\\t';
      else output += `\\u${code.toString(16).padStart(4, '0')}`;
      continue;
    }

    output += char;
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
    } else if (char === '"') {
      inString = true;
    }
  }

  return output;
}

/**
 * Recover providers that escape the JSON object's structural quotes even
 * though the `edits` field is already a string. Quotes inside source strings
 * remain escaped; only `\"` encountered outside a JSON string is unwrapped.
 */
function unescapeStructuralJsonQuotes(input: string): string {
  let output = '';
  let inString = false;
  let escaped = false;

  for (let index = 0; index < input.length; index++) {
    const char = input[index];
    if (inString && escaped) {
      output += char;
      escaped = false;
      continue;
    }
    if (char === '\\' && input[index + 1] === '"') {
      // Only unwrap escaped quotes that are outside a JSON string value.
      // Inside a string value, \" is a legitimate escaped quote and must be
      // preserved (e.g. code containing \": or \", inside a string).
      if (!inString) {
        output += '"';
        inString = !inString;
        index++;
        continue;
      }
    }

    output += char;
    if (inString) {
      if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
    } else if (char === '"') {
      inString = true;
    }
  }

  return output;
}

function parseEditCollection(value: unknown, args: ToolArguments): unknown {
  if (typeof value !== 'string') return value;
  let candidate = value.trim();
  candidate = candidate
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();

  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (typeof parsed === 'string') {
        candidate = parsed.trim();
        continue;
      }
      return parsed;
    } catch {
      // Compatible gateways sometimes escape the structural quotes of an
      // already-stringified array, then also leave literal source newlines.
      const unescaped = unescapeStructuralJsonQuotes(candidate);
      if (unescaped !== candidate) {
        candidate = unescaped;
        continue;
      }
      const repaired = escapeRawJsonStringControls(candidate);
      if (repaired !== candidate) {
        candidate = repaired;
        continue;
      }
      break;
    }
  }

  // A few providers send the single-edit shape at the top level as well as an
  // unusable `edits` field. Prefer that complete, independently validated
  // operation rather than rejecting it because the redundant field is bad.
  if (OLD_KEYS.some((key) => typeof args[key] === 'string')) return undefined;
  throw new Error(
    `Invalid edits payload: expected a JSON array or object containing oldText and newText. The edits value may be truncated or contain invalid JSON. Received string preview: ${candidate.slice(0, 160)}`
  );
}

function optionalGlob(args: ToolArguments): string | undefined {
  const explicit = firstString(args, ['glob'], 500);
  if (explicit !== undefined) {
    const normalized = explicit.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
    if (!normalized || normalized === '.') return '**/*';
    return /[*?{}[\]]/.test(normalized) ? normalized : `{${normalized},${normalized}/**/*}`;
  }
  const folder = firstString(args, ['path'], 500);
  if (folder === undefined) return undefined;
  const normalized = folder.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  if (!normalized || normalized === '.') return '**/*';
  return /[*?{}[\]]/.test(normalized) ? normalized : `{${normalized},${normalized}/**/*}`;
}

function validateRelativePath(value: unknown, label = 'path'): string {
  if (typeof value !== 'string' || !value.trim())
    throw new Error(`Missing or invalid required argument: ${label}.`);
  if (value.length > 1024) throw new Error(`Argument ${label} exceeds the 1024-character limit.`);
  return value;
}

export type ValidatedToolCall =
  | {
      name: 'list_workspace_files';
      args: { glob?: string; limit?: number; offset?: number; depth?: number };
    }
  | {
      name: 'read_file';
      args: {
        path: string;
        limit?: number;
        offset?: number;
        startLine?: number;
        endLine?: number;
        lineNumbers?: boolean;
      };
    }
  | { name: 'read_files'; args: { paths: string[] } }
  | { name: 'get_active_editor_context'; args: { path?: string } }
  | {
      name: 'search_workspace';
      args: {
        query: string;
        glob?: string;
        limit?: number;
        offset?: number;
        isRegex?: boolean;
        caseSensitive?: boolean;
        wholeWord?: boolean;
        contextLines?: number;
        filesOnly?: boolean;
      };
    }
  | {
      name: 'propose_file_edit';
      args: { path: string; summary: string; edits?: ValidatedEdit[]; createContent?: string };
    }
  | {
      name: 'create_folder' | 'delete_file' | 'delete_folder';
      args: { path: string; summary: string };
    }
  | {
      name: 'move_path';
      args: { sourcePath: string; destinationPath: string; summary: string; overwrite?: boolean };
    }
  | {
      name: 'git_manager';
      args: {
        action: (typeof GIT_ACTIONS)[number];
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
      };
    }
  | { name: 'run_terminal_command'; args: { command: string; reason: string; path?: string; timeoutMs?: number } }
  | {
      name: 'websearch';
      args: {
        query: string;
        categories?: string;
        engines?: string;
        language?: string;
        timeRange?: 'day' | 'week' | 'month' | 'year';
        page?: number;
        safeSearch?: 0 | 1 | 2;
        limit?: number;
      };
    }
  | {
      name: 'fetch_public_url';
      args: { url: string; maxBytes?: number };
    }
  | {
      name: 'websearch_health';
      args: Record<string, never>;
    }
  | {
      name: 'ask_question';
      args: { question: string; options: string[]; multiSelect?: boolean; allowCustom?: boolean };
    }
  | {
      name: 'memory_manager';
      args: { action: 'list' | 'remember' | 'forget' | 'clear'; fact?: string };
    };

const KNOWN_TOOLS = new Set<ToolName>([
  'list_workspace_files',
  'read_file',
  'read_files',
  'get_active_editor_context',
  'search_workspace',
  'propose_file_edit',
  'create_folder',
  'delete_file',
  'delete_folder',
  'move_path',
  'git_manager',
  'run_terminal_command',
  'websearch',
  'fetch_public_url',
  'websearch_health',
  'ask_question',
  'memory_manager',
]);

export function parseToolArguments(raw: string): ToolArguments {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
    for (let depth = 0; depth < 3; depth++) {
      if (typeof parsed === 'string') {
        parsed = JSON.parse(parsed);
        continue;
      }
      if (isRecord(parsed)) {
        const nested = parsed.arguments ?? parsed.input ?? parsed.parameters;
        if (typeof nested === 'string') {
          parsed = JSON.parse(nested);
          continue;
        }
        if (isRecord(nested)) {
          parsed = nested;
          continue;
        }
      }
      break;
    }
  } catch (error: unknown) {
    throw new Error(
      `Malformed tool-call JSON: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  return record(parsed);
}

export function validateToolArguments(name: string, value: unknown): ValidatedToolCall {
  if (!KNOWN_TOOLS.has(name as ToolName))
    throw new Error(`Unsupported tool name: ${name || '(empty)'}.`);
  const args = record(value);
  switch (name as ToolName) {
    case 'list_workspace_files': {
      assertKeys(args, ['glob', 'path', 'limit', 'offset', 'depth']);
      return {
        name: 'list_workspace_files',
        args: {
          glob: optionalGlob(args),
          limit: optionalLimit(args, 'limit', 200),
          offset: optionalOffset(args, 'offset'),
          depth: optionalBoundedInt(args, 'depth', 1, 20),
        },
      };
    }
    case 'read_file': {
      assertKeys(args, [...PATH_KEYS, 'limit', 'offset', 'startLine', 'endLine', 'lineNumbers']);
      const startLine = optionalBoundedInt(args, 'startLine', 1, 10_000_000);
      const endLine = optionalBoundedInt(args, 'endLine', 1, 10_000_000);
      if (startLine !== undefined && endLine !== undefined && endLine < startLine) {
        throw new Error('Argument endLine must be greater than or equal to startLine.');
      }
      return {
        name: 'read_file',
        args: {
          path: validateRelativePath(firstString(args, PATH_KEYS, 1024, true)),
          limit: optionalLimit(args, 'limit', 2000),
          offset: optionalOffset(args, 'offset'),
          ...(startLine !== undefined ? { startLine } : {}),
          ...(endLine !== undefined ? { endLine } : {}),
          ...(optionalBoolean(args, 'lineNumbers') !== undefined
            ? { lineNumbers: optionalBoolean(args, 'lineNumbers') }
            : {}),
        },
      };
    }
    case 'read_files': {
      assertKeys(args, ['paths', 'files']);
      const rawPaths = args.paths ?? args.files;
      if (
        !Array.isArray(rawPaths) ||
        rawPaths.length === 0 ||
        rawPaths.length > 10 ||
        rawPaths.some((p) => typeof p !== 'string' || !p.trim() || p.length > 1024)
      ) {
        throw new Error(
          'Argument paths must be a non-empty array of 1 to 10 workspace-relative file paths.'
        );
      }
      return {
        name: 'read_files',
        args: { paths: rawPaths as string[] },
      };
    }
    case 'get_active_editor_context': {
      assertKeys(args, ['path', 'limit', 'offset']);
      const path = firstString(args, ['path'], 1024);
      return { name: 'get_active_editor_context', args: { path } };
    }
    case 'search_workspace': {
      assertKeys(args, [
        'query',
        'glob',
        'path',
        'limit',
        'offset',
        'isRegex',
        'regex',
        'caseSensitive',
        'wholeWord',
        'contextLines',
        'filesOnly',
      ]);
      const isRegex = optionalBoolean(args, 'isRegex') ?? optionalBoolean(args, 'regex');
      const caseSensitive = optionalBoolean(args, 'caseSensitive');
      const wholeWord = optionalBoolean(args, 'wholeWord');
      const contextLines = optionalBoundedInt(args, 'contextLines', 0, 5);
      const filesOnly = optionalBoolean(args, 'filesOnly');
      return {
        name: 'search_workspace',
        args: {
          query: firstString(args, ['query'], 2000, true)!,
          glob: optionalGlob(args),
          limit: optionalLimit(args, 'limit', 200),
          offset: optionalOffset(args, 'offset'),
          ...(isRegex !== undefined ? { isRegex } : {}),
          ...(caseSensitive !== undefined ? { caseSensitive } : {}),
          ...(wholeWord !== undefined ? { wholeWord } : {}),
          ...(contextLines !== undefined ? { contextLines } : {}),
          ...(filesOnly !== undefined ? { filesOnly } : {}),
        },
      };
    }
    case 'propose_file_edit': {
      const allowed = [
        ...PATH_KEYS,
        ...SUMMARY_KEYS,
        'edits',
        'createContent',
        'limit',
        'offset',
        ...OLD_KEYS,
        ...NEW_KEYS,
      ];
      assertKeys(args, allowed);
      const filePath = validateRelativePath(firstString(args, PATH_KEYS, 1024, true));
      const summary = firstString(args, SUMMARY_KEYS, 2000) || 'File change proposed by Nemotron';
      let rawEdits: unknown = args.edits;
      let rawContent: unknown = args.createContent;
      rawEdits = parseEditCollection(rawEdits, args);
      if (isRecord(rawEdits) && Array.isArray(rawEdits.edits)) rawEdits = rawEdits.edits;
      else if (isRecord(rawEdits) && isRecord(rawEdits.edit)) rawEdits = [rawEdits.edit];
      else if (isRecord(rawEdits)) rawEdits = [rawEdits];
      if (rawContent === null) rawContent = undefined;
      if (Array.isArray(rawEdits) && rawEdits.length === 0 && typeof rawContent !== 'string')
        rawEdits = undefined;
      // Normalize the frequent single-edit shape: {path, oldText, newText}.
      if (
        (rawEdits === undefined || (Array.isArray(rawEdits) && rawEdits.length === 0)) &&
        OLD_KEYS.some((k) => typeof args[k] === 'string')
      ) {
        rawEdits = [
          Object.fromEntries(
            [...OLD_KEYS, ...NEW_KEYS].filter((k) => args[k] !== undefined).map((k) => [k, args[k]])
          ),
        ];
      }
      // Some providers call new-file content `content`, `text`, or `newContent`.
      if (
        rawContent === undefined &&
        rawEdits === undefined &&
        !OLD_KEYS.some((k) => typeof args[k] === 'string')
      ) {
        rawContent = firstString(
          args,
          ['newContent', 'new_content', 'content', 'body', 'text'],
          MAX_CREATE_CONTENT_CHARS
        );
      }
      // Some providers include an empty createContent beside edits; treat it as absent.
      if (rawContent === '' && Array.isArray(rawEdits) && rawEdits.length > 0)
        rawContent = undefined;
      const editArray = Array.isArray(rawEdits) ? rawEdits : undefined;
      const hasEdits = !!editArray && editArray.length > 0;
      const hasCreate = typeof rawContent === 'string';
      if (!hasEdits && !hasCreate)
        throw new Error(
          'No file operation supplied. For an existing file send edits: [{ oldText, newText }]; for a new file send createContent.'
        );
      if (hasEdits) {
        if (!editArray || editArray.length > 20)
          throw new Error('edits must contain no more than 20 entries.');
        const inherited =
          editArray.length === 1 ? firstString(args, NEW_KEYS, MAX_PATCH_TEXT_CHARS) : undefined;
        const edits: ValidatedEdit[] = editArray.map((item: unknown, index: number) => {
          if (!isRecord(item)) throw new Error(`Edit ${index + 1} must be an object.`);
          assertKeys(item, [...OLD_KEYS, ...NEW_KEYS]);
          const edit = normalizeEdit(item, index, inherited);
          if (
            edit.oldText.length > MAX_PATCH_TEXT_CHARS ||
            edit.newText.length > MAX_PATCH_TEXT_CHARS
          )
            throw new Error(`Edit ${index + 1} exceeds the per-field character limit.`);
          return edit;
        });
        const total = edits.reduce(
          (n: number, e: ValidatedEdit) => n + e.oldText.length + e.newText.length,
          0
        );
        if (total > MAX_PATCH_TOTAL_CHARS)
          throw new Error(
            `Combined edit payload exceeds ${MAX_PATCH_TOTAL_CHARS.toLocaleString()} characters.`
          );
        if (hasCreate && (rawContent as string).length > MAX_CREATE_CONTENT_CHARS)
          throw new Error(
            `createContent exceeds ${MAX_CREATE_CONTENT_CHARS.toLocaleString()} characters.`
          );
        return {
          name: 'propose_file_edit',
          args: {
            path: filePath,
            summary,
            edits,
            ...(hasCreate ? { createContent: rawContent as string } : {}),
          },
        };
      }
      if ((rawContent as string).length > MAX_CREATE_CONTENT_CHARS)
        throw new Error(
          `createContent exceeds ${MAX_CREATE_CONTENT_CHARS.toLocaleString()} characters.`
        );
      return {
        name: 'propose_file_edit',
        args: { path: filePath, summary, createContent: rawContent as string },
      };
    }
    case 'create_folder':
    case 'delete_file':
    case 'delete_folder': {
      const toolName = name as 'create_folder' | 'delete_file' | 'delete_folder';
      assertKeys(args, [...PATH_KEYS, ...SUMMARY_KEYS, 'limit', 'offset']);
      optionalLimit(args, 'limit', 2000);
      optionalOffset(args, 'offset');
      return {
        name: toolName,
        args: {
          path: validateRelativePath(firstString(args, PATH_KEYS, 1024, true)),
          summary:
            firstString(args, SUMMARY_KEYS, 2000) ||
            `${toolName.replace('_', ' ')} requested by Nemotron`,
        },
      };
    }
    case 'move_path': {
      const srcKeys = ['sourcePath', 'source', 'from', 'oldPath', 'old_path', 'path'];
      const dstKeys = ['destinationPath', 'destination', 'to', 'newPath', 'new_path', 'targetPath'];
      assertKeys(args, [...srcKeys, ...dstKeys, ...SUMMARY_KEYS, 'overwrite']);
      const sourcePath = validateRelativePath(firstString(args, srcKeys, 1024, true), 'sourcePath');
      const destinationPath = validateRelativePath(
        firstString(args, dstKeys, 1024, true),
        'destinationPath'
      );
      const overwrite = optionalBoolean(args, 'overwrite');
      return {
        name: 'move_path',
        args: {
          sourcePath,
          destinationPath,
          summary:
            firstString(args, SUMMARY_KEYS, 2000) || `Move ${sourcePath} to ${destinationPath}`,
          ...(overwrite !== undefined ? { overwrite } : {}),
        },
      };
    }
    case 'git_manager': {
      assertKeys(args, [
        'action',
        'path',
        'paths',
        'branch',
        'newBranch',
        'message',
        'remote',
        'url',
        'ref',
        'all',
        'force',
        'limit',
        'offset',
        'description',
        'summary',
      ]);
      const action = firstString(args, ['action'], 64, true) as (typeof GIT_ACTIONS)[number];
      if (!(GIT_ACTIONS as readonly string[]).includes(action))
        throw new Error(`Unsupported git action: ${action}.`);
      const paths = args.paths;
      if (
        paths !== undefined &&
        (!Array.isArray(paths) ||
          paths.some((p) => typeof p !== 'string' || !p.trim()) ||
          paths.length > 100)
      )
        throw new Error('paths must be an array of up to 100 non-empty workspace-relative paths.');
      for (const key of ['all', 'force'] as const)
        if (args[key] !== undefined && typeof args[key] !== 'boolean')
          throw new Error(`${key} must be a boolean.`);
      const out: Extract<ValidatedToolCall, { name: 'git_manager' }>['args'] = { action };
      for (const key of [
        'path',
        'branch',
        'newBranch',
        'message',
        'remote',
        'url',
        'ref',
      ] as const) {
        const v = firstString(args, [key], key === 'message' ? 5000 : 2000);
        if (v !== undefined) out[key] = v;
      }
      if (paths) out.paths = paths as string[];
      if (typeof args.all === 'boolean') out.all = args.all;
      if (typeof args.force === 'boolean') out.force = args.force;
      const limit = optionalLimit(args, 'limit', 100);
      if (limit !== undefined) out.limit = limit;
      optionalOffset(args, 'offset');
      return { name: 'git_manager', args: out };
    }
    case 'run_terminal_command': {
      assertKeys(args, ['command', 'reason', 'description', 'path', 'timeout', 'limit', 'offset']);
      const command = firstString(args, ['command'], MAX_COMMAND_LENGTH, true)!;
      const reason =
        firstString(args, ['reason', 'description'], 2000) || 'Run command proposed by Nemotron';
      const path = firstString(args, ['path'], 1024);
      let timeoutMs: number | undefined;
      if (args.timeout !== undefined && args.timeout !== null) {
        const raw = Number(args.timeout);
        if (Number.isFinite(raw) && raw > 0) {
          // Treat values <= 600 as seconds (e.g. timeout: "180"), larger values as milliseconds.
          const ms = raw <= 600 ? raw * 1000 : raw;
          timeoutMs = Math.max(1000, Math.min(600_000, Math.round(ms)));
        }
      }
      return {
        name: 'run_terminal_command',
        args: { command, reason, path, ...(timeoutMs !== undefined ? { timeoutMs } : {}) },
      };
    }
    case 'websearch': {
      assertKeys(args, [
        'query',
        'categories',
        'engines',
        'language',
        'timeRange',
        'page',
        'safeSearch',
        'limit',
      ]);
      const query = firstString(args, ['query'], 2000, true)!;
      const categories = firstString(args, ['categories'], 100);
      const engines = firstString(args, ['engines'], 200);
      const language = firstString(args, ['language'], 20);
      const timeRangeRaw = firstString(args, ['timeRange'], 20);
      let timeRange: 'day' | 'week' | 'month' | 'year' | undefined;
      if (timeRangeRaw !== undefined) {
        if (
          timeRangeRaw !== 'day' &&
          timeRangeRaw !== 'week' &&
          timeRangeRaw !== 'month' &&
          timeRangeRaw !== 'year'
        ) {
          throw new Error("websearch 'timeRange' must be one of: day, week, month, year.");
        }
        timeRange = timeRangeRaw;
      }
      const page = optionalLimit(args, 'page', 20);
      let safeSearch: 0 | 1 | 2 | undefined;
      if (args.safeSearch !== undefined) {
        const parsed = Number(args.safeSearch);
        if (!Number.isInteger(parsed) || parsed < 0 || parsed > 2) {
          throw new Error("websearch 'safeSearch' must be 0 (off), 1 (moderate), or 2 (strict).");
        }
        safeSearch = parsed as 0 | 1 | 2;
      }
      const limit = optionalLimit(args, 'limit', 50);
      return {
        name: 'websearch',
        args: { query, categories, engines, language, timeRange, page, safeSearch, limit },
      };
    }
    case 'fetch_public_url': {
      assertKeys(args, ['url', 'maxBytes']);
      const url = firstString(args, ['url'], 2000, true)!;
      const maxBytes = optionalLimit(args, 'maxBytes', 10_485_760);
      return { name: 'fetch_public_url', args: { url, maxBytes } };
    }
    case 'websearch_health': {
      // Tolerate harmless dummy keys some models emit for zero-arg tools.
      return { name: 'websearch_health', args: {} };
    }
    case 'ask_question': {
      assertKeys(args, ['question', 'options', 'multiSelect', 'allowCustom']);
      const question = firstString(args, ['question'], 1000, true)!;
      if (
        !Array.isArray(args.options) ||
        args.options.length < 2 ||
        args.options.length > 8 ||
        args.options.some((o) => typeof o !== 'string' || !o.trim() || o.length > 300)
      ) {
        throw new Error('ask_question requires options: an array of 2 to 8 non-empty strings.');
      }
      const multiSelect = optionalBoolean(args, 'multiSelect');
      const allowCustom = optionalBoolean(args, 'allowCustom');
      return {
        name: 'ask_question',
        args: {
          question,
          options: args.options.map((o) => String(o).trim()),
          ...(multiSelect !== undefined ? { multiSelect } : {}),
          ...(allowCustom !== undefined ? { allowCustom } : {}),
        },
      };
    }
    case 'memory_manager': {
      assertKeys(args, ['action', 'fact']);
      const action = firstString(args, ['action'], 20, true)!;
      if (action !== 'list' && action !== 'remember' && action !== 'forget' && action !== 'clear') {
        throw new Error("memory_manager 'action' must be one of: list, remember, forget, clear.");
      }
      const fact = firstString(args, ['fact'], 400);
      if ((action === 'remember' || action === 'forget') && !fact?.trim()) {
        throw new Error(`memory_manager '${action}' requires a non-empty fact.`);
      }
      return {
        name: 'memory_manager',
        args: { action, ...(fact !== undefined ? { fact: fact.trim() } : {}) },
      };
    }
  }
}
