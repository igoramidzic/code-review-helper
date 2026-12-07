import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { makeSampleRepo } from '../scripts/make-sample-repo.mjs';
import { main } from '../src/cli/run';
import { ChangeSetError, loadChangeSet } from '../src/core/changeset';
import { fenceFor, fixedMeta, journalSection, runPrepare } from '../src/core/prepare';
import { splitIntoParts } from '../src/core/prompt';
import { runValidate } from '../src/core/validate';
import { fixtureDiff, fixtureDir, tempDir } from './helpers';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
}

describe('crh prepare', () => {
  let repo: string;
  let shas: { base: string; head: string };

  beforeAll(() => {
    repo = tempDir();
    shas = makeSampleRepo(repo);
  });

  it('writes a self-contained request: fixed meta, rules, numbered diff, validate command', async () => {
    const result = await runPrepare({ root: repo, spec: { mode: 'refs' } });
    const text = readFileSync(result.requestPath, 'utf8');
    expect(path.relative(repo, result.requestPath).split(path.sep).join('/')).toBe('.review/generate-request.md');
    expect(text).toContain(`"sha": "${shas.base}"`);
    expect(text).toContain(`"sha": "${shas.head}"`);
    expect(text).toContain('"mode": "refs"');
    expect(text).toContain('## Order: tell it as a story');
    expect(text).toContain('### api/src/routes/webhooks.ts (added)');
    expect(text).toContain('### api/src/lib/format.ts (renamed from api/src/utils/format.ts)');
    expect(text).toContain('(no text hunks: list this file in "mechanical" without ranges)');
    expect(text).toMatch(/node ".*bin[\\/]crh\.js" validate --repo "/);
    expect(text).toContain('There is no `.review/journal.md`');
    expect(result.journalFound).toBe(false);
    expect(result.partPaths).toEqual([]);
    // The schema is copied next to the request, and scratch files are ignored by git.
    expect(JSON.parse(readFileSync(result.schemaPath, 'utf8'))).toHaveProperty('properties.steps');
    expect(git(repo, 'status', '--porcelain').trim()).toBe('?? .review/');
    expect(git(repo, 'status', '--porcelain', '--untracked-files=all').trim()).toBe('?? .review/.gitignore');
  });

  it('includes the journal and extra context, fenced so that their own fences cannot break out', async () => {
    cpSync(path.join(fixtureDir, '.review', 'journal.md'), path.join(repo, '.review', 'journal.md'));
    const result = await runPrepare({ root: repo, spec: { mode: 'refs' }, context: 'Ticket PARCEL-212\n```\ncode\n```' });
    const text = readFileSync(result.requestPath, 'utf8');
    expect(result.journalFound).toBe(true);
    expect(text).toContain('## [D1] decision | 2026-11-02T08:55Z');
    expect(text).toContain('## Additional context from the person who asked');
    expect(text).toContain('````text\nTicket PARCEL-212');
    expect(fenceFor('a ```` b')).toBe('`````');
    expect(journalSection('x\n```js\n1\n```')).toContain('````markdown');
  });

  it('a walkthrough that copies the fixed meta validates, also after the review files are committed', async () => {
    const cs = await loadChangeSet(repo, { mode: 'refs' });
    const wt = JSON.parse(readFileSync(path.join(fixtureDir, '.review', 'walkthrough.json'), 'utf8')) as { meta: Record<string, unknown> };
    wt.meta = { ...wt.meta, ...fixedMeta(cs) };
    writeFileSync(path.join(repo, '.review', 'walkthrough.json'), JSON.stringify(wt, null, 2));
    expect((await runValidate({ root: repo })).ok).toBe(true);

    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'Add review journal and walkthrough');
    const committed = await runValidate({ root: repo });
    expect(committed.ok).toBe(true);
    expect(committed.review.stale).toBeNull();

    writeFileSync(path.join(repo, 'api', 'src', 'extra.ts'), 'export const x = 1;\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'More code');
    expect((await runValidate({ root: repo })).review.stale).toMatch(/Later commits are not covered/);
  });

  it('splits a large diff into part files and removes parts from an earlier run', async () => {
    const big = tempDir();
    makeSampleRepo(big);
    const result = await runPrepare({ root: big, spec: { mode: 'refs' }, inlineLines: 100, partLines: 150 });
    expect(result.partPaths.length).toBeGreaterThan(2);
    const request = readFileSync(result.requestPath, 'utf8');
    expect(request).toContain(`## The diff (in ${result.partPaths.length} parts)`);
    expect(request).toContain('.review/generate-parts/part-01.md');
    expect(request).not.toContain('### api/src/routes/webhooks.ts (added)');
    const all = result.partPaths.map((p) => readFileSync(p, 'utf8')).join('\n');
    for (const file of (await loadChangeSet(big, { mode: 'refs' })).diff.files) expect(all).toContain(`### ${file.path} (`);

    const again = await runPrepare({ root: big, spec: { mode: 'refs' } });
    expect(again.partPaths).toEqual([]);
    expect(existsSync(path.join(big, '.review', 'generate-parts'))).toBe(false);
  });

  it('works from a diff file in a folder that is not a git repository', async () => {
    const dir = tempDir();
    cpSync(path.join(fixtureDir, 'changes.diff'), path.join(dir, 'mr-212.diff'));
    const result = await runPrepare({ root: dir, spec: { mode: 'patch', patchFile: path.join(dir, 'mr-212.diff') } });
    const text = readFileSync(result.requestPath, 'utf8');
    expect(text).toContain('"patchFile": "mr-212.diff"');
    expect(text).toContain('The code may not be checked out here');
  });

  it('covers uncommitted and untracked files with --worktree, and refuses an empty change set', async () => {
    const dir = tempDir();
    makeSampleRepo(dir);
    await expect(runPrepare({ root: dir, spec: { mode: 'worktree' } })).rejects.toBeInstanceOf(ChangeSetError);
    mkdirSync(path.join(dir, 'notes'));
    writeFileSync(path.join(dir, 'notes', 'new file.md'), 'hello\n');
    const result = await runPrepare({ root: dir, spec: { mode: 'worktree' } });
    const text = readFileSync(result.requestPath, 'utf8');
    expect(text).toContain('### notes/new file.md (added)');
    expect(text).toContain('"mode": "worktree"');
  });

  it('is reachable from the command line', async () => {
    const dir = tempDir();
    makeSampleRepo(dir);
    writeFileSync(path.join(dir, 'ticket.txt'), 'From the ticket: NorthPost switches off polling on 15 January.\n');
    const lines: string[] = [];
    const log = console.log;
    console.log = (...a: unknown[]) => void lines.push(a.join(' '));
    try {
      expect(await main(['prepare', '--base', 'main', '--context-file', 'ticket.txt', '--part-lines', '120'], dir)).toBe(0);
      expect(await main(['prepare', '--part-lines', 'many'], dir)).toBe(2);
    } catch (err) {
      console.log = log;
      throw err;
    } finally {
      console.log = log;
    }
    expect(lines.join('\n')).toContain('Read .review/generate-request.md and follow it.');
    expect(readFileSync(path.join(dir, '.review', 'generate-request.md'), 'utf8')).toContain('NorthPost switches off polling');
    expect(readdirSync(path.join(dir, '.review', 'generate-parts')).length).toBeGreaterThan(1);
  });
});

describe('splitIntoParts', () => {
  const files = fixtureDiff().files;

  it('keeps every hunk exactly once and keeps small files whole', () => {
    const parts = splitIntoParts(files, 150);
    const hunks = parts.flatMap((p) => p.files.flatMap((f) => f.hunks.map((h) => `${f.path}#${h.index}`)));
    const expected = files.flatMap((f) => f.hunks.map((h) => `${f.path}#${h.index}`));
    expect(hunks.sort()).toEqual(expected.sort());
    expect(new Set(hunks).size).toBe(hunks.length);
    // Files without hunks (binary, pure rename) must still be listed somewhere.
    const listed = new Set(parts.flatMap((p) => p.files.map((f) => f.path)));
    for (const f of files) expect(listed.has(f.path)).toBe(true);
    expect(parts.map((p) => p.number)).toEqual(parts.map((_p, i) => i + 1));
  });

  it('splits an oversized file between hunks and keeps the original hunk numbers', () => {
    const shipments = files.find((f) => f.path === 'api/src/routes/shipments.ts')!;
    expect(shipments.hunks.length).toBe(3);
    const parts = splitIntoParts([shipments], 15);
    expect(parts.length).toBeGreaterThan(1);
    const last = parts[parts.length - 1]!;
    expect(last.text).toContain('Hunk 3/3:');
    expect(last.text).toMatch(/this part holds hunks \d-3 of 3 of this file/);
    expect(parts[0]!.text).toContain('Hunk 1/3:');
  });
});
