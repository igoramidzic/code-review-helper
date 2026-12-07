/**
 * Unified-diff model and parser. Pure TypeScript with no Node APIs, so the
 * same code runs in the CLI, the server and the browser.
 */

export type Side = 'old' | 'new';
export type FileStatus = 'added' | 'deleted' | 'modified' | 'renamed' | 'copied';
export type RowKind = 'context' | 'add' | 'del';

export interface DiffRow {
  kind: RowKind;
  /** 1-based line number in the old file; null for added rows. */
  oldLine: number | null;
  /** 1-based line number in the new file; null for deleted rows. */
  newLine: number | null;
  /** Line content without the diff marker and without the line terminator. */
  text: string;
  /** True when the line is the last one in its file and has no trailing newline. */
  noNewline?: boolean;
}

export interface Hunk {
  /** Position of the hunk within its file, starting at 0. */
  index: number;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  /** Text after the second "@@" (usually the enclosing function). */
  section: string;
  rows: DiffRow[];
}

export interface FileDiff {
  /** Canonical path used everywhere: the new path, or the old one for deleted files. Always "/"-separated. */
  path: string;
  oldPath: string | null;
  newPath: string | null;
  status: FileStatus;
  binary: boolean;
  oldMode?: string;
  newMode?: string;
  similarity?: number;
  /** True when changed lines carry CRLF line endings. */
  crlf: boolean;
  hunks: Hunk[];
}

export interface ParsedDiff {
  files: FileDiff[];
  warnings: string[];
  /** Number of commits found when the input is a `git format-patch` mailbox. */
  commitCount: number;
}

interface Draft {
  git: boolean;
  headerOld: string | null;
  headerNew: string | null;
  oldPath: string | null | undefined;
  newPath: string | null | undefined;
  renameFrom?: string;
  renameTo?: string;
  copyFrom?: string;
  copyTo?: string;
  isNew: boolean;
  isDeleted: boolean;
  binary: boolean;
  oldMode?: string;
  newMode?: string;
  similarity?: number;
  crlf: boolean;
  hunks: Hunk[];
}

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/;

/** Normalise a path written by a human or an agent to the form git uses. */
export function normalizeRepoPath(p: string): string {
  let out = p.trim().replace(/\\/g, '/');
  while (out.startsWith('./')) out = out.slice(2);
  return out.replace(/\/{2,}/g, '/');
}

/** Decode git's C-style quoted path ("a/caf\303\251.txt"). */
export function unquoteGitPath(quoted: string): string {
  if (!(quoted.startsWith('"') && quoted.endsWith('"') && quoted.length >= 2)) return quoted;
  const body = quoted.slice(1, -1);
  const bytes: number[] = [];
  const encoder = new TextEncoder();
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (ch !== '\\') {
      bytes.push(...encoder.encode(ch));
      continue;
    }
    const next = body[++i] ?? '';
    if (/[0-7]/.test(next)) {
      let oct = next;
      while (oct.length < 3 && /[0-7]/.test(body[i + 1] ?? '')) oct += body[++i];
      bytes.push(parseInt(oct, 8) & 0xff);
    } else {
      const map: Record<string, number> = { n: 10, t: 9, r: 13, a: 7, b: 8, f: 12, v: 11, '"': 34, '\\': 92 };
      bytes.push(map[next] ?? next.charCodeAt(0));
    }
  }
  return new TextDecoder('utf-8').decode(new Uint8Array(bytes));
}

function stripPrefix(path: string, git: boolean): string {
  // git uses a/ b/ by default and c/ i/ w/ o/ with diff.mnemonicPrefix.
  if (git && /^[abciow]\//.test(path)) return path.slice(2);
  return path;
}

/** Parse the path part of a "--- " or "+++ " line. Returns null for /dev/null. */
function parseMarkerPath(rest: string, git: boolean): string | null {
  let p = rest;
  if (p.startsWith('"')) {
    const end = findClosingQuote(p);
    p = unquoteGitPath(p.slice(0, end + 1));
  } else {
    const tab = p.indexOf('\t');
    if (tab >= 0) p = p.slice(0, tab);
    if (!git) p = p.replace(/\s+\d{4}-\d{2}-\d{2} .*$/, '');
  }
  if (p === '/dev/null') return null;
  return normalizeRepoPath(stripPrefix(p, git));
}

function findClosingQuote(s: string): number {
  for (let i = 1; i < s.length; i++) {
    if (s[i] === '\\') i++;
    else if (s[i] === '"') return i;
  }
  return s.length - 1;
}

/** Best-effort split of "diff --git a/x b/y" for entries with no ---/+++ lines. */
function parseGitHeader(rest: string): { a: string | null; b: string | null } {
  if (rest.startsWith('"')) {
    const end = findClosingQuote(rest);
    const a = unquoteGitPath(rest.slice(0, end + 1));
    const remainder = rest.slice(end + 1).trim();
    const b = remainder.startsWith('"') ? unquoteGitPath(remainder) : remainder;
    return { a: stripPrefix(a, true), b: stripPrefix(b, true) };
  }
  const candidates: number[] = [];
  const re = / (?:"?[abciow]\/)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(rest))) candidates.push(m.index);
  for (const idx of candidates) {
    const a = stripPrefix(rest.slice(0, idx), true);
    const bRaw = rest.slice(idx + 1);
    const b = stripPrefix(bRaw.startsWith('"') ? unquoteGitPath(bRaw) : bRaw, true);
    if (a === b) return { a, b };
  }
  if (candidates.length > 0) {
    const idx = candidates[0]!;
    return { a: stripPrefix(rest.slice(0, idx), true), b: stripPrefix(rest.slice(idx + 1), true) };
  }
  return { a: null, b: null };
}

function finish(draft: Draft): FileDiff | null {
  const oldPath =
    draft.oldPath !== undefined ? draft.oldPath : (draft.renameFrom ?? draft.copyFrom ?? (draft.isNew ? null : draft.headerOld));
  const newPath =
    draft.newPath !== undefined ? draft.newPath : (draft.renameTo ?? draft.copyTo ?? (draft.isDeleted ? null : draft.headerNew));
  const finalOld = draft.isNew ? null : (draft.renameFrom ?? draft.copyFrom ?? oldPath);
  const finalNew = draft.isDeleted ? null : (draft.renameTo ?? draft.copyTo ?? newPath);
  const path = finalNew ?? finalOld;
  if (!path) return null;
  let status: FileStatus = 'modified';
  if (finalOld === null) status = 'added';
  else if (finalNew === null) status = 'deleted';
  else if (draft.renameFrom !== undefined || (finalOld !== finalNew && draft.copyFrom === undefined)) status = 'renamed';
  else if (draft.copyFrom !== undefined) status = 'copied';
  const file: FileDiff = {
    path: normalizeRepoPath(path),
    oldPath: finalOld === null ? null : normalizeRepoPath(finalOld),
    newPath: finalNew === null ? null : normalizeRepoPath(finalNew),
    status,
    binary: draft.binary,
    crlf: draft.crlf,
    hunks: draft.hunks,
  };
  if (draft.oldMode) file.oldMode = draft.oldMode;
  if (draft.newMode) file.newMode = draft.newMode;
  if (draft.similarity !== undefined) file.similarity = draft.similarity;
  return file;
}

function newDraft(git: boolean): Draft {
  return {
    git,
    headerOld: null,
    headerNew: null,
    oldPath: undefined,
    newPath: undefined,
    isNew: false,
    isDeleted: false,
    binary: false,
    crlf: false,
    hunks: [],
  };
}

/**
 * Parse a unified diff: `git diff` output, a GitLab/GitHub `.diff` download, a
 * single-commit `git format-patch` file, or plain `diff -u` output.
 */
export function parseDiff(input: string): ParsedDiff {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const rawLines = text.split('\n');
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') rawLines.pop();

  // A patch saved with CRLF endings has "\r" on its header lines too; in that
  // case one "\r" per line belongs to the patch file, not to the content.
  const headerLines = rawLines.filter((l) => l.startsWith('diff --git ') || l.startsWith('@@ ') || l.startsWith('+++ '));
  const patchIsCrlf = headerLines.length > 0 && headerLines.every((l) => l.endsWith('\r'));
  const lines = patchIsCrlf ? rawLines.map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l)) : rawLines;

  const files: FileDiff[] = [];
  const warnings: string[] = [];
  let commitCount = 0;
  let cur: Draft | null = null;

  const close = () => {
    if (cur) {
      const f = finish(cur);
      if (f) files.push(f);
      else warnings.push('Skipped a diff entry with no recognisable file path.');
    }
    cur = null;
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;

    if (line.startsWith('diff --git ')) {
      close();
      cur = newDraft(true);
      const { a, b } = parseGitHeader(line.slice('diff --git '.length));
      cur.headerOld = a;
      cur.headerNew = b;
      i++;
      continue;
    }

    if (/^From [0-9a-f]{7,64} /.test(line)) {
      close();
      commitCount++;
      i++;
      continue;
    }

    if (line.startsWith('--- ') && (lines[i + 1] ?? '').startsWith('+++ ')) {
      if (!cur || !cur.git || cur.oldPath !== undefined || cur.hunks.length > 0) {
        close();
        cur = newDraft(false);
      }
      const d: Draft = cur;
      const oldRest = line.slice(4);
      const newRest = lines[i + 1]!.slice(4);
      // Plain `diff -u` output from tools that still add a/ and b/.
      const plainWithPrefixes = !d.git && /^a\//.test(oldRest) && /^b\//.test(newRest);
      d.oldPath = parseMarkerPath(oldRest, d.git || plainWithPrefixes);
      d.newPath = parseMarkerPath(newRest, d.git || plainWithPrefixes);
      if (d.oldPath === null) d.isNew = true;
      if (d.newPath === null) d.isDeleted = true;
      i += 2;
      continue;
    }

    if (!cur) {
      i++;
      continue;
    }
    const d: Draft = cur;

    const hunkMatch = HUNK_RE.exec(line);
    if (hunkMatch) {
      const oldStart = Number(hunkMatch[1]);
      const oldLines = hunkMatch[2] === undefined ? 1 : Number(hunkMatch[2]);
      const newStart = Number(hunkMatch[3]);
      const newLines = hunkMatch[4] === undefined ? 1 : Number(hunkMatch[4]);
      const hunk: Hunk = { index: d.hunks.length, oldStart, oldLines, newStart, newLines, section: hunkMatch[5] ?? '', rows: [] };
      let oldLeft = oldLines;
      let newLeft = newLines;
      let oldNo = oldStart;
      let newNo = newStart;
      i++;
      // Rows are consumed by count, so content that looks like a header
      // (for example a removed SQL comment rendered as "--- text") is safe.
      while ((oldLeft > 0 || newLeft > 0) && i < lines.length) {
        const raw = lines[i]!;
        const marker = raw[0] ?? ' ';
        if (marker === '\\') {
          const last = hunk.rows[hunk.rows.length - 1];
          if (last) last.noNewline = true;
          i++;
          continue;
        }
        let body = raw.slice(1);
        if (body.endsWith('\r')) {
          body = body.slice(0, -1);
          if (marker !== ' ') d.crlf = true;
        }
        if (marker === '+' && newLeft > 0) {
          hunk.rows.push({ kind: 'add', oldLine: null, newLine: newNo++, text: body });
          newLeft--;
        } else if (marker === '-' && oldLeft > 0) {
          hunk.rows.push({ kind: 'del', oldLine: oldNo++, newLine: null, text: body });
          oldLeft--;
        } else if ((marker === ' ' || raw === '') && oldLeft > 0 && newLeft > 0) {
          hunk.rows.push({ kind: 'context', oldLine: oldNo++, newLine: newNo++, text: body });
          oldLeft--;
          newLeft--;
        } else {
          warnings.push(`Malformed hunk in ${d.newPath ?? d.oldPath ?? d.headerNew ?? 'unknown file'} at patch line ${i + 1}; the hunk was cut short.`);
          break;
        }
        i++;
      }
      if (i < lines.length && lines[i]!.startsWith('\\')) {
        const last = hunk.rows[hunk.rows.length - 1];
        if (last) last.noNewline = true;
        i++;
      }
      d.hunks.push(hunk);
      continue;
    }

    let m: RegExpExecArray | null;
    if ((m = /^old mode (\d+)/.exec(line))) d.oldMode = m[1];
    else if ((m = /^new mode (\d+)/.exec(line))) d.newMode = m[1];
    else if ((m = /^new file mode (\d+)/.exec(line))) {
      d.isNew = true;
      d.newMode = m[1];
    } else if ((m = /^deleted file mode (\d+)/.exec(line))) {
      d.isDeleted = true;
      d.oldMode = m[1];
    } else if ((m = /^similarity index (\d+)%/.exec(line))) d.similarity = Number(m[1]);
    else if (line.startsWith('rename from ')) d.renameFrom = unquoteGitPath(line.slice('rename from '.length));
    else if (line.startsWith('rename to ')) d.renameTo = unquoteGitPath(line.slice('rename to '.length));
    else if (line.startsWith('copy from ')) d.copyFrom = unquoteGitPath(line.slice('copy from '.length));
    else if (line.startsWith('copy to ')) d.copyTo = unquoteGitPath(line.slice('copy to '.length));
    else if (/^Binary files .* differ$/.test(line)) d.binary = true;
    else if (line === 'GIT binary patch') {
      d.binary = true;
      i++;
      while (i < lines.length && !lines[i]!.startsWith('diff --git ') && !/^From [0-9a-f]{7,64} /.test(lines[i]!)) i++;
      continue;
    }
    i++;
  }
  close();

  if (commitCount > 1) {
    warnings.push(
      `This file is a series of ${commitCount} commits (git format-patch). Line numbers are only reliable for a single combined diff: on GitLab, download the merge request with ".diff" instead of ".patch".`,
    );
  }
  return { files, warnings, commitCount };
}

/** Find a file by the path a walkthrough uses: the new path, or the old path of a rename or deletion. */
export function findFile(diff: ParsedDiff, file: string): FileDiff | undefined {
  const wanted = normalizeRepoPath(file);
  return (
    diff.files.find((f) => f.path === wanted) ??
    diff.files.find((f) => f.newPath === wanted || f.oldPath === wanted) ??
    diff.files.find((f) => f.path.toLowerCase() === wanted.toLowerCase())
  );
}

export function rowLine(row: DiffRow, side: Side): number | null {
  return side === 'old' ? row.oldLine : row.newLine;
}

export function hunkHeader(h: Hunk): string {
  return `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`;
}

export function isChanged(row: DiffRow): boolean {
  return row.kind !== 'context';
}

export interface DiffStats {
  files: number;
  hunks: number;
  additions: number;
  deletions: number;
}

export function diffStats(diff: ParsedDiff): DiffStats {
  let hunks = 0;
  let additions = 0;
  let deletions = 0;
  for (const f of diff.files) {
    hunks += f.hunks.length;
    for (const h of f.hunks) {
      for (const r of h.rows) {
        if (r.kind === 'add') additions++;
        else if (r.kind === 'del') deletions++;
      }
    }
  }
  return { files: diff.files.length, hunks, additions, deletions };
}

/** Serialise one file back to unified-diff text (used for untracked files and prompts). */
export function renderUnified(file: FileDiff): string {
  const out: string[] = [];
  const a = file.oldPath ?? file.path;
  const b = file.newPath ?? file.path;
  out.push(`diff --git a/${a} b/${b}`);
  if (file.status === 'added') out.push(`new file mode ${file.newMode ?? '100644'}`);
  if (file.status === 'deleted') out.push(`deleted file mode ${file.oldMode ?? '100644'}`);
  if (file.status === 'renamed') out.push(`rename from ${a}`, `rename to ${b}`);
  if (file.binary) {
    out.push(`Binary files ${file.oldPath ? `a/${a}` : '/dev/null'} and ${file.newPath ? `b/${b}` : '/dev/null'} differ`);
    return out.join('\n') + '\n';
  }
  if (file.hunks.length === 0) return out.join('\n') + '\n';
  out.push(`--- ${file.oldPath ? `a/${a}` : '/dev/null'}`);
  out.push(`+++ ${file.newPath ? `b/${b}` : '/dev/null'}`);
  for (const h of file.hunks) {
    out.push(`${hunkHeader(h)}${h.section ? ` ${h.section}` : ''}`);
    for (const r of h.rows) {
      out.push(`${r.kind === 'add' ? '+' : r.kind === 'del' ? '-' : ' '}${r.text}`);
      if (r.noNewline) out.push('\\ No newline at end of file');
    }
  }
  return out.join('\n') + '\n';
}

/** Build the diff of a brand-new file from its content (untracked files in working-tree mode). */
export function fileDiffFromContent(path: string, content: string | null): FileDiff {
  const file: FileDiff = {
    path: normalizeRepoPath(path),
    oldPath: null,
    newPath: normalizeRepoPath(path),
    status: 'added',
    binary: content === null,
    crlf: false,
    hunks: [],
  };
  if (content === null || content === '') return file;
  const noTrailingNewline = !content.endsWith('\n');
  const lines = content.split('\n');
  if (!noTrailingNewline) lines.pop();
  const rows: DiffRow[] = lines.map((l, idx) => {
    const cr = l.endsWith('\r');
    if (cr) file.crlf = true;
    return { kind: 'add', oldLine: null, newLine: idx + 1, text: cr ? l.slice(0, -1) : l };
  });
  if (noTrailingNewline && rows.length > 0) rows[rows.length - 1]!.noNewline = true;
  file.hunks.push({ index: 0, oldStart: 0, oldLines: 0, newStart: 1, newLines: rows.length, section: '', rows });
  return file;
}
