import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { relativePosix, safeJoin, toPosix } from '../src/core/paths';

describe('safeJoin', () => {
  it('joins repository paths under a Windows root', () => {
    expect(safeJoin('C:\\Users\\rev\\repo', 'api/src/app.ts', path.win32)).toBe('C:\\Users\\rev\\repo\\api\\src\\app.ts');
    expect(safeJoin('C:\\Users\\rev\\repo', 'api\\src\\app.ts', path.win32)).toBe('C:\\Users\\rev\\repo\\api\\src\\app.ts');
    expect(safeJoin('\\\\fileserver\\share\\repo', 'a/b.txt', path.win32)).toBe('\\\\fileserver\\share\\repo\\a\\b.txt');
  });

  it('joins under a POSIX root', () => {
    expect(safeJoin('/home/rev/repo', './api//src/app.ts', path.posix)).toBe('/home/rev/repo/api/src/app.ts');
  });

  it.each([
    ['../secrets.txt'],
    ['a/../../secrets.txt'],
    ['..\\..\\Windows\\win.ini'],
    ['/etc/passwd'],
    ['C:\\Windows\\win.ini'],
    ['c:/Windows/win.ini'],
    ['\\\\server\\share\\x'],
    [''],
    ['.'],
    ['a\0b'],
  ])('refuses %j', (rel) => {
    expect(safeJoin('C:\\Users\\rev\\repo', rel, path.win32)).toBeNull();
    expect(safeJoin('/home/rev/repo', rel, path.posix)).toBeNull();
  });
});

describe('path conversion', () => {
  it('converts backslashes', () => {
    expect(toPosix('api\\src\\app.ts')).toBe('api/src/app.ts');
  });

  it('makes repository-relative POSIX paths from Windows absolute paths', () => {
    expect(relativePosix('C:\\repo', 'C:\\repo\\reviews\\mr-12.diff', path.win32)).toBe('reviews/mr-12.diff');
    expect(relativePosix('C:\\repo', 'mr.diff', path.win32)).toBe('mr.diff');
    expect(relativePosix('C:\\repo', 'D:\\downloads\\mr.diff', path.win32)).toBeNull();
    expect(relativePosix('/repo', '/tmp/mr.diff', path.posix)).toBeNull();
  });
});
