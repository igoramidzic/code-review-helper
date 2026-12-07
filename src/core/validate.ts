import { writeFile } from 'node:fs/promises';
import type { CoverageReport, SnapChange } from '../shared/coverage';
import { computeCoverage, describeRegion, snapAnchors } from '../shared/coverage';
import { diffStats } from '../shared/diff';
import type { SourceSpec } from './changeset';
import type { LoadedReview } from './session';
import { loadReview } from './session';

export interface ValidateOptions {
  root: string;
  walkthroughPath?: string;
  spec?: SourceSpec;
  /** Rewrite the walkthrough so stray range endpoints sit on diff lines. */
  snap?: boolean;
}

export interface ValidateResult {
  ok: boolean;
  review: LoadedReview;
  coverage: CoverageReport | null;
  snapped: SnapChange[];
}

export async function runValidate(opts: ValidateOptions): Promise<ValidateResult> {
  let review = await loadReview(opts);
  let snapped: SnapChange[] = [];
  if (opts.snap && review.walkthrough && review.changeset) {
    const result = snapAnchors(review.changeset.diff, review.walkthrough);
    snapped = result.changes;
    if (snapped.length > 0) {
      await writeFile(review.walkthroughPath, `${JSON.stringify(result.walkthrough, null, 2)}\n`, 'utf8');
      review = await loadReview(opts);
    }
  }
  const coverage = review.walkthrough && review.changeset ? computeCoverage(review.changeset.diff, review.walkthrough, review.journal) : null;
  return { ok: coverage?.ok === true, review, coverage, snapped };
}

/** Human-readable report. Plain ASCII so it survives any Windows console code page. */
export function formatValidation(result: ValidateResult): string {
  const { review, coverage } = result;
  const out: string[] = [`crh validate: ${review.walkthroughPath}`];

  if (!review.walkthrough) {
    out.push('', `ERROR  The walkthrough file is not valid (${review.problems.length} problem${review.problems.length === 1 ? '' : 's'}):`);
    for (const p of review.problems) out.push(`  ${p.path}: ${p.message}`);
    out.push('', 'FAILED. The schema is in schema/walkthrough.schema.json (or run "crh schema").');
    return out.join('\n');
  }
  if (!review.changeset || !coverage) {
    out.push('', `ERROR  Could not load the diff this walkthrough describes: ${review.diffError ?? 'unknown error'}`);
    out.push('', 'FAILED. Coverage cannot be checked without the real diff.');
    return out.join('\n');
  }

  const cs = review.changeset;
  const stats = diffStats(cs.diff);
  out.push(`  compared against: ${cs.command}`);
  out.push(`  diff: ${stats.files} files, ${stats.hunks} hunks, +${stats.additions} -${stats.deletions}`);
  if (cs.ignored.length) out.push(`  ignored: ${cs.ignored.length} file(s) under .review/ (crh's own data)`);
  for (const w of cs.diff.warnings) out.push(`  WARN  ${w}`);
  if (review.stale) out.push(`  WARN  ${review.stale}`);
  if (result.snapped.length) {
    out.push('', `SNAPPED  ${result.snapped.length} range(s) were moved onto diff lines and the file was rewritten:`);
    for (const s of result.snapped) out.push(`  ${s.where}: ${s.from} -> ${s.to}`);
  }

  const errors = coverage.issues.filter((i) => i.severity === 'error');
  const warnings = coverage.issues.filter((i) => i.severity === 'warning');
  if (errors.length) {
    out.push('', `ERROR  ${errors.length} problem(s) with ranges in the walkthrough:`);
    for (const e of errors) {
      out.push(`  ${e.where}: ${e.message}`);
      if (e.hint) out.push(`      hint: ${e.hint}`);
    }
  }
  if (coverage.uncovered.length || coverage.uncoveredFiles.length) {
    out.push('', `ERROR  Uncovered changes: ${coverage.stats.uncoveredLines} changed line(s) in ${coverage.uncovered.length} region(s)${coverage.uncoveredFiles.length ? ` and ${coverage.uncoveredFiles.length} file(s) with no line changes` : ''}.`);
    out.push('  Each must be inside a step anchor or listed in "mechanical":');
    for (const u of coverage.uncovered) out.push(`  ${describeRegion(u)}`);
    for (const f of coverage.uncoveredFiles) out.push(`  ${f.file}: ${f.reason} (add to "mechanical" without "ranges")`);
  }
  if (warnings.length) {
    out.push('', `WARN  ${warnings.length} warning(s):`);
    for (const w of warnings) {
      out.push(`  ${w.where}: ${w.message}`);
      if (w.hint) out.push(`      hint: ${w.hint}`);
    }
  }
  out.push('');
  const s = coverage.stats;
  if (coverage.ok) {
    out.push(`OK. All ${s.changedLines} changed lines are covered: ${s.stepLines} in ${review.walkthrough.steps.length} steps, ${s.mechanicalLines} mechanical.`);
  } else {
    out.push(`FAILED. ${s.changedLines} changed lines: ${s.stepLines} in steps, ${s.mechanicalLines} mechanical, ${s.uncoveredLines} uncovered; ${errors.length} error(s).`);
  }
  return out.join('\n');
}
