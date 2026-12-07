import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ChangeSetError } from '../src/core/changeset';
import { buildExportHtml, jsonForScript, runExport } from '../src/core/export';
import type { SessionData } from '../src/shared/types';
import { copyFixture, tempDir } from './helpers';

function fakeWebDir(): string {
  const dir = tempDir();
  writeFileSync(
    path.join(dir, 'index.html'),
    '<!doctype html>\n<html lang="en">\n  <head>\n    <title>Code Review Helper</title>\n    <script type="module" crossorigin src="./app.js"></script>\n    <link rel="stylesheet" crossorigin href="./app.css">\n  </head>\n  <body>\n    <div id="root"></div>\n  </body>\n</html>\n',
  );
  writeFileSync(path.join(dir, 'app.js'), 'const tag = "</script><!-- x";console.log(tag, "$&");');
  writeFileSync(path.join(dir, 'app.css'), 'body{color:red}');
  return dir;
}

describe('crh export', () => {
  it('writes one self-contained file: data, script and styles inline, nothing external', async () => {
    const root = copyFixture();
    const result = await runExport({ root, webDir: fakeWebDir() });
    expect(path.relative(root, result.file).split(path.sep).join('/')).toBe('.review/walkthrough.html');
    expect(result.uncoveredLines).toBe(0);

    const html = readFileSync(result.file, 'utf8');
    expect(html).not.toMatch(/<script[^>]*\bsrc=/);
    expect(html).not.toMatch(/<link[^>]*stylesheet/);
    expect(html).toContain("connect-src 'none'");
    expect(html).toContain('<style>body{color:red}</style>');
    expect(html).toContain('<title>Carrier delivery-status webhooks - review walkthrough</title>');
    // Exactly the two script elements we wrote: the bundle's own "</script" and "$&" are neutralised.
    expect(html.match(/<\/script>/g)).toHaveLength(2);
    expect(html).toContain('const tag = "<\\/script><\\!-- x";console.log(tag, "$&");');

    const data = /<script id="crh-data" type="application\/json">([\s\S]*?)<\/script>/.exec(html)![1]!;
    const session = JSON.parse(data) as SessionData;
    expect(session.readOnly).toBe(true);
    expect(session.walkthrough!.steps).toHaveLength(11);
    expect(session.diff!.files).toHaveLength(16);
    expect(session.coverage!.ok).toBe(true);
    expect(session.journal!.entries.length).toBeGreaterThan(10);
    expect(session.qa.messages).toEqual([]);
    // Highlighting is precomputed, because there is no server to ask later.
    expect(Object.keys(session.tokens!)).toHaveLength(16);
    expect(session.tokens!['api/src/routes/webhooks.ts']!.new[1]!.length).toBeGreaterThan(1);
    expect(session.tokens!['docs/webhook-flow.png']).toBeNull();
  });

  it('keeps hostile text inside the data block', () => {
    const evil = { a: '</script><script>alert(1)</script>', b: '<!-- -->', c: `line${String.fromCharCode(0x2028)}sep` };
    const json = jsonForScript(evil);
    expect(json).not.toContain('<');
    expect(json).not.toContain(String.fromCharCode(0x2028));
    expect(JSON.parse(json)).toEqual(evil);
    const html = buildExportHtml('<html><head><title>t</title></head><body></body></html>', 'x', 'y', evil as unknown as SessionData, 'a <b> & c');
    expect(html.match(/<script/g)).toHaveLength(2);
    expect(html).toContain('<title>a &lt;b&gt; &amp; c</title>');
  });

  it('honours --out and refuses to export without a valid walkthrough', async () => {
    const root = copyFixture();
    const out = path.join(tempDir(), 'nested', 'review.html');
    expect((await runExport({ root, webDir: fakeWebDir(), out })).file).toBe(out);
    writeFileSync(path.join(root, '.review', 'walkthrough.json'), '{}');
    await expect(runExport({ root, webDir: fakeWebDir() })).rejects.toBeInstanceOf(ChangeSetError);
  });
});
