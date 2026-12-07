import type { FileDiff } from '../shared/diff';
import { annotateFile, annotatedLineCount, fileSummaryLine } from '../shared/render';
import { SCHEMA_VERSION } from '../shared/schema';

/**
 * The generation guidance. One source for both ways of producing a
 * walkthrough: `crh prepare` embeds it in the request file an agent follows,
 * and `crh generate` sends it to a model as the system prompt.
 */

export const AUDIENCE = `## Who reads it

A senior engineer who reads code fluently but may not know this part of the stack: a backend engineer reviewing React, Terraform or a SQL migration, for example. Do not explain language basics. Do explain framework idioms, non-obvious library behaviour, and anything a reviewer from another part of the stack needs in order to judge whether the code is correct. Write plainly. No praise, no filler, no restating the code line by line.`;

export const SPLITTING = `## How to split the change into steps

- Group by concept, not by file. One step may anchor ranges in several files (a handler plus the config value it reads); one file may be split across several steps.
- Prefer one function, or one coherent group of hunks, per step. If a reviewer could not take a step in at one sitting (as a rule of thumb, more than about 80 changed lines of real logic), split it.
- \`chapter\` groups consecutive steps under one heading in the outline. It is optional, but if you use chapters, give every step one.
- A step's \`title\` says what that piece of the change does, not which file it is in.
- A change the journal does not mention (a drive-by rename, an unrelated tweak) still gets a step or a \`mechanical\` entry. Say in \`reviewFocus\` that the journal does not record it, so the reviewer can ask whether it belongs in this change.`;

export const ORDERING = `## Order: tell it as a story

1. Lead with the entry point or the user-visible behaviour: where a request, event or command enters the changed code. A gate at the entry (authentication, signature or input validation) belongs here, with the entry point.
2. Then the data model and contracts the rest depends on (schemas, migrations, types, API shapes).
3. Then the core logic.
4. Then wiring and configuration (routing, dependency injection, infrastructure, CI).
5. Then tests, or put a test step directly after the code it covers when that reads better.

Removals of an old mechanism usually belong after the reader has seen its replacement. Say in \`overview.readingOrder\` why you chose the order you did.`;

export const WRITING = `## Writing each step

- \`why\`: the reason this change exists. If the journal records the reason, use it and set \`provenance\` to \`"journal"\`. If you worked the reason out from the code, set \`provenance\` to \`"inferred"\` and word it as an inference ("presumably", "appears to"). Never present a guess as recorded intent: the reviewer is shown which one it is.
- \`provenance\` is one value per step. It is \`"journal"\` when a request, change, decision or dead-end entry gives the reason for the main thing the step does. A \`map\` or \`risk\` entry alone says what files are for or what is wrong with them, not why the code is the way it is: that is still \`"inferred"\`. If part of a step is recorded and part is your inference, split the step when the parts are separable; otherwise use the value that fits the main change and say in \`why\` which part is inferred.
- \`journalRefs\`: the IDs of every journal entry the step draws on, of any type (the decision behind it, the request text it implements, the risks you repeat in \`reviewFocus\`). A step marked \`"journal"\` must list at least one. An \`"inferred"\` step may still list a \`map\` or \`risk\` entry it uses.
- \`how\`: the mechanism, for someone who can read the code but does not know the framework. Walk through what is not obvious. Put identifiers in backticks. Around 80 to 200 words; a step that needs more is usually two steps.
- \`contextNotes\`: zero to four stack-specific concepts this code relies on that a reader from another stack may not know, each with a \`topic\` and a one-to-three-sentence \`note\` tied to how it is used here (for example: topic "React useEffect cleanup", note "The function an effect returns runs before the effect runs again and on unmount, so the old interval is cleared when customerId changes.").
- \`reviewFocus\`: concrete things to scrutinise in this step, most important first, usually no more than six: risks, edge cases, error handling, security, concurrency, ordering of migrations, what the tests do not cover. Include every risk, shortcut or TODO the journal lists for these files and start those items with the entry ID ("K2: ..."), so the reviewer can tell the author's recorded risks from yours. A journal risk that names no file goes in the step it is about. Do look for problems yourself while reading the code and list what you find. Not generic advice. An empty list is fine for a trivial step.
- \`meta.request\`: summarise the original request and list how it changed over time, from the journal's request and change entries (copy each entry's timestamp into \`when\` as it is written). If there is no journal, say that the request is not recorded and summarise what the change appears to do.
- \`meta.title\`: a short name for the change, shown as the page title.
- \`overview.story\`: the whole change in a few sentences, as you would explain it to the reviewer before they start.`;

export const COVERAGE_RULES = `## Anchors and coverage (checked by \`crh validate\`)

Every added and every removed line of the diff must be inside a step anchor or listed under \`mechanical\`. Nothing may be left out.

- An anchor is \`{ "file", "startLine", "endLine", "side" }\`. Take the path from the file heading and the line numbers from the \`old\` and \`new\` columns of the listing. Do not count lines yourself.
- Use \`"side": "new"\` for added or changed code. Use \`"side": "old"\` for code that was only removed.
- Every \`+\` and \`-\` row counts, blank lines included. Context rows inside a range are fine, so one range over a whole block is simpler than several around its blank lines.
- A range covers every diff row from its first to its last matching line, plus removed (or added) rows of the other side that touch that span directly. So a \`new\` range over a rewritten block also covers the lines it replaced, but a removal elsewhere in the file needs its own \`old\` range.
- A line may be covered by more than one step; the viewer shows it in each. When the touching rule pulls removed lines into a step where they do not belong conceptually, also anchor them (with an \`old\` range) from the step where they do belong, and say so in a sentence of \`how\`.
- \`startLine\` and \`endLine\` must both be lines that appear in the listing. A range may run across several hunks of one file.
- \`mechanical\` is for changes that need no step: lockfiles, generated code, pure renames, formatting, vendored files, and files that cannot be shown as text (binary). Give each a one-line \`reason\`; for a binary file say what it is. Omit \`ranges\` to cover the whole file, or cover part of a file with \`"ranges": [{ "startLine": 3, "endLine": 3, "side": "new" }]\` (same rules as anchors) and put the rest of that file in steps. Files marked "(no text hunks)" can only be covered without \`ranges\`. Do not use \`mechanical\` to avoid explaining real logic.`;

export const SKELETON = `\`\`\`json
{
  "meta": {
    "schemaVersion": "${SCHEMA_VERSION}",
    "title": "Short name of the change",
    "base": { "ref": "main", "sha": "..." },
    "head": { "ref": "feature/x", "sha": "..." },
    "source": { "mode": "refs" },
    "generator": "your harness and model, e.g. Antigravity / Gemini 3 Pro",
    "createdAt": "2026-01-31T12:00:00Z",
    "request": {
      "summary": "What was asked for.",
      "evolution": [{ "when": "2026-01-31T10:20Z", "change": "Scope narrowed to X.", "trigger": "User: ...", "journalRef": "C1" }]
    }
  },
  "overview": { "story": "...", "readingOrder": "..." },
  "steps": [
    {
      "id": "kebab-case-id",
      "title": "What this piece does",
      "chapter": "Optional group name",
      "anchors": [{ "file": "src/example.ts", "startLine": 10, "endLine": 42, "side": "new" }],
      "why": "...",
      "how": "...",
      "journalRefs": ["D1"],
      "contextNotes": [{ "topic": "...", "note": "..." }],
      "reviewFocus": ["..."],
      "provenance": "journal"
    }
  ],
  "mechanical": [
    { "file": "package-lock.json", "reason": "Lockfile update for the new dependency." },
    { "file": "src/example.ts", "reason": "Import reordered by the formatter.", "ranges": [{ "startLine": 3, "endLine": 3, "side": "new" }] }
  ]
}
\`\`\``;

export const GUIDANCE = [AUDIENCE, SPLITTING, ORDERING, WRITING, COVERAGE_RULES].join('\n\n');

export const LISTING_LEGEND = 'Each row shows the old line number, the new line number, then `+` (added), `-` (removed) or nothing (unchanged context), then the line.';

export function changeMap(files: FileDiff[]): string {
  const rows = files.map((f) => {
    let add = 0;
    let del = 0;
    for (const h of f.hunks) for (const r of h.rows) {
      if (r.kind === 'add') add++;
      else if (r.kind === 'del') del++;
    }
    return `- \`${fileSummaryLine(f)}\`${f.hunks.length ? `: +${add} -${del} in ${f.hunks.length} hunk${f.hunks.length === 1 ? '' : 's'}` : ': no text hunks'}`;
  });
  return rows.join('\n');
}

export interface DiffPart {
  /** 1-based. */
  number: number;
  files: FileDiff[];
  lines: number;
  text: string;
}

/**
 * Split a change set into parts of roughly `partLines` listing lines. Files
 * stay whole when they fit; an oversized file is split between hunks.
 */
export function splitIntoParts(files: FileDiff[], partLines: number): DiffPart[] {
  const units: Array<{ file: FileDiff; lines: number }> = [];
  for (const file of files) {
    const total = annotatedLineCount(file);
    if (total <= partLines || file.hunks.length <= 1) {
      units.push({ file, lines: total });
      continue;
    }
    let current: FileDiff = { ...file, hunks: [] };
    let size = 3;
    for (const hunk of file.hunks) {
      const hunkLines = hunk.rows.length + 4;
      if (current.hunks.length > 0 && size + hunkLines > partLines) {
        units.push({ file: current, lines: size });
        current = { ...file, hunks: [] };
        size = 3;
      }
      current.hunks.push(hunk);
      size += hunkLines;
    }
    if (current.hunks.length > 0) units.push({ file: current, lines: size });
  }

  const parts: DiffPart[] = [];
  let bucket: typeof units = [];
  let bucketLines = 0;
  const flush = () => {
    if (bucket.length === 0) return;
    parts.push({
      number: parts.length + 1,
      files: bucket.map((u) => u.file),
      lines: bucketLines,
      text: bucket.map((u) => annotatePartial(u.file, files)).join('\n'),
    });
    bucket = [];
    bucketLines = 0;
  };
  for (const unit of units) {
    if (bucket.length > 0 && bucketLines + unit.lines > partLines) flush();
    bucket.push(unit);
    bucketLines += unit.lines;
  }
  flush();
  return parts;
}

function annotatePartial(file: FileDiff, all: FileDiff[]): string {
  const whole = all.find((f) => f.path === file.path)!;
  const text = annotateFile(file);
  if (whole.hunks.length === file.hunks.length) return text;
  const first = file.hunks[0]!.index + 1;
  const last = file.hunks[file.hunks.length - 1]!.index + 1;
  // annotateFile numbers hunks by their index in the whole file, but takes the total from the slice.
  return text
    .replace(/^(### .*)$/m, `$1\n(this part holds hunks ${first}-${last} of ${whole.hunks.length} of this file; the others are in neighbouring parts)`)
    .replace(/^Hunk (\d+)\/\d+:/gm, `Hunk $1/${whole.hunks.length}:`);
}
