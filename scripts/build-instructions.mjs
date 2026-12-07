#!/usr/bin/env node
// Packages the agent instructions for each harness from one source.
//
// Sources (edit these):   agent-instructions/<name>.md
// Generated (do not edit): agent-instructions/claude/...       Claude Code skills
//                          agent-instructions/antigravity/...  Antigravity rule + skills
//                          agent-instructions/agents-md/...    block for AGENTS.md / GEMINI.md
//
//   node scripts/build-instructions.mjs           write the generated files
//   node scripts/build-instructions.mjs --check   exit 1 if they are out of date
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.join(here, '..', 'agent-instructions');

const SOURCES = ['review-journal', 'generate-walkthrough', 'answer-review-questions'];
export const BLOCK_START = '<!-- crh:start - managed by "crh install"; changes inside this block are overwritten -->';
export const BLOCK_END = '<!-- crh:end -->';

function readSource(name) {
  const text = readFileSync(path.join(dir, `${name}.md`), 'utf8').replace(/\r\n/g, '\n');
  const m = /^---\n([\s\S]*?)\n---\n+([\s\S]*)$/.exec(text);
  if (!m) throw new Error(`${name}.md must start with a front matter block`);
  const meta = {};
  for (const line of m[1].split('\n')) {
    const kv = /^([a-z-]+):\s*(.*)$/.exec(line);
    if (kv) meta[kv[1]] = kv[2].trim();
  }
  if (meta.name !== name || !meta.description) throw new Error(`${name}.md needs "name: ${name}" and a description`);
  return { name, description: meta.description, body: `${m[2].trim()}\n` };
}

function frontMatter(fields) {
  // Descriptions contain ": " and quotes, so always emit a double-quoted YAML string.
  const lines = Object.entries(fields).map(([k, v]) => `${k}: ${/^[a-z_-]+$/.test(v) ? v : JSON.stringify(v)}`);
  return `---\n${lines.join('\n')}\n---\n\n`;
}

/** Push headings down one level, leaving fenced blocks alone. */
function demoteHeadings(markdown) {
  let fence = null;
  return markdown
    .split('\n')
    .map((line) => {
      const f = /^\s*(`{3,}|~{3,})/.exec(line);
      if (f) {
        if (fence === null) fence = f[1];
        else if (f[1][0] === fence[0] && f[1].length >= fence.length) fence = null;
        return line;
      }
      return fence === null && /^#{1,5} /.test(line) ? `#${line}` : line;
    })
    .join('\n');
}

export function buildOutputs() {
  const src = Object.fromEntries(SOURCES.map((n) => [n, readSource(n)]));
  const out = new Map();
  const note = (name) => `<!-- Generated from agent-instructions/${name}.md by scripts/build-instructions.mjs. Edit the source, not this file. -->\n\n`;

  // Claude Code: one skill per instruction file (.claude/skills/<name>/SKILL.md).
  for (const s of Object.values(src)) {
    out.set(`claude/skills/${s.name}/SKILL.md`, frontMatter({ name: s.name, description: s.description }) + note(s.name) + s.body);
  }
  // Skills load on demand; this block in CLAUDE.md makes the journal start without being asked.
  out.set(
    'claude/CLAUDE.snippet.md',
    [
      BLOCK_START,
      '## Review journal',
      '',
      'Before the first edit of any task that changes files in this repository, load the `review-journal` skill and keep `.review/journal.md` as it describes for the rest of the task.',
      BLOCK_END,
      '',
    ].join('\n'),
  );

  // Antigravity: the journal is an always-on rule (.agents/rules/), the other two are skills (.agents/skills/).
  const journal = src['review-journal'];
  out.set('antigravity/rules/review-journal.md', frontMatter({ trigger: 'always_on' }) + note(journal.name) + journal.body);
  for (const name of ['generate-walkthrough', 'answer-review-questions']) {
    const s = src[name];
    out.set(`antigravity/skills/${s.name}/SKILL.md`, frontMatter({ name: s.name, description: s.description }) + note(s.name) + s.body);
  }

  // AGENTS.md / GEMINI.md: the journal instructions in full, the other two as pointers
  // (the files crh writes for them are self-contained).
  out.set(
    'agents-md/snippet.md',
    [
      BLOCK_START,
      demoteHeadings(journal.body).trim(),
      '',
      '## Review walkthroughs and questions (crh)',
      '',
      '- When asked to generate or update a review walkthrough: run `crh prepare` in the repository root (add `--worktree` for uncommitted changes, `--base <ref> --head <ref>` for other refs, `--patch <file>` for a diff file), then read `.review/generate-request.md` completely and follow it. Finish only when `crh validate` prints `OK.`',
      '- When asked to answer review questions: run `crh questions`, read each listed file completely, and write the answer to the path that file names (`.review/answers/<id>.md`). Do not change code while answering.',
      BLOCK_END,
      '',
    ].join('\n'),
  );
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check');
  const stale = [];
  for (const [rel, content] of buildOutputs()) {
    const file = path.join(dir, ...rel.split('/'));
    const current = existsSync(file) ? readFileSync(file, 'utf8').replace(/\r\n/g, '\n') : null;
    if (current === content) continue;
    stale.push(rel);
    if (!check) {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, content, 'utf8');
    }
  }
  if (check && stale.length) {
    console.error(`Out of date: ${stale.map((s) => `agent-instructions/${s}`).join(', ')}\nRun: npm run build:instructions`);
    process.exit(1);
  }
  console.log(check ? 'Agent instructions are up to date.' : stale.length ? `Wrote ${stale.length} file(s) under agent-instructions/.` : 'Agent instructions already up to date.');
}
