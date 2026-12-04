import * as vscode from 'vscode';
import { randomBytes, createHash } from 'node:crypto';
import * as path from 'node:path';
import { readFileSync } from 'node:fs';
import { API_KEY_SECRET, getNemotronAgentConfig } from './config';
import { AgentLoop } from './agent';
import { ToolRegistry } from './tools';
import type { AskApproval, ApprovalDecision } from './tools';
import { ChatStore } from './storage';
import type { ApprovalPayload } from './config';
import { isWebviewMessage } from './protocol';
import type { PendingApproval, WebviewMessage } from './protocol';
import { AgentLogger } from './logger';
import { collectWorkspaceContext, normalizeContextOptions, contextSources } from './context';
import type { ContextOptions } from './context';

export class NemotronAgentView implements vscode.WebviewViewProvider {
  private view?: vscode.WebviewView;
  private agent?: AgentLoop;
  private tools?: ToolRegistry;
  private store?: ChatStore;
  private pending = new Map<string, PendingApproval>();
  private currentChatId: string | null = null;
  private readonly logger = new AgentLogger(vscode.window.createOutputChannel('Nemotron Agent'));

  constructor(private readonly context: vscode.ExtensionContext) {
    this.store = new ChatStore(context);
    context.subscriptions.push(this.logger);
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
      () => getNemotronAgentConfig().autoMode
    );
    this.agent = new AgentLoop(
      this.context,
      this.tools,
      (message) => this.post(message),
      this.store
    );

    // Attach the message listener before setting HTML so the initial `ready`
    // message cannot race the extension-host listener during webview startup.
    view.webview.onDidReceiveMessage(async (message: unknown) => {
      try {
        await this.handleMessage(message);
      } catch (error: unknown) {
        const detail = error instanceof Error ? error.message : String(error);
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
          },
          chats,
          restoreChatId:
            typeof message.chatId === 'string' &&
            (this.agent?.currentChat === message.chatId || !!this.store?.getChat(message.chatId))
              ? message.chatId
              : null,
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
      case 'previewContext': {
        const options = normalizeContextOptions(message.contextOptions);
        try {
          const snapshot = await collectWorkspaceContext(options);
          const details = [
            ...(snapshot.activeEditor ? [snapshot.activeEditor.split('\n')[0]] : []),
            ...(snapshot.selectedCode
              ? [snapshot.selectedCode.split('\n')[0] + ' · selected range']
              : []),
            ...snapshot.included.filter((item) => item.startsWith('Problems')),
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
        const config = getNemotronAgentConfig();
        this.post({
          type: 'configUpdated',
          config: {
            model: config.model,
            baseUrl: config.baseUrl,
            maxTokens: config.maxTokens,
            maxToolRounds: config.maxToolRounds,
            ...(typeof message.autoSaveChats === 'boolean'
              ? { autoSaveChats: config.autoSaveChats }
              : {}),
          },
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
      case 'toggleMemory': {
        const cfg = vscode.workspace.getConfiguration('nemotronAgent');
        await cfg.update('memoryEnabled', !!message.enabled, true);
        const config = getNemotronAgentConfig();
        this.post({ type: 'configUpdated', config: { memoryEnabled: config.memoryEnabled } });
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
