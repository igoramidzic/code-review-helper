import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { StateFile, WalkthroughState } from '../shared/types';
import { EMPTY_STATE } from '../shared/types';
import { REVIEW_FILES, reviewDir } from './paths';

const GITIGNORE = `# Written by crh. These are per-reviewer state and scratch files.
# journal.md and walkthrough.json are meant to be committed with the branch.
state.json
qa.json
questions/
answers/
generate-request.md
generate-parts/
walkthrough.schema.json
walkthrough.html
`;

/** Create `.review/` with a .gitignore for crh's scratch files. A .gitignore the user wrote is left alone. */
export async function ensureReviewDir(root: string): Promise<string> {
  const dir = reviewDir(root);
  await mkdir(dir, { recursive: true });
  const ignore = path.join(dir, '.gitignore');
  // Our file starts with the marker line and is kept current across versions; delete that line to take it over.
  const current = existsSync(ignore) ? await readFile(ignore, 'utf8') : null;
  if (current === null || (current !== GITIGNORE && current.startsWith(GITIGNORE.split('\n')[0]!))) {
    await writeFile(ignore, GITIGNORE, 'utf8');
  }
  return dir;
}

/** Read a JSON file, returning `fallback` when it is missing or unreadable. */
export async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

/** Write via a temp file and rename, so a crash never leaves a half-written file. */
export async function writeJsonAtomic(file: string, data: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  await rename(tmp, file);
}

function stateFile(root: string): string {
  return path.join(reviewDir(root), REVIEW_FILES.state);
}

export async function loadState(root: string, headSha: string): Promise<WalkthroughState> {
  const file = await readJson<StateFile>(stateFile(root), { version: 1, walkthroughs: {} });
  const found = file.walkthroughs?.[headSha];
  return found ? { current: found.current ?? null, steps: found.steps ?? {}, updatedAt: found.updatedAt ?? null } : { ...EMPTY_STATE };
}

export async function saveState(root: string, headSha: string, state: WalkthroughState): Promise<WalkthroughState> {
  const file = await readJson<StateFile>(stateFile(root), { version: 1, walkthroughs: {} });
  const clean: WalkthroughState = { current: state.current, steps: {}, updatedAt: new Date().toISOString() };
  for (const [id, status] of Object.entries(state.steps ?? {})) {
    if (status === 'understood' || status === 'skipped') clean.steps[id] = status;
  }
  const next: StateFile = { version: 1, walkthroughs: { ...(file.walkthroughs ?? {}), [headSha]: clean } };
  await ensureReviewDir(root);
  await writeJsonAtomic(stateFile(root), next);
  return clean;
}
