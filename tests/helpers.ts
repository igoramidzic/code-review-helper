import { cpSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDiff } from '../src/shared/diff';
import type { Walkthrough } from '../src/shared/schema';
import { parseWalkthrough } from '../src/shared/schema';

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const fixtureDir = path.join(repoRoot, 'fixtures', 'sample');

export function tempDir(prefix = 'crh-test-'): string {
  // realpath: on macOS the temp dir is a symlink, and git reports the real path.
  return realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
}

export function fixtureDiffText(): string {
  return readFileSync(path.join(fixtureDir, 'changes.diff'), 'utf8');
}

export function fixtureDiff() {
  return parseDiff(fixtureDiffText());
}

export function fixtureWalkthrough(): Walkthrough {
  const parsed = parseWalkthrough(readFileSync(path.join(fixtureDir, '.review', 'walkthrough.json'), 'utf8'));
  if (!parsed.ok) throw new Error(`fixture walkthrough is invalid: ${JSON.stringify(parsed.problems)}`);
  return parsed.walkthrough;
}

/** A private copy of the patch-mode fixture (changes.diff + .review/), so tests can write state. */
export function copyFixture(): string {
  const dir = tempDir();
  cpSync(path.join(fixtureDir, 'changes.diff'), path.join(dir, 'changes.diff'));
  for (const name of ['walkthrough.json', 'journal.md']) cpSync(path.join(fixtureDir, '.review', name), path.join(dir, '.review', name));
  return dir;
}
