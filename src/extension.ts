import * as vscode from 'vscode';
import { NemotronAgentView } from './view';
import { API_KEY_SECRET } from './config';
import { generateGitCommitMessage } from './commitMessage';

export function activate(context: vscode.ExtensionContext): void {
  const provider = new NemotronAgentView(context);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('nemotronAgent.chatView', provider, {
      webviewOptions: { retainContextWhenHidden: true },
    })
  );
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

export function deactivate(): void {}
