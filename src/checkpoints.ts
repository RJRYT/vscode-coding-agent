import * as vscode from 'vscode';
import { resolveWorkspaceTarget } from './security';

interface FileSnapshot {
  relativePath: string;
  existed: boolean;
  bytes?: Uint8Array;
}

export interface CheckpointSummary {
  id: string;
  createdAt: number;
  files: string[];
}

/**
 * Lightweight per-turn file checkpoint manager.
 * Captures pre-edit snapshots of workspace files touched during a turn so the
 * user can roll back multi-file changes in one click without touching Git state.
 */
export class CheckpointManager {
  private readonly checkpoints = new Map<string, Map<string, FileSnapshot>>();
  private activeCheckpointId: string | null = null;

  beginTurn(): string {
    const id = `cp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    this.activeCheckpointId = id;
    this.checkpoints.set(id, new Map());
    // Keep at most 30 checkpoints in memory per session.
    if (this.checkpoints.size > 30) {
      const oldest = this.checkpoints.keys().next().value;
      if (oldest) this.checkpoints.delete(oldest);
    }
    return id;
  }

  async capturePath(relativePath: string): Promise<void> {
    if (!this.activeCheckpointId || !relativePath.trim()) return;
    const map = this.checkpoints.get(this.activeCheckpointId);
    if (!map || map.has(relativePath)) return;
    try {
      const resolved = resolveWorkspaceTarget(relativePath);
      try {
        const bytes = await vscode.workspace.fs.readFile(resolved.uri);
        map.set(relativePath, { relativePath, existed: true, bytes });
      } catch {
        map.set(relativePath, { relativePath, existed: false });
      }
    } catch {
      // Ignore invalid/out-of-workspace paths; security layer handles them.
    }
  }

  finishTurn(): CheckpointSummary | null {
    const id = this.activeCheckpointId;
    this.activeCheckpointId = null;
    if (!id) return null;
    const map = this.checkpoints.get(id);
    if (!map || map.size === 0) {
      this.checkpoints.delete(id);
      return null;
    }
    return {
      id,
      createdAt: Date.now(),
      files: [...map.keys()],
    };
  }

  async restore(id: string): Promise<string[]> {
    const map = this.checkpoints.get(id);
    if (!map) throw new Error('Checkpoint not found or expired.');
    const restored: string[] = [];
    for (const snap of map.values()) {
      const resolved = resolveWorkspaceTarget(snap.relativePath);
      if (snap.existed && snap.bytes) {
        await vscode.workspace.fs.writeFile(resolved.uri, snap.bytes);
      } else {
        await vscode.workspace.fs.delete(resolved.uri, { useTrash: true }).then(undefined, () => undefined);
      }
      restored.push(snap.relativePath);
    }
    return restored;
  }
}
