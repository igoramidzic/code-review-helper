import { z } from 'zod';

/**
 * The walkthrough file format. This zod schema is the single source of truth:
 * `schema/walkthrough.schema.json` is generated from it (`crh schema`).
 */

export const SCHEMA_VERSION = '1.0';

export const SideSchema = z.enum(['old', 'new']).describe('"new" = line numbers in the changed file, "old" = line numbers in the file before the change (use for deleted code).');

export const AnchorSchema = z
  .object({
    file: z.string().min(1).describe('Repository-relative path with forward slashes, exactly as it appears in the diff (the new path for renames, the old path for deleted files).'),
    startLine: z.number().int().min(1).describe('First line of the range (1-based, inclusive). Must be a line that appears in the diff.'),
    endLine: z.number().int().min(1).describe('Last line of the range (1-based, inclusive). Must be a line that appears in the diff.'),
    side: SideSchema,
  })
  .describe('A line range in the diff. It may span several hunks of the same file.');

export const LineRangeSchema = z.object({
  startLine: z.number().int().min(1),
  endLine: z.number().int().min(1),
  side: SideSchema,
});

export const ContextNoteSchema = z.object({
  topic: z.string().min(1).describe('The concept, e.g. "React useEffect cleanup".'),
  note: z.string().min(1).describe('One to three sentences a senior engineer from another part of the stack needs in order to judge this code.'),
});

export const StepSchema = z.object({
  id: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]*$/, 'Use lowercase letters, digits and hyphens.')
    .describe('Stable, unique, kebab-case identifier.'),
  title: z.string().min(1).describe('Short title saying what this piece of the change does.'),
  chapter: z.string().min(1).optional().describe('Optional grouping shown in the outline. Consecutive steps with the same chapter are grouped.'),
  anchors: z.array(AnchorSchema).min(1).describe('The diff ranges this step explains.'),
  why: z.string().min(1).describe('Why this change exists. Markdown allowed.'),
  how: z.string().min(1).describe('How it works, for a senior engineer who is not an expert in this part of the stack. Markdown allowed.'),
  journalRefs: z.array(z.string()).default([]).describe('IDs of journal entries (e.g. "D3") that record the reasoning behind this step.'),
  contextNotes: z.array(ContextNoteSchema).default([]).describe('Stack-specific concepts the reader may not know.'),
  reviewFocus: z.array(z.string().min(1)).default([]).describe('What to scrutinise here: risks, edge cases, security, things the author was unsure of.'),
  provenance: z
    .enum(['journal', 'inferred'])
    .describe('"journal" = the why was stated by the authoring agent in the journal; "inferred" = reconstructed from the code by the generator.'),
});

export const MechanicalSchema = z.object({
  file: z.string().min(1).describe('Repository-relative path as it appears in the diff.'),
  reason: z.string().min(1).describe('One line saying why this needs no explanation (lockfile, generated code, pure rename, formatting...).'),
  ranges: z.array(LineRangeSchema).min(1).optional().describe('Omit to mark the whole file as mechanical; otherwise only these ranges.'),
});

export const RefSchema = z.object({
  ref: z.string().optional().describe('Human-readable ref name, e.g. "origin/main".'),
  sha: z.string().min(1).describe('Commit SHA, or the synthetic identifier `crh prepare` printed for working-tree and patch-file inputs.'),
});

export const SourceSchema = z.object({
  mode: z.enum(['refs', 'worktree', 'patch']).describe('How the change set was selected.'),
  patchFile: z.string().optional().describe('For mode "patch": path of the .diff/.patch file, relative to the repository root.'),
});

export const EvolutionSchema = z.object({
  when: z.string().optional().describe('Timestamp, if known.'),
  change: z.string().min(1).describe('What changed about the request.'),
  trigger: z.string().optional().describe('What caused the change.'),
  journalRef: z.string().optional(),
});

export const MetaSchema = z.object({
  schemaVersion: z.string().regex(/^1\.\d+$/, 'This version of crh reads schema versions 1.x.'),
  title: z.string().optional().describe('Short name of the change.'),
  base: RefSchema,
  head: RefSchema,
  source: SourceSchema,
  generator: z.string().min(1).describe('Free text: the harness and model that wrote this file.'),
  createdAt: z.string().min(1).describe('ISO 8601 timestamp.'),
  request: z.object({
    summary: z.string().min(1).describe('The original request in a few sentences.'),
    evolution: z.array(EvolutionSchema).default([]).describe('How the request changed over time, oldest first.'),
  }),
});

export const OverviewSchema = z.object({
  story: z.string().min(1).describe('The change as a story, in a few sentences. Markdown allowed.'),
  readingOrder: z.string().min(1).describe('Why the steps are in this order.'),
});

export const WalkthroughSchema = z.object({
  meta: MetaSchema,
  overview: OverviewSchema,
  steps: z.array(StepSchema).min(1),
  mechanical: z.array(MechanicalSchema).default([]).describe('Changes that do not deserve a step. Every changed line must be in a step or in here.'),
});

export type Side = z.infer<typeof SideSchema>;
export type Anchor = z.infer<typeof AnchorSchema>;
export type LineRange = z.infer<typeof LineRangeSchema>;
export type ContextNote = z.infer<typeof ContextNoteSchema>;
export type Step = z.infer<typeof StepSchema>;
export type Mechanical = z.infer<typeof MechanicalSchema>;
export type Meta = z.infer<typeof MetaSchema>;
export type Walkthrough = z.infer<typeof WalkthroughSchema>;

export function walkthroughJsonSchema(): Record<string, unknown> {
  const schema = z.toJSONSchema(WalkthroughSchema, { io: 'input' }) as Record<string, unknown>;
  return {
    $schema: schema.$schema,
    $id: `https://code-review-helper.local/schema/walkthrough-${SCHEMA_VERSION}.json`,
    title: 'Code Review Helper walkthrough',
    description: `Guided walkthrough of a code change. Schema version ${SCHEMA_VERSION}.`,
    ...Object.fromEntries(Object.entries(schema).filter(([k]) => k !== '$schema')),
  };
}

export interface SchemaProblem {
  path: string;
  message: string;
}

export type ParseResult = { ok: true; walkthrough: Walkthrough } | { ok: false; problems: SchemaProblem[] };

/** Parse and validate walkthrough JSON text, returning readable problems instead of throwing. */
export function parseWalkthrough(text: string): ParseResult {
  let data: unknown;
  try {
    data = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch (err) {
    return { ok: false, problems: [{ path: '(file)', message: `Not valid JSON: ${(err as Error).message}` }] };
  }
  const result = WalkthroughSchema.safeParse(data);
  if (result.success) return { ok: true, walkthrough: result.data };
  return {
    ok: false,
    problems: result.error.issues.map((issue) => ({
      path: formatPath(issue.path),
      message: issue.message,
    })),
  };
}

function formatPath(path: ReadonlyArray<PropertyKey>): string {
  if (path.length === 0) return '(root)';
  return path.map((p, i) => (typeof p === 'number' ? `[${p}]` : i === 0 ? String(p) : `.${String(p)}`)).join('');
}
