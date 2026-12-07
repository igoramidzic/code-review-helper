import type { HighlighterCore } from 'shiki/core';
import { createHighlighterCore } from 'shiki/core';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';
import type { FileDiff, Side } from '../shared/diff';
import { rowLine } from '../shared/diff';
import type { FileTokens, Tok } from '../shared/types';

/**
 * Syntax highlighting runs here, in Node, with Shiki's pure-JavaScript regex
 * engine (no WASM). The browser only receives coloured tokens.
 */

type LangLoader = () => Promise<unknown>;

// A curated set keeps the bundle small; anything else renders as plain text.
const LANGS: Record<string, LangLoader> = {
  typescript: () => import('shiki/langs/typescript.mjs'),
  tsx: () => import('shiki/langs/tsx.mjs'),
  javascript: () => import('shiki/langs/javascript.mjs'),
  jsx: () => import('shiki/langs/jsx.mjs'),
  json: () => import('shiki/langs/json.mjs'),
  jsonc: () => import('shiki/langs/jsonc.mjs'),
  yaml: () => import('shiki/langs/yaml.mjs'),
  toml: () => import('shiki/langs/toml.mjs'),
  markdown: () => import('shiki/langs/markdown.mjs'),
  html: () => import('shiki/langs/html.mjs'),
  css: () => import('shiki/langs/css.mjs'),
  scss: () => import('shiki/langs/scss.mjs'),
  python: () => import('shiki/langs/python.mjs'),
  go: () => import('shiki/langs/go.mjs'),
  rust: () => import('shiki/langs/rust.mjs'),
  java: () => import('shiki/langs/java.mjs'),
  kotlin: () => import('shiki/langs/kotlin.mjs'),
  c: () => import('shiki/langs/c.mjs'),
  cpp: () => import('shiki/langs/cpp.mjs'),
  csharp: () => import('shiki/langs/csharp.mjs'),
  ruby: () => import('shiki/langs/ruby.mjs'),
  php: () => import('shiki/langs/php.mjs'),
  swift: () => import('shiki/langs/swift.mjs'),
  sql: () => import('shiki/langs/sql.mjs'),
  shellscript: () => import('shiki/langs/shellscript.mjs'),
  powershell: () => import('shiki/langs/powershell.mjs'),
  bat: () => import('shiki/langs/bat.mjs'),
  terraform: () => import('shiki/langs/terraform.mjs'),
  hcl: () => import('shiki/langs/hcl.mjs'),
  xml: () => import('shiki/langs/xml.mjs'),
  graphql: () => import('shiki/langs/graphql.mjs'),
  proto: () => import('shiki/langs/proto.mjs'),
  ini: () => import('shiki/langs/ini.mjs'),
  docker: () => import('shiki/langs/docker.mjs'),
  make: () => import('shiki/langs/make.mjs'),
  diff: () => import('shiki/langs/diff.mjs'),
};

const BY_EXT: Record<string, string> = {
  ts: 'typescript', mts: 'typescript', cts: 'typescript', tsx: 'tsx',
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'jsx',
  json: 'json', jsonc: 'jsonc', json5: 'jsonc', yml: 'yaml', yaml: 'yaml', toml: 'toml',
  md: 'markdown', markdown: 'markdown', html: 'html', htm: 'html', css: 'css', scss: 'scss',
  py: 'python', pyi: 'python', go: 'go', rs: 'rust', java: 'java', kt: 'kotlin', kts: 'kotlin',
  c: 'c', h: 'c', cc: 'cpp', cpp: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp', cs: 'csharp',
  rb: 'ruby', php: 'php', swift: 'swift', sql: 'sql',
  sh: 'shellscript', bash: 'shellscript', zsh: 'shellscript', ps1: 'powershell', psm1: 'powershell', bat: 'bat', cmd: 'bat',
  tf: 'terraform', tfvars: 'terraform', hcl: 'hcl', xml: 'xml', svg: 'xml', csproj: 'xml', xsd: 'xml',
  graphql: 'graphql', gql: 'graphql', proto: 'proto', ini: 'ini', cfg: 'ini', conf: 'ini', properties: 'ini', env: 'ini',
  dockerfile: 'docker', mk: 'make', diff: 'diff', patch: 'diff',
};

const BY_NAME: Record<string, string> = { dockerfile: 'docker', makefile: 'make', gnumakefile: 'make', '.gitignore': 'ini', '.editorconfig': 'ini' };

export function langForPath(file: string): string | null {
  const name = file.split('/').pop()!.toLowerCase();
  if (BY_NAME[name]) return BY_NAME[name];
  if (name.startsWith('dockerfile.')) return 'docker';
  const ext = name.includes('.') ? name.split('.').pop()! : '';
  return BY_EXT[ext] ?? null;
}

const THEMES = { light: 'github-light', dark: 'github-dark' } as const;
const MAX_CHARS = 1_000_000;
const MAX_LINE_LENGTH = 2_000;

let highlighter: Promise<HighlighterCore> | null = null;
const loaded = new Map<string, Promise<boolean>>();

function getHighlighter(): Promise<HighlighterCore> {
  highlighter ??= createHighlighterCore({
    themes: [import('shiki/themes/github-light.mjs'), import('shiki/themes/github-dark.mjs')],
    langs: [],
    engine: createJavaScriptRegexEngine({ forgiving: true }),
  });
  return highlighter;
}

async function ensureLang(lang: string): Promise<boolean> {
  const loader = LANGS[lang];
  if (!loader) return false;
  let p = loaded.get(lang);
  if (!p) {
    p = (async () => {
      try {
        const h = await getHighlighter();
        await h.loadLanguage(loader as Parameters<HighlighterCore['loadLanguage']>[0]);
        return true;
      } catch {
        return false;
      }
    })();
    loaded.set(lang, p);
  }
  return p;
}

/** Highlight `code`; returns one token list per line, or null when highlighting is not possible. */
export async function highlightLines(code: string, lang: string | null): Promise<Tok[][] | null> {
  if (!lang || code.length > MAX_CHARS) return null;
  if (!(await ensureLang(lang))) return null;
  if (code.split('\n').some((l) => l.length > MAX_LINE_LENGTH)) return null;
  try {
    const h = await getHighlighter();
    const lines = h.codeToTokensWithThemes(code, { lang, themes: THEMES });
    return lines.map((line) => {
      const out: Tok[] = [];
      for (const t of line) {
        const light = t.variants.light?.color ?? '';
        const dark = t.variants.dark?.color ?? '';
        const last = out[out.length - 1];
        if (last && last[1] === light && last[2] === dark) last[0] += t.content;
        else out.push([t.content, light, dark]);
      }
      return out;
    });
  } catch {
    return null;
  }
}

type FileReader = (side: Side, file: FileDiff) => Promise<string | null>;

/** Tokens for every diff line of a file. Uses the whole file when available, so multi-line constructs colour correctly. */
export async function tokensForFile(file: FileDiff, read: FileReader): Promise<FileTokens | null> {
  const lang = langForPath(file.path);
  if (!lang || file.binary || file.hunks.length === 0) return null;
  const result: FileTokens = { old: {}, new: {} };
  let any = false;
  for (const side of ['old', 'new'] as const) {
    const wanted = new Set<number>();
    for (const h of file.hunks) for (const r of h.rows) {
      const n = rowLine(r, side);
      if (n !== null) wanted.add(n);
    }
    if (wanted.size === 0) continue;
    const content = await read(side, file);
    if (content !== null) {
      const lines = await highlightLines(stripCr(content), lang);
      if (lines) {
        for (const n of wanted) if (lines[n - 1]) result[side][n] = lines[n - 1]!;
        any = true;
        continue;
      }
    }
    // No file content (patch-only mode): highlight each hunk on its own.
    for (const h of file.hunks) {
      const rows = h.rows.filter((r) => rowLine(r, side) !== null);
      if (rows.length === 0) continue;
      const lines = await highlightLines(rows.map((r) => r.text).join('\n'), lang);
      if (!lines) continue;
      rows.forEach((r, i) => {
        if (lines[i]) result[side][rowLine(r, side)!] = lines[i]!;
      });
      any = true;
    }
  }
  return any ? result : null;
}

export function stripCr(text: string): string {
  return text.replace(/\r\n/g, '\n');
}
