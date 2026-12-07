import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

type PlatformPath = typeof path;

/** Convert an OS path to the "/"-separated form git and walkthrough files use. */
export function toPosix(p: string): string {
  return p.replace(/\\/g, '/');
}

/**
 * Join a repository-relative path (as written in a diff or walkthrough) onto
 * `root`, refusing anything that would escape it. `impl` lets tests exercise
 * Windows semantics on any OS.
 */
export function safeJoin(root: string, rel: string, impl: PlatformPath = path): string | null {
  const norm = toPosix(rel);
  if (norm === '' || norm.includes('\0') || norm.startsWith('/') || /^[A-Za-z]:/.test(norm)) return null;
  const segments = norm.split('/').filter((s) => s !== '' && s !== '.');
  if (segments.length === 0 || segments.includes('..')) return null;
  const full = impl.resolve(root, ...segments);
  const back = impl.relative(root, full);
  if (back === '' || back.startsWith('..') || impl.isAbsolute(back)) return null;
  return full;
}

/** Path of `abs` relative to `root`, "/"-separated; null when it is outside `root`. */
export function relativePosix(root: string, abs: string, impl: PlatformPath = path): string | null {
  const rel = impl.relative(root, impl.resolve(root, abs));
  if (rel.startsWith('..') || impl.isAbsolute(rel)) return null;
  return toPosix(rel);
}

export function reviewDir(root: string): string {
  return path.join(root, '.review');
}

export const REVIEW_FILES = {
  walkthrough: 'walkthrough.json',
  journal: 'journal.md',
  state: 'state.json',
  qa: 'qa.json',
  config: 'config.json',
  request: 'generate-request.md',
  parts: 'generate-parts',
  questions: 'questions',
  answers: 'answers',
} as const;

let cachedRoot: string | null = null;

/** Directory of the installed code-review-helper package (works from source and from dist/). */
export function packageRoot(): string {
  if (cachedRoot) return cachedRoot;
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    const pkg = path.join(dir, 'package.json');
    if (existsSync(pkg)) {
      try {
        if ((JSON.parse(readFileSync(pkg, 'utf8')) as { name?: string }).name === 'code-review-helper') {
          cachedRoot = dir;
          return dir;
        }
      } catch {
        // keep walking up
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error('Could not locate the code-review-helper package directory.');
}

export function packageVersion(): string {
  try {
    return (JSON.parse(readFileSync(path.join(packageRoot(), 'package.json'), 'utf8')) as { version: string }).version;
  } catch {
    return '0.0.0';
  }
}
