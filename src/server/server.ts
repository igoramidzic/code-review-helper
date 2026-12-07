import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { createServer } from 'node:http';
import path from 'node:path';
import type { SourceSpec } from '../core/changeset';
import { highlightLines, langForPath, stripCr, tokensForFile } from '../core/highlight';
import { packageRoot, safeJoin } from '../core/paths';
import type { QaService } from '../core/qa';
import type { LoadedReview } from '../core/session';
import { buildSession, loadReview, sessionKey } from '../core/session';
import { loadState, saveState } from '../core/state';
import type { FileDiff, Side } from '../shared/diff';
import { findFile, rowLine } from '../shared/diff';
import type { ContextResponse, FileTokens, SessionData, Tok, WalkthroughState } from '../shared/types';

export interface ServerOptions {
  root: string;
  walkthroughPath?: string;
  spec?: SourceSpec;
  /** 0 (default) picks a random free port. */
  port?: number;
  webDir?: string;
  qa?: QaService;
  /** How often to check walkthrough.json for changes, in ms. 0 disables. */
  watchIntervalMs?: number;
}

export interface RunningServer {
  url: string;
  port: number;
  token: string;
  close(): Promise<void>;
}

const HOST = '127.0.0.1';
const MAX_BODY = 1024 * 1024;
const MAX_CONTEXT_LINES = 400;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

// The page may only talk to this server: no third-party scripts, fonts or beacons.
const SECURITY_HEADERS: Record<string, string> = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'no-store',
};

export function defaultWebDir(): string {
  return path.join(packageRoot(), 'dist', 'web');
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function tokenMatches(given: string | null, expected: string): boolean {
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new HttpError(413, 'Request body too large.');
    chunks.push(chunk as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    throw new HttpError(400, 'Request body is not valid JSON.');
  }
}

export async function startServer(opts: ServerOptions): Promise<RunningServer> {
  const webDir = opts.webDir ?? defaultWebDir();
  if (!existsSync(path.join(webDir, 'index.html'))) {
    throw new Error(`Viewer assets not found in ${webDir}. Run "npm run build" in the code-review-helper checkout.`);
  }
  const token = randomBytes(24).toString('hex');
  let review: LoadedReview = await loadReview(opts);
  let walkthroughMtime = await mtime(review.walkthroughPath);
  const tokenCache = new Map<string, Promise<FileTokens | null>>();
  const fullFileCache = new Map<string, Promise<{ lines: string[]; tokens: Tok[][] | null } | null>>();
  const clients = new Set<ServerResponse>();
  let port = 0;

  const broadcast = (event: string, data: unknown) => {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of clients) res.write(payload);
  };

  const reload = async () => {
    review = await loadReview(opts);
    tokenCache.clear();
    fullFileCache.clear();
  };

  const requireFile = (name: string | null): FileDiff => {
    const file = name && review.changeset ? findFile(review.changeset.diff, name) : undefined;
    // Only files that are part of the diff can be read through the API.
    if (!file) throw new HttpError(404, 'That file is not part of the diff.');
    return file;
  };

  const fullFile = (file: FileDiff, side: Side) => {
    const key = `${side}:${file.path}`;
    let p = fullFileCache.get(key);
    if (!p) {
      p = (async () => {
        const content = await review.changeset!.readFile(side, file);
        if (content === null) return null;
        const text = stripCr(content);
        const lines = text.split('\n');
        if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
        return { lines, tokens: await highlightLines(text, langForPath(file.path)) };
      })();
      fullFileCache.set(key, p);
    }
    return p;
  };

  const session = async (): Promise<SessionData> => {
    const data = buildSession(review);
    const key = sessionKey(review);
    data.state = await loadState(review.root, key);
    if (opts.qa) data.qa = { ...opts.qa.info(), messages: await opts.qa.list(key) };
    return data;
  };

  const api = async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> => {
    const route = `${req.method} ${url.pathname}`;
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': MIME['.json']! });
      res.end(JSON.stringify(body));
    };

    if (route === 'GET /api/session') {
      if (url.searchParams.get('reload') === '1') await reload();
      return json(200, await session());
    }

    if (route === 'GET /api/tokens') {
      const file = requireFile(url.searchParams.get('file'));
      let p = tokenCache.get(file.path);
      if (!p) tokenCache.set(file.path, (p = tokensForFile(file, review.changeset!.readFile)));
      return json(200, { tokens: await p });
    }

    if (route === 'GET /api/context') {
      const file = requireFile(url.searchParams.get('file'));
      const side: Side = url.searchParams.get('side') === 'old' ? 'old' : 'new';
      const start = Math.max(1, Number(url.searchParams.get('start')) || 1);
      const end = Math.min(Number(url.searchParams.get('end')) || start, start + MAX_CONTEXT_LINES - 1);
      const full = await fullFile(file, side);
      if (!full) throw new HttpError(404, 'The full file is not available locally (patch-only review).');
      const changed = new Set<number>();
      for (const h of file.hunks) for (const r of h.rows) {
        const n = rowLine(r, side);
        if (n !== null && r.kind !== 'context') changed.add(n);
      }
      const body: ContextResponse = { lines: [], totalLines: full.lines.length };
      for (let n = start; n <= Math.min(end, full.lines.length); n++) {
        const tokens = full.tokens?.[n - 1];
        body.lines.push({ line: n, text: full.lines[n - 1]!, ...(tokens ? { tokens } : {}), changed: changed.has(n) });
      }
      return json(200, body);
    }

    if (route === 'PUT /api/state') {
      const body = (await readBody(req)) as Partial<WalkthroughState>;
      const saved = await saveState(review.root, sessionKey(review), {
        current: typeof body.current === 'string' ? body.current : null,
        steps: body.steps && typeof body.steps === 'object' ? body.steps : {},
        updatedAt: null,
      });
      return json(200, saved);
    }

    if (route === 'POST /api/questions') {
      if (!opts.qa) throw new HttpError(503, 'Q&A is not available.');
      const body = (await readBody(req)) as { stepId?: unknown; question?: unknown };
      const question = typeof body.question === 'string' ? body.question.trim() : '';
      const step = review.walkthrough?.steps.find((s) => s.id === body.stepId);
      if (!step) throw new HttpError(400, 'Unknown step.');
      if (!question) throw new HttpError(400, 'The question is empty.');
      if (question.length > 20_000) throw new HttpError(400, 'The question is too long.');
      return json(201, await opts.qa.ask({ key: sessionKey(review), review, step, question }));
    }

    if (route === 'GET /api/events') {
      res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'text/event-stream', Connection: 'keep-alive' });
      res.write(': connected\n\n');
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }

    throw new HttpError(404, 'Not found.');
  };

  const serveStatic = async (res: ServerResponse, pathname: string): Promise<void> => {
    const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.slice(1));
    const file = safeJoin(webDir, rel);
    if (!file) throw new HttpError(404, 'Not found.');
    let body: Buffer;
    try {
      body = await readFile(file);
    } catch {
      throw new HttpError(404, 'Not found.');
    }
    res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream' });
    res.end(body);
  };

  const server: Server = createServer((req, res) => {
    void (async () => {
      try {
        // Reject requests that reached us under another host name (DNS rebinding).
        const host = req.headers.host ?? '';
        if (host !== `${HOST}:${port}` && host !== `localhost:${port}`) throw new HttpError(403, 'Forbidden host.');
        const url = new URL(req.url ?? '/', `http://${HOST}:${port}`);
        if (url.pathname.startsWith('/api/')) {
          const given = (req.headers['x-crh-token'] as string | undefined) ?? url.searchParams.get('token');
          if (!tokenMatches(given, token)) throw new HttpError(401, 'Missing or wrong session token. Open the exact URL that "crh view" printed.');
          await api(req, res, url);
        } else if (req.method === 'GET') {
          await serveStatic(res, url.pathname);
        } else {
          throw new HttpError(405, 'Method not allowed.');
        }
      } catch (err) {
        const status = err instanceof HttpError ? err.status : 500;
        if (!res.headersSent) res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': MIME['.json']! });
        res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'Internal error.' }));
      }
    })();
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port ?? 0, HOST, resolve);
  });
  const address = server.address();
  port = typeof address === 'object' && address ? address.port : 0;

  const unsubscribe = opts.qa?.onUpdate((message) => broadcast('qa', message));
  opts.qa?.start();

  const heartbeat = setInterval(() => {
    for (const res of clients) res.write(': ping\n\n');
  }, 25_000);
  const interval = opts.watchIntervalMs ?? 1500;
  const watcher =
    interval > 0
      ? setInterval(() => {
          void (async () => {
            const now = await mtime(review.walkthroughPath);
            if (now !== walkthroughMtime) {
              walkthroughMtime = now;
              await reload();
              broadcast('reload', {});
            }
          })().catch(() => undefined);
        }, interval)
      : null;
  heartbeat.unref();
  watcher?.unref();

  return {
    url: `http://${HOST}:${port}/?token=${token}`,
    port,
    token,
    close: () =>
      new Promise<void>((resolve) => {
        clearInterval(heartbeat);
        if (watcher) clearInterval(watcher);
        unsubscribe?.();
        opts.qa?.stop();
        for (const res of clients) res.end();
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

async function mtime(file: string): Promise<number> {
  try {
    return (await stat(file)).mtimeMs;
  } catch {
    return 0;
  }
}
