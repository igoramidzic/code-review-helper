import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { packageRoot } from './paths';

export const HARNESSES = ['claude', 'antigravity', 'agents-md', 'gemini'] as const;
export type Harness = (typeof HARNESSES)[number];

const BLOCK_RE = /<!-- crh:start\b[^>]*-->[\s\S]*?<!-- crh:end -->\n?/;

export interface InstallResult {
  /** Repository-relative paths, "/"-separated, with what happened to each. */
  files: Array<{ path: string; action: 'created' | 'updated' | 'unchanged' }>;
}

function sourceDir(): string {
  return path.join(packageRoot(), 'agent-instructions');
}

async function put(root: string, rel: string, content: string, result: InstallResult): Promise<void> {
  const target = path.join(root, ...rel.split('/'));
  const before = existsSync(target) ? await readFile(target, 'utf8') : null;
  if (before === content) {
    result.files.push({ path: rel, action: 'unchanged' });
    return;
  }
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, content, 'utf8');
  result.files.push({ path: rel, action: before === null ? 'created' : 'updated' });
}

/** Insert the managed block into a Markdown file, or replace the block that is already there. */
export function upsertBlock(existing: string | null, block: string): string {
  const clean = block.endsWith('\n') ? block : `${block}\n`;
  if (existing === null || existing.trim() === '') return clean;
  if (BLOCK_RE.test(existing)) return existing.replace(BLOCK_RE, () => clean);
  return `${existing.replace(/\s*$/, '')}\n\n${clean}`;
}

async function upsertFile(root: string, rel: string, block: string, result: InstallResult): Promise<void> {
  const target = path.join(root, rel);
  const before = existsSync(target) ? await readFile(target, 'utf8') : null;
  await put(root, rel, upsertBlock(before, block), result);
}

async function copySkills(root: string, from: string, to: string, result: InstallResult): Promise<void> {
  for (const name of (await readdir(from)).sort()) {
    const file = path.join(from, name, 'SKILL.md');
    if (existsSync(file)) await put(root, `${to}/${name}/SKILL.md`, await readFile(file, 'utf8'), result);
  }
}

/**
 * Copy the agent instructions into a repository in the layout one harness reads.
 * Only files crh owns are written; AGENTS.md, GEMINI.md and CLAUDE.md get a
 * marked block and keep everything else.
 */
export async function runInstall(root: string, harness: Harness): Promise<InstallResult> {
  const src = sourceDir();
  const result: InstallResult = { files: [] };
  switch (harness) {
    case 'claude':
      await copySkills(root, path.join(src, 'claude', 'skills'), '.claude/skills', result);
      await upsertFile(root, 'CLAUDE.md', await readFile(path.join(src, 'claude', 'CLAUDE.snippet.md'), 'utf8'), result);
      break;
    case 'antigravity':
      await put(root, '.agents/rules/review-journal.md', await readFile(path.join(src, 'antigravity', 'rules', 'review-journal.md'), 'utf8'), result);
      await copySkills(root, path.join(src, 'antigravity', 'skills'), '.agents/skills', result);
      break;
    case 'agents-md':
      await upsertFile(root, 'AGENTS.md', await readFile(path.join(src, 'agents-md', 'snippet.md'), 'utf8'), result);
      break;
    case 'gemini':
      await upsertFile(root, 'GEMINI.md', await readFile(path.join(src, 'agents-md', 'snippet.md'), 'utf8'), result);
      break;
  }
  return result;
}
