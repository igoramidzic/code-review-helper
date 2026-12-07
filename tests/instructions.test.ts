import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { HARNESSES, runInstall, upsertBlock } from '../src/core/install';
import { parseJournal } from '../src/shared/journal';
import { repoRoot, tempDir } from './helpers';

const dir = path.join(repoRoot, 'agent-instructions');
const read = (rel: string) => readFileSync(path.join(dir, ...rel.split('/')), 'utf8');

describe('agent instructions', () => {
  it('the per-harness copies are in sync with their sources', () => {
    const out = execFileSync(process.execPath, [path.join(repoRoot, 'scripts', 'build-instructions.mjs'), '--check'], { encoding: 'utf8' });
    expect(out).toContain('up to date');
  });

  it('Claude skills carry name and description front matter', () => {
    for (const name of ['review-journal', 'generate-walkthrough', 'answer-review-questions']) {
      const text = read(`claude/skills/${name}/SKILL.md`);
      expect(text.startsWith(`---\nname: ${name}\ndescription: "`)).toBe(true);
      expect(text).toContain('\n---\n');
    }
  });

  it('the Antigravity rule is always on and well under the 24 KB rule limit', () => {
    const rule = read('antigravity/rules/review-journal.md');
    expect(rule.startsWith('---\ntrigger: always_on\n---\n')).toBe(true);
    expect(Buffer.byteLength(rule)).toBeLessThan(12_000);
    expect(read('antigravity/skills/generate-walkthrough/SKILL.md')).toMatch(/^---\nname: generate-walkthrough\ndescription: "/);
  });

  it('the AGENTS.md block demotes headings but leaves the fenced example alone', () => {
    const block = read('agents-md/snippet.md');
    expect(block).toMatch(/^<!-- crh:start/);
    expect(block.trimEnd().endsWith('<!-- crh:end -->')).toBe(true);
    expect(block).toContain('\n## Review journal\n');
    expect(block).toContain('\n### When to write\n');
    expect(block).toContain('\n# Review journal\n\n## [R1] request |');
    expect(block).toContain('crh prepare');
  });

  it('the example journal in the instructions parses with the journal parser', () => {
    const source = read('review-journal.md');
    const example = /````markdown\n([\s\S]*?)\n````/.exec(source)![1]!;
    const journal = parseJournal(example);
    expect(journal.entries.map((e) => `${e.id}:${e.type}`)).toEqual(['R1:request', 'D1:decision', 'C1:change', 'X1:dead-end', 'K1:risk', 'M1:map']);
    expect(journal.entries[1]!.fields).toHaveProperty('alternatives');
    expect(journal.entries[4]!.fields.kind).toBe('todo');
    expect(journal.entries.every((e) => e.timestamp !== null)).toBe(true);
  });
});

describe('crh install', () => {
  it('writes each harness layout and is idempotent', async () => {
    const expected: Record<string, string[]> = {
      claude: ['.claude/skills/answer-review-questions/SKILL.md', '.claude/skills/generate-walkthrough/SKILL.md', '.claude/skills/review-journal/SKILL.md', 'CLAUDE.md'],
      antigravity: ['.agents/rules/review-journal.md', '.agents/skills/answer-review-questions/SKILL.md', '.agents/skills/generate-walkthrough/SKILL.md'],
      'agents-md': ['AGENTS.md'],
      gemini: ['GEMINI.md'],
    };
    for (const harness of HARNESSES) {
      const root = tempDir();
      const first = await runInstall(root, harness);
      expect(first.files.map((f) => f.path).sort()).toEqual(expected[harness]);
      expect(first.files.every((f) => f.action === 'created')).toBe(true);
      const second = await runInstall(root, harness);
      expect(second.files.every((f) => f.action === 'unchanged')).toBe(true);
    }
  });

  it('keeps the text around the managed block in an existing AGENTS.md', async () => {
    const root = tempDir();
    const file = path.join(root, 'AGENTS.md');
    writeFileSync(file, '# Project rules\n\nUse pnpm.\n');
    await runInstall(root, 'agents-md');
    const once = readFileSync(file, 'utf8');
    expect(once.startsWith('# Project rules\n\nUse pnpm.\n\n<!-- crh:start')).toBe(true);

    // An older block is replaced in place; what the user wrote before and after it stays.
    writeFileSync(file, '# Project rules\n\n<!-- crh:start - old marker text -->\nold instructions\n<!-- crh:end -->\n\n## After\n\nKeep me.\n');
    const result = await runInstall(root, 'agents-md');
    const twice = readFileSync(file, 'utf8');
    expect(result.files[0]!.action).toBe('updated');
    expect(twice).not.toContain('old instructions');
    expect(twice.startsWith('# Project rules\n\n<!-- crh:start')).toBe(true);
    expect(twice.endsWith('<!-- crh:end -->\n\n## After\n\nKeep me.\n')).toBe(true);
    expect(twice.match(/crh:start/g)!.length).toBe(1);
  });

  it('upsertBlock does not interpret "$" sequences in the block', () => {
    expect(upsertBlock('<!-- crh:start -->\nx\n<!-- crh:end -->\n', "<!-- crh:start -->\ncost: $& $1 $'\n<!-- crh:end -->")).toBe("<!-- crh:start -->\ncost: $& $1 $'\n<!-- crh:end -->\n");
  });
});
