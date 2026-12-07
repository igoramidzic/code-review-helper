import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type { FileDiff, ParsedDiff, Side } from '../shared/diff';
import { fileDiffFromContent, parseDiff, renderUnified } from '../shared/diff';
import type { Meta } from '../shared/schema';
import * as g from './git';
import { relativePosix, safeJoin } from './paths';

export type SourceSpec =
  | { mode: 'refs'; base?: string; head?: string; exact?: boolean }
  | { mode: 'worktree' }
  | { mode: 'patch'; patchFile: string };

export interface RefInfo {
  ref?: string;
  sha: string;
}

export interface ChangeSet {
  mode: 'refs' | 'worktree' | 'patch';
  /** Directory that holds `.review/` (the git root when there is one). */
  root: string;
  isGit: boolean;
  base: RefInfo;
  head: RefInfo;
  /** Repository-relative patch path, for mode "patch". */
  patchFile?: string;
  diff: ParsedDiff;
  rawDiff: string;
  /** Paths under `.review/` that were left out. */
  ignored: string[];
  /** The exact command that reproduces the diff, for prompts and messages. */
  command: string;
  /** Full text of one side of a file, or null when it is not available locally. */
  readFile(side: Side, file: FileDiff): Promise<string | null>;
}

export class ChangeSetError extends Error {}

const MAX_TEXT_BYTES = 5 * 1024 * 1024;

function shortHash(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 12);
}

function dropReviewFiles(diff: ParsedDiff): { diff: ParsedDiff; ignored: string[] } {
  const isReview = (p: string | null) => p !== null && (p === '.review' || p.startsWith('.review/'));
  const ignored = diff.files.filter((f) => isReview(f.newPath) || isReview(f.oldPath)).map((f) => f.path);
  return { diff: { ...diff, files: diff.files.filter((f) => !ignored.includes(f.path)) }, ignored };
}

async function readTextFile(abs: string): Promise<string | null> {
  try {
    const info = await stat(abs);
    if (!info.isFile() || info.size > MAX_TEXT_BYTES) return null;
    const buf = await readFile(abs);
    if (buf.includes(0)) return null;
    return buf.toString('utf8');
  } catch {
    return null;
  }
}

/**
 * Find the directory that holds (or should hold) `.review/`: the git root,
 * unless the starting directory has its own `.review/` folder (a patch-only
 * review kept in a plain folder, possibly inside some other repository).
 */
export async function findRoot(start: string): Promise<{ root: string; isGit: boolean }> {
  const abs = path.resolve(start);
  const root = await g.gitRoot(abs);
  if (!root) return { root: abs, isGit: false };
  if (root !== abs && existsSync(path.join(abs, '.review'))) return { root: abs, isGit: false };
  return { root, isGit: true };
}

export function specFromMeta(meta: Meta): SourceSpec {
  if (meta.source.mode === 'patch') {
    if (!meta.source.patchFile) throw new ChangeSetError('meta.source.mode is "patch" but meta.source.patchFile is missing.');
    return { mode: 'patch', patchFile: meta.source.patchFile };
  }
  if (meta.source.mode === 'worktree') return { mode: 'worktree' };
  return { mode: 'refs', base: meta.base.sha, head: meta.head.sha, exact: true };
}

export async function loadChangeSet(start: string, spec: SourceSpec): Promise<ChangeSet> {
  const { root, isGit } = await findRoot(start);
  if (spec.mode === 'patch') return loadPatch(root, isGit, spec.patchFile);
  if (!isGit) {
    throw new ChangeSetError(`${root} is not inside a git repository. Run crh from a clone, or pass --patch <file.diff>.`);
  }
  return spec.mode === 'worktree' ? loadWorktree(root) : loadRefs(root, spec);
}

async function loadRefs(root: string, spec: { base?: string; head?: string; exact?: boolean }): Promise<ChangeSet> {
  const headRef = spec.head ?? 'HEAD';
  const headSha = await g.resolveSha(root, headRef);
  if (!headSha) throw new ChangeSetError(`Cannot resolve "${headRef}" to a commit in this clone. Fetch it first, or pass --patch <file.diff>.`);

  const baseRef = spec.base ?? (await g.detectBaseRef(root));
  if (!baseRef) {
    throw new ChangeSetError('Could not find origin/main, origin/master, main or master to compare against. Pass --base <ref>.');
  }
  const baseTip = await g.resolveSha(root, baseRef);
  if (!baseTip) throw new ChangeSetError(`Cannot resolve "${baseRef}" to a commit in this clone. Fetch it first, or pass --patch <file.diff>.`);
  // Like a merge request, compare against the point where the branch forked.
  const baseSha = spec.exact ? baseTip : ((await g.mergeBase(root, baseTip, headSha)) ?? baseTip);

  const rawDiff = await g.diffRefs(root, baseSha, headSha);
  const { diff, ignored } = dropReviewFiles(parseDiff(rawDiff));
  const branch = headRef === 'HEAD' ? await g.currentBranch(root) : headRef;
  return {
    mode: 'refs',
    root,
    isGit: true,
    base: { ...(spec.exact ? {} : { ref: baseRef }), sha: baseSha },
    head: { ...(spec.exact || !branch ? {} : { ref: branch }), sha: headSha },
    diff,
    rawDiff,
    ignored,
    command: `git diff -M ${baseSha} ${headSha} -- . ":(exclude).review"`,
    readFile: (side, file) => {
      const p = side === 'old' ? file.oldPath : file.newPath;
      return p === null || file.binary ? Promise.resolve(null) : g.showFile(root, side === 'old' ? baseSha : headSha, p);
    },
  };
}

async function loadWorktree(root: string): Promise<ChangeSet> {
  const headSha = await g.resolveSha(root, 'HEAD');
  if (!headSha) throw new ChangeSetError('This repository has no commits yet, so there is nothing to compare the working tree against.');
  let rawDiff = await g.diffWorktree(root);
  const parsed = parseDiff(rawDiff);
  for (const rel of await g.untrackedFiles(root)) {
    const abs = safeJoin(root, rel);
    if (!abs) continue;
    const file = fileDiffFromContent(rel, await readTextFile(abs));
    parsed.files.push(file);
    rawDiff += renderUnified(file);
  }
  const { diff, ignored } = dropReviewFiles(parsed);
  return {
    mode: 'worktree',
    root,
    isGit: true,
    base: { ref: 'HEAD', sha: headSha },
    head: { ref: 'working tree', sha: `worktree-${shortHash(rawDiff)}` },
    diff,
    rawDiff,
    ignored,
    command: 'git diff -M HEAD -- . ":(exclude).review"   (plus untracked files: git ls-files --others --exclude-standard)',
    readFile: (side, file) => {
      if (file.binary) return Promise.resolve(null);
      if (side === 'old') return file.oldPath === null ? Promise.resolve(null) : g.showFile(root, headSha, file.oldPath);
      const abs = file.newPath === null ? null : safeJoin(root, file.newPath);
      return abs ? readTextFile(abs) : Promise.resolve(null);
    },
  };
}

async function loadPatch(root: string, isGit: boolean, patchFile: string): Promise<ChangeSet> {
  const abs = path.resolve(root, patchFile);
  let rawDiff: string;
  try {
    rawDiff = await readFile(abs, 'utf8');
  } catch (err) {
    throw new ChangeSetError(`Cannot read patch file ${abs}: ${(err as Error).message}`);
  }
  const parsed = parseDiff(rawDiff);
  if (parsed.commitCount > 1) {
    throw new ChangeSetError(
      `${patchFile} contains ${parsed.commitCount} separate commits (git format-patch output). crh needs one combined diff: on GitLab open the merge request URL with ".diff" appended instead of ".patch".`,
    );
  }
  if (parsed.files.length === 0) throw new ChangeSetError(`${patchFile} does not contain a unified diff.`);
  const { diff, ignored } = dropReviewFiles(parsed);
  const cache = new Map<string, string | null>();
  return {
    mode: 'patch',
    root,
    isGit,
    base: { sha: 'unknown' },
    head: { sha: `patch-${shortHash(rawDiff)}` },
    patchFile: relativePosix(root, abs) ?? abs,
    diff,
    rawDiff,
    ignored,
    command: `(read ${relativePosix(root, abs) ?? abs})`,
    // In patch mode a local file is only trusted as context when it matches
    // every new-side line of the patch (i.e. the patch is applied here).
    readFile: async (side, file) => {
      if (side === 'old' || file.newPath === null || file.binary) return null;
      if (cache.has(file.path)) return cache.get(file.path)!;
      const target = safeJoin(root, file.newPath);
      const content = target ? await readTextFile(target) : null;
      const result = content !== null && matchesNewSide(content, file) ? content : null;
      cache.set(file.path, result);
      return result;
    },
  };
}

function matchesNewSide(content: string, file: FileDiff): boolean {
  const lines = content.split('\n').map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l));
  return file.hunks.every((h) => h.rows.every((r) => r.newLine === null || lines[r.newLine - 1] === r.text));
}
