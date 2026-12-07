import type { FileDiff, Hunk, ParsedDiff, Side } from './diff';
import { findFile, hunkHeader, normalizeRepoPath, rowLine } from './diff';
import type { Journal } from './journal';
import type { Walkthrough } from './schema';

/**
 * Deterministic coverage check: every changed line of the real diff must be
 * explained by a step or listed as mechanical, and every range a walkthrough
 * mentions must exist in the diff.
 *
 * Coverage rule. A range on side S covers, in each hunk, every row from the
 * first to the last row whose S line number falls in the range, plus removed
 * or added rows of the *other* side that touch that span directly. So a
 * new-side anchor over a rewritten block also covers the lines it replaced,
 * while a deletion elsewhere in the hunk still needs its own (old-side) range.
 */

export type Severity = 'error' | 'warning';

export interface CoverageIssue {
  severity: Severity;
  code:
    | 'file-not-in-diff'
    | 'range-inverted'
    | 'range-not-in-diff'
    | 'endpoint-not-in-diff'
    | 'wrong-side'
    | 'duplicate-step-id'
    | 'context-only'
    | 'path-normalised'
    | 'unknown-journal-ref'
    | 'journal-provenance-without-ref'
    | 'journal-provenance-without-journal'
    | 'file-has-no-lines';
  message: string;
  /** JSON location, e.g. "steps[2].anchors[0]". */
  where: string;
  hint?: string;
}

export interface UncoveredRegion {
  file: string;
  hunkIndex: number;
  hunkHeader: string;
  /** Row indexes within the hunk, inclusive. */
  rowStart: number;
  rowEnd: number;
  newRange: [number, number] | null;
  oldRange: [number, number] | null;
  lines: number;
}

export interface UncoveredFile {
  file: string;
  reason: string;
}

export interface CoverageStats {
  files: number;
  hunks: number;
  changedLines: number;
  stepLines: number;
  mechanicalLines: number;
  uncoveredLines: number;
}

export interface CoverageReport {
  ok: boolean;
  issues: CoverageIssue[];
  uncovered: UncoveredRegion[];
  uncoveredFiles: UncoveredFile[];
  stats: CoverageStats;
}

const NONE = 0;
const STEP = 1;
const MECHANICAL = 2;

/** Rows of `hunk` covered by a range, as inclusive row indexes, or null when the range misses the hunk. */
export function spanInHunk(hunk: Hunk, side: Side, startLine: number, endLine: number): [number, number] | null {
  let first = -1;
  let last = -1;
  for (let i = 0; i < hunk.rows.length; i++) {
    const n = rowLine(hunk.rows[i]!, side);
    if (n !== null && n >= startLine && n <= endLine) {
      if (first < 0) first = i;
      last = i;
    }
  }
  if (first < 0) return null;
  const other = side === 'new' ? 'del' : 'add';
  while (first > 0 && hunk.rows[first - 1]!.kind === other) first--;
  while (last < hunk.rows.length - 1 && hunk.rows[last + 1]!.kind === other) last++;
  return [first, last];
}

function sideLines(file: FileDiff, side: Side): number[] {
  const out: number[] = [];
  for (const h of file.hunks) {
    for (const r of h.rows) {
      const n = rowLine(r, side);
      if (n !== null) out.push(n);
    }
  }
  return out;
}

function nearest(lines: number[], target: number): { before: number | null; after: number | null } {
  let before: number | null = null;
  let after: number | null = null;
  for (const n of lines) {
    if (n <= target && (before === null || n > before)) before = n;
    if (n >= target && (after === null || n < after)) after = n;
  }
  return { before, after };
}

function describeHunks(file: FileDiff, side: Side): string {
  const parts = file.hunks.map((h) => {
    const start = side === 'new' ? h.newStart : h.oldStart;
    const count = side === 'new' ? h.newLines : h.oldLines;
    return count === 0 ? null : `${start}-${start + count - 1}`;
  });
  const shown = parts.filter((p): p is string => p !== null);
  return shown.length ? shown.join(', ') : 'none';
}

function suggestPath(diff: ParsedDiff, wanted: string): string | undefined {
  const base = wanted.split('/').pop()!.toLowerCase();
  const match = diff.files.find((f) => f.path.split('/').pop()!.toLowerCase() === base);
  return match ? `Did you mean "${match.path}"?` : undefined;
}

interface FileCover {
  file: FileDiff;
  marks: Uint8Array[];
  touched: boolean;
}

export function computeCoverage(diff: ParsedDiff, wt: Walkthrough, journal?: Journal | null): CoverageReport {
  const issues: CoverageIssue[] = [];
  const covers = new Map<string, FileCover>();
  for (const file of diff.files) {
    covers.set(file.path, { file, marks: file.hunks.map((h) => new Uint8Array(h.rows.length)), touched: false });
  }

  const resolve = (path: string, where: string): FileCover | null => {
    const file = findFile(diff, path);
    if (!file) {
      const hint = suggestPath(diff, normalizeRepoPath(path));
      issues.push({ severity: 'error', code: 'file-not-in-diff', where, message: `"${path}" is not a file in the diff.`, ...(hint ? { hint } : {}) });
      return null;
    }
    if (path !== file.path && normalizeRepoPath(path) !== file.path && path !== file.oldPath) {
      issues.push({ severity: 'warning', code: 'path-normalised', where, message: `"${path}" was matched to "${file.path}"; write the path exactly as the diff does.` });
    } else if (path.includes('\\')) {
      issues.push({ severity: 'warning', code: 'path-normalised', where, message: `"${path}" uses backslashes; write "${file.path}".` });
    }
    return covers.get(file.path)!;
  };

  const applyRange = (cover: FileCover, side: Side, startLine: number, endLine: number, mark: number, where: string): void => {
    const { file } = cover;
    if (startLine > endLine) {
      issues.push({ severity: 'error', code: 'range-inverted', where, message: `${file.path}: startLine ${startLine} is after endLine ${endLine}.` });
      return;
    }
    if (file.hunks.length === 0) {
      issues.push({
        severity: 'error',
        code: 'file-has-no-lines',
        where,
        message: `${file.path} has no text hunks (${describeHunkless(file)}), so a line range cannot point into it.`,
        hint: 'List it in "mechanical" without "ranges", with a reason.',
      });
      return;
    }
    if ((side === 'new' && file.status === 'deleted') || (side === 'old' && file.status === 'added')) {
      issues.push({
        severity: 'error',
        code: 'wrong-side',
        where,
        message: `${file.path} was ${file.status}; it has no "${side}" side.`,
        hint: `Use side "${side === 'new' ? 'old' : 'new'}".`,
      });
      return;
    }
    const lines = sideLines(file, side);
    const inRange = lines.some((n) => n >= startLine && n <= endLine);
    if (!inRange) {
      issues.push({
        severity: 'error',
        code: 'range-not-in-diff',
        where,
        message: `${file.path}: ${side} lines ${startLine}-${endLine} are not in the diff.`,
        hint: `Diff lines on the ${side} side of this file: ${describeHunks(file, side)}.`,
      });
      return;
    }
    const set = new Set(lines);
    for (const [label, value] of [['startLine', startLine], ['endLine', endLine]] as const) {
      if (set.has(value)) continue;
      const near = nearest(lines, value);
      const snap = label === 'startLine' ? (near.after ?? near.before) : (near.before ?? near.after);
      issues.push({
        severity: 'error',
        code: 'endpoint-not-in-diff',
        where,
        message: `${file.path}: ${label} ${value} (${side} side) is not a line in the diff.`,
        hint: `Nearest diff line: ${snap}. Diff lines on the ${side} side: ${describeHunks(file, side)}. "crh validate --snap" fixes this automatically.`,
      });
    }
    let coversChange = false;
    file.hunks.forEach((hunk, hi) => {
      const span = spanInHunk(hunk, side, startLine, endLine);
      if (!span) return;
      const marks = cover.marks[hi]!;
      for (let i = span[0]; i <= span[1]; i++) {
        if (hunk.rows[i]!.kind !== 'context') coversChange = true;
        // A step always wins over a mechanical entry for the same row.
        if (marks[i] !== STEP) marks[i] = mark;
      }
    });
    cover.touched = true;
    if (!coversChange) {
      issues.push({ severity: 'warning', code: 'context-only', where, message: `${file.path}: ${side} lines ${startLine}-${endLine} contain no changed lines, only unchanged context.` });
    }
  };

  const seenIds = new Set<string>();
  const journalIds = journal ? new Set(journal.entries.map((e) => e.id)) : null;
  wt.steps.forEach((step, si) => {
    if (seenIds.has(step.id)) {
      issues.push({ severity: 'error', code: 'duplicate-step-id', where: `steps[${si}].id`, message: `Step id "${step.id}" is used more than once.` });
    }
    seenIds.add(step.id);
    step.anchors.forEach((a, ai) => {
      const where = `steps[${si}].anchors[${ai}]`;
      const cover = resolve(a.file, where);
      if (cover) applyRange(cover, a.side, a.startLine, a.endLine, STEP, where);
    });
    if (journalIds) {
      for (const ref of step.journalRefs) {
        if (!journalIds.has(ref)) {
          issues.push({ severity: 'warning', code: 'unknown-journal-ref', where: `steps[${si}].journalRefs`, message: `Step "${step.id}" refers to journal entry "${ref}", which is not in the journal.` });
        }
      }
      if (step.provenance === 'journal' && step.journalRefs.length === 0) {
        issues.push({
          severity: 'warning',
          code: 'journal-provenance-without-ref',
          where: `steps[${si}].provenance`,
          message: `Step "${step.id}" claims provenance "journal" but lists no journalRefs.`,
          hint: 'Add the journal entry IDs, or set provenance to "inferred".',
        });
      }
    } else if (journal === null && step.provenance === 'journal') {
      // `null` means the caller looked and found no journal; `undefined` means it did not look.
      issues.push({
        severity: 'warning',
        code: 'journal-provenance-without-journal',
        where: `steps[${si}].provenance`,
        message: `Step "${step.id}" claims provenance "journal", but there is no .review/journal.md to take the reason from.`,
        hint: 'Set provenance to "inferred", or add the journal the walkthrough was written from.',
      });
    }
  });

  wt.mechanical.forEach((m, mi) => {
    const where = `mechanical[${mi}]`;
    const cover = resolve(m.file, where);
    if (!cover) return;
    if (!m.ranges) {
      cover.touched = true;
      for (const marks of cover.marks) {
        for (let i = 0; i < marks.length; i++) if (marks[i] === NONE) marks[i] = MECHANICAL;
      }
      return;
    }
    m.ranges.forEach((r, ri) => applyRange(cover, r.side, r.startLine, r.endLine, MECHANICAL, `${where}.ranges[${ri}]`));
  });

  const uncovered: UncoveredRegion[] = [];
  const uncoveredFiles: UncoveredFile[] = [];
  const stats: CoverageStats = { files: diff.files.length, hunks: 0, changedLines: 0, stepLines: 0, mechanicalLines: 0, uncoveredLines: 0 };

  for (const cover of covers.values()) {
    const { file } = cover;
    stats.hunks += file.hunks.length;
    if (file.hunks.length === 0) {
      if (!cover.touched) uncoveredFiles.push({ file: file.path, reason: describeHunkless(file) });
      continue;
    }
    file.hunks.forEach((hunk, hi) => {
      const marks = cover.marks[hi]!;
      let runStart = -1;
      const flush = (end: number) => {
        if (runStart < 0) return;
        const rows = hunk.rows.slice(runStart, end + 1);
        const news = rows.map((r) => r.newLine).filter((n): n is number => n !== null);
        const olds = rows.map((r) => r.oldLine).filter((n): n is number => n !== null);
        uncovered.push({
          file: file.path,
          hunkIndex: hi,
          hunkHeader: hunkHeader(hunk),
          rowStart: runStart,
          rowEnd: end,
          newRange: news.length ? [Math.min(...news), Math.max(...news)] : null,
          oldRange: olds.length ? [Math.min(...olds), Math.max(...olds)] : null,
          lines: rows.length,
        });
        runStart = -1;
      };
      hunk.rows.forEach((row, i) => {
        if (row.kind === 'context') {
          flush(i - 1);
          return;
        }
        stats.changedLines++;
        if (marks[i] === STEP) stats.stepLines++;
        else if (marks[i] === MECHANICAL) stats.mechanicalLines++;
        else stats.uncoveredLines++;
        if (marks[i] === NONE) {
          if (runStart < 0) runStart = i;
        } else {
          flush(i - 1);
        }
      });
      flush(hunk.rows.length - 1);
    });
  }

  const ok = uncovered.length === 0 && uncoveredFiles.length === 0 && !issues.some((i) => i.severity === 'error');
  return { ok, issues, uncovered, uncoveredFiles, stats };
}

export function describeHunkless(file: FileDiff): string {
  if (file.binary) return `binary file ${file.status}`;
  if (file.status === 'renamed') return `renamed from ${file.oldPath} with no content change`;
  if (file.oldMode && file.newMode && file.oldMode !== file.newMode) return `file mode changed ${file.oldMode} -> ${file.newMode}`;
  if (file.status === 'added') return 'empty file added';
  if (file.status === 'deleted') return 'empty file deleted';
  return `${file.status} with no text changes`;
}

export function describeRegion(u: UncoveredRegion): string {
  const parts: string[] = [];
  if (u.newRange) parts.push(`new lines ${u.newRange[0]}-${u.newRange[1]}`);
  if (u.oldRange) parts.push(`old lines ${u.oldRange[0]}-${u.oldRange[1]}`);
  return `${u.file}: ${parts.join(' and ')} (hunk ${u.hunkIndex + 1}, ${u.hunkHeader})`;
}

export interface SnapChange {
  where: string;
  from: string;
  to: string;
}

/**
 * Move range endpoints that fall between hunks onto the nearest diff line
 * inside the range. Returns a new walkthrough; ranges that miss the diff
 * entirely are left alone so the validator still reports them.
 */
export function snapAnchors(diff: ParsedDiff, wt: Walkthrough): { walkthrough: Walkthrough; changes: SnapChange[] } {
  const changes: SnapChange[] = [];
  const snap = <T extends { startLine: number; endLine: number; side: Side }>(path: string, range: T, where: string): T => {
    const file = findFile(diff, path);
    if (!file || range.startLine > range.endLine) return range;
    const inside = sideLines(file, range.side).filter((n) => n >= range.startLine && n <= range.endLine);
    if (inside.length === 0) return range;
    const startLine = Math.min(...inside);
    const endLine = Math.max(...inside);
    if (startLine === range.startLine && endLine === range.endLine) return range;
    changes.push({ where, from: `${range.startLine}-${range.endLine}`, to: `${startLine}-${endLine}` });
    return { ...range, startLine, endLine };
  };
  const walkthrough: Walkthrough = {
    ...wt,
    steps: wt.steps.map((step, si) => ({
      ...step,
      anchors: step.anchors.map((a, ai) => {
        const file = findFile(diff, a.file);
        const fixed = snap(a.file, a, `steps[${si}].anchors[${ai}]`);
        return file && fixed.file !== file.path && normalizeRepoPath(fixed.file) === file.path ? { ...fixed, file: file.path } : fixed;
      }),
    })),
    mechanical: wt.mechanical.map((m, mi) => (m.ranges ? { ...m, ranges: m.ranges.map((r, ri) => snap(m.file, r, `mechanical[${mi}].ranges[${ri}]`)) } : m)),
  };
  return { walkthrough, changes };
}
