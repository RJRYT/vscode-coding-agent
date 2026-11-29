import * as vscode from 'vscode';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { lstat, readFile } from 'node:fs/promises';
import * as path from 'node:path';
import { API_KEY_SECRET, getNemotronAgentConfig } from './config';
import type { NemotronAgentConfig } from './config';

const execFileAsync = promisify(execFile);
const MAX_DIFF_CHARS = 100_000;
const MAX_UNTRACKED_FILE_BYTES = 128 * 1024;
const SECRET_OR_BINARY_PATH =
  /(^|\/)(?:\.env(?:\.[^/]*)?|[^/]+\.(?:pem|key|p12|pfx|jks|keystore)|id_rsa|id_ed25519|node_modules|\.git)(?:\/|$)/i;
const safeGitPathspecs = (paths: string[]) =>
  paths
    .filter((file) => !SECRET_OR_BINARY_PATH.test(file.replace(/\\/g, '/')))
    .map((file) => `:(literal)${file}`);

interface GitInputBox {
  value: string;
}
interface GitRepository {
  rootUri: vscode.Uri;
  inputBox: GitInputBox;
  state: { indexChanges: unknown[]; workingTreeChanges: unknown[]; untrackedChanges: unknown[] };
}
interface GitExtensionApi {
  repositories: GitRepository[];
}
interface GitExtensionExports {
  getAPI(version: 1): GitExtensionApi;
}

async function git(cwd: string, args: string[]): Promise<string> {
  const result = await execFileAsync('git', args, {
    cwd,
    maxBuffer: 12 * 1024 * 1024,
    encoding: 'utf8',
  });
  return String(result.stdout || '');
}

function clipDiff(value: string): string {
  if (value.length <= MAX_DIFF_CHARS) return value;
  return `${value.slice(0, MAX_DIFF_CHARS)}\n\n[Diff truncated to fit the commit-message request.]`;
}

export async function collectCommitDiff(
  repositoryPath: string
): Promise<{ diff: string; staged: boolean }> {
  const stagedPaths = (await git(repositoryPath, ['diff', '--cached', '--name-only', '-z']))
    .split('\0')
    .filter(Boolean);
  if (stagedPaths.length) {
    const safePaths = safeGitPathspecs(stagedPaths);
    if (!safePaths.length)
      throw new Error(
        'Staged changes contain only sensitive files, so they were not sent to the model.'
      );
    const diff = await git(repositoryPath, [
      'diff',
      '--cached',
      '--no-ext-diff',
      '--no-textconv',
      '--unified=3',
      '--',
      ...safePaths,
    ]);
    if (!diff.trim())
      throw new Error('Staged changes were found, but Git returned an empty staged diff.');
    return { diff: clipDiff(diff), staged: true };
  }

  const parts: string[] = [];
  const trackedPaths = (await git(repositoryPath, ['diff', '--name-only', '-z']))
    .split('\0')
    .filter(Boolean);
  const safeTrackedPaths = safeGitPathspecs(trackedPaths);
  if (safeTrackedPaths.length) {
    const trackedDiff = await git(repositoryPath, [
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--unified=3',
      '--',
      ...safeTrackedPaths,
    ]);
    if (trackedDiff.trim()) parts.push(trackedDiff);
  }

  const untracked = await git(repositoryPath, ['ls-files', '--others', '--exclude-standard', '-z']);
  for (const relativePath of untracked.split('\0').filter(Boolean)) {
    const normalized = relativePath.replace(/\\/g, '/');
    if (SECRET_OR_BINARY_PATH.test(normalized)) continue;
    const absolutePath = path.resolve(repositoryPath, relativePath);
    const relativeCheck = path.relative(repositoryPath, absolutePath);
    if (relativeCheck.startsWith('..') || path.isAbsolute(relativeCheck)) continue;
    try {
      const metadata = await lstat(absolutePath);
      if (
        !metadata.isFile() ||
        metadata.isSymbolicLink() ||
        metadata.size > MAX_UNTRACKED_FILE_BYTES
      )
        continue;
      const buffer = await readFile(absolutePath);
      if (buffer.includes(0)) continue;
      const content = buffer.toString('utf8');
      parts.push(
        `diff --git a/${normalized} b/${normalized}\nnew file mode 100644\n--- /dev/null\n+++ b/${normalized}\n@@ -0,0 +1,${content.split(/\r?\n/).length} @@\n${content
          .split(/\r?\n/)
          .map((line: string) => `+${line}`)
          .join('\n')}`
      );
    } catch {
      // Ignore files that disappear or cannot be read while collecting the snapshot.
    }
  }

  const diff = parts.join('\n\n');
  if (!diff.trim()) throw new Error('There are no staged or uncommitted changes to summarize.');
  return { diff: clipDiff(diff), staged: false };
}

export function cleanCommitMessage(value: string): string {
  return value
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .trim()
    .replace(/^(?:here(?:'s| is) (?:the )?(?:suggested )?commit message)\s*[:\-]?\s*/i, '')
    .replace(/^```(?:text|gitcommit)?\s*/i, '')
    .replace(/\s*```$/, '')
    .replace(/^(?:commit message|message)\s*:\s*/i, '')
    .trim()
    .split('\n')
    .slice(0, 3)
    .join('\n')
    .slice(0, 500)
    .trim();
}

async function requestCommitMessage(
  diff: string,
  apiKey: string,
  config: NemotronAgentConfig
): Promise<string> {
  const response = await fetch(`${config.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(60_000),
    body: JSON.stringify({
      model: config.model,
      stream: false,
      temperature: 0.2,
      max_tokens: 1024,
      chat_template_kwargs: { enable_thinking: false, force_nonempty_content: true },

      messages: [
        {
          role: 'system',
          content:
            'You are an expert Git commit message writer. Analyze the provided diff and generate a concise, accurate commit message that reflects the actual changes.\n\n' +
            'FORMAT SELECTION:\n' +
            '1. For a single focused change, use a normal one-line commit message.\n' +
            '2. For multiple related changes or a substantial feature containing several distinct improvements, use a subject followed by concise bullet points.\n' +
            '3. Do not use bullet points for trivial, single-purpose, or narrowly scoped changes.\n\n' +
            'ONE-LINE FORMAT:\n' +
            'feat: briefly describe the change\n\n' +
            'MULTI-CHANGE FORMAT:\n' +
            'feat: summarize the overall change\n\n' +
            '- Briefly describe the first important change\n' +
            '- Briefly describe the second important change\n' +
            '- Briefly describe other significant changes when necessary\n\n' +
            'RULES:\n' +
            '- Prefer Conventional Commits prefixes: feat:, fix:, refactor:, docs:, test:, chore:, perf:, style:.\n' +
            '- Use imperative wording for the subject.\n' +
            '- Keep the subject within 72 characters when possible.\n' +
            '- The subject must provide a master summary of the changes.\n' +
            '- Bullet points must describe distinct, meaningful changes, not repeat the subject.\n' +
            '- Keep every bullet short, specific, and focused on its actual change.\n' +
            '- Include only significant changes; omit minor implementation details and insignificant file changes.\n' +
            '- Do not invent features, behavior, or modifications absent from the diff.\n' +
            '- Choose the message format based on the actual complexity and scope of the diff.\n' +
            '- Return ONLY the commit message. No explanations, headings, preambles, quotation marks, alternatives, or Markdown code fences.\n' +
            '- Never produce the same generic message for different diffs; describe the actual changes.',
        },
        {
          role: 'user',
          content:
            `Analyze these Git changes and write the most appropriate commit message.\n\n` +
            `Use a single-line message for a focused change. Use a master summary with concise bullet points only when multiple significant changes justify it.\n\n` +
            `DIFF:\n${diff}`,
        },
      ],
    }),
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 500);
    throw new Error(`NVIDIA API request failed (${response.status}): ${detail}`);
  }
  const payload = (await response.json()) as {
    choices?: Array<{
      message?: { content?: unknown; reasoning_content?: unknown };
      text?: unknown;
    }>;
    output_text?: unknown;
  };
  const choice = payload.choices?.[0];
  const content = choice?.message?.content ?? choice?.text ?? payload.output_text;
  const contentText =
    typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content
            .map((part) =>
              part && typeof part === 'object' && 'text' in part
                ? String((part as { text: unknown }).text)
                : ''
            )
            .join('\n')
        : '';
  const message = cleanCommitMessage(contentText);
  if (!message)
    throw new Error(
      'Nemotron returned no commit text. The provider may have used its output budget for reasoning; try again or select a non-reasoning model.'
    );
  return message;
}

export async function generateGitCommitMessage(context: vscode.ExtensionContext): Promise<void> {
  const apiKey = await context.secrets.get(API_KEY_SECRET);
  if (!apiKey) {
    const action = await vscode.window.showWarningMessage(
      'Configure your NVIDIA API key before generating a commit message.',
      'Set API Key'
    );
    if (action === 'Set API Key') await vscode.commands.executeCommand('nemotronAgent.setApiKey');
    return;
  }

  const extension = vscode.extensions.getExtension<GitExtensionExports>('vscode.git');
  if (!extension) throw new Error('The built-in VS Code Git extension is unavailable.');
  const gitExtension = extension.isActive ? extension.exports : await extension.activate();
  const repositories = gitExtension.getAPI(1).repositories;
  if (!repositories.length) throw new Error('Open a Git repository to generate a commit message.');

  const activeFile = vscode.window.activeTextEditor?.document.uri.fsPath;
  const ordered = [...repositories].sort((a, b) => {
    const aMatch = activeFile?.startsWith(a.rootUri.fsPath) ? 1 : 0;
    const bMatch = activeFile?.startsWith(b.rootUri.fsPath) ? 1 : 0;
    return bMatch - aMatch;
  });

  let selected: GitRepository | undefined;
  let snapshot: { diff: string; staged: boolean } | undefined;
  let lastError: unknown;
  for (const repository of ordered) {
    try {
      const result = await collectCommitDiff(repository.rootUri.fsPath);
      selected = repository;
      snapshot = result;
      break;
    } catch (error) {
      lastError = error;
    }
  }
  if (!selected || !snapshot) {
    if (
      lastError instanceof Error &&
      !lastError.message.includes('no staged or uncommitted changes')
    )
      throw lastError;
    throw new Error(
      'No staged, modified, or untracked changes were found in the open Git repositories.'
    );
  }

  await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: 'Nemotron: Generating commit message…',
      cancellable: false,
    },
    async () => {
      const settings: NemotronAgentConfig = {
        ...getNemotronAgentConfig(),
        maxTokens: 180,
        reasoning: false,
      };
      const message = await requestCommitMessage(snapshot.diff, apiKey, settings);
      selected!.inputBox.value = message;
      void vscode.window.showInformationMessage(
        `Commit message generated from ${snapshot.staged ? 'staged' : 'uncommitted'} changes and inserted into Source Control.`
      );
    }
  );
}
