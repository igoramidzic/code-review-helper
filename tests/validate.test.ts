import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeSampleRepo } from '../scripts/make-sample-repo.mjs';
import { main } from '../src/cli/run';
import { formatValidation, runValidate } from '../src/core/validate';
import { copyFixture, fixtureDir, fixtureDiffText, tempDir } from './helpers';

/** Just enough of the file's shape for the edits these tests make. */
interface Raw {
  meta: { base: { ref?: string; sha: string }; head: { ref?: string; sha: string }; source: { mode: string; patchFile?: string } };
  overview?: unknown;
  steps: Array<{ id: string; anchors: unknown[] }>;
  mechanical: Array<{ file: string }>;
}

function edit(root: string, change: (wt: Raw) => void): void {
  const file = path.join(root, '.review', 'walkthrough.json');
  const wt = JSON.parse(readFileSync(file, 'utf8')) as Raw;
  change(wt);
  writeFileSync(file, JSON.stringify(wt, null, 2));
}

/** A real two-commit repository with the fixture walkthrough rewritten for ref mode. */
function sampleRepoWithWalkthrough(): { root: string; base: string; head: string } {
  const root = tempDir();
  const shas = makeSampleRepo(root);
  mkdirSync(path.join(root, '.review'));
  const wt = JSON.parse(readFileSync(path.join(fixtureDir, '.review', 'walkthrough.json'), 'utf8'));
  wt.meta.base = { ref: 'main', sha: shas.base };
  wt.meta.head = { ref: 'feature/delivery-webhooks', sha: shas.head };
  wt.meta.source = { mode: 'refs' };
  writeFileSync(path.join(root, '.review', 'walkthrough.json'), JSON.stringify(wt, null, 2));
  return { root, base: shas.base, head: shas.head };
}

describe('crh validate', () => {
  it('passes the fixture in patch mode', async () => {
    const result = await runValidate({ root: copyFixture() });
    expect(result.ok).toBe(true);
    const text = formatValidation(result);
    expect(text).toContain('diff: 16 files, 20 hunks, +256 -45');
    expect(text).toContain('OK. All 301 changed lines are covered: 279 in 11 steps, 22 mechanical.');
  });

  it('passes in ref mode against a real repository, re-deriving the diff from the recorded SHAs', async () => {
    const { root, base, head } = sampleRepoWithWalkthrough();
    const result = await runValidate({ root });
    expect(result.ok).toBe(true);
    expect(formatValidation(result)).toContain(`git diff -M ${base} ${head}`);
  });

  it('fails and names the uncovered lines when a step is missing', async () => {
    const root = copyFixture();
    edit(root, (wt) => {
      wt.steps = wt.steps.filter((s) => s.id !== 'signature-check');
      wt.mechanical = wt.mechanical.filter((m) => m.file !== 'docs/webhook-flow.png');
    });
    const result = await runValidate({ root });
    expect(result.ok).toBe(false);
    const text = formatValidation(result);
    expect(text).toContain('ERROR  Uncovered changes: 33 changed line(s) in 1 region(s) and 1 file(s) with no line changes.');
    expect(text).toContain('api/src/routes/webhooks.ts: new lines 1-33 (hunk 1, @@ -0,0 +1,74 @@)');
    expect(text).toContain('docs/webhook-flow.png: binary file added (add to "mechanical" without "ranges")');
    expect(text).toMatch(/FAILED\. 301 changed lines: 246 in steps, 22 mechanical, 33 uncovered; 0 error\(s\)\./);
  });

  it('explains range errors with hints, and --snap repairs them in place', async () => {
    const root = copyFixture();
    edit(root, (wt) => {
      wt.steps.find((s) => s.id === 'mount-order')!.anchors = [{ file: 'api\\src\\app.ts', startLine: 3, endLine: 40, side: 'new' }];
    });
    const before = await runValidate({ root });
    expect(before.ok).toBe(false);
    const text = formatValidation(before);
    expect(text).toContain('steps[2].anchors[0]: api/src/app.ts: endLine 40 (new side) is not a line in the diff.');
    expect(text).toContain('hint: Nearest diff line: 17.');

    const after = await runValidate({ root, snap: true });
    expect(after.snapped).toEqual([{ where: 'steps[2].anchors[0]', from: '3-40', to: '3-17' }]);
    expect(after.ok).toBe(true);
    const saved = JSON.parse(readFileSync(path.join(root, '.review', 'walkthrough.json'), 'utf8'));
    expect(saved.steps[2].anchors[0]).toEqual({ file: 'api/src/app.ts', startLine: 3, endLine: 17, side: 'new' });
    expect(formatValidation(after)).toContain('SNAPPED  1 range(s)');
  });

  it('reports schema problems and missing files as failures', async () => {
    const root = copyFixture();
    edit(root, (wt) => {
      delete wt.overview;
    });
    const bad = await runValidate({ root });
    expect(bad.ok).toBe(false);
    expect(formatValidation(bad)).toMatch(/overview: /);

    const missing = await runValidate({ root: tempDir() });
    expect(missing.ok).toBe(false);
    expect(formatValidation(missing)).toContain('crh prepare');
  });

  it('fails when the recorded diff cannot be reproduced', async () => {
    const root = copyFixture();
    edit(root, (wt) => {
      wt.meta.source = { mode: 'refs' };
      wt.meta.base.sha = '1111111111111111111111111111111111111111';
    });
    const result = await runValidate({ root });
    expect(result.ok).toBe(false);
    expect(formatValidation(result)).toContain('Could not load the diff');
  });

  it('warns when HEAD has moved past the commit the walkthrough describes', async () => {
    const { root } = sampleRepoWithWalkthrough();
    writeFileSync(path.join(root, 'later.txt'), 'added after the walkthrough was written\n');
    execFileSync('git', ['add', 'later.txt'], { cwd: root });
    execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'later'], { cwd: root });
    const result = await runValidate({ root });
    expect(result.ok).toBe(true);
    expect(result.review.stale).toMatch(/Later commits are not covered/);

    // Checking against the new HEAD explicitly shows the extra file as uncovered.
    const strict = await runValidate({ root, spec: { mode: 'refs', base: 'main', head: 'HEAD' } });
    expect(strict.ok).toBe(false);
    expect(strict.coverage!.uncovered.map((u) => u.file)).toEqual(['later.txt']);
  });

  it('can check a walkthrough against an explicitly given patch file', async () => {
    const root = copyFixture();
    const other = path.join(tempDir(), 'mr.diff');
    writeFileSync(other, fixtureDiffText());
    const result = await runValidate({ root, spec: { mode: 'patch', patchFile: other } });
    expect(result.ok).toBe(true);
  });

  it('does not open a diff file outside the review folder on the word of the walkthrough file', async () => {
    const root = copyFixture();
    const outside = path.join(tempDir(), 'elsewhere.diff');
    writeFileSync(outside, fixtureDiffText());
    const file = path.join(root, '.review', 'walkthrough.json');
    const wt = JSON.parse(readFileSync(file, 'utf8')) as { meta: { source: { patchFile: string } } };
    for (const named of [outside, path.relative(root, outside)]) {
      wt.meta.source.patchFile = named;
      writeFileSync(file, JSON.stringify(wt));
      const result = await runValidate({ root });
      expect(result.ok).toBe(false);
      expect(result.review.changeset).toBeNull();
      expect(result.review.diffError).toMatch(/outside this folder.*--patch/);
    }
    // The same file is fine when the user names it.
    expect((await runValidate({ root, spec: { mode: 'patch', patchFile: outside } })).ok).toBe(true);
  });
});

describe('crh command line', () => {
  afterEach(() => vi.restoreAllMocks());

  async function cli(...args: string[]): Promise<{ code: number; out: string; err: string }> {
    const out: string[] = [];
    const err: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...a) => void out.push(a.join(' ')));
    vi.spyOn(console, 'error').mockImplementation((...a) => void err.push(a.join(' ')));
    const code = await main(args);
    vi.restoreAllMocks();
    return { code, out: out.join('\n'), err: err.join('\n') };
  }

  it('exit code 0 when valid, 1 when not, 2 on usage errors', async () => {
    const root = copyFixture();
    expect((await cli('validate', '--repo', root)).code).toBe(0);
    edit(root, (wt) => wt.steps.pop());
    const failed = await cli('validate', '--repo', root);
    expect(failed.code).toBe(1);
    expect(failed.out).toContain('FAILED.');
    const usage = await cli('validate', '--repo', root, '--worktree', '--patch', 'x.diff');
    expect(usage.code).toBe(2);
    expect(usage.err).toContain('Choose one of');
    expect((await cli('frobnicate')).code).toBe(2);
  });

  it('--json prints machine-readable coverage', async () => {
    const root = copyFixture();
    const { out, code } = await cli('validate', '--repo', root, '--json');
    expect(code).toBe(0);
    expect(JSON.parse(out)).toMatchObject({ ok: true, coverage: { stats: { changedLines: 301, uncoveredLines: 0 } } });
  });

  it('prints help for the tool and for one command', async () => {
    expect((await cli('--help')).out).toContain('Usage: crh <command>');
    expect((await cli('validate', '--help')).out).toContain('--snap');
    expect((await cli()).code).toBe(1);
  });
});
