import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Provider } from '../providers';
import type { CoverageReport } from '../shared/coverage';
import { computeCoverage, describeRegion, snapAnchors } from '../shared/coverage';
import type { FileDiff, ParsedDiff } from '../shared/diff';
import { diffStats } from '../shared/diff';
import type { Journal } from '../shared/journal';
import { annotateFile, annotatedLineCount } from '../shared/render';
import type { SchemaProblem, Walkthrough } from '../shared/schema';
import { parseWalkthrough } from '../shared/schema';
import type { ChangeSet, SourceSpec } from './changeset';
import { ChangeSetError, loadChangeSet } from './changeset';
import { REVIEW_FILES } from './paths';
import { DEFAULT_INLINE_LINES, DEFAULT_PART_LINES, fenceFor, fixedMeta, journalSection } from './prepare';
import type { DiffPart } from './prompt';
import { GUIDANCE, LISTING_LEGEND, SKELETON, changeMap, splitIntoParts } from './prompt';
import { readJournal } from './session';
import { ensureReviewDir } from './state';

/**
 * Direct mode: the same guidance `crh prepare` hands to an agent, sent to a
 * model through a provider adapter. Every answer is checked by the coverage
 * validator and sent back with the validator's findings until it passes or the
 * attempts run out.
 */

const ROLE = `You write guided code-review walkthroughs. You are given one code change as a diff with explicit line numbers, and, when it exists, the journal the author's coding agent kept. You answer with JSON only: no prose before or after it, no Markdown fence.`;

export function systemPrompt(): string {
  return `${ROLE}\n\n${GUIDANCE}`;
}

function changeHeader(cs: ChangeSet, journalText: string | null, context: string | undefined): string {
  const stats = diffStats(cs.diff);
  const out = [`## The change\n\n${stats.files} file(s), ${stats.hunks} hunk(s), +${stats.additions} -${stats.deletions}.\n\n${changeMap(cs.diff.files)}`, journalSection(journalText)];
  if (context?.trim()) {
    const fence = fenceFor(context);
    out.push(`## Additional context from the person who asked for this walkthrough\n\n${fence}text\n${context.trim()}\n${fence}`);
  }
  return out.join('\n\n');
}

function listing(files: FileDiff[]): string {
  return `${LISTING_LEGEND} Take anchor paths from the start of each \`###\` heading and line numbers from the \`old\` and \`new\` columns.\n\n${files.map(annotateFile).join('\n')}`;
}

/** Pull one JSON object out of a model answer that may be wrapped in a fence or a sentence. */
export function extractJson(text: string): { ok: true; value: unknown } | { ok: false; error: string } {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return { ok: false, error: 'The answer contains no JSON object.' };
  try {
    return { ok: true, value: JSON.parse(text.slice(start, end + 1)) };
  } catch (err) {
    return { ok: false, error: `The answer is not valid JSON: ${(err as Error).message}` };
  }
}

/** The validator's findings as text a model can act on. */
export function feedbackText(problems: SchemaProblem[], coverage: CoverageReport | null): string {
  const out: string[] = [];
  if (problems.length) {
    out.push('The JSON does not match the schema:', ...problems.slice(0, 40).map((p) => `- ${p.path}: ${p.message}`));
  }
  if (coverage) {
    const errors = coverage.issues.filter((i) => i.severity === 'error');
    if (errors.length) {
      out.push('Ranges that do not match the diff:', ...errors.slice(0, 60).map((e) => `- ${e.where}: ${e.message}${e.hint ? ` (${e.hint})` : ''}`));
    }
    if (coverage.uncovered.length || coverage.uncoveredFiles.length) {
      out.push(
        'Changed lines that are in no step and not under "mechanical" (each needs an anchor in a step, or a mechanical entry):',
        ...coverage.uncovered.slice(0, 80).map((u) => `- ${describeRegion(u)}`),
        ...coverage.uncoveredFiles.map((f) => `- ${f.file}: ${f.reason} (list it under "mechanical" without "ranges")`),
      );
    }
  }
  return out.join('\n');
}

export interface Progress {
  (message: string): void;
}

interface FragmentResult {
  /** The last candidate that at least parsed, or null. */
  walkthrough: Walkthrough | null;
  coverage: CoverageReport | null;
  ok: boolean;
  attempts: number;
}

async function ask(provider: Provider, system: string, messages: Array<{ role: 'user' | 'assistant'; content: string }>): Promise<string> {
  let text = '';
  for await (const chunk of provider.complete({ system, messages, maxTokens: 64000, onRestart: () => (text = '') })) text += chunk;
  return text;
}

/**
 * Ask, validate against `diff`, and re-ask with the validator's findings.
 * `wrap` turns the model's JSON into a complete walkthrough document.
 */
async function generateValidated(opts: {
  provider: Provider;
  system: string;
  user: string;
  diff: ParsedDiff;
  journal: Journal | null;
  wrap: (value: unknown) => unknown;
  maxAttempts: number;
  label: string;
  progress: Progress;
  returnWhat: string;
}): Promise<FragmentResult> {
  const messages: Array<{ role: 'user' | 'assistant'; content: string }> = [{ role: 'user', content: opts.user }];
  let best: FragmentResult = { walkthrough: null, coverage: null, ok: false, attempts: 0 };
  for (let attempt = 1; attempt <= opts.maxAttempts; attempt++) {
    opts.progress(`${opts.label}: asking ${opts.provider.label} (attempt ${attempt} of ${opts.maxAttempts})`);
    const answer = await ask(opts.provider, opts.system, [...messages]);
    let feedback: string;
    const json = extractJson(answer);
    if (!json.ok) {
      feedback = json.error;
    } else {
      const parsed = parseWalkthrough(JSON.stringify(opts.wrap(json.value)));
      if (!parsed.ok) {
        feedback = feedbackText(parsed.problems, null);
      } else {
        const snapped = snapAnchors(opts.diff, parsed.walkthrough).walkthrough;
        const coverage = computeCoverage(opts.diff, snapped, opts.journal);
        best = { walkthrough: snapped, coverage, ok: coverage.ok, attempts: attempt };
        if (coverage.ok) return best;
        feedback = feedbackText([], coverage);
      }
    }
    best.attempts = attempt;
    opts.progress(`${opts.label}: the validator rejected the answer (${feedback.split('\n').length} line(s) of findings)`);
    // Keep the conversation short: the original request, the latest answer, the latest findings.
    messages.splice(1);
    messages.push({ role: 'assistant', content: answer.slice(0, 400_000) }, { role: 'user', content: `The validator checked your answer against the real diff and reported:\n\n${feedback}\n\nReturn ${opts.returnWhat} again, complete and corrected. JSON only.` });
  }
  return best;
}

const PLACEHOLDER_OVERVIEW = { story: '(written in the ordering pass)', readingOrder: '(written in the ordering pass)' };

function metaFor(cs: ChangeSet, provider: Provider, from: Record<string, unknown> | undefined): Record<string, unknown> {
  const request = from?.request as { summary?: unknown } | undefined;
  return {
    ...(typeof from?.title === 'string' ? { title: from.title } : {}),
    request: request && typeof request.summary === 'string' ? request : { summary: 'The original request was not recorded.', evolution: [] },
    // These identify the change set and who wrote the file; the model does not get a say.
    ...fixedMeta(cs),
    generator: `crh generate / ${provider.label}`,
    createdAt: new Date().toISOString().replace(/\.\d+Z$/, 'Z'),
  };
}

interface OrderPlan {
  title?: string;
  request?: unknown;
  overview?: { story?: string; readingOrder?: string };
  order?: Array<{ id?: string; chapter?: string }>;
}

function applyOrder(steps: Walkthrough['steps'], plan: OrderPlan): Walkthrough['steps'] {
  const byId = new Map(steps.map((s) => [s.id, s]));
  const out: Walkthrough['steps'] = [];
  for (const entry of plan.order ?? []) {
    const step = entry.id ? byId.get(entry.id) : undefined;
    if (!step) continue;
    byId.delete(step.id);
    out.push(typeof entry.chapter === 'string' && entry.chapter.trim() ? { ...step, chapter: entry.chapter.trim() } : step);
  }
  // A step the plan forgot keeps its place at the end rather than disappearing.
  return [...out, ...byId.values()];
}

export interface GenerateOptions {
  root: string;
  spec: SourceSpec;
  provider: Provider;
  maxAttempts: number;
  context?: string;
  inlineLines?: number;
  partLines?: number;
  progress?: Progress;
}

export interface GenerateResult {
  ok: boolean;
  walkthroughPath: string | null;
  coverage: CoverageReport | null;
  parts: number;
  /** Model calls made. */
  calls: number;
  changeset: ChangeSet;
}

export async function runGenerate(opts: GenerateOptions): Promise<GenerateResult> {
  const progress = opts.progress ?? (() => undefined);
  const cs = await loadChangeSet(opts.root, opts.spec);
  if (cs.diff.files.length === 0) throw new ChangeSetError(`There are no changes to walk through (${cs.command} is empty).`);
  const journal = await readJournal(cs.root);
  const journalText = journal?.text ?? null;
  const header = changeHeader(cs, journalText, opts.context);
  const system = systemPrompt();
  let calls = 0;
  const counting: Provider = {
    name: opts.provider.name,
    label: opts.provider.label,
    complete: (request) => {
      calls++;
      return opts.provider.complete(request);
    },
  };
  const listingLines = cs.diff.files.reduce((n, f) => n + annotatedLineCount(f), 0);
  const parts = listingLines > (opts.inlineLines ?? DEFAULT_INLINE_LINES) ? splitIntoParts(cs.diff.files, opts.partLines ?? DEFAULT_PART_LINES) : null;

  let final: Walkthrough | null;
  if (!parts) {
    const user = `${header}\n\n## Output\n\nReturn one JSON document of this shape. The \`meta.base\`, \`meta.head\`, \`meta.source\`, \`meta.generator\` and \`meta.createdAt\` values are filled in for you; write the rest.\n\n${SKELETON}\n\n## The diff\n\n${listing(cs.diff.files)}`;
    const result = await generateValidated({
      provider: counting,
      system,
      user,
      diff: cs.diff,
      journal: journal?.journal ?? null,
      wrap: (value) => {
        const doc = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
        return { ...doc, meta: metaFor(cs, opts.provider, doc.meta as Record<string, unknown> | undefined) };
      },
      maxAttempts: opts.maxAttempts,
      label: 'Walkthrough',
      progress,
      returnWhat: 'the whole JSON document',
    });
    final = result.walkthrough;
  } else {
    final = await generateInParts(parts, { cs, journal: journal?.journal ?? null, header, system, provider: counting, label: opts.provider, maxAttempts: opts.maxAttempts, progress });
  }

  if (!final) return { ok: false, walkthroughPath: null, coverage: null, parts: parts?.length ?? 1, calls, changeset: cs };
  const coverage = computeCoverage(cs.diff, final, journal?.journal ?? null);
  const dir = await ensureReviewDir(cs.root);
  const walkthroughPath = path.join(dir, REVIEW_FILES.walkthrough);
  // Written even when coverage is incomplete: the viewer shows what is missing under "Uncovered changes".
  await writeFile(walkthroughPath, `${JSON.stringify(final, null, 2)}\n`, 'utf8');
  return { ok: coverage.ok, walkthroughPath, coverage, parts: parts?.length ?? 1, calls, changeset: cs };
}

async function generateInParts(
  parts: DiffPart[],
  ctx: { cs: ChangeSet; journal: Journal | null; header: string; system: string; provider: Provider; label: Provider; maxAttempts: number; progress: Progress },
): Promise<Walkthrough | null> {
  const { cs } = ctx;
  const steps: Walkthrough['steps'] = [];
  const mechanical: Walkthrough['mechanical'] = [];
  const seen = new Set<string>();

  for (const part of parts) {
    const label = `Part ${part.number} of ${parts.length}`;
    const user = `${ctx.header}\n\n## Your task for this call\n\nThe change is too large for one answer, so it is handled in ${parts.length} parts. This is part ${part.number}. Write steps and mechanical entries for the lines listed below only; other parts cover the rest of the change map above. Do not order steps across parts or write an overview: a later call does that.\n\nReturn JSON of this shape, with step objects exactly as in a full walkthrough:\n\n\`\`\`json\n{ "steps": [ { "id": "...", "title": "...", "anchors": [ ... ], "why": "...", "how": "...", "journalRefs": [], "contextNotes": [], "reviewFocus": [], "provenance": "journal" } ], "mechanical": [ { "file": "...", "reason": "..." } ] }\n\`\`\`\n\n## The diff (part ${part.number} of ${parts.length})\n\n${LISTING_LEGEND}\n\n${part.text}`;
    const result = await generateValidated({
      provider: ctx.provider,
      system: ctx.system,
      user,
      // Only this part's hunks: the part is validated as a small walkthrough of its own.
      diff: { ...cs.diff, files: part.files },
      journal: ctx.journal,
      wrap: (value) => {
        const doc = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
        return { meta: metaFor(cs, ctx.label, undefined), overview: PLACEHOLDER_OVERVIEW, steps: doc.steps ?? [], mechanical: doc.mechanical ?? [] };
      },
      maxAttempts: ctx.maxAttempts,
      label,
      progress: ctx.progress,
      returnWhat: 'the JSON for this part',
    });
    if (!result.walkthrough) {
      ctx.progress(`${label}: no usable answer; its lines will show as uncovered`);
      continue;
    }
    for (const step of result.walkthrough.steps) {
      let id = step.id;
      for (let n = 2; seen.has(id); n++) id = `${step.id}-${n}`;
      seen.add(id);
      steps.push({ ...step, id });
    }
    mechanical.push(...result.walkthrough.mechanical);
  }
  if (steps.length === 0) return null;

  // Ordering pass: the story across parts, chapters, the overview and the request summary.
  const summary = steps.map((s) => `- \`${s.id}\` | ${s.title} | ${[...new Set(s.anchors.map((a) => a.file))].join(', ')} | ${s.why.replace(/\s+/g, ' ').slice(0, 260)}`).join('\n');
  const user = `${ctx.header}\n\n## Your task for this call\n\nThe steps below were written part by part and are in diff order. Put them in story order across the whole change, group them into chapters, and write the overview and the request summary. Do not rewrite the steps.\n\nReturn JSON of this shape, listing every step id exactly once:\n\n\`\`\`json\n{ "title": "Short name of the change", "request": { "summary": "...", "evolution": [ { "when": "...", "change": "...", "trigger": "...", "journalRef": "C1" } ] }, "overview": { "story": "...", "readingOrder": "..." }, "order": [ { "id": "step-id", "chapter": "Chapter name" } ] }\n\`\`\`\n\n## Steps (id | title | files | why)\n\n${summary}`;
  let plan: OrderPlan = {};
  for (let attempt = 1; attempt <= ctx.maxAttempts; attempt++) {
    ctx.progress(`Ordering pass: asking ${ctx.provider.label} (attempt ${attempt} of ${ctx.maxAttempts})`);
    const json = extractJson(await ask(ctx.provider, ctx.system, [{ role: 'user', content: user }]));
    const candidate = (json.ok && typeof json.value === 'object' && json.value !== null ? json.value : {}) as OrderPlan;
    if (Array.isArray(candidate.order) && typeof candidate.overview?.story === 'string' && typeof candidate.overview.readingOrder === 'string') {
      plan = candidate;
      break;
    }
  }
  const document = {
    meta: metaFor(cs, ctx.label, { title: plan.title, request: plan.request }),
    overview: plan.overview ?? { story: `This walkthrough was written in ${parts.length} parts. The ordering pass did not return a usable answer.`, readingOrder: 'The steps are in the order of the diff, not in story order.' },
    steps: applyOrder(steps, plan),
    mechanical,
  };
  const parsed = parseWalkthrough(JSON.stringify(document));
  if (parsed.ok) return parsed.walkthrough;
  // The plan's request block was malformed: fall back to the placeholder request and keep the order.
  const retry = parseWalkthrough(JSON.stringify({ ...document, meta: metaFor(cs, ctx.label, { title: plan.title }) }));
  return retry.ok ? retry.walkthrough : null;
}
