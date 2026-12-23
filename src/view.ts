import * as vscode from 'vscode';
import { randomBytes, createHash } from 'node:crypto';
import * as path from 'node:path';
import { readFileSync } from 'node:fs';
import { API_KEY_SECRET, EXCLUDES, getNemotronAgentConfig } from './config';
import { isSensitivePath, redactSecrets } from './security';
import { AgentLoop } from './agent';
import { ToolRegistry } from './tools';
import type { AskApproval, ApprovalDecision } from './tools';
import { ChatStore } from './storage';
import type { ApprovalPayload } from './config';
import { isWebviewMessage } from './protocol';
import type { PendingApproval, WebviewMessage } from './protocol';
import { AgentLogger } from './logger';
import { SearxngManager } from './searxngManager';
import { CheckpointManager } from './checkpoints';
import { collectWorkspaceContext, normalizeContextOptions, contextSources } from './context';
import type { ContextOptions } from './context';

export class NemotronAgentView implements vscode.WebviewViewProvider {
  private view?: vscode.WebviewView;
  private agent?: AgentLoop;
  private tools?: ToolRegistry;
  private store?: ChatStore;
  private pending = new Map<string, PendingApproval>();
  private pendingQuestions = new Map<
    string,
    {
      resolve: (res: { answers: string[]; customText?: string; cancelled?: boolean }) => void;
      timeout: NodeJS.Timeout;
      signal?: AbortSignal;
      onAbort?: () => void;
    }
  >();
  private currentChatId: string | null = null;
  private readonly logger = new AgentLogger(vscode.window.createOutputChannel('Nemotron Agent'));
  private readonly searxng: SearxngManager;
  private readonly checkpoints = new CheckpointManager();

  constructor(private readonly context: vscode.ExtensionContext) {
    this.store = new ChatStore(context);
    this.searxng = new SearxngManager(context.globalStorageUri.fsPath, this.logger);
    context.subscriptions.push(this.logger);
  }

  /** Starts/verifies or stops the managed SearXNG server to match current settings. */
  async syncWebSearchServer(): Promise<void> {
    const config = getNemotronAgentConfig();
    if (!config.webSearchEnabled) {
      await this.searxng.stop();
      this.post({ type: 'websearchStatus', status: null });
      return;
    }
    this.post({ type: 'websearchStatus', status: 'checking' });
    try {
      await this.searxng.ensureRunning(config.searxngPort);
      this.post({ type: 'websearchStatus', status: 'ok' });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.write({
        level: 'error',
        event: 'searxng.sync_failed',
        details: { port: config.searxngPort, reason: message },
      });
      this.post({ type: 'websearchStatus', status: 'error', message });
    }
  }

  async dispose(): Promise<void> {
    await this.searxng.stop();
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    view.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'src', 'webview'),
      ],
    };

    const askApproval: AskApproval = (payload, signal) => this.askApproval(payload, signal);

    this.tools = new ToolRegistry(
      askApproval,
      (progress) => this.post({ type: 'editProgress', ...progress }),
      this.logger,
      () => getNemotronAgentConfig().autoMode,
      () => {
        const cfg = getNemotronAgentConfig();
        return {
          searxngPort: cfg.searxngPort,
          webSearchEnabled: cfg.webSearchEnabled,
          fetchMaxBytes: cfg.fetchMaxBytes,
          memoryEnabled: cfg.memoryEnabled,
          terminalExecutionMode: cfg.terminalExecutionMode,
          shellIntegrationTimeout: cfg.shellIntegrationTimeout,
          aggressiveTerminalReuse: cfg.aggressiveTerminalReuse,
          defaultTerminalProfile: cfg.defaultTerminalProfile,
          backgroundEdit: cfg.backgroundEdit,
          agentMode: cfg.agentMode,
        };
      },
      this.searxng,
      (id, chunk) => this.post({ type: 'toolOutput', id, chunk }),
      (payload, signal) => this.askQuestion(payload, signal),
      {
        list: () => this.store?.getWorkspaceMemory().facts ?? [],
        remember: (fact: string) => {
          const added = this.store?.addWorkspaceMemoryFact(fact) ?? false;
          this.post({ type: 'memoryUpdated', facts: this.store?.getWorkspaceMemory().facts ?? [] });
          return added;
        },
        forget: (fact: string) => {
          const removed = this.store?.removeWorkspaceMemoryFact(fact) ?? false;
          this.post({ type: 'memoryUpdated', facts: this.store?.getWorkspaceMemory().facts ?? [] });
          return removed;
        },
        clear: () => {
          this.store?.clearWorkspaceMemory();
          this.post({ type: 'memoryUpdated', facts: [] });
        },
      }
    );
    this.agent = new AgentLoop(
      this.context,
      this.tools,
      (message) => this.post(message),
      this.store,
      this.checkpoints,
      this.logger
    );

    // Attach the message listener before setting HTML so the initial `ready`
    // message cannot race the extension-host listener during webview startup.
    view.webview.onDidReceiveMessage(async (message: unknown) => {
      try {
        await this.handleMessage(message);
      } catch (error: unknown) {
        const rawDetail = error instanceof Error ? error.message : String(error);
        const detail = redactSecrets(rawDetail);
        this.logger.write({ level: 'error', event: 'webview.message_error', details: { detail } });
        this.post({ type: 'error', text: `Extension error: ${detail}` });
        void vscode.window.showErrorMessage(`Nemotron Agent: ${detail}`);
      }
    });

    view.webview.html = this.getHtml();
  }

  private post(message: unknown): void {
    void this.view?.webview.postMessage(message);
  }

  /**
   * Send a message from the extension host to the webview.
   * Used by editor context menu commands to inject prompts into the chat composer.
   */
  postToWebview(message: unknown): void {
    void this.view?.webview.postMessage(message);
  }

  /**
   * Export the current chat conversation as markdown.
   * Returns null if there is no chat to export.
   */
  exportChatMarkdown(): string | null {
    if (!this.agent?.currentChat) return null;
    const messages = this.agent?.currentMessages ?? [];
    if (messages.length === 0) return null;

    const lines: string[] = [];
    lines.push('# Nemotron Agent Chat Export');
    lines.push('');
    lines.push('Exported: ' + new Date().toISOString());
    lines.push('');
    lines.push('---\n');

    for (const msg of messages) {
      if (msg.role === 'user') {
        lines.push('## User');
        lines.push('');
        lines.push(msg.content || '');
        lines.push('');
      } else if (msg.role === 'assistant') {
        lines.push('## Nemotron');
        lines.push('');
        lines.push(msg.content || '');
        if (msg.tool_calls?.length) {
          lines.push('');
          lines.push('### Tool Calls');
          for (const call of msg.tool_calls) {
            lines.push('- `' + call.function.name + '`(' + (call.function.arguments || '{}') + ')');
          }
        }
        lines.push('');
      } else if (msg.role === 'tool') {
        lines.push('### Tool Result (' + msg.tool_call_id + ')');
        lines.push('');
        lines.push('```');
        lines.push(msg.content || '');
        lines.push('```');
        lines.push('');
      }
    }

    lines.push('---\n');
    lines.push('*Exported from Nemotron Coding Agent*');
    return lines.join('\n');
  }

  /**
   * Apply code to the active editor as a new file or insert at cursor.
   */
  private async applyCodeToEditor(code: string, language?: string): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      // No active editor: create a new untitled file
      const doc = await vscode.workspace.openTextDocument({ content: '' });
      await vscode.window.showTextDocument(doc);
    }
    const activeEditor = vscode.window.activeTextEditor;
    if (!activeEditor) throw new Error('No active editor available.');

    const position = activeEditor.selection.start;
    await activeEditor.edit((editBuilder) => {
      editBuilder.insert(position, code);
    });

    // Set language if the document is untitled
    if (language && activeEditor.document.isUntitled) {
      await vscode.languages.setTextDocumentLanguage(activeEditor.document, language);
    }
  }

  resetConversation(): void {
    this.agent?.resetConversation();
    this.currentChatId = null;
    this.post({ type: 'openNewChat' });
  }

  private async handleMessage(rawMessage: unknown): Promise<void> {
    if (!isWebviewMessage(rawMessage)) return;
    const message: WebviewMessage = rawMessage;
    switch (message.type) {
      case 'clientError': {
        const detail = String(message.text || 'Unknown webview error');
        void vscode.window.showErrorMessage(`Nemotron Agent UI error: ${detail}`);
        break;
      }
      case 'editorSelection': {
        // Editor context menu injected a prompt into the webview.
        // The webview will handle inserting it into the composer via its own message channel.
        break;
      }
      case 'ready': {
        await this.store?.flush();
        const apiKey = await this.context.secrets.get(API_KEY_SECRET);
        const config = getNemotronAgentConfig();
        const chats = this.store ? this.store.listChats() : [];
        const restoreChatId =
          typeof message.chatId === 'string' &&
          (this.agent?.currentChat === message.chatId || !!this.store?.getChat(message.chatId))
            ? message.chatId
            : null;
        this.post({
          type: 'ready',
          hasKey: !!apiKey,
          config: {
            reasoning: config.reasoning,
            persona: config.persona,
            memoryEnabled: config.memoryEnabled,
            autoSaveChats: config.autoSaveChats,
            autoMode: config.autoMode,
            model: config.model,
            baseUrl: config.baseUrl,
            maxTokens: config.maxTokens,
            maxToolRounds: config.maxToolRounds,
            tone: vscode.workspace.getConfiguration('nemotronAgent').get<string>('tone', ''),
            expertise: config.expertise,
            responseLanguage: config.responseLanguage,
            codeStyle: config.codeStyle,
            searxngPort: config.searxngPort,
            webSearchEnabled: config.webSearchEnabled,
            autoCompact: config.autoCompact,
            autoCompactStrategy: config.autoCompactStrategy,
            terminalExecutionMode: config.terminalExecutionMode,
            shellIntegrationTimeout: config.shellIntegrationTimeout,
            aggressiveTerminalReuse: config.aggressiveTerminalReuse,
            defaultTerminalProfile: config.defaultTerminalProfile,
            backgroundEdit: config.backgroundEdit,
            featureTips: config.featureTips,
            checkpointsEnabled: config.checkpointsEnabled,
            hooksEnabled: config.hooksEnabled,
            agentMode: config.agentMode,
          },
          chats,
          memoryFacts: this.store?.getWorkspaceMemory().facts ?? [],
          draft: this.store?.getDraft(restoreChatId) ?? '',
          restoreChatId,
          contextSources: contextSources.all().map(({ id, label }) => ({ id, label })),
        });
        const restoreId = typeof message.chatId === 'string' ? message.chatId : '';
        if (restoreId && this.agent?.currentChat === restoreId) {
          this.post({
            type: 'chatLoaded',
            id: restoreId,
            messages: this.agent?.currentMessages ?? [],
            busy: this.agent?.isBusy === true,
            waitingForApproval: this.pending.size > 0,
          });
        } else if (restoreId && this.store?.getChat(restoreId)) {
          await this.agent?.loadChat(restoreId);
        }
        if (!restoreId && this.agent?.isBusy) {
          this.post({
            type: 'chatLoaded',
            id: null,
            messages: this.agent?.currentMessages ?? [],
            busy: true,
            waitingForApproval: this.pending.size > 0,
          });
        }
        for (const pending of this.pending.values()) {
          this.post({ type: 'approval', ...pending.payload });
        }
        break;
      }
      case 'searchContextFiles': {
        const query = typeof message.query === 'string' ? message.query.trim().toLowerCase() : '';
        const uris = await vscode.workspace.findFiles('**/*', EXCLUDES, 250);
        const matches = uris
          .map((uri) => vscode.workspace.asRelativePath(uri, false).replace(/\\/g, '/'))
          .filter((rel) => rel && !isSensitivePath(rel))
          .filter((rel) => !query || rel.toLowerCase().includes(query))
          .sort()
          .slice(0, 15)
          .map((rel) => ({ path: rel, name: path.posix.basename(rel) }));
        this.post({ type: 'contextFiles', files: matches });
        break;
      }
      case 'previewContext': {
        const options = normalizeContextOptions(message.contextOptions);
        try {
          const snapshot = await collectWorkspaceContext(options);
          const details = [
            ...(snapshot.activeEditor ? [snapshot.activeEditor.split('\n')[0]] : []),
            ...(snapshot.selectedCode
              ? [snapshot.selectedCode.split('\n')[0] + ' · selected range']
              : []),
            ...snapshot.included.filter(
              (item) =>
                item.startsWith('Problems') ||
                item.startsWith('Open Tabs') ||
                item === 'Git Diff' ||
                item.startsWith('Terminal')
            ),
            ...Object.keys(snapshot.files ?? {}).map((f) => `File: ${f}`),
            ...snapshot.unavailable,
          ];
          this.post({
            type: 'contextPreview',
            included: snapshot.included,
            unavailable: snapshot.unavailable,
            details,
          });
        } catch (error: unknown) {
          this.post({
            type: 'contextPreview',
            included: [],
            unavailable: [
              `Context preview unavailable: ${error instanceof Error ? error.message : String(error)}`,
            ],
            details: [],
          });
        }
        break;
      }
      case 'send': {
        if (typeof message.text === 'string' && message.text.trim().length > 0) {
          if (message.text.length > 100_000) {
            this.post({
              type: 'error',
              text: 'Message exceeds the 100,000-character limit. Shorten your prompt or attach files with @.',
            });
            return;
          }
          const apiKey = await this.context.secrets.get(API_KEY_SECRET);
          if (!apiKey) {
            this.post({ type: 'status', text: 'NVIDIA API key required' });
            this.post({
              type: 'error',
              text: 'NVIDIA API key is not configured. Open Settings to add it, then send your request again.',
            });
            await vscode.commands.executeCommand('nemotronAgent.setApiKey');
            const configuredKey = await this.context.secrets.get(API_KEY_SECRET);
            this.post({
              type: 'keyState',
              hasKey: !!configuredKey,
              text: configuredKey
                ? 'NVIDIA API key is configured.'
                : 'NVIDIA API key is not configured.',
            });
            return;
          }
          const config = getNemotronAgentConfig();
          const contextOptions: ContextOptions = normalizeContextOptions(message.contextOptions);
          await this.agent?.handleUserMessage(message.text, apiKey, config, contextOptions);
          this.currentChatId = this.agent?.currentChat ?? null;
          this.post({ type: 'chatsUpdated', chats: this.store ? this.store.listChats() : [] });
        }
        break;
      }
      case 'approvalAction': {
        const action = message.action;
        if (action === 'allow' || action === 'allowOnce' || action === 'cancel') {
          await this.resolveApproval(String(message.id), action);
        }
        break;
      }
      case 'applyCodeToEditor': {
        const code = typeof message.code === 'string' ? message.code : undefined;
        const language = typeof message.language === 'string' ? message.language : undefined;
        if (!code) {
          this.post({ type: 'error', text: 'applyCodeToEditor requires code.' });
          break;
        }
        try {
          await this.applyCodeToEditor(code, language);
          this.post({ type: 'status', text: 'Code applied to editor.' });
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          this.post({ type: 'error', text: 'Failed to apply code: ' + detail });
        }
        break;
      }
      case 'newChat': {
        await this.agent?.createNewChat();
        this.currentChatId = null;
        this.post({ type: 'reset' });
        this.post({ type: 'draftLoaded', chatId: null, text: this.store?.getDraft(null) ?? '' });
        break;
      }
      case 'saveDraft': {
        const chatId = typeof message.chatId === 'string' ? message.chatId : null;
        const text = typeof message.text === 'string' ? message.text : '';
        this.store?.saveDraft(chatId, text);
        break;
      }
      case 'stop': {
        this.agent?.stopRequest();
        break;
      }
      case 'openApiKeyPage': {
        const opened = await vscode.env.openExternal(
          vscode.Uri.parse('https://build.nvidia.com/settings/api-keys')
        );
        if (!opened) throw new Error('Could not open the NVIDIA API keys page in your browser.');
        break;
      }
      case 'setKey': {
        await vscode.commands.executeCommand('nemotronAgent.setApiKey');
        const apiKey = await this.context.secrets.get(API_KEY_SECRET);
        this.post({
          type: 'keyState',
          hasKey: !!apiKey,
          text: apiKey ? 'NVIDIA API key is configured.' : 'API key not configured.',
        });
        break;
      }
      case 'clearKey': {
        const confirmation = await vscode.window.showWarningMessage(
          'Remove the saved NVIDIA API key?',
          { modal: true },
          'Remove API key'
        );
        if (confirmation !== 'Remove API key') break;
        await vscode.commands.executeCommand('nemotronAgent.clearApiKey');
        const apiKey = await this.context.secrets.get(API_KEY_SECRET);
        this.post({
          type: 'keyState',
          hasKey: !!apiKey,
          text: apiKey ? 'NVIDIA API key is configured.' : 'NVIDIA API key removed.',
        });
        break;
      }
      case 'loadChat': {
        const id = String(message.id);
        const ok = await this.agent?.loadChat(id);
        if (ok) {
          this.currentChatId = id;
          this.post({ type: 'draftLoaded', chatId: id, text: this.store?.getDraft(id) ?? '' });
        } else {
          this.post({
            type: 'error',
            text: `Chat "${id}" could not be loaded. It may have been deleted or is unreadable.`,
          });
          this.post({ type: 'chatsUpdated', chats: this.store ? this.store.listChats() : [] });
        }
        break;
      }
      case 'deleteChat': {
        const id = String(message.id);
        const wasActive = this.currentChatId === id;
        if (this.store) this.store.deleteChat(id);
        if (wasActive) {
          this.currentChatId = null;
          this.agent?.resetConversation();
          this.post({ type: 'reset' });
        }
        this.post({ type: 'chatsUpdated', chats: this.store ? this.store.listChats() : [] });
        break;
      }
      case 'refreshChats': {
        await this.store?.flush();
        this.post({ type: 'chatsUpdated', chats: this.store ? this.store.listChats() : [] });
        break;
      }
      case 'refreshCurrentChat': {
        // Read-only snapshot: never call loadChat() here because it aborts an active request.
        this.post({
          type: 'chatSnapshot',
          id: this.agent?.currentChat ?? null,
          messages: this.agent?.currentMessages ?? [],
          busy: this.agent?.isBusy === true,
        });
        for (const pending of this.pending.values())
          this.post({ type: 'approval', ...pending.payload });
        break;
      }
      case 'refreshSettings': {
        const config = getNemotronAgentConfig();
        this.post({
          type: 'configUpdated',
          config: {
            reasoning: config.reasoning,
            persona: config.persona,
            memoryEnabled: config.memoryEnabled,
            autoSaveChats: config.autoSaveChats,
            autoMode: config.autoMode,
            model: config.model,
            baseUrl: config.baseUrl,
            maxTokens: config.maxTokens,
            maxToolRounds: config.maxToolRounds,
            tone: vscode.workspace.getConfiguration('nemotronAgent').get<string>('tone', ''),
            expertise: config.expertise,
            responseLanguage: config.responseLanguage,
            codeStyle: config.codeStyle,
            searxngPort: config.searxngPort,
            webSearchEnabled: config.webSearchEnabled,
            autoCompact: config.autoCompact,
            autoCompactStrategy: config.autoCompactStrategy,
            terminalExecutionMode: config.terminalExecutionMode,
            shellIntegrationTimeout: config.shellIntegrationTimeout,
            aggressiveTerminalReuse: config.aggressiveTerminalReuse,
            defaultTerminalProfile: config.defaultTerminalProfile,
            backgroundEdit: config.backgroundEdit,
            featureTips: config.featureTips,
            checkpointsEnabled: config.checkpointsEnabled,
            hooksEnabled: config.hooksEnabled,
            agentMode: config.agentMode,
          },
        });
        break;
      }
      case 'setPerson': {
        const { persona, tone, expertise, responseLanguage, codeStyle } = message;
        const cfg = vscode.workspace.getConfiguration('nemotronAgent');
        if (typeof persona === 'string') await cfg.update('persona', persona, true);
        if (typeof tone === 'string') await cfg.update('tone', tone, true);
        if (Array.isArray(expertise)) {
          const safeExpertise = expertise
            .filter((item): item is string => typeof item === 'string')
            .slice(0, 20);
          await cfg.update('expertise', safeExpertise, true);
        }
        if (typeof responseLanguage === 'string')
          await cfg.update('responseLanguage', responseLanguage, true);
        if (typeof codeStyle === 'string') await cfg.update('codeStyle', codeStyle, true);
        const config = getNemotronAgentConfig();
        this.post({
          type: 'configUpdated',
          config: {
            persona: config.persona,
            tone: vscode.workspace.getConfiguration('nemotronAgent').get<string>('tone', ''),
            expertise: config.expertise,
            responseLanguage: config.responseLanguage,
            codeStyle: config.codeStyle,
          },
        });
        break;
      }
      case 'saveSettings': {
        const cfg = vscode.workspace.getConfiguration('nemotronAgent');
        if (typeof message.model === 'string') await cfg.update('model', message.model, true);
        if (typeof message.baseUrl === 'string') await cfg.update('baseUrl', message.baseUrl, true);
        if (typeof message.maxTokens === 'number')
          await cfg.update('maxTokens', message.maxTokens, true);
        if (typeof message.maxToolRounds === 'number')
          await cfg.update('maxToolRounds', message.maxToolRounds, true);
        if (typeof message.autoSaveChats === 'boolean')
          await cfg.update('autoSaveChats', message.autoSaveChats, true);
        if (typeof message.webSearchEnabled === 'boolean')
          await cfg.update('webSearchEnabled', message.webSearchEnabled, true);
        if (typeof message.searxngPort === 'number')
          await cfg.update('searxngPort', message.searxngPort, true);
        if (typeof message.autoCompact === 'boolean')
          await cfg.update('autoCompact', message.autoCompact, true);
        if (typeof message.autoCompactStrategy === 'string')
          await cfg.update('autoCompactStrategy', message.autoCompactStrategy, true);
        if (typeof message.terminalExecutionMode === 'string')
          await cfg.update('terminalExecutionMode', message.terminalExecutionMode, true);
        if (typeof message.shellIntegrationTimeout === 'number')
          await cfg.update('shellIntegrationTimeout', message.shellIntegrationTimeout, true);
        if (typeof message.aggressiveTerminalReuse === 'boolean')
          await cfg.update('aggressiveTerminalReuse', message.aggressiveTerminalReuse, true);
        if (typeof message.defaultTerminalProfile === 'string')
          await cfg.update('defaultTerminalProfile', message.defaultTerminalProfile, true);
        if (typeof message.backgroundEdit === 'boolean')
          await cfg.update('backgroundEdit', message.backgroundEdit, true);
        if (typeof message.featureTips === 'boolean')
          await cfg.update('featureTips', message.featureTips, true);
        if (typeof message.checkpointsEnabled === 'boolean')
          await cfg.update('checkpointsEnabled', message.checkpointsEnabled, true);
        if (typeof message.hooksEnabled === 'boolean')
          await cfg.update('hooksEnabled', message.hooksEnabled, true);
        const config = getNemotronAgentConfig();
        this.post({
          type: 'configUpdated',
          config: {
            model: config.model,
            baseUrl: config.baseUrl,
            maxTokens: config.maxTokens,
            maxToolRounds: config.maxToolRounds,
            autoCompact: config.autoCompact,
            autoCompactStrategy: config.autoCompactStrategy,
            terminalExecutionMode: config.terminalExecutionMode,
            shellIntegrationTimeout: config.shellIntegrationTimeout,
            aggressiveTerminalReuse: config.aggressiveTerminalReuse,
            defaultTerminalProfile: config.defaultTerminalProfile,
            backgroundEdit: config.backgroundEdit,
            featureTips: config.featureTips,
            checkpointsEnabled: config.checkpointsEnabled,
            hooksEnabled: config.hooksEnabled,
            ...(typeof message.autoSaveChats === 'boolean'
              ? { autoSaveChats: config.autoSaveChats }
              : {}),
            ...(typeof message.webSearchEnabled === 'boolean'
              ? { webSearchEnabled: config.webSearchEnabled }
              : {}),
            ...(typeof message.searxngPort === 'number' ? { searxngPort: config.searxngPort } : {}),
          },
        });
        if (
          typeof message.webSearchEnabled === 'boolean' ||
          typeof message.searxngPort === 'number'
        ) {
          void this.syncWebSearchServer();
        }
        break;
      }
      case 'websearch_health': {
        const config = getNemotronAgentConfig();
        if (this.searxng.isStarting) {
          this.post({ type: 'websearchStatus', status: 'checking' });
          await this.syncWebSearchServer();
          break;
        }
        const ok = await this.searxng.checkHealth(config.searxngPort);
        if (!ok && config.webSearchEnabled) {
          await this.syncWebSearchServer();
          break;
        }
        this.post({
          type: 'websearchStatus',
          status: ok ? 'ok' : 'error',
        });
        break;
      }
      case 'renameChat': {
        const id = String(message.id);
        const title = String(message.title || '').trim();
        if (!title || !this.store) break;
        const chat = this.store.getChat(id);
        if (!chat) break;
        chat.title = title;
        chat.updatedAt = Date.now();
        this.store.saveChat(chat);
        this.post({ type: 'chatsUpdated', chats: this.store.listChats() });
        break;
      }
      case 'clearAllowedCommands': {
        await this.context.globalState.update('nemotronAgent.allowedCommands', []);
        this.post({ type: 'status', text: 'Remembered command permissions cleared.' });
        break;
      }
      case 'toggleAutoMode': {
        const cfg = vscode.workspace.getConfiguration('nemotronAgent');
        const enabled = !!message.enabled;
        await cfg.update('autoMode', enabled, true);
        const config = getNemotronAgentConfig();
        this.post({ type: 'configUpdated', config: { autoMode: config.autoMode } });
        this.post({
          type: 'status',
          text: enabled
            ? 'Auto mode enabled · tool operations will run without approval prompts, subject to workspace and safety restrictions.'
            : 'Auto mode disabled · approval prompts are required for protected operations.',
        });
        break;
      }
      case 'toggleAgentMode': {
        const cfg = vscode.workspace.getConfiguration('nemotronAgent');
        const mode = message.mode === 'plan' ? 'plan' : 'act';
        await cfg.update('agentMode', mode, true);
        const config = getNemotronAgentConfig();
        this.post({ type: 'configUpdated', config: { agentMode: config.agentMode } });
        this.post({
          type: 'status',
          text:
            config.agentMode === 'plan'
              ? 'Plan mode enabled · read-only planning without modifying files or running commands.'
              : 'Act mode enabled · full workspace tool access.',
        });
        break;
      }
      case 'toggleMemory': {
        const cfg = vscode.workspace.getConfiguration('nemotronAgent');
        await cfg.update('memoryEnabled', !!message.enabled, true);
        const config = getNemotronAgentConfig();
        this.post({ type: 'configUpdated', config: { memoryEnabled: config.memoryEnabled } });
        break;
      }
      case 'questionAnswer': {
        const id = String(message.id || '');
        const pending = this.pendingQuestions.get(id);
        if (!pending) break;
        clearTimeout(pending.timeout);
        if (pending.onAbort && pending.signal) {
          pending.signal.removeEventListener('abort', pending.onAbort);
        }
        this.pendingQuestions.delete(id);
        const answers = Array.isArray(message.answers)
          ? message.answers.filter((a): a is string => typeof a === 'string')
          : [];
        const customText = typeof message.customText === 'string' ? message.customText : undefined;
        const cancelled = !!message.cancelled;
        this.post({
          type: 'questionResolved',
          id,
          answers,
          customText,
          cancelled,
        });
        pending.resolve({ answers, customText, cancelled });
        break;
      }
      case 'deleteMemoryFact': {
        const index = typeof message.index === 'number' ? message.index : -1;
        this.store?.removeWorkspaceMemoryFact(index);
        this.post({ type: 'memoryUpdated', facts: this.store?.getWorkspaceMemory().facts ?? [] });
        break;
      }
      case 'restoreCheckpoint': {
        const id = String(message.id || '');
        try {
          const files = await this.checkpoints.restore(id);
          this.post({ type: 'checkpointRestored', id, files });
          this.post({
            type: 'status',
            text: `Restored ${files.length} file(s) from checkpoint.`,
          });
        } catch (error: unknown) {
          this.post({
            type: 'error',
            text: error instanceof Error ? error.message : String(error),
          });
        }
        break;
      }
      case 'clearMemory': {
        this.store?.clearWorkspaceMemory();
        this.post({ type: 'memoryUpdated', facts: [] });
        break;
      }
      case 'toggleReasoning': {
        const cfg = vscode.workspace.getConfiguration('nemotronAgent');
        await cfg.update('reasoning', !!message.enabled, true);
        const config = getNemotronAgentConfig();
        this.post({ type: 'configUpdated', config: { reasoning: config.reasoning } });
        break;
      }
    }
  }

  private askQuestion(
    payload: {
      id: string;
      question: string;
      options: string[];
      multiSelect: boolean;
      allowCustom: boolean;
    },
    signal?: AbortSignal
  ): Promise<{ answers: string[]; customText?: string; cancelled?: boolean }> {
    if (signal?.aborted) return Promise.resolve({ answers: [], cancelled: true });
    return new Promise((resolve) => {
      const timeout = setTimeout(() => {
        const pending = this.pendingQuestions.get(payload.id);
        if (pending?.onAbort && pending.signal) {
          pending.signal.removeEventListener('abort', pending.onAbort);
        }
        this.pendingQuestions.delete(payload.id);
        this.post({ type: 'questionResolved', id: payload.id, answers: [], cancelled: true });
        resolve({ answers: [], cancelled: true });
      }, 5 * 60_000);
      const onAbort = () => {
        clearTimeout(timeout);
        this.pendingQuestions.delete(payload.id);
        this.post({ type: 'questionResolved', id: payload.id, answers: [], cancelled: true });
        resolve({ answers: [], cancelled: true });
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.pendingQuestions.set(payload.id, { resolve, timeout, signal, onAbort });
      this.post({ type: 'question', ...payload });
    });
  }

  private commandPermissionKey(payload: ApprovalPayload): string | undefined {
    if (payload.kind !== 'command' || !payload.command) return undefined;
    const workspace = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
    return createHash('sha256').update(`${workspace}\0${payload.command}`).digest('hex');
  }

  private async askApproval(
    payload: ApprovalPayload,
    signal?: AbortSignal
  ): Promise<ApprovalDecision> {
    if (signal?.aborted) return 'cancel';
    const permissionKey = this.commandPermissionKey(payload);
    if (permissionKey) {
      const allowed = this.context.globalState.get<string[]>('nemotronAgent.allowedCommands', []);
      if (allowed.includes(permissionKey)) return 'allow';
    }
    return new Promise((resolve) => {
      const timeout = setTimeout(() => {
        const pending = this.pending.get(payload.id);
        if (pending?.onAbort && pending.signal)
          pending.signal.removeEventListener('abort', pending.onAbort);
        this.pending.delete(payload.id);
        resolve('cancel');
        this.post({ type: 'approvalExpired', id: payload.id });
      }, 5 * 60_000);
      const onAbort = () => {
        clearTimeout(timeout);
        this.pending.delete(payload.id);
        this.post({ type: 'approvalCancelled', id: payload.id });
        resolve('cancel');
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.pending.set(payload.id, { resolve, timeout, payload, signal, onAbort });
      this.post({ type: 'approval', ...payload });
    });
  }

  private async resolveApproval(id: string, decision: ApprovalDecision): Promise<void> {
    const pending = this.pending.get(id);
    if (!pending) return;
    clearTimeout(pending.timeout);
    if (pending.onAbort && pending.signal)
      pending.signal.removeEventListener('abort', pending.onAbort);
    this.pending.delete(id);
    let resolvedDecision = decision;
    if (decision === 'allow') {
      const key = this.commandPermissionKey(pending.payload);
      if (key) {
        const allowed = this.context.globalState.get<string[]>('nemotronAgent.allowedCommands', []);
        if (!allowed.includes(key)) {
          try {
            await this.context.globalState.update(
              'nemotronAgent.allowedCommands',
              [...allowed, key].slice(-500)
            );
          } catch {
            resolvedDecision = 'allowOnce';
            this.post({
              type: 'status',
              text: 'Could not save the remembered permission; this command is allowed once only.',
            });
          }
        }
      }
    }
    pending.resolve(resolvedDecision);
    this.post({
      type: 'approvalResolved',
      id,
      approved: resolvedDecision !== 'cancel',
      decision: resolvedDecision,
    });
  }

  private getHtml(): string {
    const nonce = randomBytes(18).toString('base64');
    const webview = this.view?.webview;
    if (!webview) throw new Error('Nemotron webview is not available.');
    const csp = [
      "default-src 'none'",
      `img-src ${webview.cspSource} https: data:`,
      `font-src ${webview.cspSource}`,
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `script-src 'nonce-${nonce}' ${webview.cspSource}`,
    ].join('; ');
    const htmlPath = path.join(__dirname, 'webview', 'index.html');
    let html = readFileSync(htmlPath, 'utf8');
    html = html.replaceAll('{{NONCE}}', nonce);
    html = html.replace(/(src|href)="\.\/([^"]+)"/g, (_match, attribute: string, asset: string) => {
      const assetUri = webview.asWebviewUri(
        vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'src', 'webview', asset)
      );
      return `${attribute}="${assetUri.toString()}"`;
    });
    html = html.replace(
      '<head>',
      `<head>\n    <meta http-equiv="Content-Security-Policy" content="${csp}">`
    );
    return html;
  }
}
