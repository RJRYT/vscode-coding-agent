import * as child_process from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { promisify } from 'node:util';
import * as vscode from 'vscode';
import type { AgentLogger } from './logger';

const execAsync = promisify(child_process.exec);

interface HooksConfig {
  preTool?: Record<string, string>;
  postTool?: Record<string, string>;
  postTurn?: string;
}

/**
 * Executes workspace-configured lifecycle/tool hooks from `.vscode/nemotron-hooks.json`
 * when `hooksEnabled` is true and the workspace is trusted.
 */
export class HookManager {
  constructor(private readonly logger?: AgentLogger) {}

  private async loadHooks(): Promise<HooksConfig | null> {
    if (!vscode.workspace.isTrusted) return null;
    const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!root) return null;
    const file = path.join(root, '.vscode', 'nemotron-hooks.json');
    try {
      const raw = await fs.readFile(file, 'utf8');
      const parsed = JSON.parse(raw) as unknown;
      return parsed && typeof parsed === 'object' ? (parsed as HooksConfig) : null;
    } catch {
      return null;
    }
  }

  async runToolHook(
    phase: 'preTool' | 'postTool',
    toolName: string,
    enabled: boolean
  ): Promise<void> {
    if (!enabled) return;
    const hooks = await this.loadHooks();
    const cmd = hooks?.[phase]?.[toolName];
    if (typeof cmd !== 'string' || !cmd.trim()) return;
    await this.execHook(`${phase}:${toolName}`, cmd.trim());
  }

  async runPostTurn(enabled: boolean): Promise<void> {
    if (!enabled) return;
    const hooks = await this.loadHooks();
    const cmd = hooks?.postTurn;
    if (typeof cmd !== 'string' || !cmd.trim()) return;
    await this.execHook('postTurn', cmd.trim());
  }

  private async execHook(label: string, command: string): Promise<void> {
    const cwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!cwd) return;
    try {
      await execAsync(command, {
        cwd,
        timeout: 30_000,
        windowsHide: true,
        shell: process.platform === 'win32' ? undefined : '/bin/bash',
      });
      this.logger?.write({
        level: 'info',
        event: 'hook.executed',
        details: { label, command },
      });
    } catch (error: unknown) {
      this.logger?.write({
        level: 'warn',
        event: 'hook.failed',
        details: {
          label,
          command,
          reason: error instanceof Error ? error.message : String(error),
        },
      });
    }
  }
}
