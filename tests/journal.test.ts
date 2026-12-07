import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseJournal, relevantEntries } from '../src/shared/journal';
import { fixtureDir, repoRoot } from './helpers';

describe('parseJournal', () => {
  const journal = parseJournal(readFileSync(path.join(fixtureDir, '.review', 'journal.md'), 'utf8'));

  it('reads typed, numbered entries with fields', () => {
    expect(journal.entries.map((e) => e.id)).toEqual(['R1', 'D1', 'X1', 'C1', 'D2', 'C2', 'D3', 'D4', 'K1', 'K2', 'K3', 'K4', 'M1', 'M2', 'M3']);
    const d2 = journal.entries.find((e) => e.id === 'D2')!;
    expect(d2).toMatchObject({ type: 'decision', timestamp: '2026-11-02T09:31Z', title: 'Idempotency through a unique constraint, not a cache' });
    expect(Object.keys(d2.fields)).toEqual(['chosen', 'alternatives', 'why', 'files']);
    expect(journal.entries.find((e) => e.id === 'X1')!.type).toBe('dead-end');
    expect(journal.entries.find((e) => e.id === 'K3')!.fields.kind).toBe('shortcut');
  });

  it('keeps the verbatim request as the body', () => {
    expect(journal.entries[0]!.body).toContain('> NorthPost is turning off the tracking API');
  });

  it('finds entries by reference and by file', () => {
    const found = relevantEntries(journal, ['D1'], ['db/migrations/002_shipment_events.sql']).map((e) => e.id);
    expect(found).toEqual(['D1', 'D2', 'D3', 'K2', 'M1']);
  });

  it('is tolerant of CRLF files, missing timestamps and headings inside code fences', () => {
    const j = parseJournal('intro\r\n\r\n## [D1] Use sqlite\r\n- Why: simple\r\n  and small\r\n\r\n```md\r\n## [D9] not an entry\r\n```\r\n## [k2] todo | later\r\n');
    expect(j.preamble).toBe('intro');
    expect(j.entries.map((e) => [e.id, e.type, e.timestamp, e.title])).toEqual([
      ['D1', 'decision', null, 'Use sqlite'],
      ['K2', 'risk', null, 'later'],
    ]);
    expect(j.entries[0]!.fields.why).toBe('simple and small');
  });

  it("parses this repository's own journal, including the verbatim brief", () => {
    const own = parseJournal(readFileSync(path.join(repoRoot, '.review', 'journal.md'), 'utf8'));
    expect(own.entries[0]).toMatchObject({ id: 'R1', type: 'request' });
    expect(own.entries[0]!.body).toContain('Dogfood the journal');
    expect(own.entries.filter((e) => e.type === 'decision').length).toBeGreaterThan(5);
  });
});
