import { describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
vi.mock('vscode', () => ({}));
import { cleanCommitMessage, collectCommitDiff } from '../src/commitMessage';

describe('cleanCommitMessage', () => {
  it('removes markdown fences and heading preambles', () => {
    expect(
      cleanCommitMessage(
        '```text\nCommit message: feat(editor): add rich prompt editor\n\nAdds inline formatting.\n```'
      )
    ).toBe('feat(editor): add rich prompt editor\n\nAdds inline formatting.');
  });

  it('keeps only a compact subject and short body', () => {
    expect(
      cleanCommitMessage(
        'fix(chat): restore recent conversations\nImprove chat hydration from workspace state.\nAdditional details should be omitted.'
      )
    ).toBe(
      'fix(chat): restore recent conversations\nImprove chat hydration from workspace state.\nAdditional details should be omitted.'
    );
  });

  it('returns an empty string for empty model output', () => {
    expect(cleanCommitMessage('  ')).toBe('');
  });
});

describe('collectCommitDiff', () => {
  it('uses staged changes only when the index contains staged files', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'nemotron-commit-'));
    try {
      execFileSync('git', ['init'], { cwd: root });
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root });
      await writeFile(path.join(root, 'staged.txt'), 'before\n');
      await writeFile(path.join(root, 'working.txt'), 'before\n');
      await mkdir(path.join(root, 'secrets'), { recursive: true });
      await writeFile(path.join(root, 'secrets', '.env.local'), 'TOKEN=must-not-leak\n');
      execFileSync('git', ['add', '.'], { cwd: root });
      execFileSync('git', ['commit', '-m', 'initial'], { cwd: root });
      await writeFile(path.join(root, 'staged.txt'), 'staged update\n');
      await writeFile(path.join(root, 'secrets', '.env.local'), 'TOKEN=must-not-leak-now\n');
      execFileSync('git', ['add', 'staged.txt', 'secrets/.env.local'], { cwd: root });
      await writeFile(path.join(root, 'working.txt'), 'unstaged update\n');
      await writeFile(path.join(root, 'new-file.txt'), 'untracked content\n');
      const result = await collectCommitDiff(root);
      expect(result.staged).toBe(true);
      expect(result.diff).toContain('staged.txt');
      expect(result.diff).not.toContain('working.txt');
      expect(result.diff).not.toContain('new-file.txt');
      expect(result.diff).not.toContain('must-not-leak-now');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('includes tracked and readable untracked changes when nothing is staged', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'nemotron-commit-'));
    try {
      execFileSync('git', ['init'], { cwd: root });
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root });
      await writeFile(path.join(root, 'tracked.txt'), 'before\n');
      execFileSync('git', ['add', '.'], { cwd: root });
      execFileSync('git', ['commit', '-m', 'initial'], { cwd: root });
      await writeFile(path.join(root, 'tracked.txt'), 'working tree update\n');
      await writeFile(path.join(root, 'untracked.txt'), 'new feature\n');
      await mkdir(path.join(root, 'secrets'), { recursive: true });
      await writeFile(path.join(root, 'secrets', '.env.local'), 'DO_NOT_INCLUDE=secret\n');
      const result = await collectCommitDiff(root);
      expect(result.staged).toBe(false);
      expect(result.diff).toContain('tracked.txt');
      expect(result.diff).toContain('untracked.txt');
      expect(result.diff).not.toContain('DO_NOT_INCLUDE');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
