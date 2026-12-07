import { spanInHunk } from '../shared/coverage';
import type { FileDiff, ParsedDiff, Side } from '../shared/diff';
import { findFile } from '../shared/diff';

/** A run of rows in one hunk that a page wants to show, with the limits it may expand to. */
export interface Segment {
  hunkIndex: number;
  /** First and last highlighted row (inclusive). */
  start: number;
  end: number;
  /** Rows the segment may reveal without overlapping its neighbours. */
  lo: number;
  hi: number;
}

export interface FileSegments {
  file: FileDiff;
  segments: Segment[];
}

export interface RangeLike {
  file: string;
  side: Side;
  startLine: number;
  endLine: number;
}

export const CONTEXT_ROWS = 3;

function finalize(file: FileDiff, spans: Array<{ hunkIndex: number; start: number; end: number }>): Segment[] {
  spans.sort((a, b) => a.hunkIndex - b.hunkIndex || a.start - b.start);
  const merged: Array<{ hunkIndex: number; start: number; end: number }> = [];
  for (const s of spans) {
    const last = merged[merged.length - 1];
    // Merge spans whose default context windows would touch.
    if (last && last.hunkIndex === s.hunkIndex && s.start <= last.end + 2 * CONTEXT_ROWS + 1) last.end = Math.max(last.end, s.end);
    else merged.push({ ...s });
  }
  return merged.map((s, i) => {
    const prev = merged[i - 1];
    const next = merged[i + 1];
    const rows = file.hunks[s.hunkIndex]!.rows.length;
    return {
      ...s,
      lo: prev && prev.hunkIndex === s.hunkIndex ? prev.end + CONTEXT_ROWS + 1 : 0,
      hi: next && next.hunkIndex === s.hunkIndex ? next.start - CONTEXT_ROWS - 1 : rows - 1,
    };
  });
}

/** Group line ranges by file and turn them into hunk row segments. */
export function segmentsForRanges(diff: ParsedDiff, ranges: RangeLike[]): { groups: FileSegments[]; missing: RangeLike[] } {
  const byFile = new Map<string, { file: FileDiff; spans: Array<{ hunkIndex: number; start: number; end: number }> }>();
  const missing: RangeLike[] = [];
  for (const r of ranges) {
    const file = findFile(diff, r.file);
    if (!file) {
      missing.push(r);
      continue;
    }
    let entry = byFile.get(file.path);
    if (!entry) byFile.set(file.path, (entry = { file, spans: [] }));
    let hit = false;
    for (const h of file.hunks) {
      const span = spanInHunk(h, r.side, r.startLine, r.endLine);
      if (span) {
        entry.spans.push({ hunkIndex: h.index, start: span[0], end: span[1] });
        hit = true;
      }
    }
    if (!hit) missing.push(r);
  }
  const groups = [...byFile.values()].map(({ file, spans }) => ({ file, segments: finalize(file, spans) })).filter((g) => g.segments.length > 0 || g.file.hunks.length === 0);
  return { groups, missing };
}

export function wholeFileSegments(file: FileDiff): Segment[] {
  return file.hunks.map((h) => ({ hunkIndex: h.index, start: 0, end: h.rows.length - 1, lo: 0, hi: h.rows.length - 1 }));
}
