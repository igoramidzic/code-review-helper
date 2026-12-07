import { execFile } from 'node:child_process';
import path from 'node:path';

export class GitError extends Error {
  constructor(
    message: string,
    readonly stderr: string,
    readonly exitCode: number | null,
  ) {
    super(message);
    this.name = 'GitError';
  }
}

/** Run git without a shell (safe on Windows, no quoting issues). */
export function git(cwd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      ['-c', 'core.quotepath=false', ...args],
      { cwd, encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => {
        if (err) {
          const code = typeof (err as NodeJS.ErrnoException).code === 'number' ? ((err as unknown as { code: number }).code) : null;
          if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
            reject(new GitError('git was not found on PATH. Install Git, or review from a .diff file with --patch.', '', null));
            return;
          }
          reject(new GitError(`git ${args[0]} failed: ${String(stderr).trim() || err.message}`, String(stderr), code));
          return;
        }
        resolve(stdout);
      },
    );
  });
}

async function tryGit(cwd: string, args: string[]): Promise<string | null> {
  try {
    return await git(cwd, args);
  } catch {
    return null;
  }
}

export async function gitRoot(dir: string): Promise<string | null> {
  const out = await tryGit(dir, ['rev-parse', '--show-toplevel']);
  return out ? path.resolve(out.trim()) : null;
}

export async function resolveSha(cwd: string, ref: string): Promise<string | null> {
  const out = await tryGit(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  return out ? out.trim() : null;
}

/** First of origin/main, origin/master, main, master that exists. */
export async function detectBaseRef(cwd: string): Promise<string | null> {
  for (const ref of ['origin/main', 'origin/master', 'main', 'master']) {
    if (await resolveSha(cwd, ref)) return ref;
  }
  return null;
}

export async function mergeBase(cwd: string, a: string, b: string): Promise<string | null> {
  const out = await tryGit(cwd, ['merge-base', a, b]);
  return out ? out.trim() : null;
}

export async function currentBranch(cwd: string): Promise<string | null> {
  const out = await tryGit(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const name = out?.trim();
  return name && name !== 'HEAD' ? name : null;
}

// Fixed flags so the user's git config (external diff tools, colour, custom
// prefixes) cannot change the format the parser sees.
const DIFF_FLAGS = ['--no-color', '--no-ext-diff', '--no-textconv', '-M', '--unified=3', '--src-prefix=a/', '--dst-prefix=b/'];
const EXCLUDE_REVIEW = ['--', '.', ':(exclude).review'];

export function diffRefs(cwd: string, base: string, head: string): Promise<string> {
  return git(cwd, ['diff', ...DIFF_FLAGS, base, head, ...EXCLUDE_REVIEW]);
}

/** Staged and unstaged changes to tracked files, relative to HEAD. */
export function diffWorktree(cwd: string): Promise<string> {
  return git(cwd, ['diff', ...DIFF_FLAGS, 'HEAD', ...EXCLUDE_REVIEW]);
}

export async function untrackedFiles(cwd: string): Promise<string[]> {
  const out = await git(cwd, ['ls-files', '--others', '--exclude-standard', '-z']);
  return out.split('\0').filter((f) => f !== '' && !f.startsWith('.review/'));
}

export function showFile(cwd: string, rev: string, file: string): Promise<string | null> {
  return tryGit(cwd, ['show', `${rev}:${file}`]);
}

/** True when two commits differ in anything other than crh's own `.review/` folder. */
export async function differsOutsideReview(cwd: string, a: string, b: string): Promise<boolean> {
  try {
    return (await git(cwd, ['diff', '--name-only', a, b, '--', '.', ':(exclude).review'])).trim() !== '';
  } catch {
    return true;
  }
}
