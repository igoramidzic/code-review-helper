import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { computeCoverage } from '../shared/coverage';
import type { Journal } from '../shared/journal';
import { parseJournal } from '../shared/journal';
import type { SchemaProblem, Walkthrough } from '../shared/schema';
import { parseWalkthrough } from '../shared/schema';
import type { ChangeSetInfo, SessionData } from '../shared/types';
import { EMPTY_STATE } from '../shared/types';
import type { ChangeSet, SourceSpec } from './changeset';
import { ChangeSetError, loadChangeSet, specFromMeta } from './changeset';
import { GitError, differsOutsideReview, resolveSha } from './git';
import { REVIEW_FILES, packageVersion, relativePosix, reviewDir } from './paths';

export interface LoadedReview {
  root: string;
  walkthroughPath: string;
  walkthrough: Walkthrough | null;
  problems: SchemaProblem[];
  changeset: ChangeSet | null;
  diffError: string | null;
  journal: Journal | null;
  journalText: string | null;
  stale: string | null;
}

export interface LoadOptions {
  root: string;
  walkthroughPath?: string;
  /** Overrides the change set recorded in the walkthrough's meta. */
  spec?: SourceSpec;
}

export async function readJournal(root: string): Promise<{ journal: Journal; text: string } | null> {
  try {
    const text = await readFile(path.join(reviewDir(root), REVIEW_FILES.journal), 'utf8');
    return { journal: parseJournal(text), text };
  } catch {
    return null;
  }
}

/** Load the walkthrough, re-derive the real diff it describes, and read the journal. Never throws for bad input. */
export async function loadReview(opts: LoadOptions): Promise<LoadedReview> {
  const walkthroughPath = opts.walkthroughPath ?? path.join(reviewDir(opts.root), REVIEW_FILES.walkthrough);
  let walkthrough: Walkthrough | null = null;
  let problems: SchemaProblem[] = [];
  try {
    const parsed = parseWalkthrough(await readFile(walkthroughPath, 'utf8'));
    if (parsed.ok) walkthrough = parsed.walkthrough;
    else problems = parsed.problems;
  } catch (err) {
    const missing = (err as NodeJS.ErrnoException).code === 'ENOENT';
    problems = [
      {
        path: '(file)',
        message: missing
          ? `${walkthroughPath} does not exist yet. Run "crh prepare" and have your agent follow .review/generate-request.md, or run "crh generate".`
          : `Cannot read ${walkthroughPath}: ${(err as Error).message}`,
      },
    ];
  }

  let changeset: ChangeSet | null = null;
  let diffError: string | null = null;
  let stale: string | null = null;
  const spec = opts.spec ?? (walkthrough ? safeSpec(walkthrough, opts.root, (m) => (diffError = m)) : null);
  if (spec) {
    try {
      changeset = await loadChangeSet(opts.root, spec);
      if (walkthrough) stale = await staleness(walkthrough, changeset, Boolean(opts.spec));
    } catch (err) {
      if (err instanceof ChangeSetError || err instanceof GitError) diffError = err.message;
      else throw err;
    }
  }
  const j = await readJournal(opts.root);
  return { root: opts.root, walkthroughPath, walkthrough, problems, changeset, diffError, journal: j?.journal ?? null, journalText: j?.text ?? null, stale };
}

function safeSpec(wt: Walkthrough, root: string, onError: (message: string) => void): SourceSpec | null {
  try {
    const spec = specFromMeta(wt.meta);
    // The walkthrough file comes with the branch under review. It may point at a diff
    // inside the review folder, but only the user may point crh at a file elsewhere.
    if (spec.mode === 'patch' && relativePosix(root, spec.patchFile) === null) {
      onError(
        `The walkthrough names a diff file outside this folder (${spec.patchFile}). crh opens such a file only when you name it yourself: add --patch <file> to the command.`,
      );
      return null;
    }
    return spec;
  } catch (err) {
    onError((err as Error).message);
    return null;
  }
}

async function staleness(wt: Walkthrough, cs: ChangeSet, overridden: boolean): Promise<string | null> {
  if (cs.head.sha !== wt.meta.head.sha && (overridden || cs.mode !== 'refs')) {
    return cs.mode === 'worktree'
      ? 'The working tree has changed since this walkthrough was written; it is being checked against the current changes.'
      : `The walkthrough was written for ${wt.meta.head.sha} but is being checked against ${cs.head.sha}.`;
  }
  if (cs.mode === 'refs' && cs.isGit) {
    const current = await resolveSha(cs.root, 'HEAD');
    // Committing the journal or the walkthrough itself moves HEAD without changing what is reviewed.
    if (current && current !== wt.meta.head.sha && (await differsOutsideReview(cs.root, wt.meta.head.sha, current))) {
      return `HEAD is now ${current.slice(0, 10)}, but this walkthrough describes ${wt.meta.head.sha.slice(0, 10)}. Later commits are not covered; regenerate the walkthrough to include them.`;
    }
  }
  return null;
}

export function changeSetInfo(review: LoadedReview): ChangeSetInfo | null {
  const cs = review.changeset;
  if (!cs) return null;
  return {
    mode: cs.mode,
    base: cs.base,
    head: cs.head,
    ...(cs.patchFile ? { patchFile: cs.patchFile } : {}),
    ignored: cs.ignored,
    warnings: cs.diff.warnings,
    stale: review.stale,
  };
}

/** The payload the viewer renders. Q&A and progress are filled in by the caller. */
export function buildSession(review: LoadedReview): SessionData {
  const { walkthrough, changeset } = review;
  return {
    crhVersion: packageVersion(),
    readOnly: false,
    repoName: path.basename(review.root),
    walkthrough,
    problems: review.problems,
    diff: changeset?.diff ?? null,
    diffError: review.diffError,
    coverage: walkthrough && changeset ? computeCoverage(changeset.diff, walkthrough, review.journal) : null,
    journal: review.journal,
    changeset: changeSetInfo(review),
    state: { ...EMPTY_STATE },
    qa: { provider: 'file-bridge', kind: 'file-bridge', messages: [] },
  };
}

/** Key used for progress and Q&A: the walkthrough's head SHA. */
export function sessionKey(review: LoadedReview): string {
  return review.walkthrough?.meta.head.sha ?? review.changeset?.head.sha ?? 'none';
}
