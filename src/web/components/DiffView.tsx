import type { CSSProperties } from 'react';
import { useEffect, useState } from 'react';
import type { DiffRow, FileDiff, Side } from '../../shared/diff';
import { hunkHeader } from '../../shared/diff';
import type { ContextLine, FileTokens, Tok } from '../../shared/types';
import { fetchContext, fetchTokens, isExport } from '../api';
import type { Segment } from '../segments';
import { CONTEXT_ROWS } from '../segments';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

const EXPAND_LINES = 20;

function useFileTokens(path: string, version: number): FileTokens | null {
  const [tokens, setTokens] = useState<FileTokens | null>(null);
  useEffect(() => {
    let live = true;
    setTokens(null);
    void fetchTokens(path).then((t) => {
      if (live) setTokens(t);
    });
    return () => {
      live = false;
    };
  }, [path, version]);
  return tokens;
}

function Code({ text, tokens }: { text: string; tokens: Tok[] | undefined }) {
  if (!tokens) return <>{text === '' ? ' ' : text}</>;
  return (
    <>
      {tokens.map((t, i) => (
        <span key={i} style={{ '--l': t[1], '--d': t[2] } as CSSProperties}>
          {t[0]}
        </span>
      ))}
    </>
  );
}

function Row({ kind, oldLine, newLine, text, tokens, dim, noNewline }: { kind: 'context' | 'add' | 'del'; oldLine: number | null; newLine: number | null; text: string; tokens: Tok[] | undefined; dim: boolean; noNewline?: boolean }) {
  return (
    <tr className={`row ${kind}${dim ? ' dim' : ''}`}>
      <td className="num">{oldLine ?? ''}</td>
      <td className="num">{newLine ?? ''}</td>
      <td className="mark" aria-label={kind === 'add' ? 'added' : kind === 'del' ? 'removed' : undefined}>
        {kind === 'add' ? '+' : kind === 'del' ? '-' : ''}
      </td>
      <td className="code">
        <Code text={text} tokens={tokens} />
        {noNewline ? <span className="text-muted-foreground" title="No newline at end of file"> ⏎̸</span> : null}
      </td>
    </tr>
  );
}

function rowTokens(row: DiffRow, tokens: FileTokens | null): Tok[] | undefined {
  if (!tokens) return undefined;
  return row.kind === 'del' ? tokens.old[row.oldLine!] : tokens.new[row.newLine!];
}

function ExpandRow({ label, onClick, busy }: { label: string; onClick: () => void; busy?: boolean }) {
  return (
    <tr className="expand bg-muted/60">
      <td colSpan={4} className="px-3! font-sans">
        <Button variant="link" size="xs" className="h-6 px-0 text-muted-foreground hover:text-foreground" onClick={onClick} disabled={busy}>
          {busy ? 'Loading…' : label}
        </Button>
      </td>
    </tr>
  );
}

function HunkSegment({ file, segment, tokens }: { file: FileDiff; segment: Segment; tokens: FileTokens | null }) {
  const hunk = file.hunks[segment.hunkIndex]!;
  const [revealAbove, setRevealAbove] = useState(false);
  const [revealBelow, setRevealBelow] = useState(false);
  const [above, setAbove] = useState<ContextLine[]>([]);
  const [below, setBelow] = useState<ContextLine[]>([]);
  const [aboveDone, setAboveDone] = useState(false);
  const [belowDone, setBelowDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const from = revealAbove ? segment.lo : Math.max(segment.lo, segment.start - CONTEXT_ROWS);
  const to = revealBelow ? segment.hi : Math.min(segment.hi, segment.end + CONTEXT_ROWS);
  const hiddenAbove = from - segment.lo;
  const hiddenBelow = segment.hi - to;

  // Lines outside the hunk come from the full file, when it is available locally.
  const side: Side = file.newPath !== null ? 'new' : 'old';
  const hunkTop = side === 'new' ? hunk.newStart : hunk.oldStart;
  const hunkBottom = hunkTop + (side === 'new' ? hunk.newLines : hunk.oldLines) - 1;
  const wholeFile = file.status === 'added' || file.status === 'deleted';
  const canFetch = !isExport && !wholeFile && note === null;
  const atHunkTop = from === 0;
  const atHunkBottom = to === hunk.rows.length - 1;
  const topLine = above[0]?.line ?? hunkTop;
  const bottomLine = below[below.length - 1]?.line ?? hunkBottom;

  const load = async (direction: 'above' | 'below') => {
    setBusy(true);
    try {
      if (direction === 'above') {
        const res = await fetchContext(file.path, side, Math.max(1, topLine - EXPAND_LINES), topLine - 1);
        setAbove((prev) => [...res.lines, ...prev]);
        if (res.lines.length === 0 || res.lines[0]!.line <= 1) setAboveDone(true);
      } else {
        const res = await fetchContext(file.path, side, bottomLine + 1, bottomLine + EXPAND_LINES);
        setBelow((prev) => [...prev, ...res.lines]);
        if (res.lines.length < EXPAND_LINES || bottomLine + res.lines.length >= res.totalLines) setBelowDone(true);
      }
    } catch (err) {
      setNote(err instanceof Error ? err.message : 'Could not load more lines.');
    } finally {
      setBusy(false);
    }
  };

  const contextRow = (l: ContextLine) => (
    <Row key={`ctx-${l.line}`} kind={l.changed ? (side === 'new' ? 'add' : 'del') : 'context'} oldLine={side === 'old' ? l.line : null} newLine={side === 'new' ? l.line : null} text={l.text} tokens={l.tokens} dim />
  );

  return (
    <tbody className="group/hunk">
      <tr className="hunk-head">
        <td colSpan={4} className="border-y bg-muted/60 px-3! py-1 text-xs text-muted-foreground group-first/hunk:border-t-0">
          <span className="hunk-range">{hunkHeader(hunk)}</span>
          {hunk.section ? <span className="ml-3 text-foreground">{hunk.section}</span> : null}
        </td>
      </tr>
      {hiddenAbove > 0 ? <ExpandRow label={`↑ Show ${hiddenAbove} more line${hiddenAbove === 1 ? '' : 's'} of this hunk`} onClick={() => setRevealAbove(true)} /> : null}
      {hiddenAbove === 0 && atHunkTop && canFetch && !aboveDone && topLine > 1 ? <ExpandRow label={`↑ Show ${EXPAND_LINES} lines above`} onClick={() => void load('above')} busy={busy} /> : null}
      {atHunkTop ? above.map(contextRow) : null}
      {hunk.rows.slice(from, to + 1).map((row, i) => {
        const idx = from + i;
        return <Row key={idx} kind={row.kind} oldLine={row.oldLine} newLine={row.newLine} text={row.text} tokens={rowTokens(row, tokens)} dim={idx < segment.start || idx > segment.end} noNewline={row.noNewline} />;
      })}
      {atHunkBottom ? below.map(contextRow) : null}
      {hiddenBelow > 0 ? <ExpandRow label={`↓ Show ${hiddenBelow} more line${hiddenBelow === 1 ? '' : 's'} of this hunk`} onClick={() => setRevealBelow(true)} /> : null}
      {hiddenBelow === 0 && atHunkBottom && canFetch && !belowDone ? <ExpandRow label={`↓ Show ${EXPAND_LINES} lines below`} onClick={() => void load('below')} busy={busy} /> : null}
      {note ? (
        <tr className="expand-note">
          <td colSpan={4} className="bg-muted/60 px-3! py-1 font-sans text-xs text-muted-foreground">
            {note}
          </td>
        </tr>
      ) : null}
    </tbody>
  );
}

const STATUS_LABEL: Record<FileDiff['status'], string> = { added: 'new file', deleted: 'deleted', modified: 'modified', renamed: 'renamed', copied: 'copied' };

const STATUS_CLASS: Partial<Record<FileDiff['status'], string>> = { added: 'border-positive/40 text-positive', deleted: 'border-negative/40 text-negative' };

export function DiffFile({ file, segments, version = 0, className }: { file: FileDiff; segments: Segment[]; version?: number; className?: string }) {
  const tokens = useFileTokens(file.path, version);
  return (
    <section className={cn('mb-4 overflow-hidden bg-card ring-1 ring-foreground/10', className)} data-testid="diff-file">
      <header className="flex flex-wrap items-center gap-2 border-b bg-muted/40 px-3 py-1.5">
        <span className="font-mono text-[0.8125rem] font-medium break-all">{file.path}</span>
        <Badge variant="outline" className={cn('h-5 text-[0.75rem] text-muted-foreground', STATUS_CLASS[file.status])}>
          {STATUS_LABEL[file.status]}
        </Badge>
        {file.status === 'renamed' || file.status === 'copied' ? <span className="font-mono text-[0.75rem] text-muted-foreground">from {file.oldPath}</span> : null}
        {file.crlf ? (
          <Badge variant="outline" className="h-5 text-[0.75rem] text-muted-foreground" title="Changed lines use CRLF line endings">
            CRLF
          </Badge>
        ) : null}
      </header>
      {file.binary ? <p className="px-3 py-3 text-muted-foreground">Binary file: no text to show.</p> : null}
      {!file.binary && file.hunks.length === 0 ? <p className="px-3 py-3 text-muted-foreground">No content changes (rename or file mode change only).</p> : null}
      {segments.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="diff">
            {segments.map((s) => (
              <HunkSegment key={`${s.hunkIndex}-${s.start}-${version}`} file={file} segment={s} tokens={tokens} />
            ))}
          </table>
        </div>
      ) : null}
    </section>
  );
}
