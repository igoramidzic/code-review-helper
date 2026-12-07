import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { main } from '../src/cli/run';
import type { QaService } from '../src/core/qa';
import { createQaService, listOpenQuestions, newQuestionId } from '../src/core/qa-service';
import { loadReview, sessionKey } from '../src/core/session';
import type { Provider } from '../src/providers';
import { ProviderError } from '../src/providers';
import type { RunningServer } from '../src/server/server';
import { startServer } from '../src/server/server';
import type { QaFile, QaMessage, SessionData } from '../src/shared/types';
import { copyFixture, tempDir } from './helpers';

async function until<T>(read: () => T | undefined | false | Promise<T | undefined | false>, ms = 4000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 25));
  }
}

async function ask(root: string, qa: QaService, question: string, stepId = 'signature-check'): Promise<QaMessage> {
  const review = await loadReview({ root });
  const step = review.walkthrough!.steps.find((s) => s.id === stepId)!;
  return qa.ask({ key: sessionKey(review), review, step, question });
}

const KEY = 'patch-932236c9e1ea';
let active: QaService | null = null;
afterEach(() => {
  active?.stop();
  active = null;
});

describe('Q&A through the file bridge', () => {
  it('writes a self-contained question file and picks the answer up from the answers folder', async () => {
    const root = copyFixture();
    const qa = (active = createQaService({ root, provider: null, pollMs: 40 }));
    const updates: QaMessage[] = [];
    qa.onUpdate((m) => updates.push(m));
    qa.start();
    expect(qa.info()).toEqual({ provider: 'file-bridge', kind: 'file-bridge' });

    const asked = await ask(root, qa, 'Why compare with timingSafeEqual instead of ===?');
    expect(asked).toMatchObject({ status: 'pending', provider: 'file-bridge', stepId: 'signature-check', answer: '' });
    expect(asked.id).toMatch(/^q-\d{8}-\d{6}-[0-9a-f]{6}$/);

    const file = readFileSync(path.join(root, '.review', 'questions', `${asked.id}.md`), 'utf8');
    expect(file).toContain(`.review/answers/${asked.id}.md`);
    expect(file).toContain('## Question\n\nWhy compare with timingSafeEqual instead of ===?');
    expect(file).toContain('## Step under review:');
    expect(file).toContain('### api/src/routes/webhooks.ts (added)');
    expect(file).toMatch(/\+ .*timingSafeEqual/);
    expect(file).toContain('### [D1] decision');
    expect(file).toContain('Do not change any code.');
    // Scratch files stay out of commits.
    expect(readFileSync(path.join(root, '.review', '.gitignore'), 'utf8')).toContain('questions/');

    expect(await listOpenQuestions(root)).toMatchObject([{ id: asked.id, file: `.review/questions/${asked.id}.md`, answerFile: `.review/answers/${asked.id}.md`, question: 'Why compare with timingSafeEqual instead of ===?' }]);

    writeFileSync(path.join(root, '.review', 'answers', `${asked.id}.md`), 'A plain `===` returns at the first differing byte.\n');
    // Wait for the full text: a watcher may see the file between its creation and its content.
    const answered = await until(() => updates.find((m) => m.answer === 'A plain `===` returns at the first differing byte.'));
    expect(answered).toMatchObject({ id: asked.id, status: 'answered' });
    await until(async () => (await listOpenQuestions(root)).length === 0);
    // A corrected answer replaces the first one.
    writeFileSync(path.join(root, '.review', 'answers', `${asked.id}.md`), 'Corrected answer.');
    await until(() => updates.find((m) => m.answer === 'Corrected answer.'));
    // The update is announced before the thread file is rewritten, so wait for the file as well.
    const readStored = () => JSON.parse(readFileSync(path.join(root, '.review', 'qa.json'), 'utf8')) as QaFile;
    await until(() => readStored().walkthroughs[KEY]?.[0]?.answer === 'Corrected answer.');
    expect(readStored().walkthroughs[KEY]).toMatchObject([{ id: asked.id, status: 'answered', answer: 'Corrected answer.' }]);
  });

  it('answers written while no viewer was running are found at the next start, and later questions carry the thread', async () => {
    const root = copyFixture();
    const first = createQaService({ root, provider: null, pollMs: 40 });
    const q1 = await ask(root, first, 'What is the 300 second window for?');
    first.stop();
    mkdirSync(path.join(root, '.review', 'answers'), { recursive: true });
    writeFileSync(path.join(root, '.review', 'answers', `${q1.id}.md`), 'It limits replay of a captured delivery.');

    const second = (active = createQaService({ root, provider: null, pollMs: 40 }));
    second.start();
    await until(async () => (await second.list(KEY)).find((m) => m.status === 'answered'));
    const q2 = await ask(root, second, 'And clock skew?');
    const file = readFileSync(path.join(root, '.review', 'questions', `${q2.id}.md`), 'utf8');
    expect(file).toContain('## Earlier questions on this step');
    expect(file).toContain('It limits replay of a captured delivery.');
    expect((await second.list(KEY)).map((m) => m.status)).toEqual(['answered', 'pending']);
  });

  it('"crh questions" lists what is open', async () => {
    const root = copyFixture();
    const qa = createQaService({ root, provider: null });
    const q = await ask(root, qa, 'Is the index\ncreated concurrently?', 'events-table');
    const lines: string[] = [];
    const log = console.log;
    console.log = (...a: unknown[]) => void lines.push(a.join(' '));
    try {
      expect(await main(['questions', '--repo', root])).toBe(0);
      expect(await main(['questions', '--repo', tempDir()])).toBe(0);
    } finally {
      console.log = log;
    }
    const text = lines.join('\n');
    expect(text).toContain(`.review/questions/${q.id}.md  ->  .review/answers/${q.id}.md`);
    expect(text).toContain('Is the index created concurrently?');
    expect(text).toContain('No open questions.');
  });

  it('question ids sort by time and are safe as file names', () => {
    const id = newQuestionId(new Date('2026-12-07T16:34:55Z'));
    expect(id).toMatch(/^q-20261207-163455-[0-9a-f]{6}$/);
  });
});

describe('Q&A through a direct provider', () => {
  const fake = (chunks: string[], fail?: Error, seen?: Array<{ system: string; user: string }>): Provider => ({
    name: 'fake',
    label: 'fake (model-x)',
    async *complete(req) {
      seen?.push({ system: req.system, user: req.messages[0]!.content });
      for (const c of chunks) {
        await new Promise((r) => setTimeout(r, 5));
        yield c;
      }
      if (fail) throw fail;
    },
  });

  it('streams the answer, saves the thread, and sends the step, its code and the journal as context', async () => {
    const root = copyFixture();
    const seen: Array<{ system: string; user: string }> = [];
    const qa = (active = createQaService({ root, provider: fake(['Raw bytes ', 'are what ', 'was signed.'], undefined, seen) }));
    const updates: QaMessage[] = [];
    qa.onUpdate((m) => updates.push(m));
    expect(qa.info()).toEqual({ provider: 'fake (model-x)', kind: 'direct' });

    const asked = await ask(root, qa, 'Why express.raw here?');
    expect(asked.status).toBe('streaming');
    const done = await until(() => updates.find((m) => m.status === 'answered'));
    expect(done.answer).toBe('Raw bytes are what was signed.');
    expect(done.provider).toBe('fake (model-x)');
    expect(existsSync(path.join(root, '.review', 'questions'))).toBe(false);

    expect(seen[0]!.system).toContain('senior engineer');
    expect(seen[0]!.user).toContain('## Question\n\nWhy express.raw here?');
    expect(seen[0]!.user).toContain('### api/src/routes/webhooks.ts (added)');
    expect(seen[0]!.user).toContain('### [D1] decision');
    await until(() => existsSync(path.join(root, '.review', 'qa.json')) && (JSON.parse(readFileSync(path.join(root, '.review', 'qa.json'), 'utf8')) as QaFile).walkthroughs[KEY]?.[0]?.status === 'answered');
  });

  it('keeps the partial answer and shows the provider error', async () => {
    const root = copyFixture();
    const qa = (active = createQaService({ root, provider: fake(['Half an '], new ProviderError('The command exited with code 1.')) }));
    const updates: QaMessage[] = [];
    qa.onUpdate((m) => updates.push(m));
    await ask(root, qa, 'q');
    const failed = await until(() => updates.find((m) => m.status === 'error'));
    expect(failed).toMatchObject({ answer: 'Half an ', error: 'The command exited with code 1.' });
  });

  it('marks an answer that was streaming when the viewer closed as failed', async () => {
    const root = copyFixture();
    mkdirSync(path.join(root, '.review'), { recursive: true });
    const stale: QaFile = { version: 1, walkthroughs: { [KEY]: [{ id: 'q-20261207-000000-aaaaaa', stepId: 'signature-check', question: 'q', askedAt: '2026-12-07T00:00:00Z', status: 'streaming', answer: 'par', provider: 'fake' }] } };
    writeFileSync(path.join(root, '.review', 'qa.json'), JSON.stringify(stale));
    const qa = (active = createQaService({ root, provider: fake([]) }));
    expect(await qa.list(KEY)).toMatchObject([{ status: 'error', error: expect.stringContaining('Ask again') }]);
  });
});

describe('Q&A over HTTP', () => {
  let server: RunningServer | null = null;
  afterEach(async () => {
    await server?.close();
    server = null;
  });

  it('accepts a question, pushes the answer as a server-sent event, and returns the thread with the session', async () => {
    const root = copyFixture();
    const web = tempDir();
    writeFileSync(path.join(web, 'index.html'), '<!doctype html>');
    server = await startServer({ root, webDir: web, watchIntervalMs: 0, qa: createQaService({ root, provider: null, pollMs: 40 }) });
    const base = `http://127.0.0.1:${server.port}`;
    const headers = { 'x-crh-token': server.token, 'content-type': 'application/json' };

    const events = await fetch(`${base}/api/events`, { headers });
    const reader = events.body!.getReader();
    let stream = '';
    const pump = (async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        stream += new TextDecoder().decode(value);
      }
    })();

    expect((await fetch(`${base}/api/questions`, { method: 'POST', headers, body: JSON.stringify({ stepId: 'nope', question: 'x' }) })).status).toBe(400);
    expect((await fetch(`${base}/api/questions`, { method: 'POST', headers, body: JSON.stringify({ stepId: 'signature-check', question: '  ' }) })).status).toBe(400);
    expect((await fetch(`${base}/api/questions`, { method: 'POST', body: JSON.stringify({ stepId: 'signature-check', question: 'x' }) })).status).toBe(401);

    const res = await fetch(`${base}/api/questions`, { method: 'POST', headers, body: JSON.stringify({ stepId: 'signature-check', question: 'Why HMAC over the timestamp too?' }) });
    expect(res.status).toBe(201);
    const asked = (await res.json()) as QaMessage;
    writeFileSync(path.join(root, '.review', 'answers', `${asked.id}.md`), 'So an old delivery cannot be replayed with a fresh timestamp.');

    await until(() => stream.includes('event: qa') && stream.includes('"status":"answered"'));
    const session = (await (await fetch(`${base}/api/session`, { headers })).json()) as SessionData;
    expect(session.qa).toMatchObject({ provider: 'file-bridge', kind: 'file-bridge', messages: [{ id: asked.id, status: 'answered' }] });
    await reader.cancel();
    await pump;
  });
});
