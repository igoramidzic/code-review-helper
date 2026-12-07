import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeSampleRepo } from '../scripts/make-sample-repo.mjs';
import { extractJson, runGenerate } from '../src/core/generate';
import { runValidate } from '../src/core/validate';
import type { CompletionRequest, Provider } from '../src/providers';
import type { FileDiff } from '../src/shared/diff';
import { fixtureDiff, fixtureDir, tempDir } from './helpers';

type Json = Record<string, unknown>;
const fixtureDoc = () => JSON.parse(readFileSync(path.join(fixtureDir, '.review', 'walkthrough.json'), 'utf8')) as Json & { steps: Json[]; mechanical: Json[] };

/** A provider that answers from a script and records what it was sent. */
function scripted(answer: (request: CompletionRequest, call: number) => string): Provider & { requests: CompletionRequest[] } {
  const requests: CompletionRequest[] = [];
  return {
    name: 'fake',
    label: 'fake (model-x)',
    requests,
    async *complete(request) {
      requests.push(request);
      const text = answer(request, requests.length);
      yield text.slice(0, 10);
      yield text.slice(10);
    },
  };
}

/** Steps that cover every changed line of the given files, the way a careful model would. */
function coverFiles(files: FileDiff[]): { steps: Json[]; mechanical: Json[] } {
  const steps: Json[] = [];
  const mechanical: Json[] = [];
  for (const file of files) {
    if (file.hunks.length === 0) {
      mechanical.push({ file: file.path, reason: 'No text changes.' });
      continue;
    }
    const anchors: Json[] = [];
    for (const hunk of file.hunks) {
      const added = hunk.rows.filter((r) => r.kind === 'add').map((r) => r.newLine!);
      const removed = hunk.rows.filter((r) => r.kind === 'del').map((r) => r.oldLine!);
      if (added.length) anchors.push({ file: file.path, side: 'new', startLine: Math.min(...added), endLine: Math.max(...added) });
      if (removed.length) anchors.push({ file: file.path, side: 'old', startLine: Math.min(...removed), endLine: Math.max(...removed) });
    }
    const id = `${file.path.replace(/[^a-z0-9]+/gi, '-').toLowerCase().replace(/^-|-$/g, '')}-h${file.hunks[0]!.index}`;
    steps.push({ id, title: `Change ${file.path}`, anchors, why: 'Appears to be needed.', how: 'See the code.', provenance: 'inferred' });
  }
  return { steps, mechanical };
}

describe('crh generate (direct mode)', () => {
  it('re-prompts with the validator findings until the walkthrough covers the diff', async () => {
    const root = tempDir();
    const shas = makeSampleRepo(root);
    const good = fixtureDoc();
    const incomplete = { ...good, steps: good.steps.filter((s) => s.id !== 'events-table') };
    const provider = scripted((_r, call) => (call === 1 ? 'Here you go:\n```json\n' + JSON.stringify(incomplete) + '\n```' : JSON.stringify(good)));
    const lines: string[] = [];

    const result = await runGenerate({ root, spec: { mode: 'refs' }, provider, maxAttempts: 3, context: 'Ticket PARCEL-212', progress: (m) => lines.push(m) });
    expect(result).toMatchObject({ ok: true, parts: 1, calls: 2 });

    const first = provider.requests[0]!;
    expect(first.system).toContain('## Order: tell it as a story');
    expect(first.system).toContain('JSON only');
    expect(first.messages[0]!.content).toContain('### api/src/routes/webhooks.ts (added)');
    expect(first.messages[0]!.content).toContain('There is no `.review/journal.md`');
    expect(first.messages[0]!.content).toContain('Ticket PARCEL-212');
    const retry = provider.requests[1]!.messages;
    expect(retry.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(retry[2]!.content).toContain('db/migrations/002_shipment_events.sql: new lines 1-14');
    expect(lines.join('\n')).toContain('the validator rejected the answer');

    // The file on disk passes the real validator, with meta taken from git rather than from the model.
    const check = await runValidate({ root });
    expect(check.ok).toBe(true);
    const written = JSON.parse(readFileSync(result.walkthroughPath!, 'utf8')) as { meta: Json };
    expect(written.meta).toMatchObject({ base: { ref: 'main', sha: shas.base }, head: { sha: shas.head }, source: { mode: 'refs' }, generator: 'crh generate / fake (model-x)' });
  });

  it('writes the best attempt and reports failure when the model never covers everything', async () => {
    const root = tempDir();
    makeSampleRepo(root);
    const good = fixtureDoc();
    const incomplete = JSON.stringify({ ...good, mechanical: [] });
    const provider = scripted((_r, call) => (call === 1 ? 'I cannot produce JSON.' : call === 2 ? '{"meta": {}, "steps": "nope"}' : incomplete));
    const result = await runGenerate({ root, spec: { mode: 'refs' }, provider, maxAttempts: 3 });
    expect(result).toMatchObject({ ok: false, calls: 3 });
    expect(result.coverage!.stats.uncoveredLines).toBeGreaterThan(0);
    expect(provider.requests[1]!.messages[2]!.content).toContain('contains no JSON object');
    expect(provider.requests[2]!.messages[2]!.content).toContain('does not match the schema');
    expect((await runValidate({ root })).ok).toBe(false);

    const nothing = await runGenerate({ root: tempDirWithRepo(), spec: { mode: 'refs' }, provider: scripted(() => 'no'), maxAttempts: 2 });
    expect(nothing).toMatchObject({ ok: false, walkthroughPath: null, calls: 2 });
  });

  it('generates a large diff part by part, validates each part, then orders the whole', async () => {
    const root = tempDir();
    makeSampleRepo(root);
    const all = fixtureDiff().files;
    let badOnce = true;
    const provider = scripted((request) => {
      const prompt = request.messages[0]!.content;
      if (prompt.includes('## Steps (id | title | files | why)')) {
        const ids = [...prompt.matchAll(/^- `([a-z0-9-]+)` \|/gm)].map((m) => m[1]!);
        return JSON.stringify({
          title: 'Carrier webhooks',
          request: { summary: 'Switch to webhooks.', evolution: [] },
          overview: { story: 'Webhooks replace polling.', readingOrder: 'Entry point first.' },
          // Reversed, and one id left out on purpose.
          order: ids.reverse().slice(1).map((id) => ({ id, chapter: 'All of it' })),
        });
      }
      // A part: cover exactly the files (and hunks) listed in this prompt.
      const section = prompt.slice(prompt.indexOf('## The diff (part'));
      const files: FileDiff[] = [];
      for (const m of section.matchAll(/^### (.+?) \((?:added|modified|deleted|renamed|copied)/gm)) {
        const whole = all.find((f) => f.path === m[1])!;
        const block = section.slice(m.index, section.indexOf('\n### ', m.index + 1) === -1 ? undefined : section.indexOf('\n### ', m.index + 1));
        const hunks = [...block.matchAll(/^Hunk (\d+)\/\d+:/gm)].map((h) => whole.hunks[Number(h[1]) - 1]!);
        files.push({ ...whole, hunks });
      }
      const cover = coverFiles(files);
      const answer = request.messages.length === 1 && badOnce && cover.steps.length > 1 ? { ...cover, steps: cover.steps.slice(1) } : cover;
      if (answer !== cover) badOnce = false;
      return JSON.stringify(answer);
    });

    const result = await runGenerate({ root, spec: { mode: 'refs' }, provider, maxAttempts: 3, inlineLines: 100, partLines: 150 });
    expect(result.parts).toBeGreaterThan(2);
    expect(result.ok).toBe(true);
    // One call per part, one retry for the part that came back incomplete, one ordering call.
    expect(result.calls).toBe(result.parts + 2);
    const partPrompt = provider.requests[0]!.messages[0]!.content;
    expect(partPrompt).toContain(`This is part 1.`);
    expect(partPrompt).toContain('api/src/routes/webhooks.ts (added)`: +74 -0');

    const written = JSON.parse(readFileSync(result.walkthroughPath!, 'utf8')) as { meta: Json; overview: Json; steps: Array<{ id: string; chapter?: string }> };
    expect(written.meta.title).toBe('Carrier webhooks');
    expect(written.overview.story).toBe('Webhooks replace polling.');
    expect(new Set(written.steps.map((s) => s.id)).size).toBe(written.steps.length);
    // The step the plan forgot is kept (at the end, without a chapter); the others follow the plan.
    expect(written.steps.slice(0, -1).every((s) => s.chapter === 'All of it')).toBe(true);
    expect(written.steps[written.steps.length - 1]!.chapter).toBeUndefined();
    expect((await runValidate({ root })).ok).toBe(true);
  });

  it('extracts JSON from fenced or chatty answers', () => {
    expect(extractJson('```json\n{"a": 1}\n```')).toEqual({ ok: true, value: { a: 1 } });
    expect(extractJson('Sure! {"a": {"b": "}"}} Hope that helps.')).toEqual({ ok: true, value: { a: { b: '}' } } });
    expect(extractJson('{"a": 1,}')).toMatchObject({ ok: false });
    expect(extractJson('nothing')).toMatchObject({ ok: false });
  });
});

function tempDirWithRepo(): string {
  const dir = tempDir();
  makeSampleRepo(dir);
  return dir;
}
