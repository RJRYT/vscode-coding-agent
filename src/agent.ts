import * as vscode from 'vscode';
import * as path from 'node:path';
import { readFileSync } from 'node:fs';
import type { ChatMessage, NemotronAgentConfig } from './config';
import type { ToolRegistry, ToolResult } from './tools';
import { ModelClient } from './model';
import { ChatStore } from './storage';
import { ChatManager } from './chatManager';
import { ToolDispatcher } from './toolDispatcher';
import { ContextCollector } from './contextCollector';
import { parseToolArguments } from './toolValidation';
import { renderPromptTemplate } from './promptTemplate';
import { CheckpointManager } from './checkpoints';
import { HookManager } from './hooks';
import type { ContextOptions, WorkspaceContext } from './context';
import type { AgentLogger } from './logger';

export class AgentLoop {
  private history: ChatMessage[] = [];
  private busy = false;
  private abortController?: AbortController;
  private currentChatId: string | null = null;
  private readonly chats: ChatManager;
  private readonly store: ChatStore;
  private readonly tools: ToolRegistry;
  private readonly dispatcher: ToolDispatcher;
  private readonly contextCollector = new ContextCollector();
  private readonly checkpoints: CheckpointManager;
  private readonly hooks: HookManager;

  constructor(
    context: vscode.ExtensionContext,
    tools: ToolRegistry,
    private readonly post: (message: unknown) => void,
    store?: ChatStore,
    checkpoints?: CheckpointManager,
    logger?: AgentLogger
  ) {
    // Share the view's ChatStore so list and agent operations use one live cache.
    this.store = store ?? new ChatStore(context);
    this.chats = new ChatManager(this.store);
    this.tools = tools;
    this.dispatcher = new ToolDispatcher(tools);
    this.checkpoints = checkpoints ?? new CheckpointManager();
    this.hooks = new HookManager(logger);
  }

  get isBusy(): boolean {
    return this.busy;
  }

  get currentChat(): string | null {
    return this.currentChatId;
  }

  get currentMessages(): ChatMessage[] {
    return [...this.history];
  }

  resetConversation(): void {
    this.stopRequest();
    this.history = [];
    this.currentChatId = null;
    this.post({ type: 'reset' });
  }

  stopRequest(): void {
    if (!this.abortController) {
      this.busy = false;
      this.post({ type: 'busy', value: false });
      return;
    }
    this.post({ type: 'status', text: 'Stopping request…' });
    this.abortController.abort();
    // Keep the loop busy until its finally block completes so a new request
    // cannot overlap with still-unwinding tool or model operations.
  }

  loadChat(id: string): Promise<boolean> {
    const chat = this.chats.load(id);
    if (!chat) return Promise.resolve(false);
    this.stopRequest();
    this.currentChatId = id;
    this.history = [...(chat.messages ?? [])];
    this.post({ type: 'reset' });
    this.post({ type: 'chatLoaded', id: chat.id, title: chat.title, messages: this.history });
    return Promise.resolve(true);
  }

  createNewChat(): Promise<void> {
    this.stopRequest();
    this.history = [];
    this.currentChatId = null;
    this.post({ type: 'reset' });
    return Promise.resolve();
  }

  async handleUserMessage(
    text: string,
    apiKey: string,
    config: NemotronAgentConfig,
    contextOptions?: ContextOptions
  ): Promise<void> {
    const prompt = text.trim();
    if (!prompt || this.busy) return;
    if (!vscode.workspace.workspaceFolders?.length) {
      this.post({ type: 'status', text: 'No workspace is open' });
      this.post({
        type: 'error',
        text: 'Open a project folder in VS Code before using the coding agent.',
      });
      return;
    }

    // Ensure we have a chat to persist into.
    if (!this.currentChatId && config.autoSaveChats) {
      const chat = this.chats.create(prompt);
      this.currentChatId = chat.id;
      this.chats.save(chat);
      this.post({ type: 'chatCreated', id: this.currentChatId, title: chat.title });
      void this.generateChatTitle(prompt, apiKey, config);
    }

    this.busy = true;
    const controller = new AbortController();
    this.abortController = controller;
    this.history.push({ role: 'user', content: prompt });
    if (config.autoSaveChats && this.currentChatId) this.persistCurrentChat();
    this.post({ type: 'userMessage', text: prompt });
    this.post({ type: 'assistantStart' });
    this.post({ type: 'busy', value: true });
    this.post({ type: 'status', text: 'Thinking…' });

    if (config.checkpointsEnabled) {
      this.checkpoints.beginTurn();
    }

    try {
      const workspaceContext = await this.contextCollector.capture(contextOptions);
      await this.runAgentLoop(apiKey, config, controller.signal, workspaceContext);
      if (config.checkpointsEnabled) {
        const cp = this.checkpoints.finishTurn();
        if (cp) {
          this.post({ type: 'checkpointCreated', id: cp.id, files: cp.files });
        }
      }
      await this.hooks.runPostTurn(config.hooksEnabled);
    } catch (error: unknown) {
      const err = error instanceof Error ? error.message : String(error);
      const aborted =
        controller.signal.aborted || (error instanceof Error && error.name === 'AbortError');
      if (!aborted) {
        this.post({ type: 'error', text: err });
      } else {
        this.post({ type: 'status', text: 'Stopped.' });
        this.post({ type: 'assistantStopped' });
      }
    } finally {
      if (config.autoSaveChats && this.currentChatId) {
        this.persistCurrentChat();
      }
      this.busy = false;
      this.abortController = undefined;
      this.post({ type: 'busy', value: false });
    }
  }

  private persistCurrentChat(): void {
    if (!this.currentChatId) return;
    const existing = this.chats.load(this.currentChatId);
    if (!existing) return;
    this.chats.save(this.chats.snapshot(existing, this.history));
  }

  /** Rename the chat with a short AI-generated title; falls back to the prompt prefix. */
  private async generateChatTitle(
    prompt: string,
    apiKey: string,
    config: NemotronAgentConfig
  ): Promise<void> {
    const chatId = this.currentChatId;
    if (!chatId) return;
    try {
      const titleClient = new ModelClient({
        baseUrl: config.baseUrl,
        apiKey,
        model: config.model,
        maxTokens: 512,
        reasoning: false,
      });
      const titleMessages: ChatMessage[] = [
        {
          role: 'system',
          content:
            'You generate short chat titles. Reply with the title only: 2 to 6 words, no quotes, no punctuation at the end, same language as the user message. It must describe what the user wants to do.',
        },
        { role: 'user', content: prompt.slice(0, 500) },
      ];
      const response = await titleClient.request(new AbortController().signal, titleMessages, []);
      const cleaned = (response.content || '')
        .replace(/\s+/g, ' ')
        .replace(/^["'\s]+|["'\s.。！？!?]+$/g, '')
        .slice(0, 60)
        .trim();
      if (!cleaned || !this.currentChatId || this.currentChatId !== chatId) return;
      const chat = this.chats.load(chatId);
      if (!chat) return;
      chat.title = cleaned;
      this.chats.save(this.chats.snapshot(chat, this.history));
      this.post({ type: 'chatTitleUpdated', id: chatId, title: cleaned });
    } catch {
      // Keep the fallback title derived from the first prompt.
    }
  }

  private async runAgentLoop(
    apiKey: string,
    config: NemotronAgentConfig,
    signal: AbortSignal,
    workspaceContext?: WorkspaceContext
  ): Promise<void> {
    const model = new ModelClient({
      baseUrl: config.baseUrl,
      apiKey,
      model: config.model,
      maxTokens: config.maxTokens,
      reasoning: config.reasoning,
      onDelta: (text) => this.post({ type: 'delta', text }),
      onReasoningDelta: (text) => this.post({ type: 'reasoningDelta', text }),
    });

    const system = this.systemPrompt(config);
    const contextBlock = workspaceContext ? this.contextCollector.format(workspaceContext) : '';
    const seenCalls = new Map<string, string>();

    let appliedFileEdit = false;
    for (let round = 0; round < config.maxToolRounds; round++) {
      if (signal.aborted) throw new Error('The operation was aborted.');
      if (config.autoCompact && compactHistoryInPlace(this.history, config.autoCompactStrategy, config.contextWindowTokens)) {
        this.persistCurrentChat();
        this.post({ type: 'status', text: 'Compacted older history to fit context window…' });
      }
      const requestHistory = [...this.history];
      if (contextBlock || iContainsSlashDirective(requestHistory)) {
        const lastUser = requestHistory
          .map((message, index) => ({ message, index }))
          .reverse()
          .find(({ message }) => message.role === 'user');
        if (lastUser) {
          const expanded = expandSlashCommandPrefix(lastUser.message.content || '');
          requestHistory[lastUser.index] = {
            ...lastUser.message,
            content: contextBlock ? `${expanded}\n\n${contextBlock}` : expanded,
          };
        }
      }
      const messages: ChatMessage[] = [{ role: 'system', content: system }, ...requestHistory];
      this.post({
        type: 'status',
        text: appliedFileEdit
          ? 'File saved · Nemotron is reviewing the changes…'
          : round === 0
            ? 'Nemotron is thinking…'
            : 'Working with workspace tools…',
      });
      if (round > 0) this.post({ type: 'assistantResume' });
      appliedFileEdit = false;
      const response = await model.request(signal, messages, this.tools.toolDefinitions());
      const estimatedPrompt = estimateMessagesTokens(messages);
      const usage = response.usage ?? {
        promptTokens: estimatedPrompt,
        completionTokens: Math.ceil((response.content.length + response.reasoning.length) / 4),
        totalTokens:
          estimatedPrompt + Math.ceil((response.content.length + response.reasoning.length) / 4),
      };
      this.post({
        type: 'tokenUsage',
        promptTokens: usage.promptTokens,
        completionTokens: usage.completionTokens,
        totalTokens: usage.totalTokens,
        contextLimit: config.contextWindowTokens,
      });

      const assistantMessage: ChatMessage = {
        role: 'assistant',
        content: response.content || null,
        ...(response.toolCalls.length ? { tool_calls: response.toolCalls } : {}),
      };
      this.history.push(assistantMessage);
      this.persistCurrentChat();

      if (!response.toolCalls.length) {
        if (!response.content?.trim()) {
          this.post({
            type: 'delta',
            text: 'I could not produce a visible answer. Please try again.',
          });
        }
        this.post({ type: 'assistantDone' });
        return;
      }

      if (round === config.maxToolRounds) {
        for (const toolCall of response.toolCalls) {
          this.history.push({
            role: 'tool',
            tool_call_id: toolCall.id,
            content: `Tool-round limit reached (${config.maxToolRounds}); this tool was not executed.`,
          });
        }
        const notice = `I reached the configured tool-round limit (${config.maxToolRounds}). Ask me to continue.`;
        this.history.push({ role: 'assistant', content: notice });
        this.persistCurrentChat();
        this.post({ type: 'delta', text: `\n\n${notice}` });
        this.post({ type: 'assistantDone' });
        return;
      }

      type PreparedCall =
        | { kind: 'done'; toolCallId: string }
        | { kind: 'exec'; toolCallId: string; name: string; args: unknown; signature: string; readOnly: boolean };

      const prepared: PreparedCall[] = [];
      for (const toolCall of response.toolCalls) {
        if (signal.aborted) throw new Error('The operation was aborted.');
        const name = toolCall.function.name || '';
        let args: unknown;
        try {
          if (typeof toolCall.function?.arguments !== 'string')
            throw new Error('Tool arguments must be a JSON string.');
          args = parseToolArguments(toolCall.function.arguments);
        } catch (error: unknown) {
          const result = `Invalid tool arguments: ${error instanceof Error ? error.message : String(error)}. The operation was not executed.`;
          this.history.push({ role: 'tool', tool_call_id: toolCall.id, content: result });
          this.persistCurrentChat();
          this.post({
            type: 'toolDone',
            id: toolCall.id,
            name: name || 'unknown',
            status: 'invalid',
            result,
          });
          prepared.push({ kind: 'done', toolCallId: toolCall.id });
          continue;
        }
        const signature = `${name}:${stableSerialize(args)}`;
        const previous = seenCalls.get(signature);
        if (previous !== undefined) {
          const result = `Duplicate tool call blocked. This exact operation was already attempted in this request. Previous outcome: ${previous}`;
          this.history.push({ role: 'tool', tool_call_id: toolCall.id, content: result });
          this.persistCurrentChat();
          this.post({
            type: 'toolDone',
            id: toolCall.id,
            name,
            status: 'invalid',
            result: result.slice(0, 20_000),
          });
          prepared.push({ kind: 'done', toolCallId: toolCall.id });
          continue;
        }
        prepared.push({
          kind: 'exec',
          toolCallId: toolCall.id,
          name,
          args,
          signature,
          readOnly: isReadOnlyToolCall(name, args),
        });
      }

      const runOne = async (item: Extract<PreparedCall, { kind: 'exec' }>) => {
        if (signal.aborted) throw new Error('The operation was aborted.');
        this.post({ type: 'toolStart', id: item.toolCallId, name: item.name, args: item.args });
        let result: string;
        let resultStatus: ToolResult['status'] = 'failed';
        let fileApplied = false;
        try {
          if (config.checkpointsEnabled) {
            const argObj = item.args && typeof item.args === 'object' ? (item.args as Record<string, unknown>) : undefined;
            if (
              (item.name === 'propose_file_edit' || item.name === 'delete_file') &&
              typeof argObj?.path === 'string'
            ) {
              await this.checkpoints.capturePath(argObj.path);
            } else if (item.name === 'move_path') {
              if (typeof argObj?.sourcePath === 'string') await this.checkpoints.capturePath(argObj.sourcePath);
              if (typeof argObj?.destinationPath === 'string') await this.checkpoints.capturePath(argObj.destinationPath);
            }
          }
          await this.hooks.runToolHook('preTool', item.name, config.hooksEnabled);
          const toolResult: ToolResult = await this.dispatcher.dispatch(
            item.name,
            item.args,
            signal,
            item.toolCallId
          );
          await this.hooks.runToolHook('postTool', item.name, config.hooksEnabled);
          if (signal.aborted)
            throw new Error('Request cancelled; no subsequent tools will be executed.');
          result = toolResult.content;
          resultStatus = toolResult.status ?? (toolResult.isError ? 'failed' : 'success');
          seenCalls.set(item.signature, result.slice(0, 1000));
          if (
            item.name === 'propose_file_edit' &&
            !toolResult.isError &&
            /successfully (applied|created)/i.test(result)
          ) {
            fileApplied = true;
            clearSeenCallsForTool(seenCalls, item.name);
            this.post({ type: 'status', text: 'Changes saved · checking the updated code…' });
          } else if (
            (item.name === 'create_folder' ||
              item.name === 'delete_file' ||
              item.name === 'delete_folder' ||
              item.name === 'move_path') &&
            resultStatus === 'success'
          ) {
            clearSeenCallsForTool(seenCalls, item.name);
          } else if (
            item.name === 'git_manager' &&
            resultStatus === 'success' &&
            typeof (item.args as Record<string, unknown>)?.action === 'string' &&
            !READ_ONLY_GIT_ACTIONS.has(String((item.args as Record<string, unknown>).action))
          ) {
            clearSeenCallsForTool(seenCalls, item.name);
          } else if (
            item.name === 'run_terminal_command' &&
            result.startsWith('Command execution result: SUCCESS')
          ) {
            clearSeenCallsForTool(seenCalls, item.name);
          }
        } catch (error: unknown) {
          const errorMessage = error instanceof Error ? error.message : String(error);
          result = `Tool error: ${errorMessage}`;
          resultStatus = signal.aborted
            ? 'cancelled'
            : /Unsupported tool name|arguments must|argument .* (invalid|exceeds)|Missing or invalid|required argument|Provide exactly one/i.test(
                  errorMessage
                )
              ? 'invalid'
              : /changed while approval|stale|became dirty|changed on disk/i.test(errorMessage)
                ? 'stale'
                : /not supported|unsupported/i.test(errorMessage)
                  ? 'unsupported'
                  : 'failed';
          seenCalls.set(item.signature, result.slice(0, 1000));
        }
        return { item, result, resultStatus, fileApplied };
      };

      const execItems = prepared.filter((p): p is Extract<PreparedCall, { kind: 'exec' }> => p.kind === 'exec');
      let idx = 0;
      while (idx < execItems.length) {
        if (signal.aborted) throw new Error('The operation was aborted.');
        if (execItems[idx].readOnly) {
          const batch: Array<Extract<PreparedCall, { kind: 'exec' }>> = [];
          while (idx < execItems.length && execItems[idx].readOnly) {
            batch.push(execItems[idx]);
            idx++;
          }
          const outcomes = await Promise.all(batch.map((entry) => runOne(entry)));
          for (const outcome of outcomes) {
            this.history.push({ role: 'tool', tool_call_id: outcome.item.toolCallId, content: outcome.result });
            this.post({
              type: 'toolDone',
              id: outcome.item.toolCallId,
              name: outcome.item.name,
              status: outcome.resultStatus,
              result: outcome.result.slice(0, 20_000),
            });
          }
          this.persistCurrentChat();
        } else {
          const outcome = await runOne(execItems[idx]);
          idx++;
          if (outcome.fileApplied) appliedFileEdit = true;
          this.history.push({ role: 'tool', tool_call_id: outcome.item.toolCallId, content: outcome.result });
          this.persistCurrentChat();
          this.post({
            type: 'toolDone',
            id: outcome.item.toolCallId,
            name: outcome.item.name,
            status: outcome.resultStatus,
            result: outcome.result.slice(0, 20_000),
          });
        }
      }
    }
  }

  private systemPrompt(config: NemotronAgentConfig): string {
    const folders = vscode.workspace.workspaceFolders ?? [];
    const rootNames =
      folders
        .map((f) => f.name)
        .filter(Boolean)
        .join(', ') || 'No workspace folder name available';
    const personaLine = config.persona?.trim() ? config.persona.trim() : 'helpful coding assistant';
    let memoryLine =
      'Memory is disabled. Do not infer or retain personal facts beyond the current conversation.';
    if (config.memoryEnabled) {
      const facts = this.store.getWorkspaceMemory().facts;
      memoryLine = facts.length
        ? `Memory is enabled. Use memory_manager to save/update durable project conventions or user preferences across sessions. Saved workspace memory facts:\n${facts.map((f) => `- ${f}`).join('\n')}`
        : 'Memory is enabled. No workspace memory facts are saved yet; use memory_manager when the user shares durable preferences or project conventions worth remembering across chats.';
    }
    const webSearchStatus = config.webSearchEnabled
      ? `ENABLED (managed SearXNG on port ${config.searxngPort}).`
      : 'DISABLED (nemotronAgent.webSearchEnabled = false). Do not call websearch or websearch_health; if the user wants web search, instruct them to turn on "Enable web search" in Nemotron Agent Settings.';
    const agentModeLine =
      config.agentMode === 'plan'
        ? 'PLAN MODE (Read-Only): You must NOT modify files, run terminal commands, or perform Git mutations. Inspect the codebase, ask clarifying questions if needed, and output a clear, actionable implementation plan.'
        : 'ACT MODE: You have full access to configured workspace tools to inspect, edit, test, and verify changes.';
    const template = readFileSync(path.join(__dirname, 'resources', 'system-prompt.md'), 'utf8');
    return renderPromptTemplate(template, {
      WORKSPACE_NAME: rootNames,
      PERSONA: personaLine,
      TONE: config.tone?.trim() || 'balanced and natural',
      EXPERTISE: config.expertise?.length
        ? config.expertise.join(', ')
        : 'general software development',
      LANGUAGE:
        config.responseLanguage === 'auto' ? 'match the user’s language' : config.responseLanguage,
      CODE_STYLE: config.codeStyle || 'follow project conventions',
      AGENT_MODE: agentModeLine,
      MEMORY: memoryLine,
      WEB_SEARCH_STATUS: webSearchStatus,
    });
  }
}

const READ_ONLY_TOOLS = new Set([
  'list_workspace_files',
  'read_file',
  'read_files',
  'get_active_editor_context',
  'search_workspace',
  'websearch',
  'websearch_health',
]);

const READ_ONLY_GIT_ACTIONS = new Set([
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
  'clean_preview',
  'worktree_list',
]);

function isReadOnlyToolCall(name: string, args: unknown): boolean {
  if (READ_ONLY_TOOLS.has(name)) return true;
  if (name === 'git_manager' && args && typeof args === 'object') {
    const action = (args as Record<string, unknown>).action;
    return typeof action === 'string' && READ_ONLY_GIT_ACTIONS.has(action);
  }
  return false;
}

const SLASH_EXPANSIONS: Record<string, string> = {
  '/plan':
    'Create a clear, step-by-step implementation plan first (and ask clarifying questions if needed) before modifying any files.',
  '/explain':
    'Explain this code in detail: what it does, how it works, key functions, and important logic.',
  '/fix': 'Diagnose bugs, edge cases, and runtime errors, then implement focused fixes.',
  '/refactor':
    'Refactor for readability, maintainability, and performance while preserving behavior and project conventions.',
  '/test':
    'Write focused automated tests using the project’s existing test framework, covering key edge cases.',
  '/doc': 'Add concise documentation and usage examples for the relevant APIs or code.',
  '/review':
    'Review for correctness, maintainability, performance, accessibility, and security, prioritizing actionable improvements.',
  '/commit-changes':
    'Stage all changes and create a Git commit with a clear, accurate commit message.',
  '/commit-staged':
    'Create a Git commit for the currently staged changes with a clear, accurate commit message.',
};

function iContainsSlashDirective(messages: ChatMessage[]): boolean {
  const last = [...messages].reverse().find((m) => m.role === 'user');
  if (!last?.content) return false;
  return /^\s*\/[a-z-]+(?:\s|$)/i.test(last.content);
}

function expandSlashCommandPrefix(text: string): string {
  const match = text.match(/^\s*(\/[a-z-]+)(?:\s+([\s\S]*))?$/i);
  if (!match) return text;
  const cmd = match[1].toLowerCase();
  const expansion = SLASH_EXPANSIONS[cmd];
  if (!expansion) return text;
  const rest = (match[2] || '').trim();
  return rest ? `${expansion}\n\nUser request: ${rest}` : expansion;
}

function estimateMessagesTokens(messages: ChatMessage[]): number {
  let chars = 0;
  for (const m of messages) {
    chars += (m.content?.length ?? 0) + 16;
    if (m.tool_calls?.length) {
      for (const tc of m.tool_calls) {
        chars += tc.function.name.length + tc.function.arguments.length + 12;
      }
    }
  }
  return Math.ceil(chars / 4);
}

function compactHistoryInPlace(
  history: ChatMessage[],
  strategy: 'prune_tool_outputs' | 'summarize',
  contextLimit: number
): boolean {
  const threshold = Math.floor(contextLimit * 0.72);
  if (history.length <= 8 || estimateMessagesTokens(history) < threshold) return false;
  const keepTail = 6;
  const cutoff = history.length - keepTail;

  if (strategy === 'prune_tool_outputs') {
    let changed = false;
    for (let i = 0; i < cutoff; i++) {
      const msg = history[i];
      if (msg.role === 'tool' && typeof msg.content === 'string' && msg.content.length > 320) {
        history[i] = {
          ...msg,
          content: `[Compacted tool output: ${msg.content.length.toLocaleString()} chars omitted]`,
        };
        changed = true;
      }
    }
    if (changed && estimateMessagesTokens(history) < threshold) return true;
  }

  const head = history.slice(0, cutoff);
  const tail = history.slice(cutoff);
  const summaryLines = head
    .filter((m) => m.role === 'user' || (m.role === 'assistant' && m.content))
    .slice(-12)
    .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${String(m.content).replace(/\s+/g, ' ').slice(0, 180)}`);
  const summaryMessage: ChatMessage = {
    role: 'assistant',
    content: `[Compacted earlier conversation (${head.length} messages)]\n${summaryLines.join('\n')}`,
  };
  history.splice(0, history.length, summaryMessage, ...tail);
  return true;
}

function clearSeenCallsForTool(seenCalls: Map<string, string>, toolName: string): void {
  const prefix = `${toolName}:`;
  for (const key of seenCalls.keys()) {
    if (key.startsWith(prefix)) seenCalls.delete(key);
  }
}

function stableSerialize(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableSerialize).join(',')}]`;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableSerialize(record[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? String(value);
}
