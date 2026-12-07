import { describe, expect, it } from 'vitest';
import { diffStats, fileDiffFromContent, findFile, normalizeRepoPath, parseDiff, renderUnified, unquoteGitPath } from '../src/shared/diff';
import { fixtureDiff } from './helpers';

const lines = (...l: string[]) => l.join('\n') + '\n';

describe('parseDiff', () => {
  it('parses the multi-language fixture', () => {
    const diff = fixtureDiff();
    expect(diff.warnings).toEqual([]);
    expect(diffStats(diff)).toEqual({ files: 16, hunks: 20, additions: 256, deletions: 45 });
    expect(diff.files.map((f) => f.status).sort()).toContain('renamed');
  });

  it('numbers old and new lines through a modification', () => {
    const diff = parseDiff(
      lines('diff --git a/src/a.ts b/src/a.ts', 'index 111..222 100644', '--- a/src/a.ts', '+++ b/src/a.ts', '@@ -10,4 +10,5 @@ function f() {', ' keep', '-old', '+new1', '+new2', ' tail', ' end'),
    );
    const [file] = diff.files;
    expect(file!.path).toBe('src/a.ts');
    expect(file!.status).toBe('modified');
    const rows = file!.hunks[0]!.rows.map((r) => [r.kind, r.oldLine, r.newLine]);
    expect(rows).toEqual([
      ['context', 10, 10],
      ['del', 11, null],
      ['add', null, 11],
      ['add', null, 12],
      ['context', 12, 13],
      ['context', 13, 14],
    ]);
    expect(file!.hunks[0]!.section).toBe('function f() {');
  });

  it('handles a pure rename with no hunks', () => {
    const diff = parseDiff(lines('diff --git a/src/utils/format.ts b/src/lib/format.ts', 'similarity index 100%', 'rename from src/utils/format.ts', 'rename to src/lib/format.ts'));
    expect(diff.files).toHaveLength(1);
    expect(diff.files[0]).toMatchObject({ status: 'renamed', oldPath: 'src/utils/format.ts', newPath: 'src/lib/format.ts', path: 'src/lib/format.ts', similarity: 100 });
    expect(diff.files[0]!.hunks).toEqual([]);
    expect(findFile(diff, 'src/utils/format.ts')?.path).toBe('src/lib/format.ts');
  });

  it('handles a rename with edits', () => {
    const diff = parseDiff(lines('diff --git a/old name.txt b/new name.txt', 'similarity index 80%', 'rename from old name.txt', 'rename to new name.txt', '--- a/old name.txt\t', '+++ b/new name.txt\t', '@@ -1 +1 @@', '-a', '+b'));
    expect(diff.files[0]).toMatchObject({ status: 'renamed', oldPath: 'old name.txt', newPath: 'new name.txt' });
    expect(diff.files[0]!.hunks[0]!.rows).toHaveLength(2);
  });

  it('handles binary files, both short form and GIT binary patch', () => {
    const diff = parseDiff(
      lines(
        'diff --git a/logo.png b/logo.png',
        'new file mode 100644',
        'index 0000000..1234567',
        'Binary files /dev/null and b/logo.png differ',
        'diff --git a/data.bin b/data.bin',
        'index 111..222 100644',
        'GIT binary patch',
        'literal 12',
        'TcmZQzU|?i`U?w2V0ssI2',
        '',
        'literal 0',
        'HcmV?d00001',
        '',
        'diff --git a/after.txt b/after.txt',
        '--- a/after.txt',
        '+++ b/after.txt',
        '@@ -1 +1 @@',
        '-x',
        '+y',
      ),
    );
    expect(diff.files.map((f) => [f.path, f.binary, f.status])).toEqual([
      ['logo.png', true, 'added'],
      ['data.bin', true, 'modified'],
      ['after.txt', false, 'modified'],
    ]);
  });

  it('handles deleted and added files', () => {
    const diff = parseDiff(
      lines('diff --git a/gone.sql b/gone.sql', 'deleted file mode 100644', '--- a/gone.sql', '+++ /dev/null', '@@ -1,2 +0,0 @@', '-one', '-two', 'diff --git a/fresh.sql b/fresh.sql', 'new file mode 100755', '--- /dev/null', '+++ b/fresh.sql', '@@ -0,0 +1 @@', '+hello'),
    );
    expect(diff.files[0]).toMatchObject({ path: 'gone.sql', status: 'deleted', newPath: null, oldPath: 'gone.sql' });
    expect(diff.files[0]!.hunks[0]!.rows.map((r) => r.oldLine)).toEqual([1, 2]);
    expect(diff.files[1]).toMatchObject({ path: 'fresh.sql', status: 'added', oldPath: null, newMode: '100755' });
  });

  it('is not fooled by removed content that looks like a file header', () => {
    // A deleted SQL comment "-- drop it" is rendered as "--- drop it".
    const diff = parseDiff(lines('diff --git a/m.sql b/m.sql', '--- a/m.sql', '+++ b/m.sql', '@@ -1,3 +1,3 @@', '--- drop it', '-+++ really', '+-- keep it', '++++ really', ' select 1;'));
    expect(diff.files).toHaveLength(1);
    expect(diff.files[0]!.hunks[0]!.rows.map((r) => r.text)).toEqual(['-- drop it', '+++ really', '-- keep it', '+++ really', 'select 1;']);
  });

  it('strips CRLF when the whole patch file has CRLF endings', () => {
    const text = ['diff --git a/a.txt b/a.txt', '--- a/a.txt', '+++ b/a.txt', '@@ -1,2 +1,2 @@', ' same', '-old', '+new', ''].join('\r\n');
    const diff = parseDiff(text);
    expect(diff.files[0]!.path).toBe('a.txt');
    expect(diff.files[0]!.crlf).toBe(false);
    expect(diff.files[0]!.hunks[0]!.rows.map((r) => r.text)).toEqual(['same', 'old', 'new']);
  });

  it('flags CRLF content inside an LF patch and keeps text clean', () => {
    const diff = parseDiff('diff --git a/w.bat b/w.bat\n--- a/w.bat\n+++ b/w.bat\n@@ -1,2 +1,2 @@\n echo hi\r\n-old\r\n+new\r\n');
    expect(diff.files[0]!.crlf).toBe(true);
    expect(diff.files[0]!.hunks[0]!.rows.map((r) => r.text)).toEqual(['echo hi', 'old', 'new']);
  });

  it('handles CRLF content inside a CRLF patch (\\r\\r\\n)', () => {
    const text = ['diff --git a/w.bat b/w.bat', '--- a/w.bat', '+++ b/w.bat', '@@ -1 +1 @@', '-old\r', '+new\r', ''].join('\r\n');
    const diff = parseDiff(text);
    expect(diff.files[0]!.crlf).toBe(true);
    expect(diff.files[0]!.hunks[0]!.rows.map((r) => r.text)).toEqual(['old', 'new']);
  });

  it('records "No newline at end of file"', () => {
    const diff = parseDiff(lines('diff --git a/a b/a', '--- a/a', '+++ b/a', '@@ -1 +1 @@', '-x', '\\ No newline at end of file', '+y', '\\ No newline at end of file'));
    const rows = diff.files[0]!.hunks[0]!.rows;
    expect(rows.map((r) => r.noNewline)).toEqual([true, true]);
  });

  it('decodes quoted paths with octal escapes', () => {
    expect(unquoteGitPath('"caf\\303\\251/a\\tb.txt"')).toBe('café/a\tb.txt');
    const diff = parseDiff(lines('diff --git "a/caf\\303\\251.txt" "b/caf\\303\\251.txt"', '--- "a/caf\\303\\251.txt"', '+++ "b/caf\\303\\251.txt"', '@@ -1 +1 @@', '-a', '+b'));
    expect(diff.files[0]!.path).toBe('café.txt');
  });

  it('handles mode-only changes', () => {
    const diff = parseDiff(lines('diff --git a/run.sh b/run.sh', 'old mode 100644', 'new mode 100755'));
    expect(diff.files[0]).toMatchObject({ path: 'run.sh', oldMode: '100644', newMode: '100755', status: 'modified' });
    expect(diff.files[0]!.hunks).toEqual([]);
  });

  it('parses plain "diff -u" output without a git header', () => {
    const diff = parseDiff(lines('--- old/config.yml\t2026-01-01 10:00:00.000000000 +0000', '+++ new/config.yml\t2026-01-02 10:00:00.000000000 +0000', '@@ -1,2 +1,2 @@', ' a: 1', '-b: 2', '+b: 3'));
    expect(diff.files[0]!.newPath).toBe('new/config.yml');
    expect(diff.files[0]!.hunks[0]!.rows).toHaveLength(3);
  });

  it('accepts a single-commit format-patch and counts commits in a series', () => {
    const one = lines('From 0123456789abcdef0123456789abcdef01234567 Mon Sep 17 00:00:00 2001', 'From: A <a@example.invalid>', 'Subject: [PATCH] x', '', '---', ' a.txt | 2 +-', '', 'diff --git a/a.txt b/a.txt', '--- a/a.txt', '+++ b/a.txt', '@@ -1 +1 @@', '-a', '+b', '-- ', '2.47.0');
    expect(parseDiff(one)).toMatchObject({ commitCount: 1, warnings: [] });
    const two = parseDiff(one + one);
    expect(two.commitCount).toBe(2);
    expect(two.warnings[0]).toMatch(/\.diff/);
  });

  it('warns about a truncated hunk instead of throwing', () => {
    const diff = parseDiff(lines('diff --git a/a b/a', '--- a/a', '+++ b/a', '@@ -1,5 +1,5 @@', ' one', '?garbage'));
    expect(diff.warnings).toHaveLength(1);
    expect(diff.files[0]!.hunks[0]!.rows).toHaveLength(1);
  });

  it('round-trips through renderUnified', () => {
    const original = fixtureDiff();
    const again = parseDiff(original.files.map(renderUnified).join(''));
    expect(again.files.map((f) => [f.path, f.status, f.binary, f.hunks.length])).toEqual(original.files.map((f) => [f.path, f.status, f.binary, f.hunks.length]));
    expect(diffStats(again)).toEqual(diffStats(original));
  });

  it('builds an added-file diff from content', () => {
    const file = fileDiffFromContent('docs\\new.md', 'a\r\nb');
    expect(file.path).toBe('docs/new.md');
    expect(file.crlf).toBe(true);
    expect(file.hunks[0]!.rows.map((r) => [r.newLine, r.text, r.noNewline ?? false])).toEqual([
      [1, 'a', false],
      [2, 'b', true],
    ]);
    expect(fileDiffFromContent('x.bin', null).binary).toBe(true);
  });
});

describe('paths in walkthroughs', () => {
  it('normalises Windows-style paths', () => {
    expect(normalizeRepoPath('api\\src\\routes\\webhooks.ts')).toBe('api/src/routes/webhooks.ts');
    expect(normalizeRepoPath('./web//src/api.ts')).toBe('web/src/api.ts');
  });

  it('finds files by backslash path and by old path', () => {
    const diff = fixtureDiff();
    expect(findFile(diff, 'api\\src\\routes\\webhooks.ts')?.path).toBe('api/src/routes/webhooks.ts');
    expect(findFile(diff, 'api/src/utils/format.ts')?.path).toBe('api/src/lib/format.ts');
    expect(findFile(diff, 'nope.ts')).toBeUndefined();
  });
});
