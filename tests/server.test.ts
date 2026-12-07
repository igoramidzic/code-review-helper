import { readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeSampleRepo } from '../scripts/make-sample-repo.mjs';
import type { RunningServer } from '../src/server/server';
import { startServer } from '../src/server/server';
import type { ContextResponse, FileTokens, SessionData } from '../src/shared/types';
import { copyFixture, fixtureDir, tempDir } from './helpers';

function webDir(): string {
  const dir = tempDir();
  writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>t</title>');
  return dir;
}

describe('review server (patch-only fixture)', () => {
  let root: string;
  let server: RunningServer;
  const get = (p: string, token = server.token) => fetch(`http://127.0.0.1:${server.port}${p}`, { headers: { 'x-crh-token': token } });

  beforeAll(async () => {
    root = copyFixture();
    server = await startServer({ root, webDir: webDir(), watchIntervalMs: 0 });
  });
  afterAll(() => server.close());

  it('binds to 127.0.0.1 with a token in the URL', () => {
    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/\?token=[0-9a-f]{48}$/);
  });

  it('refuses API calls without the token, with a wrong token, or under another Host', async () => {
    expect((await fetch(`http://127.0.0.1:${server.port}/api/session`)).status).toBe(401);
    expect((await get('/api/session', 'nope')).status).toBe(401);
    expect((await get('/api/session?token=nope', '')).status).toBe(401);
    const status = await new Promise<number>((resolve) => {
      http.get({ host: '127.0.0.1', port: server.port, path: '/api/session', headers: { host: 'evil.example', 'x-crh-token': server.token } }, (res) => resolve(res.statusCode ?? 0));
    });
    expect(status).toBe(403);
  });

  it('serves the app shell with a strict content security policy', async () => {
    const res = await fetch(`http://127.0.0.1:${server.port}/`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy')).toContain("connect-src 'self'");
    expect((await fetch(`http://127.0.0.1:${server.port}/..%2f..%2fpackage.json`)).status).toBe(404);
  });

  it('returns the walkthrough, the parsed diff, coverage and the journal', async () => {
    const data = (await (await get('/api/session')).json()) as SessionData;
    expect(data.walkthrough?.steps).toHaveLength(11);
    expect(data.diff?.files).toHaveLength(16);
    expect(data.coverage?.ok).toBe(true);
    expect(data.journal?.entries[0]?.id).toBe('R1');
    expect(data.changeset).toMatchObject({ mode: 'patch', stale: null });
    expect(data.qa.kind).toBe('file-bridge');
  });

  it('highlights diff lines and refuses files outside the diff', async () => {
    const res = (await (await get('/api/tokens?file=api/src/routes/webhooks.ts')).json()) as { tokens: FileTokens };
    expect(res.tokens.new[1]!.map((t) => t[0]).join('')).toBe("import { createHmac, timingSafeEqual } from 'node:crypto';");
    expect(res.tokens.new[1]![0]![1]).toMatch(/^#[0-9A-Fa-f]{6}$/);
    expect((await get('/api/tokens?file=package.json')).status).toBe(404);
    expect((await get('/api/tokens?file=../../etc/passwd')).status).toBe(404);
  });

  it('has no surrounding context in patch-only mode', async () => {
    expect((await get('/api/context?file=api/src/app.ts&side=new&start=1&end=5')).status).toBe(404);
  });

  it('persists progress per head SHA in .review/state.json', async () => {
    const put = await fetch(`http://127.0.0.1:${server.port}/api/state`, {
      method: 'PUT',
      headers: { 'x-crh-token': server.token, 'content-type': 'application/json' },
      body: JSON.stringify({ current: 'mount-order', steps: { 'webhook-handler': 'understood', 'signature-check': 'skipped', bogus: 'nonsense' } }),
    });
    expect(put.status).toBe(200);
    const file = JSON.parse(readFileSync(path.join(root, '.review', 'state.json'), 'utf8'));
    expect(file.walkthroughs['patch-932236c9e1ea']).toMatchObject({ current: 'mount-order', steps: { 'webhook-handler': 'understood', 'signature-check': 'skipped' } });
    const data = (await (await get('/api/session')).json()) as SessionData;
    expect(data.state.current).toBe('mount-order');
    expect(Object.keys(data.state.steps)).toHaveLength(2);
  });

  it('reports a broken walkthrough instead of crashing', async () => {
    const file = path.join(root, '.review', 'walkthrough.json');
    const original = readFileSync(file, 'utf8');
    writeFileSync(file, original.replace('"steps": [', '"steps": "oops", "x": ['));
    const data = (await (await get('/api/session?reload=1')).json()) as SessionData;
    expect(data.walkthrough).toBeNull();
    expect(data.problems[0]!.path).toBe('steps');
    writeFileSync(file, original);
    expect(((await (await get('/api/session?reload=1')).json()) as SessionData).walkthrough).not.toBeNull();
  });
});

describe('review server (git clone)', () => {
  it('serves surrounding context from git and marks other changed lines', async () => {
    const root = tempDir();
    const shas = makeSampleRepo(root);
    const wt = JSON.parse(readFileSync(path.join(fixtureDir, '.review', 'walkthrough.json'), 'utf8'));
    wt.meta.base = { ref: 'main', sha: shas.base };
    wt.meta.head = { ref: 'feature/delivery-webhooks', sha: shas.head };
    wt.meta.source = { mode: 'refs' };
    const file = path.join(tempDir(), 'walkthrough.json');
    writeFileSync(file, JSON.stringify(wt));
    const server = await startServer({ root, walkthroughPath: file, webDir: webDir(), watchIntervalMs: 0 });
    try {
      const get = (p: string) => fetch(`http://127.0.0.1:${server.port}${p}`, { headers: { 'x-crh-token': server.token } });
      const session = (await (await get('/api/session')).json()) as SessionData;
      expect(session.coverage?.ok).toBe(true);
      expect(session.changeset?.stale).toBeNull();
      const ctx = (await (await get('/api/context?file=infra/main.tf&side=new&start=1&end=30')).json()) as ContextResponse;
      expect(ctx.totalLines).toBe(71);
      expect(ctx.lines[0]).toMatchObject({ line: 1, text: 'terraform {', changed: false });
      expect(ctx.lines.find((l) => l.line === 29)?.changed).toBe(true);
      expect(ctx.lines[0]!.tokens!.length).toBeGreaterThan(0);
      const old = (await (await get('/api/context?file=api/src/routes/legacy-status.ts&side=old&start=1&end=3')).json()) as ContextResponse;
      expect(old.lines.every((l) => l.changed)).toBe(true);
    } finally {
      await server.close();
    }
  });
});
