#!/usr/bin/env node
// Builds a small git repository from fixtures/sample/{base,head}: `main` holds
// the base tree and `feature/delivery-webhooks` the change. Used by tests, by
// the end-to-end harness run, and to regenerate fixtures/sample/changes.diff.
//
//   node scripts/make-sample-repo.mjs <target-dir> [--write-diff]
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const sample = path.join(here, '..', 'fixtures', 'sample');

export function makeSampleRepo(target) {
  if (existsSync(target) && readdirSync(target).length > 0) throw new Error(`${target} is not empty`);
  mkdirSync(target, { recursive: true });
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=Sample Author', '-c', 'user.email=sample@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], {
      cwd: target,
      encoding: 'utf8',
      env: { ...process.env, GIT_AUTHOR_DATE: '2026-11-02T09:00:00Z', GIT_COMMITTER_DATE: '2026-11-02T09:00:00Z' },
    });
  git('init', '-q', '-b', 'main');
  cpSync(path.join(sample, 'base'), target, { recursive: true });
  git('add', '-A');
  git('commit', '-q', '-m', 'Parcel tracker: shipments API, web list, infra');
  git('switch', '-q', '-c', 'feature/delivery-webhooks');
  for (const entry of readdirSync(target)) {
    if (entry !== '.git') rmSync(path.join(target, entry), { recursive: true, force: true });
  }
  cpSync(path.join(sample, 'head'), target, { recursive: true });
  git('add', '-A');
  git('commit', '-q', '-m', 'Receive carrier delivery-status webhooks instead of polling');
  return {
    base: git('rev-parse', 'main').trim(),
    head: git('rev-parse', 'HEAD').trim(),
    diff: git('diff', '--no-color', '-M', 'main', 'HEAD'),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const target = process.argv[2];
  if (!target) {
    console.error('Usage: node scripts/make-sample-repo.mjs <target-dir> [--write-diff]');
    process.exit(1);
  }
  const result = makeSampleRepo(path.resolve(target));
  console.log(`Sample repository created in ${path.resolve(target)}`);
  console.log(`  main                      ${result.base}`);
  console.log(`  feature/delivery-webhooks ${result.head}`);
  if (process.argv.includes('--write-diff')) {
    writeFileSync(path.join(sample, 'changes.diff'), result.diff);
    console.log(`Wrote ${path.join(sample, 'changes.diff')}`);
  }
}
