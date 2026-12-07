import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseWalkthrough, walkthroughJsonSchema } from '../src/shared/schema';
import { fixtureDir, fixtureWalkthrough, repoRoot } from './helpers';

describe('walkthrough schema', () => {
  it('accepts the fixture and fills in defaults', () => {
    const wt = fixtureWalkthrough();
    expect(wt.steps).toHaveLength(11);
    expect(wt.steps.every((s) => Array.isArray(s.journalRefs) && Array.isArray(s.contextNotes) && Array.isArray(s.reviewFocus))).toBe(true);
    expect(new Set(wt.steps.map((s) => s.provenance))).toEqual(new Set(['journal', 'inferred']));
  });

  it('explains what is wrong, with JSON paths', () => {
    const raw = JSON.parse(readFileSync(path.join(fixtureDir, '.review', 'walkthrough.json'), 'utf8'));
    raw.steps[2].provenance = 'guessed';
    raw.steps[3].anchors[0].side = 'left';
    delete raw.steps[4].why;
    raw.meta.schemaVersion = '2.0';
    const result = parseWalkthrough(JSON.stringify(raw));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.problems.map((p) => p.path).sort()).toEqual(['meta.schemaVersion', 'steps[2].provenance', 'steps[3].anchors[0].side', 'steps[4].why']);
  });

  it('reports invalid JSON without throwing', () => {
    const result = parseWalkthrough('{ "meta": ');
    expect(result).toMatchObject({ ok: false });
    if (!result.ok) expect(result.problems[0]!.message).toMatch(/Not valid JSON/);
  });

  it('tolerates a UTF-8 byte order mark (files written by Windows editors)', () => {
    const text = readFileSync(path.join(fixtureDir, '.review', 'walkthrough.json'), 'utf8');
    expect(parseWalkthrough(String.fromCharCode(0xfeff) + text).ok).toBe(true);
  });

  it('keeps schema/walkthrough.schema.json in sync with the zod schema', () => {
    const onDisk = JSON.parse(readFileSync(path.join(repoRoot, 'schema', 'walkthrough.schema.json'), 'utf8'));
    expect(onDisk).toEqual(walkthroughJsonSchema());
  });
});
