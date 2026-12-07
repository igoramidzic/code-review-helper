import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { anthropicProvider } from '../src/providers/anthropic';
import { commandProvider } from '../src/providers/command';
import { openAiCompatibleProvider } from '../src/providers/openai-compatible';
import type { CompletionRequest, Provider } from '../src/providers/types';
import { ProviderError, renderPlainPrompt } from '../src/providers/types';
import { tempDir } from './helpers';

const request: CompletionRequest = { system: 'You answer review questions.', messages: [{ role: 'user', content: 'Why is the router mounted first?' }] };

async function collect(provider: Provider, req: CompletionRequest = request): Promise<string> {
  let out = '';
  for await (const chunk of provider.complete(req)) out += chunk;
  return out;
}

/** A tiny script standing in for an agent CLI. Quoted, so paths with spaces work on every OS. */
function script(dir: string, name: string, body: string): string {
  const file = path.join(dir, name);
  writeFileSync(file, body);
  return `"${process.execPath}" "${file}"`;
}

describe('command provider', () => {
  const dir = tempDir();

  it('sends the prompt on standard input and streams standard output', async () => {
    const run = script(dir, 'stdin.mjs', "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{process.stdout.write('GOT:'+s)})");
    const text = await collect(commandProvider({ run, timeoutSeconds: 20, cwd: dir }));
    expect(text).toBe(`GOT:${renderPlainPrompt(request)}`);
    expect(text).toContain('You answer review questions.');
    expect(text).toContain('Why is the router mounted first?');
  });

  it('writes the prompt to a temporary file for {promptFile} and removes it afterwards', async () => {
    const before = readdirSync(os.tmpdir()).filter((n) => n.startsWith('crh-prompt-')).length;
    const run = `${script(dir, 'file.mjs', "import {readFileSync} from 'node:fs';process.stdout.write('FILE:'+readFileSync(process.argv[2],'utf8'))")} "{promptFile}"`;
    const text = await collect(commandProvider({ run, timeoutSeconds: 20, cwd: dir }));
    expect(text).toBe(`FILE:${renderPlainPrompt(request)}`);
    expect(readdirSync(os.tmpdir()).filter((n) => n.startsWith('crh-prompt-')).length).toBe(before);
  });

  it('passes the prompt in CRH_PROMPT when the command mentions it, quotes and all', async () => {
    const tricky = { ...request, system: `It's "quoted" with \`ticks\` and $(echo nope) and $HOME.` };
    const run = `${script(dir, 'env.mjs', "process.stdout.write('ARG:'+process.argv[2])")} "$CRH_PROMPT"`;
    expect(await collect(commandProvider({ run, timeoutSeconds: 20, cwd: dir }), tricky)).toBe(`ARG:${renderPlainPrompt(tricky)}`);
  });

  it('runs in the repository and tolerates a command that never reads its input', async () => {
    const run = script(dir, 'cwd.mjs', 'process.stdout.write(process.cwd())');
    const big = { ...request, messages: [{ role: 'user' as const, content: 'x'.repeat(400_000) }] };
    expect(await collect(commandProvider({ run, timeoutSeconds: 20, cwd: dir }), big)).toBe(dir);
  });

  it('reports a failing command with the end of its error output', async () => {
    const run = script(dir, 'fail.mjs', "console.error('not logged in');process.exit(3)");
    await expect(collect(commandProvider({ run, timeoutSeconds: 20, cwd: dir }))).rejects.toThrow(/exited with code 3\.\nnot logged in/);
  });

  it('reports a command that exits 0 without printing an answer, with its error output', async () => {
    const run = script(dir, 'silent.mjs', "console.error('permission denied for read_file');process.stdout.write('\\n')");
    await expect(collect(commandProvider({ run, timeoutSeconds: 20, cwd: dir, debug: false }))).rejects.toThrow(
      /exited with code 0 but printed nothing on standard output\.\nIts error output ends with:\npermission denied for read_file\nRun crh with CRH_DEBUG=1/,
    );
  });

  it('keeps the prompt and output in debug mode', async () => {
    const before = new Set(readdirSync(os.tmpdir()).filter((n) => n.startsWith('crh-prompt-')));
    const run = script(dir, 'debug.mjs', "console.error('a warning');process.stdout.write('answer')");
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      expect(await collect(commandProvider({ run, timeoutSeconds: 20, cwd: dir, debug: true }))).toBe('answer');
    } finally {
      write.mockRestore();
    }
    const kept = readdirSync(os.tmpdir()).filter((n) => n.startsWith('crh-prompt-') && !before.has(n));
    expect(kept).toHaveLength(1);
    const folder = path.join(os.tmpdir(), kept[0]!);
    expect(readFileSync(path.join(folder, 'prompt.md'), 'utf8')).toBe(renderPlainPrompt(request));
    expect(readFileSync(path.join(folder, 'stdout.txt'), 'utf8')).toBe('answer');
    expect(readFileSync(path.join(folder, 'stderr.txt'), 'utf8')).toBe('a warning\n');
    rmSync(folder, { recursive: true, force: true });
  });

  it('stops a command that hangs', async () => {
    const run = script(dir, 'hang.mjs', 'setInterval(()=>{},1000)');
    await expect(collect(commandProvider({ run, timeoutSeconds: 1, cwd: dir }))).rejects.toThrow(/did not finish within 1 seconds/);
  });

  it('renders earlier turns into the plain prompt', () => {
    const text = renderPlainPrompt({ system: 'S', messages: [{ role: 'user', content: 'q1' }, { role: 'assistant', content: 'a1' }, { role: 'user', content: 'q2' }] });
    expect(text).toBe('S\n\n---\n\n# Earlier in this conversation\n\n**Reviewer:**\n\nq1\n\n**Assistant:**\n\na1\n\n---\n\nq2\n');
  });
});

/** A local stand-in for a model endpoint: records the request and replies with canned server-sent events. */
function fakeEndpoint(reply: (body: Record<string, unknown>) => { status?: number; events?: string[]; text?: string }) {
  const seen: Array<{ url: string; headers: http.IncomingHttpHeaders; body: Record<string, unknown> }> = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d: Buffer) => (raw += d.toString()));
    req.on('end', () => {
      const body = JSON.parse(raw || '{}') as Record<string, unknown>;
      seen.push({ url: req.url ?? '', headers: req.headers, body });
      const r = reply(body);
      if (r.events) {
        res.writeHead(r.status ?? 200, { 'content-type': 'text/event-stream' });
        res.end(r.events.join(''));
      } else {
        res.writeHead(r.status ?? 500, { 'content-type': 'application/json' });
        res.end(r.text ?? '{}');
      }
    });
  });
  return {
    seen,
    start: () => new Promise<string>((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`))),
    stop: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe('openai-compatible provider', () => {
  const data = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;
  let mode: 'ok' | 'error' | 'length' = 'ok';
  const endpoint = fakeEndpoint(() => {
    if (mode === 'error') return { status: 401, text: '{"error":{"message":"bad key"}}' };
    return {
      events: [
        data({ choices: [{ delta: { role: 'assistant', content: '' } }] }),
        data({ choices: [{ delta: { content: 'Because the ' } }] }),
        // Split across a line that has no trailing blank line yet, as real servers do.
        `data: ${JSON.stringify({ choices: [{ delta: { content: 'raw body' } }] })}\n`,
        '\n',
        data({ choices: [{ delta: {}, finish_reason: mode === 'length' ? 'length' : 'stop' }] }),
        'data: [DONE]\n\n',
      ],
    };
  });
  let base = '';
  beforeAll(async () => {
    base = await endpoint.start();
  });
  afterAll(() => endpoint.stop());

  it('posts a streaming chat completion and yields the content deltas', async () => {
    mode = 'ok';
    const provider = openAiCompatibleProvider({ baseUrl: `${base}/v1/`, model: 'local-model', maxTokens: 500, apiKey: 'secret-key' });
    expect(await collect(provider)).toBe('Because the raw body');
    const call = endpoint.seen[endpoint.seen.length - 1]!;
    expect(call.url).toBe('/v1/chat/completions');
    expect(call.headers.authorization).toBe('Bearer secret-key');
    expect(call.body).toMatchObject({ model: 'local-model', stream: true, max_tokens: 500 });
    expect(call.body.messages).toEqual([{ role: 'system', content: request.system }, ...request.messages]);
    expect(provider.label).not.toContain('secret-key');
  });

  it('sends no authorization header without a key (local servers)', async () => {
    mode = 'ok';
    await collect(openAiCompatibleProvider({ baseUrl: `${base}/v1`, model: 'm', maxTokens: null }));
    const call = endpoint.seen[endpoint.seen.length - 1]!;
    expect(call.headers.authorization).toBeUndefined();
    expect(call.body).not.toHaveProperty('max_tokens');
  });

  it('turns HTTP errors, truncation and unreachable hosts into ProviderError', async () => {
    mode = 'error';
    await expect(collect(openAiCompatibleProvider({ baseUrl: `${base}/v1`, model: 'm', maxTokens: null }))).rejects.toThrow(/answered 401/);
    mode = 'length';
    await expect(collect(openAiCompatibleProvider({ baseUrl: `${base}/v1`, model: 'm', maxTokens: null }))).rejects.toThrow(/cut off at the token limit/);
    await expect(collect(openAiCompatibleProvider({ baseUrl: 'http://127.0.0.1:9/v1', model: 'm', maxTokens: null }))).rejects.toBeInstanceOf(ProviderError);
    await expect(collect(openAiCompatibleProvider({ baseUrl: 'file:///etc', model: 'm', maxTokens: null }))).rejects.toThrow(/not an http/);
  });
});

describe('anthropic provider (official SDK against a local stand-in)', () => {
  const ev = (type: string, payload: Record<string, unknown>) => `event: ${type}\ndata: ${JSON.stringify({ type, ...payload })}\n\n`;
  const usage = { input_tokens: 10, output_tokens: 1 };
  const start = ev('message_start', { message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, stop_sequence: null, usage } });
  const textBlock = (index: number, parts: string[]) =>
    ev('content_block_start', { index, content_block: { type: 'text', text: '' } }) +
    parts.map((text) => ev('content_block_delta', { index, delta: { type: 'text_delta', text } })).join('') +
    ev('content_block_stop', { index });
  const end = (stop_reason: string, extra: Record<string, unknown> = {}) => ev('message_delta', { delta: { stop_reason, stop_sequence: null, ...extra }, usage: { output_tokens: 5 } }) + ev('message_stop', {});

  let mode: 'ok' | 'refusal' | 'max_tokens' | 'auth' = 'ok';
  const endpoint = fakeEndpoint(() => {
    if (mode === 'auth') return { status: 401, text: JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }) };
    if (mode === 'refusal') return { events: [start, end('refusal', { stop_details: { type: 'refusal', category: 'cyber', explanation: null } })] };
    if (mode === 'max_tokens') return { events: [start, textBlock(0, ['partial']), end('max_tokens')] };
    return { events: [start, textBlock(0, ['The handler ', 'verifies the signature.']), end('end_turn')] };
  });
  const saved = process.env.ANTHROPIC_BASE_URL;
  beforeAll(async () => {
    process.env.ANTHROPIC_BASE_URL = await endpoint.start();
  });
  afterAll(async () => {
    if (saved === undefined) delete process.env.ANTHROPIC_BASE_URL;
    else process.env.ANTHROPIC_BASE_URL = saved;
    await endpoint.stop();
  });
  afterEach(() => {
    mode = 'ok';
  });
  const provider = (over: Partial<Parameters<typeof anthropicProvider>[0]> = {}) => anthropicProvider({ model: 'claude-opus-5-5', maxTokens: null, thinking: 'adaptive', fallbacks: true, apiKey: 'test-key', ...over });

  it('streams text and sends model, adaptive thinking and the fallback opt-in', async () => {
    expect(await collect(provider(), { ...request, maxTokens: 16000 })).toBe('The handler verifies the signature.');
    const call = endpoint.seen[endpoint.seen.length - 1]!;
    expect(call.url).toContain('/v1/messages');
    // How the key travels is the SDK's business; it must simply reach the endpoint.
    expect([call.headers['x-api-key'], call.headers.authorization]).toContain(call.headers['x-api-key'] ? 'test-key' : 'Bearer test-key');
    expect(String(call.headers['anthropic-beta'])).toContain('server-side-fallback-2026-07-01');
    expect(call.body).toMatchObject({ model: 'claude-opus-5-5', max_tokens: 16000, stream: true, system: request.system, thinking: { type: 'adaptive' }, fallbacks: 'default' });
    expect(call.body.messages).toEqual(request.messages);
  });

  it('leaves thinking and fallbacks out when they are switched off, and honours a configured token limit', async () => {
    await collect(provider({ thinking: 'off', fallbacks: false, maxTokens: 4000 }), { ...request, maxTokens: 16000 });
    const call = endpoint.seen[endpoint.seen.length - 1]!;
    expect(call.body).not.toHaveProperty('thinking');
    expect(call.body).not.toHaveProperty('fallbacks');
    expect(call.body.max_tokens).toBe(4000);
    expect(call.headers['anthropic-beta']).toBeUndefined();
  });

  it('reports a refusal, a cut-off answer and rejected credentials as ProviderError', async () => {
    mode = 'refusal';
    await expect(collect(provider())).rejects.toThrow(/declined this request \(category: cyber\)/);
    mode = 'max_tokens';
    await expect(collect(provider())).rejects.toThrow(/cut off at the token limit/);
    mode = 'auth';
    await expect(collect(provider())).rejects.toThrow(/ant auth login/);
  });
});
