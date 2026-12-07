import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { SessionData } from '../shared/types';
import type { SourceSpec } from './changeset';
import { ChangeSetError } from './changeset';
import { tokensForFile } from './highlight';
import { packageRoot } from './paths';
import { buildSession, loadReview } from './session';
import { ensureReviewDir } from './state';

export interface ExportOptions {
  root: string;
  walkthroughPath?: string;
  spec?: SourceSpec;
  /** Output file; default `<root>/.review/walkthrough.html`. */
  out?: string;
  /** Directory with the built viewer (index.html + assets). */
  webDir?: string;
}

export interface ExportResult {
  file: string;
  bytes: number;
  uncoveredLines: number;
}

/** JSON that is safe inside a <script> element: no "</script", no "<!--", no raw line separators. */
export function jsonForScript(data: unknown): string {
  const separators = [String.fromCharCode(0x2028), String.fromCharCode(0x2029)];
  return JSON.stringify(data).replace(/</g, '\\u003c').split(separators[0]!).join('\\u2028').split(separators[1]!).join('\\u2029');
}

/** Inline the built viewer's script and stylesheet and embed the session data. */
export function buildExportHtml(indexHtml: string, js: string, css: string, session: SessionData, title: string): string {
  const csp = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'";
  const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  let html = indexHtml
    .replace(/[ \t]*<script[^>]*\bsrc="[^"]*"[^>]*><\/script>\n?/g, '')
    .replace(/[ \t]*<link[^>]*rel="stylesheet"[^>]*>\n?/g, '')
    .replace(/<title>[\s\S]*?<\/title>/, () => `<title>${escapeHtml(title)}</title>`);
  // The page must work from a file, an email attachment or an intranet share, and must never call out.
  html = html.replace('<head>', () => `<head>\n    <meta http-equiv="Content-Security-Policy" content="${csp}" />`);
  html = html.replace('</head>', () => `    <style>${css.replace(/<\/style/gi, '<\\/style')}</style>\n  </head>`);
  html = html.replace(
    '</body>',
    () =>
      `    <script id="crh-data" type="application/json">${jsonForScript(session)}</script>\n` +
      `    <script type="module">${js.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--')}</script>\n  </body>`,
  );
  return html;
}

async function readAssets(webDir: string): Promise<{ index: string; js: string; css: string }> {
  let index: string;
  try {
    index = await readFile(path.join(webDir, 'index.html'), 'utf8');
  } catch {
    throw new ChangeSetError(`Viewer assets not found in ${webDir}. Run "npm run build" in the code-review-helper checkout.`);
  }
  const src = /<script[^>]*\bsrc="([^"]+)"/.exec(index)?.[1];
  const href = /<link[^>]*rel="stylesheet"[^>]*href="([^"]+)"/.exec(index)?.[1];
  if (!src || !href) throw new ChangeSetError(`Unexpected viewer build in ${webDir}: script or stylesheet reference not found.`);
  return { index, js: await readFile(path.join(webDir, src), 'utf8'), css: await readFile(path.join(webDir, href), 'utf8') };
}

/** Write one self-contained, read-only HTML file: the walkthrough, the diff and its highlighting, no server. */
export async function runExport(opts: ExportOptions): Promise<ExportResult> {
  const review = await loadReview(opts);
  if (!review.walkthrough) {
    throw new ChangeSetError(`Cannot export: ${review.problems.map((p) => `${p.path}: ${p.message}`).join('; ')}`);
  }
  const cs = review.changeset;
  if (!cs) throw new ChangeSetError(`Cannot export: the diff could not be loaded (${review.diffError ?? 'unknown error'}).`);

  const session = buildSession(review);
  session.readOnly = true;
  session.tokens = {};
  for (const file of cs.diff.files) {
    session.tokens[file.path] = await tokensForFile(file, (side, f) => cs.readFile(side, f)).catch(() => null);
  }

  const assets = await readAssets(opts.webDir ?? path.join(packageRoot(), 'dist', 'web'));
  const title = `${review.walkthrough.meta.title ?? session.repoName} - review walkthrough`;
  const html = buildExportHtml(assets.index, assets.js, assets.css, session, title);
  // The default location is inside .review/, where crh's .gitignore keeps the file out of commits.
  const file = opts.out ?? path.join(await ensureReviewDir(review.root), 'walkthrough.html');
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, html, 'utf8');
  return { file, bytes: Buffer.byteLength(html), uncoveredLines: session.coverage?.stats.uncoveredLines ?? 0 };
}
