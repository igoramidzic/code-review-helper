import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import type { SourceSpec } from '../core/changeset';
import { ChangeSetError, findRoot, loadChangeSet } from '../core/changeset';
import { describeConfig, loadConfig } from '../core/config';
import { runExport } from '../core/export';
import { runGenerate } from '../core/generate';
import { GitError } from '../core/git';
import type { Harness } from '../core/install';
import { HARNESSES, runInstall } from '../core/install';
import { packageVersion } from '../core/paths';
import { readContextFile, runPrepare } from '../core/prepare';
import { createQaService, listOpenQuestions } from '../core/qa-service';
import { formatValidation, runValidate } from '../core/validate';
import { ProviderError, createProvider } from '../providers';
import { startServer } from '../server/server';
import { annotateFile } from '../shared/render';
import { walkthroughJsonSchema } from '../shared/schema';

const HELP = `crh ${packageVersion()} - guided walkthroughs of code changes, reviewed from a local clone

Usage: crh <command> [options]

Commands
  prepare     Write .review/generate-request.md for your coding agent to follow (no API key needed)
  generate    Write .review/walkthrough.json by calling a configured model provider directly
  validate    Check that the walkthrough covers every changed line of the real diff
  view        Open the walkthrough in your browser (local server on 127.0.0.1)
  export      Write a single self-contained, read-only HTML file
  questions   List review questions waiting for an answer from your agent
  install     Copy the agent instructions (journal, generate, answer) into a repository
  config      Show which provider is configured and where the setting came from
  schema      Print the walkthrough JSON Schema
  diff        Print the change set with explicit old/new line numbers on every row

Choosing the change set (prepare, generate; validate and view read it from the walkthrough)
  --base <ref> --head <ref>   Compare two refs (default: merge-base of origin/main or origin/master with HEAD)
  --worktree                  Uncommitted changes in the working tree, including untracked files
  --patch <file>              A .diff or .patch file, e.g. a GitLab merge request URL with ".diff" appended

Common options
  --repo <dir>          Repository to work in (default: current directory)
  --walkthrough <file>  Walkthrough file (default: .review/walkthrough.json)
  -h, --help            Show help; "crh <command> --help" for one command
  -v, --version         Show the version

Run "crh <command> --help" for the options of one command.`;

const COMMAND_HELP: Record<string, string> = {
  prepare: `crh prepare [--base <ref> --head <ref> | --worktree | --patch <file>] [--context <text>] [--context-file <file>]

Writes .review/generate-request.md: the diff with line numbers, the journal, the writing rules and the
output format. Give that file to any coding agent ("read .review/generate-request.md and follow it").
The agent writes .review/walkthrough.json and runs "crh validate" until it passes. No API key involved.

  --context <text>        Extra information for the generator (ticket text, a description of the change)
  --context-file <file>   The same, read from a file
  --part-lines <n>        For large diffs: target size of each part file in lines (default 1200)`,
  generate: `crh generate [--provider <name>] [--model <id>] [--max-attempts <n>] [--context <text>] [--context-file <file>]
             [--base <ref> --head <ref> | --worktree | --patch <file>]

Writes .review/walkthrough.json by sending the diff, the journal and the writing rules to the
configured model provider (command, anthropic or openai-compatible; see "crh config"). Each answer
is checked by the coverage validator and sent back with the findings until it passes.
Large diffs are generated part by part, followed by one ordering pass.

  --max-attempts <n>   Attempts per model answer before giving up (default 3)
  --part-lines <n>     Diff lines per part for large changes (default 1200)

The file is written even if some lines stay uncovered (exit code 1); the viewer lists them under
"Uncovered changes". With no provider configured, use "crh prepare" instead.`,
  export: `crh export [--out <file>]

Writes one self-contained, read-only HTML file (default .review/walkthrough.html) with the
walkthrough, the diff and its syntax highlighting inlined. It opens from disk, makes no network
requests, and has no Q&A. Progress is kept in the browser that opens it.`,
  install: `crh install --harness <claude|antigravity|agents-md|gemini>

Copies the agent instructions into the repository, in the layout that harness reads:

  claude       .claude/skills/{review-journal,generate-walkthrough,answer-review-questions}/SKILL.md
               and a short marked block in CLAUDE.md that makes the journal start on its own
  antigravity  .agents/rules/review-journal.md (always on) and .agents/skills/<name>/SKILL.md
  agents-md    a marked block in AGENTS.md (Codex, Cursor and other tools that read it)
  gemini       the same block in GEMINI.md

Running it again updates the files in place. Text outside the marked block is never touched.`,
  validate: `crh validate [--snap] [--json] [--base <ref> --head <ref> | --worktree | --patch <file>]

Parses the real diff and fails (exit code 1) if any changed line is neither inside a step
anchor nor listed in "mechanical", or if a range points at lines that are not in the diff.

  --snap   Move range endpoints that sit between hunks onto the nearest diff line, rewrite the file, then validate
  --json   Print the result as JSON`,
  view: `crh view [--port <n>] [--no-open] [--provider <name>] [--model <id>]

Starts a local server on 127.0.0.1 (random free port unless --port is given) and prints a URL
containing a one-time token. Nothing leaves the machine unless you configured a model provider
for questions ("crh config" shows what is configured).

  --no-open          Do not try to open the browser; just print the URL
  --provider <name>  Answer questions with: file-bridge (default), command, anthropic, openai-compatible
  --model <id>       Model for that provider`,
  questions: `crh questions [--json]

Lists the questions a reviewer asked in the viewer that have no answer yet. Each is a
self-contained file in .review/questions/; an agent answers by writing .review/answers/<id>.md.`,
  config: `crh config [--provider <name>] [--model <id>]

Shows which provider would be used, where that choice came from, and whether a key is available.
Never prints a key.

Settings are read from ~/.config/code-review-helper/config.json (or the file named by CRH_CONFIG),
then .review/config.json (provider name, model and limits only), then CRH_PROVIDER, CRH_MODEL,
CRH_COMMAND, CRH_BASE_URL and CRH_API_KEY.

CRH_DEBUG=1 makes the command provider log each run and keep its prompt and output in a temp folder.`,
  schema: `crh schema [--write <file>]

Prints the JSON Schema of walkthrough.json, or writes it to a file.`,
};

interface Flags {
  repo?: string;
  walkthrough?: string;
  base?: string;
  head?: string;
  worktree?: boolean;
  patch?: string;
  snap?: boolean;
  json?: boolean;
  port?: string;
  'no-open'?: boolean;
  write?: string;
  out?: string;
  'max-attempts'?: string;
  context?: string;
  'context-file'?: string;
  'part-lines'?: string;
  harness?: string;
  provider?: string;
  model?: string;
  help?: boolean;
  version?: boolean;
}

export class UsageError extends Error {}

function parse(argv: string[]): { command: string | undefined; flags: Flags; rest: string[] } {
  try {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        repo: { type: 'string' },
        walkthrough: { type: 'string' },
        base: { type: 'string' },
        head: { type: 'string' },
        worktree: { type: 'boolean' },
        patch: { type: 'string' },
        snap: { type: 'boolean' },
        json: { type: 'boolean' },
        port: { type: 'string' },
        'no-open': { type: 'boolean' },
        write: { type: 'string' },
        out: { type: 'string' },
        'max-attempts': { type: 'string' },
        context: { type: 'string' },
        'context-file': { type: 'string' },
        'part-lines': { type: 'string' },
        harness: { type: 'string' },
        provider: { type: 'string' },
        model: { type: 'string' },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'v' },
      },
    });
    return { command: positionals[0], flags: values as Flags, rest: positionals.slice(1) };
  } catch (err) {
    throw new UsageError((err as Error).message);
  }
}

/** The change set chosen on the command line, if any. */
export function specFromFlags(flags: Flags, cwd: string): SourceSpec | undefined {
  const chosen = [flags.patch !== undefined, flags.worktree === true, flags.base !== undefined || flags.head !== undefined].filter(Boolean).length;
  if (chosen > 1) throw new UsageError('Choose one of --patch, --worktree, or --base/--head.');
  if (flags.patch !== undefined) return { mode: 'patch', patchFile: path.resolve(cwd, flags.patch) };
  if (flags.worktree) return { mode: 'worktree' };
  if (flags.base !== undefined || flags.head !== undefined) {
    return { mode: 'refs', ...(flags.base ? { base: flags.base } : {}), ...(flags.head ? { head: flags.head } : {}) };
  }
  return undefined;
}

function openBrowser(url: string): void {
  // Best effort; the URL is always printed as well.
  const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try {
    const child = spawn(cmd as string, args as string[], { stdio: 'ignore', detached: true, windowsHide: true });
    child.on('error', () => undefined);
    child.unref();
  } catch {
    // ignore
  }
}

async function commandValidate(flags: Flags, root: string, cwd: string): Promise<number> {
  const spec = specFromFlags(flags, cwd);
  const result = await runValidate({
    root,
    ...(flags.walkthrough ? { walkthroughPath: path.resolve(cwd, flags.walkthrough) } : {}),
    ...(spec ? { spec } : {}),
    snap: flags.snap === true,
  });
  if (flags.json) {
    console.log(JSON.stringify({ ok: result.ok, problems: result.review.problems, diffError: result.review.diffError, stale: result.review.stale, snapped: result.snapped, coverage: result.coverage }, null, 2));
  } else {
    console.log(formatValidation(result));
  }
  return result.ok ? 0 : 1;
}

async function commandView(flags: Flags, root: string, cwd: string): Promise<number> {
  const spec = specFromFlags(flags, cwd);
  const config = await resolveConfig(flags, root);
  const provider = await createProvider(config, root);
  const qa = createQaService({ root, provider });
  const server = await startServer({
    root,
    qa,
    ...(flags.walkthrough ? { walkthroughPath: path.resolve(cwd, flags.walkthrough) } : {}),
    ...(spec ? { spec } : {}),
    ...(flags.port ? { port: Number(flags.port) } : {}),
  });
  console.log(`Reviewing ${root}`);
  console.log(`\n  ${server.url}\n`);
  console.log('Served on 127.0.0.1 only. The token in the URL keeps other local users and programs out.');
  console.log(
    provider
      ? `Questions are answered by ${provider.label} (from ${config.providerSource}); the step, its code and the journal are sent there.`
      : 'Questions are saved to .review/questions/ for your coding agent to answer ("crh questions" lists them). Nothing leaves this machine.',
  );
  console.log('Press Ctrl+C to stop.');
  if (!flags['no-open']) openBrowser(server.url);
  await new Promise<void>((resolve) => {
    const stop = () => void server.close().then(resolve);
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
  return 0;
}

/** Load the configuration and stop on mistakes the user should fix first. */
async function resolveConfig(flags: Flags, root: string) {
  const config = await loadConfig(root, { ...(flags.provider ? { provider: flags.provider } : {}), ...(flags.model ? { model: flags.model } : {}) });
  for (const p of config.problems) console.error(`crh: warning: ${p}`);
  if (config.ignored.length) console.error(`crh: warning: ignored in .review/config.json (only your user config may set these): ${config.ignored.join(', ')}`);
  return config;
}

async function commandConfig(flags: Flags, root: string): Promise<number> {
  const config = await loadConfig(root, { ...(flags.provider ? { provider: flags.provider } : {}), ...(flags.model ? { model: flags.model } : {}) });
  console.log(describeConfig(config));
  return config.problems.length ? 1 : 0;
}

async function commandQuestions(flags: Flags, root: string): Promise<number> {
  const open = await listOpenQuestions(root);
  if (flags.json) {
    console.log(JSON.stringify(open, null, 2));
    return 0;
  }
  if (open.length === 0) {
    console.log('No open questions.');
    return 0;
  }
  console.log(`${open.length} open question${open.length === 1 ? '' : 's'}. Read each file and write the answer to the path next to it:\n`);
  for (const q of open) {
    const oneLine = q.question.replace(/\s+/g, ' ');
    console.log(`  ${q.file}  ->  ${q.answerFile}`);
    console.log(`      asked ${q.askedAt}: ${oneLine.length > 110 ? `${oneLine.slice(0, 107)}...` : oneLine}`);
  }
  return 0;
}

function positiveInt(value: string | undefined, flag: string): number | undefined {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new UsageError(`${flag} needs a positive whole number.`);
  return n;
}

async function commandPrepare(flags: Flags, root: string, cwd: string): Promise<number> {
  const context = [flags.context, flags['context-file'] ? await readContextFile(path.resolve(cwd, flags['context-file'])) : undefined].filter(Boolean).join('\n\n');
  const partLines = positiveInt(flags['part-lines'], '--part-lines');
  const result = await runPrepare({
    root,
    spec: specFromFlags(flags, cwd) ?? { mode: 'refs' },
    ...(context ? { context } : {}),
    ...(partLines ? { partLines, inlineLines: partLines } : {}),
  });
  const cs = result.changeset;
  const rel = (p: string) => path.relative(cs.root, p).split(path.sep).join('/');
  console.log(`Change set: ${cs.diff.files.length} file(s), ${result.listingLines} listing lines (${cs.command})`);
  console.log(result.journalFound ? 'Journal:    .review/journal.md found and included' : 'Journal:    none found; every step will be marked "inferred"');
  console.log(`Wrote       ${rel(result.requestPath)}`);
  if (result.partPaths.length) console.log(`            ${result.partPaths.length} part files under ${rel(path.dirname(result.partPaths[0]!))}/`);
  if (result.existingWalkthrough) console.log('Note:       .review/walkthrough.json already exists and will be replaced by the agent.');
  console.log('\nNext: tell your coding agent\n');
  console.log('  Read .review/generate-request.md and follow it.\n');
  console.log('Then run "crh view".');
  return 0;
}

async function commandGenerate(flags: Flags, root: string, cwd: string): Promise<number> {
  const config = await resolveConfig(flags, root);
  const provider = await createProvider(config, root);
  if (!provider) {
    throw new UsageError(
      'No model provider is configured, so there is nothing to call. Either run "crh prepare" and let your coding agent write the walkthrough (no key needed), or pass --provider command|anthropic|openai-compatible (see "crh config --help").',
    );
  }
  const context = [flags.context, flags['context-file'] ? await readContextFile(path.resolve(cwd, flags['context-file'])) : undefined].filter(Boolean).join('\n\n');
  const partLines = positiveInt(flags['part-lines'], '--part-lines');
  console.log(`Provider: ${provider.label} (from ${config.providerSource}). The diff and the journal are sent there and nowhere else.`);
  const result = await runGenerate({
    root,
    spec: specFromFlags(flags, cwd) ?? { mode: 'refs' },
    provider,
    maxAttempts: positiveInt(flags['max-attempts'], '--max-attempts') ?? config.generate.maxAttempts,
    ...(context ? { context } : {}),
    ...(partLines ? { partLines, inlineLines: partLines } : {}),
    progress: (message) => console.log(`  ${message}`),
  });
  if (!result.walkthroughPath) {
    console.error(`crh: the provider never returned a usable walkthrough (${result.calls} call(s)). Nothing was written.`);
    return 1;
  }
  console.log('');
  console.log(formatValidation(await runValidate({ root: result.changeset.root })));
  if (!result.ok) console.log('\nThe file was written anyway. "crh view" shows what is missing under "Uncovered changes"; run "crh generate" again or fix the file by hand.');
  return result.ok ? 0 : 1;
}

async function commandExport(flags: Flags, root: string, cwd: string): Promise<number> {
  const spec = specFromFlags(flags, cwd);
  const result = await runExport({
    root,
    ...(flags.walkthrough ? { walkthroughPath: path.resolve(cwd, flags.walkthrough) } : {}),
    ...(spec ? { spec } : {}),
    ...(flags.out ? { out: path.resolve(cwd, flags.out) } : {}),
  });
  console.log(`Wrote ${result.file} (${Math.round(result.bytes / 1024)} kB)`);
  if (result.uncoveredLines > 0) console.log(`Note: ${result.uncoveredLines} changed line(s) are not covered by the walkthrough; the page lists them under "Uncovered changes".`);
  console.log('The file is self-contained and read-only. It contains the diff: share it only with people who may see the code.');
  return 0;
}

async function commandInstall(flags: Flags, root: string): Promise<number> {
  if (!flags.harness || !(HARNESSES as readonly string[]).includes(flags.harness)) {
    throw new UsageError(`Pass --harness with one of: ${HARNESSES.join(', ')}.`);
  }
  const result = await runInstall(root, flags.harness as Harness);
  for (const f of result.files) console.log(`${f.action.padEnd(9)} ${f.path}`);
  return 0;
}

async function commandDiff(flags: Flags, root: string, cwd: string): Promise<number> {
  const cs = await loadChangeSet(root, specFromFlags(flags, cwd) ?? { mode: 'refs' });
  process.stdout.write(`${cs.diff.files.map(annotateFile).join('\n')}\n`);
  return 0;
}

async function commandSchema(flags: Flags, cwd: string): Promise<number> {
  const text = `${JSON.stringify(walkthroughJsonSchema(), null, 2)}\n`;
  if (flags.write) {
    const target = path.resolve(cwd, flags.write);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, text, 'utf8');
    console.log(`Wrote ${target}`);
  } else {
    process.stdout.write(text);
  }
  return 0;
}

export async function run(argv: string[], cwd = process.cwd()): Promise<number> {
  const { command, flags } = parse(argv);
  if (flags.version) {
    console.log(packageVersion());
    return 0;
  }
  if (!command || command === 'help' || (flags.help && !COMMAND_HELP[command])) {
    console.log(HELP);
    return command || flags.help ? 0 : 1;
  }
  if (flags.help) {
    console.log(COMMAND_HELP[command]);
    return 0;
  }
  const start = path.resolve(cwd, flags.repo ?? '.');
  const { root } = await findRoot(start);
  switch (command) {
    case 'validate':
      return commandValidate(flags, root, cwd);
    case 'view':
      return commandView(flags, root, cwd);
    case 'prepare':
      return commandPrepare(flags, root, cwd);
    case 'generate':
      return commandGenerate(flags, root, cwd);
    case 'export':
      return commandExport(flags, root, cwd);
    case 'install':
      return commandInstall(flags, root);
    case 'questions':
      return commandQuestions(flags, root);
    case 'config':
      return commandConfig(flags, root);
    case 'schema':
      return commandSchema(flags, cwd);
    case 'diff':
      return commandDiff(flags, root, cwd);
    default:
      throw new UsageError(`Unknown command "${command}". Run "crh --help".`);
  }
}

/** Run the CLI and turn known failures into a one-line message. Returns the process exit code. */
export async function main(argv: string[], cwd = process.cwd()): Promise<number> {
  try {
    return await run(argv, cwd);
  } catch (err) {
    if (err instanceof UsageError || err instanceof ChangeSetError || err instanceof GitError || err instanceof ProviderError) {
      console.error(`crh: ${err.message}`);
      return 2;
    }
    throw err;
  }
}
