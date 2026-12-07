import { spanInHunk } from './coverage';
import type { FileDiff, Hunk, ParsedDiff } from './diff';
import { findFile, hunkHeader } from './diff';
import type { Journal } from './journal';
import { relevantEntries, renderEntry } from './journal';
import type { Step } from './schema';

/** Text renderings of diffs for prompts and question files. Pure; shared by CLI, server and browser. */

function pad(n: number | null, width: number): string {
  return (n === null ? '' : String(n)).padStart(width);
}

function rowsText(hunk: Hunk, from: number, to: number, width: number): string[] {
  const out: string[] = [];
  for (let i = from; i <= to; i++) {
    const r = hunk.rows[i]!;
    const marker = r.kind === 'add' ? '+' : r.kind === 'del' ? '-' : ' ';
    out.push(`${pad(r.oldLine, width)} ${pad(r.newLine, width)} ${marker} ${r.text}`);
  }
  return out;
}

function numberWidth(file: FileDiff): number {
  let max = 1;
  for (const h of file.hunks) max = Math.max(max, h.oldStart + h.oldLines, h.newStart + h.newLines);
  return String(max).length;
}

export function fileSummaryLine(file: FileDiff): string {
  const extra =
    file.status === 'renamed' ? ` (renamed from ${file.oldPath})` : file.status === 'copied' ? ` (copied from ${file.oldPath})` : ` (${file.status})`;
  return `${file.path}${extra}${file.binary ? ' [binary]' : ''}`;
}

/**
 * A diff with explicit old/new line numbers on every row. Models copy line
 * numbers far more reliably from this than they count them from "@@" headers.
 */
export function annotateFile(file: FileDiff): string {
  const out: string[] = [`### ${fileSummaryLine(file)}`];
  if (file.hunks.length === 0) {
    out.push('', '(no text hunks: list this file in "mechanical" without ranges)', '');
    return out.join('\n');
  }
  const width = numberWidth(file);
  for (const h of file.hunks) {
    const oldRange = h.oldLines ? `old ${h.oldStart}-${h.oldStart + h.oldLines - 1}` : 'old (none)';
    const newRange = h.newLines ? `new ${h.newStart}-${h.newStart + h.newLines - 1}` : 'new (none)';
    out.push('', `Hunk ${h.index + 1}/${file.hunks.length}: ${oldRange}, ${newRange}${h.section ? `  in: ${h.section}` : ''}`);
    out.push('```', `${'old'.padStart(width)} ${'new'.padStart(width)}`, ...rowsText(h, 0, h.rows.length - 1, width), '```');
  }
  out.push('');
  return out.join('\n');
}

export function annotatedLineCount(file: FileDiff): number {
  return file.hunks.reduce((n, h) => n + h.rows.length + 4, 3);
}

/** The diff rows a step's anchors point at, with two rows of context, as text. */
export function stepCodeExcerpt(step: Step, diff: ParsedDiff, contextRows = 2): string {
  const out: string[] = [];
  const byFile = new Map<string, { file: FileDiff; spans: Map<number, [number, number]> }>();
  for (const a of step.anchors) {
    const file = findFile(diff, a.file);
    if (!file) continue;
    let entry = byFile.get(file.path);
    if (!entry) byFile.set(file.path, (entry = { file, spans: new Map() }));
    for (const h of file.hunks) {
      const span = spanInHunk(h, a.side, a.startLine, a.endLine);
      if (!span) continue;
      const prev = entry.spans.get(h.index);
      entry.spans.set(h.index, prev ? [Math.min(prev[0], span[0]), Math.max(prev[1], span[1])] : span);
    }
  }
  for (const { file, spans } of byFile.values()) {
    const width = numberWidth(file);
    out.push(`### ${fileSummaryLine(file)}`, '```diff');
    out.push(`${'old'.padStart(width)} ${'new'.padStart(width)}`);
    for (const h of file.hunks) {
      const span = spans.get(h.index);
      if (!span) continue;
      out.push(`${hunkHeader(h)}${h.section ? ` ${h.section}` : ''}`);
      out.push(...rowsText(h, Math.max(0, span[0] - contextRows), Math.min(h.rows.length - 1, span[1] + contextRows), width));
    }
    out.push('```', '');
  }
  return out.join('\n').trim();
}

export interface QuestionContext {
  question: string;
  step: Step;
  diff: ParsedDiff | null;
  journal: Journal | null;
  /** Earlier questions and answers on the same step, oldest first. */
  history?: Array<{ question: string; answer: string }>;
}

/** The step, its code and the related journal entries: everything an assistant needs to answer in context. */
export function questionContextMarkdown(ctx: QuestionContext): string {
  const { step, diff, journal } = ctx;
  const out: string[] = [];
  out.push(`## Step under review: ${step.title}`, '');
  if (step.chapter) out.push(`Chapter: ${step.chapter}`, '');
  out.push(`**Why** (${step.provenance === 'journal' ? "recorded by the author's agent" : 'inferred from the code by the walkthrough generator'}): ${step.why}`, '');
  out.push(`**How:** ${step.how}`, '');
  if (step.reviewFocus.length) out.push('**Review focus:**', ...step.reviewFocus.map((f) => `- ${f}`), '');
  out.push('## Code', '');
  out.push('Rows show old line number, new line number, then "+" (added), "-" (removed) or blank (unchanged).', '');
  out.push(diff ? stepCodeExcerpt(step, diff) || '(the anchors of this step do not match the diff)' : '(diff not available)', '');
  if (journal) {
    const files = step.anchors.map((a) => a.file);
    const entries = relevantEntries(journal, step.journalRefs, files);
    if (entries.length) {
      out.push('## Journal excerpts', '', "From `.review/journal.md`, the log the change's author kept:", '');
      for (const e of entries) out.push(renderEntry(e).replace(/^## /, '### '), '');
    }
  }
  if (ctx.history?.length) {
    out.push('## Earlier questions on this step', '');
    for (const h of ctx.history) out.push(`**Q:** ${h.question}`, '', `**A:** ${h.answer}`, '');
  }
  return out.join('\n').trim();
}

export const ANSWER_GUIDANCE =
  'Answer for a senior engineer who reads code fluently but may not be an expert in this part of the stack. Be specific to this code, say so when something cannot be determined from what is shown, and keep it short.';

/** Self-contained text for the "Copy question with context" button. */
export function questionForClipboard(ctx: QuestionContext): string {
  return [`I am reviewing a code change and have a question about one step of it.`, '', `## My question`, '', ctx.question.trim(), '', questionContextMarkdown(ctx), '', ANSWER_GUIDANCE].join('\n');
}
