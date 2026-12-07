import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { makeSampleRepo } from '../scripts/make-sample-repo.mjs';
import { ChangeSetError, findRoot, loadChangeSet } from '../src/core/changeset';
import { diffStats, findFile } from '../src/shared/diff';
import { fixtureDiffText, fixtureDir, tempDir } from './helpers';

describe('loadChangeSet', () => {
  let repo: string;
  let shas: { base: string; head: string; diff: string };

  beforeAll(() => {
    repo = tempDir();
    shas = makeSampleRepo(repo);
  });

  it('produces the committed fixture diff (fixtures/sample/changes.diff is up to date)', () => {
    expect(shas.diff).toBe(fixtureDiffText());
  });

  it('refs mode: detects the base branch and diffs from the merge-base', async () => {
    const cs = await loadChangeSet(repo, { mode: 'refs' });
    expect(cs).toMatchObject({ mode: 'refs', isGit: true, root: repo });
    expect(cs.base).toEqual({ ref: 'main', sha: shas.base });
    expect(cs.head).toEqual({ ref: 'feature/delivery-webhooks', sha: shas.head });
    expect(diffStats(cs.diff)).toEqual({ files: 16, hunks: 20, additions: 256, deletions: 45 });
  });

  it('refs mode: reads both sides of a file from git, including across a rename', async () => {
    const cs = await loadChangeSet(repo, { mode: 'refs', base: shas.base, head: shas.head, exact: true });
    const app = findFile(cs.diff, 'api/src/app.ts')!;
    expect(await cs.readFile('old', app)).toContain('legacyStatusRouter');
    expect(await cs.readFile('new', app)).toContain('webhooksRouter');
    const renamed = findFile(cs.diff, 'api/src/lib/format.ts')!;
    expect(await cs.readFile('old', renamed)).toContain('formatEta');
    const deleted = findFile(cs.diff, 'api/src/routes/legacy-status.ts')!;
    expect(await cs.readFile('new', deleted)).toBeNull();
    expect(await cs.readFile('new', findFile(cs.diff, 'docs/webhook-flow.png')!)).toBeNull();
  });

  it('refs mode: works from a subdirectory and explains unknown refs', async () => {
    const cs = await loadChangeSet(path.join(repo, 'api', 'src'), { mode: 'refs' });
    expect(cs.root).toBe(repo);
    await expect(loadChangeSet(repo, { mode: 'refs', base: 'origin/nope' })).rejects.toThrow(/Cannot resolve "origin\/nope"/);
  });

  it('never includes .review/ in the change set', async () => {
    mkdirSync(path.join(repo, '.review'), { recursive: true });
    writeFileSync(path.join(repo, '.review', 'journal.md'), '# journal\n');
    const cs = await loadChangeSet(repo, { mode: 'worktree' });
    expect(cs.diff.files.map((f) => f.path)).not.toContain('.review/journal.md');
    rmSync(path.join(repo, '.review'), { recursive: true });
  });

  it('worktree mode: staged, unstaged and untracked changes; CRLF and binary untracked files', async () => {
    writeFileSync(path.join(repo, 'api', 'src', 'config.ts'), '// changed\n', { flag: 'a' });
    mkdirSync(path.join(repo, 'notes'));
    writeFileSync(path.join(repo, 'notes', 'todo.txt'), 'one\r\ntwo\r\n');
    writeFileSync(path.join(repo, 'notes', 'blob.bin'), Buffer.from([0, 1, 2, 0, 255]));
    try {
      const cs = await loadChangeSet(repo, { mode: 'worktree' });
      expect(cs.base.sha).toBe(shas.head);
      expect(cs.head.sha).toMatch(/^worktree-[0-9a-f]{12}$/);
      expect(cs.diff.files.map((f) => [f.path, f.status, f.binary])).toEqual([
        ['api/src/config.ts', 'modified', false],
        ['notes/blob.bin', 'added', true],
        ['notes/todo.txt', 'added', false],
      ]);
      const todo = findFile(cs.diff, 'notes/todo.txt')!;
      expect(todo.crlf).toBe(true);
      expect(todo.hunks[0]!.rows.map((r) => r.text)).toEqual(['one', 'two']);
      expect(await cs.readFile('new', todo)).toBe('one\r\ntwo\r\n');
      expect(await cs.readFile('old', findFile(cs.diff, 'api/src/config.ts')!)).not.toContain('// changed');
    } finally {
      rmSync(path.join(repo, 'notes'), { recursive: true });
    }
  });

  it('patch mode: works outside git, with no file contents', async () => {
    const dir = tempDir();
    writeFileSync(path.join(dir, 'mr-42.diff'), fixtureDiffText());
    const cs = await loadChangeSet(dir, { mode: 'patch', patchFile: 'mr-42.diff' });
    expect(cs).toMatchObject({ mode: 'patch', isGit: false, patchFile: 'mr-42.diff' });
    expect(cs.head.sha).toBe('patch-932236c9e1ea');
    expect(await cs.readFile('new', findFile(cs.diff, 'api/src/app.ts')!)).toBeNull();
  });

  it('patch mode: uses local files for context only when they match the patch', async () => {
    const patch = path.join(tempDir(), 'mr.diff');
    writeFileSync(patch, fixtureDiffText());
    const cs = await loadChangeSet(repo, { mode: 'patch', patchFile: patch });
    const app = findFile(cs.diff, 'api/src/app.ts')!;
    expect(await cs.readFile('new', app)).toContain('webhooksRouter');
    expect(await cs.readFile('old', app)).toBeNull();
    // A local file that differs on a patched line is not the patched version: no context from it.
    const shipments = path.join(repo, 'web', 'src', 'api.ts');
    writeFileSync(shipments, readFileSync(shipments, 'utf8').replace('statusUpdatedAt', 'changedLocally'));
    expect(await cs.readFile('new', findFile(cs.diff, 'web/src/api.ts')!)).toBeNull();
  });

  it('patch mode: refuses a multi-commit patch series with advice', async () => {
    const dir = tempDir();
    const one = `From 0123456789abcdef0123456789abcdef01234567 Mon Sep 17 00:00:00 2001\nSubject: x\n\n---\ndiff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-a\n+b\n`;
    writeFileSync(path.join(dir, 'series.patch'), one + one);
    await expect(loadChangeSet(dir, { mode: 'patch', patchFile: 'series.patch' })).rejects.toThrow(/\.diff/);
    await expect(loadChangeSet(dir, { mode: 'patch', patchFile: 'missing.diff' })).rejects.toBeInstanceOf(ChangeSetError);
  });

  it('git modes need a git repository', async () => {
    await expect(loadChangeSet(tempDir(), { mode: 'refs' })).rejects.toThrow(/--patch/);
  });
});

describe('findRoot', () => {
  it('treats a folder with its own .review/ as the root even inside another repository', async () => {
    expect(await findRoot(fixtureDir)).toEqual({ root: fixtureDir, isGit: false });
  });
});
