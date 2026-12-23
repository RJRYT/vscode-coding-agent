import * as vscode from 'vscode';
import { NemotronAgentView } from './view';
import { API_KEY_SECRET, getNemotronAgentConfig } from './config';
import { generateGitCommitMessage } from './commitMessage';
import { recordTerminalOutput } from './context';

let activeProvider: NemotronAgentView | undefined;

export function activate(context: vscode.ExtensionContext): void {
  const provider = new NemotronAgentView(context);
  activeProvider = provider;
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('nemotronAgent.chatView', provider, {
      webviewOptions: { retainContextWhenHidden: true },
    })
  );
  if (getNemotronAgentConfig().webSearchEnabled) {
    void provider.syncWebSearchServer();
  }
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (
        event.affectsConfiguration('nemotronAgent.webSearchEnabled') ||
        event.affectsConfiguration('nemotronAgent.searxngPort')
      ) {
        void provider.syncWebSearchServer();
      }
    })
  );
  if (typeof vscode.window.onDidStartTerminalShellExecution === 'function') {
    const activeExecutions = new Map<vscode.TerminalShellExecution, string>();
    context.subscriptions.push(
      vscode.window.onDidStartTerminalShellExecution((event) => {
        void (async () => {
          let collected = '';
          try {
            for await (const chunk of event.execution.read()) {
              collected += chunk;
              if (collected.length > 8_000) collected = collected.slice(-8_000);
            }
          } catch {
            // Terminal closed or stream interrupted.
          }
          activeExecutions.set(event.execution, collected);
          const pid = await event.terminal.processId;
          recordTerminalOutput(
            event.terminal.name,
            event.execution.commandLine.value,
            collected,
            pid
          );
        })();
      })
    );
    if (typeof vscode.window.onDidEndTerminalShellExecution === 'function') {
      context.subscriptions.push(
        vscode.window.onDidEndTerminalShellExecution((event) => {
          void (async () => {
            const output = activeExecutions.get(event.execution) ?? '';
            activeExecutions.delete(event.execution);
            const pid = await event.terminal.processId;
            if (event.exitCode !== undefined) {
              recordTerminalOutput(
                event.terminal.name,
                event.execution.commandLine.value,
                output,
                pid,
                event.exitCode
              );
            }
          })();
        })
      );
    }
  }
  context.subscriptions.push(
    vscode.commands.registerCommand('nemotronAgent.setApiKey', async () => {
      const value = await vscode.window.showInputBox({
        title: 'NVIDIA API Key',
        prompt: 'Paste your NVIDIA NIM API key. It will be stored in VS Code Secret Storage.',
        password: true,
        ignoreFocusOut: true,
      });
      if (value?.trim()) {
        await context.secrets.store(API_KEY_SECRET, value.trim());
        void vscode.window.showInformationMessage('NVIDIA API key saved securely.');
      }
    })
  );
  context.subscriptions.push(
    vscode.commands.registerCommand('nemotronAgent.clearApiKey', async () => {
      await context.secrets.delete(API_KEY_SECRET);
      void vscode.window.showInformationMessage('NVIDIA API key removed.');
    })
  );
  context.subscriptions.push(
    vscode.commands.registerCommand('nemotronAgent.newChat', () => {
      provider.resetConversation();
      void vscode.commands.executeCommand('workbench.view.extension.nemotronAgent');
    })
  );
  context.subscriptions.push(
    vscode.commands.registerCommand('nemotronAgent.focus', () =>
      vscode.commands.executeCommand('workbench.view.extension.nemotronAgent')
    )
  );
  context.subscriptions.push(
    vscode.commands.registerCommand('nemotronAgent.generateCommitMessage', async () => {
      try {
        await generateGitCommitMessage(context);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        void vscode.window.showErrorMessage(`Nemotron Agent: ${message}`);
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand(
      'nemotronAgent.askAboutSelection',
      async () => {
        const editor = vscode.window.activeTextEditor;
        if (!editor) {
          void vscode.window.showWarningMessage(
            'No active editor. Open a file first.'
          );
          return;
        }

        const selection = editor.selection;
        if (selection.isEmpty) {
          void vscode.window.showWarningMessage(
            'Select some text in the editor first.'
          );
          return;
        }

        const selectedText = editor.document.getText(selection);
        const fileName = editor.document.uri.fsPath.split(/[\\/]/).pop() ?? 'file';
        const startLine = selection.start.line + 1;

        const prompt = `Explain and review the following selected code from \`${fileName}\` (starting at line ${startLine}):

\`\`\`
${selectedText}
\`\`\``;

        // Focus the Nemotron chat view
        await vscode.commands.executeCommand(
          'workbench.view.extension.nemotronAgent'
        );

        // Send the prompt to the webview so it is inserted into the composer
        provider.postToWebview({
          type: 'editorSelection',
          text: prompt,
          file: editor.document.uri.toString(),
          startLine,
        });
      }
    )
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('nemotronAgent.exportChat', async () => {
      const markdown = provider.exportChatMarkdown();
      if (!markdown) {
        void vscode.window.showWarningMessage(
          'No chat to export. Open a conversation first.'
        );
        return;
      }
      const uri = await vscode.window.showSaveDialog({
        title: 'Export Nemotron Chat',
        filters: { Markdown: ['md'], 'Text Files': ['txt'] },
        defaultUri: vscode.Uri.joinPath(
          vscode.workspace.workspaceFolders?.[0]?.uri ?? vscode.Uri.file('.'),
          'nemotron-chat.md'
        ),
      });
      if (!uri) return;

      void vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification,
        title: 'Nemotron Agent',
        cancellable: false,
      }, async (progress) => {
        progress.report({ message: 'Exporting chat…' });
        try {
          await vscode.workspace.fs.writeFile(uri, Buffer.from(markdown, 'utf8'));
          void vscode.window.showInformationMessage(
            `Chat exported to ${uri.fsPath}`
          );
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          void vscode.window.showErrorMessage(
            `Nemotron Agent: Failed to export chat: ${message}`
          );
        }
      });
    })
  );
}

export function deactivate(): Promise<void> | void {
  const provider = activeProvider;
  activeProvider = undefined;
  return provider?.dispose();
}
