import { describe, expect, it } from 'vitest';
import { computeCoverage, snapAnchors, spanInHunk } from '../src/shared/coverage';
import { parseDiff } from '../src/shared/diff';
import { parseJournal } from '../src/shared/journal';
import type { Walkthrough } from '../src/shared/schema';
import { fixtureDiff, fixtureWalkthrough } from './helpers';

function clone(wt: Walkthrough): Walkthrough {
  return structuredClone(wt);
}

const codes = (wt: Walkthrough) => computeCoverage(fixtureDiff(), wt).issues.map((i) => `${i.severity}:${i.code}`);

describe('computeCoverage', () => {
  it('passes the hand-written fixture with every changed line accounted for', () => {
    const report = computeCoverage(fixtureDiff(), fixtureWalkthrough());
    expect(report.issues).toEqual([]);
    expect(report.uncovered).toEqual([]);
    expect(report.uncoveredFiles).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.stats.changedLines).toBe(301);
    expect(report.stats.stepLines + report.stats.mechanicalLines).toBe(301);
  });

  it('reports exactly the lines of a removed step as uncovered', () => {
    const wt = clone(fixtureWalkthrough());
    wt.steps = wt.steps.filter((s) => s.id !== 'events-table');
    const report = computeCoverage(fixtureDiff(), wt);
    expect(report.ok).toBe(false);
    expect(report.uncovered).toHaveLength(1);
    expect(report.uncovered[0]).toMatchObject({ file: 'db/migrations/002_shipment_events.sql', newRange: [1, 14], oldRange: null, lines: 14 });
  });

  it('requires hunk-less files (binary, pure rename) to be listed as mechanical', () => {
    const wt = clone(fixtureWalkthrough());
    wt.mechanical = wt.mechanical.filter((m) => !m.file.endsWith('.png') && !m.file.endsWith('format.ts'));
    const report = computeCoverage(fixtureDiff(), wt);
    expect(report.ok).toBe(false);
    expect(report.uncoveredFiles.map((f) => f.file).sort()).toEqual(['api/src/lib/format.ts', 'docs/webhook-flow.png']);
    expect(report.uncoveredFiles.find((f) => f.file.endsWith('.png'))!.reason).toMatch(/binary/);
  });

  it('rejects a file that is not in the diff and suggests the right path', () => {
    const wt = clone(fixtureWalkthrough());
    wt.steps[0]!.anchors[0]!.file = 'src/webhooks.ts';
    const report = computeCoverage(fixtureDiff(), wt);
    const issue = report.issues.find((i) => i.code === 'file-not-in-diff')!;
    expect(issue.where).toBe('steps[0].anchors[0]');
    expect(issue.hint).toContain('api/src/routes/webhooks.ts');
  });

  it('rejects ranges and endpoints that are not diff lines', () => {
    const wt = clone(fixtureWalkthrough());
    // infra/main.tf new-side diff lines are 23-32, 36-45, 58-67.
    wt.steps.find((s) => s.id === 'infra-secret')!.anchors = [
      { file: 'infra/main.tf', startLine: 1, endLine: 5, side: 'new' },
      { file: 'infra/main.tf', startLine: 20, endLine: 64, side: 'new' },
    ];
    const report = computeCoverage(fixtureDiff(), wt);
    const errs = report.issues.filter((i) => i.severity === 'error');
    expect(errs.map((e) => e.code)).toEqual(['range-not-in-diff', 'endpoint-not-in-diff']);
    expect(errs[1]!.message).toContain('startLine 20');
    expect(errs[1]!.hint).toContain('Nearest diff line: 23');
  });

  it('rejects inverted ranges and the wrong side', () => {
    const wt = clone(fixtureWalkthrough());
    wt.steps[0]!.anchors = [
      { file: 'api/src/routes/webhooks.ts', startLine: 40, endLine: 34, side: 'new' },
      { file: 'api/src/routes/webhooks.ts', startLine: 1, endLine: 5, side: 'old' },
      { file: 'api/src/routes/legacy-status.ts', startLine: 1, endLine: 5, side: 'new' },
      { file: 'docs/webhook-flow.png', startLine: 1, endLine: 1, side: 'new' },
    ];
    expect(codes(wt).filter((c) => c.startsWith('error'))).toEqual(['error:range-inverted', 'error:wrong-side', 'error:wrong-side', 'error:file-has-no-lines']);
  });

  it('accepts backslash paths with a warning', () => {
    const wt = clone(fixtureWalkthrough());
    wt.steps[0]!.anchors[0]!.file = 'api\\src\\routes\\webhooks.ts';
    const report = computeCoverage(fixtureDiff(), wt);
    expect(report.ok).toBe(true);
    expect(report.issues.map((i) => i.code)).toEqual(['path-normalised']);
  });

  it('flags duplicate ids, context-only ranges and journal problems', () => {
    const wt = clone(fixtureWalkthrough());
    wt.steps[1]!.id = wt.steps[0]!.id;
    wt.steps[2]!.anchors.push({ file: 'api/src/app.ts', startLine: 16, endLine: 17, side: 'new' });
    wt.steps[3]!.journalRefs = ['D99'];
    wt.steps[4]!.journalRefs = [];
    const journal = parseJournal('## [D1] decision | 2026-01-01T00:00Z | x\n## [D2] decision | t\n## [C1] change\n## [X1] dead-end\n## [D4] decision\n## [C2] change\n## [D3] decision\n## [K1] risk\n## [K2] risk\n## [K4] risk');
    const report = computeCoverage(fixtureDiff(), wt, journal);
    expect(report.issues.map((i) => i.code).sort()).toEqual(['context-only', 'duplicate-step-id', 'journal-provenance-without-ref', 'unknown-journal-ref']);
  });

  it('warns when a step claims recorded intent and there is no journal at all', () => {
    const wt = fixtureWalkthrough();
    const claimed = wt.steps.filter((s) => s.provenance === 'journal').length;
    expect(claimed).toBeGreaterThan(0);
    const report = computeCoverage(fixtureDiff(), wt, null);
    expect(report.ok).toBe(true);
    expect(report.issues.filter((i) => i.code === 'journal-provenance-without-journal')).toHaveLength(claimed);
    // Not passing a journal at all means "not checked", which stays silent.
    expect(computeCoverage(fixtureDiff(), wt).issues).toEqual([]);
  });
});

describe('coverage rule', () => {
  const diff = parseDiff(
    ['diff --git a/f.ts b/f.ts', '--- a/f.ts', '+++ b/f.ts', '@@ -1,9 +1,8 @@', ' one', '-two', '-three', '+TWO', ' four', ' five', '-six', ' seven', ' eight', '+nine', ''].join('\n'),
  );
  const hunk = diff.files[0]!.hunks[0]!;
  // rows: 0 ctx(1,1) 1 del(2) 2 del(3) 3 add(2) 4 ctx(4,3) 5 ctx(5,4) 6 del(6) 7 ctx(7,5) 8 ctx(8,6) 9 add(7)

  it('a new-side range over a rewritten line also covers the lines it replaced', () => {
    expect(spanInHunk(hunk, 'new', 2, 2)).toEqual([1, 3]);
  });

  it('a deletion that only touches context is covered when adjacent to the range', () => {
    expect(spanInHunk(hunk, 'new', 4, 5)).toEqual([5, 7]);
    expect(spanInHunk(hunk, 'new', 3, 3)).toEqual([4, 4]);
  });

  it('an old-side range covers additions touching it', () => {
    expect(spanInHunk(hunk, 'old', 2, 3)).toEqual([1, 3]);
    expect(spanInHunk(hunk, 'old', 8, 8)).toEqual([8, 9]);
  });

  it('returns null when the range misses the hunk', () => {
    expect(spanInHunk(hunk, 'new', 50, 60)).toBeNull();
  });

  it('leaves a separate deletion uncovered', () => {
    const wt = { meta: {}, overview: {}, steps: [{ id: 'a', anchors: [{ file: 'f.ts', startLine: 2, endLine: 2, side: 'new' }], journalRefs: [], provenance: 'inferred' }], mechanical: [] } as unknown as Walkthrough;
    const report = computeCoverage(diff, wt);
    expect(report.uncovered.map((u) => [u.oldRange, u.newRange])).toEqual([
      [[6, 6], null],
      [null, [7, 7]],
    ]);
  });

  it('a step wins over a mechanical entry for the same rows', () => {
    const wt = { meta: {}, overview: {}, steps: [{ id: 'a', anchors: [{ file: 'f.ts', startLine: 2, endLine: 2, side: 'new' }], journalRefs: [], provenance: 'inferred' }], mechanical: [{ file: 'f.ts', reason: 'rest' }] } as unknown as Walkthrough;
    const report = computeCoverage(diff, wt);
    expect(report.ok).toBe(true);
    expect(report.stats).toMatchObject({ changedLines: 5, stepLines: 3, mechanicalLines: 2 });
  });
});

describe('snapAnchors', () => {
  it('moves endpoints onto diff lines and leaves hopeless ranges alone', () => {
    const wt = clone(fixtureWalkthrough());
    const step = wt.steps.find((s) => s.id === 'infra-secret')!;
    step.anchors = [
      { file: 'infra/main.tf', startLine: 20, endLine: 50, side: 'new' },
      { file: 'infra\\main.tf', startLine: 55, endLine: 99, side: 'new' },
      { file: 'infra/main.tf', startLine: 1, endLine: 5, side: 'new' },
    ];
    const { walkthrough, changes } = snapAnchors(fixtureDiff(), wt);
    const fixed = walkthrough.steps.find((s) => s.id === 'infra-secret')!.anchors;
    expect(fixed[0]).toMatchObject({ startLine: 23, endLine: 45 });
    expect(fixed[1]).toMatchObject({ file: 'infra/main.tf', startLine: 58, endLine: 67 });
    expect(fixed[2]).toMatchObject({ startLine: 1, endLine: 5 });
    expect(changes).toHaveLength(2);
    expect(computeCoverage(fixtureDiff(), walkthrough).issues.filter((i) => i.severity === 'error').map((i) => i.code)).toEqual(['range-not-in-diff']);
  });
});
