import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { diffStats } from '../shared/diff';
import { annotateFile, annotatedLineCount } from '../shared/render';
import { SCHEMA_VERSION, walkthroughJsonSchema } from '../shared/schema';
import type { ChangeSet, SourceSpec } from './changeset';
import { ChangeSetError, loadChangeSet } from './changeset';
import { REVIEW_FILES, packageRoot, toPosix } from './paths';
import type { DiffPart } from './prompt';
import { GUIDANCE, LISTING_LEGEND, SKELETON, changeMap, splitIntoParts } from './prompt';
import { readJournal } from './session';
import { ensureReviewDir } from './state';

/** Listing lines above which the diff is written to part files instead of inline. */
export const DEFAULT_INLINE_LINES = 2500;
/** Target size of one part file, in listing lines. */
export const DEFAULT_PART_LINES = 1200;

/** The `meta` values that identify the change set. The generator must copy them unchanged. */
export function fixedMeta(cs: ChangeSet): Record<string, unknown> {
  return {
    schemaVersion: SCHEMA_VERSION,
    base: cs.base,
    head: cs.head,
    source: cs.mode === 'patch' ? { mode: 'patch', patchFile: cs.patchFile } : { mode: cs.mode },
  };
}

/** A fence longer than any backtick run inside `text`. */
export function fenceFor(text: string): string {
  let longest = 2;
  for (const m of text.matchAll(/`+/g)) longest = Math.max(longest, m[0].length);
  return '`'.repeat(longest + 1);
}

export function journalSection(journalText: string | null): string {
  if (journalText === null || journalText.trim() === '') {
    return `## Journal

There is no \`.review/journal.md\` for this change, so nothing records what was asked or why. Every step therefore gets \`"provenance": "inferred"\` and an empty \`journalRefs\`. Word each \`why\` as what the code appears to be for. In \`meta.request.summary\` say that the original request was not recorded, then summarise what the change does; leave \`meta.request.evolution\` empty.`;
  }
  const fence = fenceFor(journalText);
  return `## Journal

This is \`.review/journal.md\`, the log the author's coding agent kept while making the change. Entry IDs are in square brackets (\`[D1]\`). \`request\` and \`change\` entries feed \`meta.request\`; \`decision\` and \`dead-end\` entries give the \`why\` of steps; \`risk\` entries belong in \`reviewFocus\` of the step that touches the files they name; \`map\` entries say which files serve which intent. The journal may also contain entries about other work; use what applies to this diff.

${fence}markdown
${journalText.trim()}
${fence}`;
}

export interface RequestInput {
  cs: ChangeSet;
  journalText: string | null;
  context?: string;
  /** Null when the listing is inline. */
  parts: DiffPart[] | null;
  /** Absolute path of bin/crh.js, for the fallback command. */
  crhBin: string;
}

function partFileName(n: number, total: number): string {
  return `part-${String(n).padStart(String(total).length < 2 ? 2 : String(total).length, '0')}.md`;
}

export function buildRequest(input: RequestInput): string {
  const { cs, parts } = input;
  const stats = diffStats(cs.diff);
  const out: string[] = [];
  const rel = (name: string) => `.review/${name}`;

  out.push(`# Request: write a review walkthrough of this change

Write the file \`${rel(REVIEW_FILES.walkthrough)}\` in this repository (\`${toPosix(cs.root)}\`). It is a guided walkthrough of one code change: an ordered list of steps, each pointing at exact line ranges of the diff and explaining why that piece exists and how it works. A reviewer steps through it in a local viewer instead of reading the diff file by file.

This file contains everything you need: the change, the journal, the rules and the output format. Read all of it before writing. ${cs.mode === 'patch' ? 'The code may not be checked out here, so work from the listing below.' : 'You may open other files of the repository when the listing alone does not explain something.'} Do not modify any file other than \`${rel(REVIEW_FILES.walkthrough)}\`.

## The change

- ${stats.files} file${stats.files === 1 ? '' : 's'}, ${stats.hunks} hunk${stats.hunks === 1 ? '' : 's'}, +${stats.additions} -${stats.deletions}
- ${describeSource(cs)}
- Reproduce the raw diff with: \`${cs.command}\`

${changeMap(cs.diff.files)}`);

  if (cs.diff.warnings.length) out.push(`Notes from parsing the diff:\n${cs.diff.warnings.map((w) => `- ${w}`).join('\n')}`);

  out.push(GUIDANCE);

  out.push(`## Output format

Write one JSON document (UTF-8, no comments, no trailing commas, no Markdown fence around it). The JSON Schema is in \`${rel('walkthrough.schema.json')}\`. Text fields (\`why\`, \`how\`, \`note\`, \`story\` ...) may use simple Markdown: backticks, bold, short lists.

Copy these \`meta\` values exactly, in place of the placeholders in the shape further down. They identify the change set: \`crh validate\` re-reads the diff they name.

\`\`\`json
${JSON.stringify(fixedMeta(cs), null, 2)}
\`\`\`

Set \`meta.createdAt\` to the current UTC time and \`meta.generator\` to the tool and model you are (for example "Antigravity / Gemini 3 Pro").

The overall shape:

${SKELETON}

Step \`id\`s are unique, lower-case, kebab-case.`);

  out.push(journalSection(input.journalText));

  if (input.context?.trim()) {
    const fence = fenceFor(input.context);
    out.push(`## Additional context from the person who asked for this walkthrough\n\n${fence}text\n${input.context.trim()}\n${fence}`);
  }

  if (parts === null) {
    out.push(`## The diff

${LISTING_LEGEND} Take anchor paths from the start of each \`###\` heading and line numbers from the \`old\` and \`new\` columns.

${cs.diff.files.map(annotateFile).join('\n')}`);
  } else {
    const names = parts.map((p) => partFileName(p.number, parts.length));
    out.push(`## The diff (in ${parts.length} parts)

The change is too large to read in one go, so the listing is split into part files under \`${rel(REVIEW_FILES.parts)}/\`. ${LISTING_LEGEND} Take anchor paths from the start of each \`###\` heading and line numbers from the \`old\` and \`new\` columns.

${parts.map((p, i) => `- \`${rel(REVIEW_FILES.parts)}/${names[i]}\` (${p.lines} lines): ${summariseFiles(p)}`).join('\n')}

Work in passes:

1. **Read every part, in order.** After each part, append your notes to \`${rel(REVIEW_FILES.parts)}/notes.md\`: the candidate steps you see (working title, files and line ranges, the reason, journal entries that apply) and what looks mechanical. Notes written to the file survive if your context is trimmed.
2. **Order the whole change.** When all parts are read, go through the notes once and decide the story order across parts. Merge candidates that are one concept spread over several parts; split any that grew too large. Then write \`overview\`.
3. **Write \`${rel(REVIEW_FILES.walkthrough)}\`** from the notes, reopening a part when you need exact line numbers.
4. **Validate** as described below. With a change this size, expect a few uncovered regions on the first run.`);
  }

  // A diff file outside the review folder is only opened when it is named on the command line.
  const patchArg = cs.mode === 'patch' && cs.patchFile && path.isAbsolute(cs.patchFile) ? ` --patch "${cs.patchFile}"` : '';
  out.push(`## When the file is written: validate

Run this in the repository root:

\`\`\`
crh validate${patchArg}
\`\`\`

If \`crh\` is not on the PATH, this is the same command:

\`\`\`
node "${input.crhBin}" validate --repo "${cs.root}"${patchArg}
\`\`\`

It re-reads the real diff and lists every changed line that is in no step and not under \`mechanical\`, and every range that does not match the diff. Fix exactly what it reports and run it again, until it prints \`OK.\` If it reports range endpoints that are "not in the diff", \`crh validate --snap\` moves them onto the nearest diff line for you. You are done only when the command prints \`OK.\`; then tell the user that \`crh view\` opens the walkthrough.`);

  return `${out.join('\n\n')}\n`;
}

function describeSource(cs: ChangeSet): string {
  if (cs.mode === 'patch') return `Source: the diff file \`${cs.patchFile}\` (the code itself may not be checked out here)`;
  if (cs.mode === 'worktree') return `Source: uncommitted changes in the working tree, compared with HEAD (\`${cs.base.sha.slice(0, 12)}\`)`;
  const name = (r: { ref?: string; sha: string }) => `${r.ref ? `\`${r.ref}\` at ` : ''}\`${r.sha.slice(0, 12)}\``;
  return `Source: commits from ${name(cs.base)} (base, where the branch forked) to ${name(cs.head)} (head)`;
}

function summariseFiles(part: DiffPart): string {
  const names = part.files.map((f) => f.path);
  return names.length <= 6 ? names.join(', ') : `${names.slice(0, 6).join(', ')} and ${names.length - 6} more`;
}

export interface PrepareOptions {
  root: string;
  spec: SourceSpec;
  context?: string;
  inlineLines?: number;
  partLines?: number;
}

export interface PrepareResult {
  changeset: ChangeSet;
  requestPath: string;
  partPaths: string[];
  schemaPath: string;
  journalFound: boolean;
  listingLines: number;
  /** True when a walkthrough for a different head already exists and will be replaced by the agent. */
  existingWalkthrough: boolean;
}

/** Write `.review/generate-request.md` (and part files for large diffs) for a coding agent to follow. */
export async function runPrepare(opts: PrepareOptions): Promise<PrepareResult> {
  const cs = await loadChangeSet(opts.root, opts.spec);
  if (cs.diff.files.length === 0) {
    throw new ChangeSetError(`There are no changes to walk through (${cs.command} is empty). Check --base/--head, or use --worktree for uncommitted changes.`);
  }
  const dir = await ensureReviewDir(cs.root);
  const journal = await readJournal(cs.root);
  const listingLines = cs.diff.files.reduce((n, f) => n + annotatedLineCount(f), 0);
  const parts = listingLines > (opts.inlineLines ?? DEFAULT_INLINE_LINES) ? splitIntoParts(cs.diff.files, opts.partLines ?? DEFAULT_PART_LINES) : null;

  const schemaPath = path.join(dir, 'walkthrough.schema.json');
  await writeFile(schemaPath, `${JSON.stringify(walkthroughJsonSchema(), null, 2)}\n`, 'utf8');

  // Parts from an earlier run describe a different diff; never leave them lying around.
  const partsDir = path.join(dir, REVIEW_FILES.parts);
  await rm(partsDir, { recursive: true, force: true });
  const partPaths: string[] = [];
  if (parts) {
    await mkdir(partsDir, { recursive: true });
    for (const p of parts) {
      const file = path.join(partsDir, partFileName(p.number, parts.length));
      await writeFile(file, `# Diff part ${p.number} of ${parts.length}\n\n${LISTING_LEGEND}\n\n${p.text}\n`, 'utf8');
      partPaths.push(file);
    }
  }

  const requestPath = path.join(dir, REVIEW_FILES.request);
  const request = buildRequest({
    cs,
    journalText: journal?.text ?? null,
    ...(opts.context ? { context: opts.context } : {}),
    parts,
    crhBin: path.join(packageRoot(), 'bin', 'crh.js'),
  });
  await writeFile(requestPath, request, 'utf8');

  return {
    changeset: cs,
    requestPath,
    partPaths,
    schemaPath,
    journalFound: journal !== null && journal.text.trim() !== '',
    listingLines,
    existingWalkthrough: existsSync(path.join(dir, REVIEW_FILES.walkthrough)),
  };
}

/** Read `--context-file`, refusing binary or huge input. */
export async function readContextFile(file: string): Promise<string> {
  const buf = await readFile(file);
  if (buf.length > 200_000 || buf.includes(0)) throw new ChangeSetError(`${file} is not a small text file.`);
  return buf.toString('utf8');
}
