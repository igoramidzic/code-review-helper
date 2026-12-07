import { CaretRightIcon, CircleDashedIcon, NotebookIcon } from '@phosphor-icons/react';
import type { ComponentProps, ReactNode } from 'react';
import { describeRegion } from '../../shared/coverage';
import type { JournalEntry } from '../../shared/journal';
import type { Step } from '../../shared/schema';
import type { SessionData } from '../../shared/types';
import type { RangeLike } from '../segments';
import { segmentsForRanges, wholeFileSegments } from '../segments';
import { DiffFile } from './DiffView';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { cn } from '@/lib/utils';
import { Markdown } from './Markdown';
import { Notice } from './Notice';

const card = 'bg-card ring-1 ring-foreground/10';

/** A section heading inside a page: small, uppercase and muted, so the prose leads. */
function SectionTitle({ children }: { children: ReactNode }) {
  return <h2 className="mt-7 mb-2 flex items-center gap-2.5 text-[0.6875rem] font-medium tracking-wider text-muted-foreground uppercase">{children}</h2>;
}

function PageHead({ eyebrow, children, testId }: { eyebrow: ReactNode; children: ReactNode; testId?: string }) {
  return (
    <header className="mb-2 grid gap-1">
      <p className="text-xs text-muted-foreground">{eyebrow}</p>
      <h1 className="text-xl font-semibold tracking-tight" data-testid={testId}>
        {children}
      </h1>
    </header>
  );
}

function Page({ wide = false, className, children, ...props }: { wide?: boolean; className?: string; children: ReactNode } & ComponentProps<'article'>) {
  return (
    <article className={cn('px-6 pt-6 pb-16', !wide && 'max-w-4xl', className)} {...props}>
      {children}
    </article>
  );
}

const issueList = 'list-disc space-y-1.5 pl-5 break-words';

export function ProvenanceBadge({ provenance }: { provenance: Step['provenance'] }) {
  return provenance === 'journal' ? (
    <Badge variant="outline" className="cursor-help border-positive/40 bg-positive/10 tracking-normal text-positive normal-case" data-testid="provenance" title="The reason was written down by the agent that made the change, in .review/journal.md, at the time it made it.">
      <NotebookIcon weight="bold" />
      Recorded intent
    </Badge>
  ) : (
    <Badge variant="outline" className="cursor-help border-dashed border-warning/60 bg-warning/10 tracking-normal text-warning normal-case" data-testid="provenance" title="No recorded reason was found. This explanation was reconstructed from the code by the walkthrough generator and may be wrong.">
      <CircleDashedIcon weight="bold" />
      Inferred from code
    </Badge>
  );
}

function CodeFor({ session, ranges, version }: { session: SessionData; ranges: RangeLike[]; version: number }) {
  if (!session.diff) {
    return (
      <Notice tone="warn">
        <strong className="font-medium">The diff could not be loaded.</strong> {session.diffError}
        <ul>
          {ranges.map((r, i) => (
            <li key={i}>
              <code>{r.file}</code> {r.side} lines {r.startLine}-{r.endLine}
            </li>
          ))}
        </ul>
      </Notice>
    );
  }
  const { groups, missing } = segmentsForRanges(session.diff, ranges);
  return (
    <>
      {missing.length > 0 ? (
        <Notice tone="error">
          <strong className="font-medium">These ranges do not match the diff:</strong>
          <ul>
            {missing.map((r, i) => (
              <li key={i}>
                <code>{r.file}</code> {r.side} lines {r.startLine}-{r.endLine}
              </li>
            ))}
          </ul>
        </Notice>
      ) : null}
      {groups.map((g) => (
        <DiffFile key={g.file.path} file={g.file} segments={g.segments} version={version} />
      ))}
    </>
  );
}

export function StepPage({ session, step, index, total, journalEntries, onOpenEntry, version }: { session: SessionData; step: Step; index: number; total: number; journalEntries: Map<string, JournalEntry>; onOpenEntry: (id: string) => void; version: number }) {
  return (
    // Side by side, the explanation and the code each scroll on their own; stacked, the page scrolls as one.
    <article className="pb-16 min-[1100px]:flex min-[1100px]:h-full min-[1100px]:flex-col min-[1100px]:pb-0" data-testid="step-page">
      <div className="shrink-0 px-6 pt-6 min-[1100px]:border-b min-[1100px]:pb-4">
        <PageHead eyebrow={`Step ${index + 1} of ${total}${step.chapter ? ` · ${step.chapter}` : ''}`} testId="step-title">
          {step.title}
        </PageHead>
      </div>
      <div className="grid min-[1100px]:min-h-0 min-[1100px]:flex-1 min-[1100px]:grid-cols-[minmax(320px,2fr)_minmax(0,3fr)]">
        <div className="min-w-0 px-6 [&>section:first-child>h2]:mt-4 min-[1100px]:overflow-y-auto min-[1100px]:overscroll-contain min-[1100px]:pb-16" data-testid="step-narrative">
          <section>
            <SectionTitle>
              Why <ProvenanceBadge provenance={step.provenance} />
            </SectionTitle>
            <Markdown text={step.why} />
            {step.journalRefs.length > 0 ? (
              <p className="mt-3 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                Journal:
                {step.journalRefs.map((ref) => (
                  <Button key={ref} variant="outline" size="xs" className="h-auto min-h-6 max-w-full min-w-0 shrink items-start justify-start py-0.5 text-left whitespace-normal" onClick={() => onOpenEntry(ref)} title={journalEntries.get(ref)?.title ?? 'Open in Request & history'}>
                    <span className="shrink-0 font-mono">{ref}</span>
                    {journalEntries.get(ref)?.title ? <span className="min-w-0 break-words text-muted-foreground">{journalEntries.get(ref)!.title}</span> : null}
                  </Button>
                ))}
              </p>
            ) : null}
          </section>
          <section>
            <SectionTitle>How</SectionTitle>
            <Markdown text={step.how} />
          </section>
          {step.contextNotes.length > 0 ? (
            <section>
              <SectionTitle>Context notes</SectionTitle>
              <dl className="grid gap-2">
                {step.contextNotes.map((n, i) => (
                  <div key={i} className={cn(card, 'px-3 py-2.5')}>
                    <dt className="font-medium">{n.topic}</dt>
                    <dd className="mt-0.5 text-muted-foreground">
                      <Markdown text={n.note} />
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ) : null}
          {step.reviewFocus.length > 0 ? (
            <section>
              <SectionTitle>Review focus</SectionTitle>
              <ul className="list-disc space-y-1 border-l-2 border-warning bg-warning/10 py-2.5 pr-3 pl-7 [&_.md_p]:mb-0">
                {step.reviewFocus.map((f, i) => (
                  <li key={i}>
                    <Markdown text={f} />
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
        <div className="min-w-0 px-6 pt-4 min-[1100px]:overflow-y-auto min-[1100px]:overscroll-contain min-[1100px]:border-l min-[1100px]:pb-16" data-testid="step-code">
          <CodeFor session={session} ranges={step.anchors} version={version} />
        </div>
      </div>
    </article>
  );
}

export function OverviewPage({ session, onOpenHistory }: { session: SessionData; onOpenHistory: () => void }) {
  const wt = session.walkthrough!;
  const cs = session.changeset;
  const cov = session.coverage;
  return (
    <Page data-testid="overview-page">
      <PageHead eyebrow="Overview">{wt.meta.title ?? `Changes in ${session.repoName}`}</PageHead>
      {cs?.stale ? <Notice tone="warn" className="mt-4">{cs.stale}</Notice> : null}
      {session.diffError ? (
        <Notice tone="error" className="mt-4">
          <strong className="font-medium">The diff could not be loaded, so coverage is unknown.</strong> {session.diffError}
        </Notice>
      ) : null}
      <section>
        <SectionTitle>The story</SectionTitle>
        <Markdown text={wt.overview.story} />
      </section>
      <section>
        <SectionTitle>Why this reading order</SectionTitle>
        <Markdown text={wt.overview.readingOrder} />
      </section>
      <section>
        <SectionTitle>The request</SectionTitle>
        <Markdown text={wt.meta.request.summary} />
        <Button variant="outline" size="sm" className="mt-3" onClick={onOpenHistory}>
          Open Request &amp; history <Kbd>h</Kbd>
        </Button>
      </section>
      <section>
        <SectionTitle>About this walkthrough</SectionTitle>
        <dl className={cn(card, 'grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1.5 px-4 py-3 [&_dd]:break-words [&_dt]:text-muted-foreground')}>
          <dt>Written by</dt>
          <dd>{wt.meta.generator}</dd>
          <dt>Created</dt>
          <dd>{wt.meta.createdAt}</dd>
          <dt>Compares</dt>
          <dd>
            <code>{wt.meta.base.ref ?? wt.meta.base.sha.slice(0, 12)}</code> → <code>{wt.meta.head.ref ?? wt.meta.head.sha.slice(0, 12)}</code>
            {wt.meta.source.mode === 'patch' ? ` (patch file ${wt.meta.source.patchFile})` : wt.meta.source.mode === 'worktree' ? ' (uncommitted changes)' : ''}
          </dd>
          {cov ? (
            <>
              <dt>Size</dt>
              <dd>
                {cov.stats.files} files, {cov.stats.changedLines} changed lines: {cov.stats.stepLines} explained in steps, {cov.stats.mechanicalLines} mechanical, {cov.stats.uncoveredLines} uncovered
              </dd>
            </>
          ) : null}
          {cs && cs.ignored.length > 0 ? (
            <>
              <dt>Not reviewed</dt>
              <dd>
                {cs.ignored.length} file{cs.ignored.length === 1 ? '' : 's'} under <code>.review/</code> (this tool&apos;s own data: {cs.ignored.join(', ')})
              </dd>
            </>
          ) : null}
        </dl>
        {cs?.warnings.map((w, i) => (
          <Notice key={i} tone="warn" className="mt-3">
            {w}
          </Notice>
        ))}
      </section>
      <p className="mt-8 flex items-center gap-1.5 text-muted-foreground">
        Press <Kbd>j</Kbd> or <Kbd>→</Kbd> to start.
      </p>
    </Page>
  );
}

export function MechanicalPage({ session, version }: { session: SessionData; version: number }) {
  const wt = session.walkthrough!;
  return (
    <Page data-testid="mechanical-page">
      <PageHead eyebrow="Not part of the story">Mechanical changes</PageHead>
      <p className="mb-4 text-muted-foreground">The generator judged that these changes need no explanation. Open any of them to check.</p>
      {wt.mechanical.map((m, i) => {
        const file = session.diff?.files.find((f) => f.path === m.file || f.oldPath === m.file);
        const ranges = m.ranges?.map((r) => ({ ...r, file: m.file }));
        const segments = file ? (ranges && session.diff ? (segmentsForRanges(session.diff, ranges).groups[0]?.segments ?? []) : wholeFileSegments(file)) : [];
        return (
          <details key={i} className={cn(card, 'group mb-2')}>
            <summary className="flex cursor-pointer list-none items-start gap-2 px-3 py-2.5 hover:bg-muted/50 [&::-webkit-details-marker]:hidden">
              <CaretRightIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" />
              <span className="min-w-0">
                <span className="font-mono text-[0.8125rem] font-medium break-all">{m.file}</span>
                {m.ranges ? <span className="text-muted-foreground"> ({m.ranges.map((r) => `${r.side} ${r.startLine}-${r.endLine}`).join(', ')})</span> : null}
                <span className="mt-0.5 block text-muted-foreground">{m.reason}</span>
              </span>
            </summary>
            <div className="border-t p-3">{file ? <DiffFile file={file} segments={segments} version={version} className="mb-0" /> : <Notice tone="error" className="mb-0">This file is not in the diff.</Notice>}</div>
          </details>
        );
      })}
    </Page>
  );
}

export function UncoveredPage({ session, version }: { session: SessionData; version: number }) {
  const cov = session.coverage;
  if (!cov || !session.diff) {
    return (
      <Page data-testid="uncovered-page">
        <PageHead eyebrow="Coverage">Uncovered changes</PageHead>
        <Notice tone="error" className="mt-4">
          <strong className="font-medium">Coverage could not be checked</strong> because the diff is not available. {session.diffError}
        </Notice>
      </Page>
    );
  }
  const errors = cov.issues.filter((i) => i.severity === 'error');
  const warnings = cov.issues.filter((i) => i.severity === 'warning');
  const clean = cov.uncovered.length === 0 && cov.uncoveredFiles.length === 0;
  return (
    <Page data-testid="uncovered-page">
      <PageHead eyebrow="Coverage">Uncovered changes</PageHead>
      {clean ? (
        <Notice tone="ok" className="mt-4" data-testid="coverage-ok">
          <strong className="font-medium">Nothing is hidden.</strong> All {cov.stats.changedLines} changed lines in {cov.stats.files} files are either explained in a step ({cov.stats.stepLines}) or listed as mechanical ({cov.stats.mechanicalLines}). This is checked against the real diff, not against what the walkthrough claims.
        </Notice>
      ) : (
        <Notice tone="error" className="mt-4" data-testid="coverage-bad">
          <strong className="font-medium">
            {cov.stats.uncoveredLines} changed line{cov.stats.uncoveredLines === 1 ? '' : 's'}
            {cov.uncoveredFiles.length ? ` and ${cov.uncoveredFiles.length} file${cov.uncoveredFiles.length === 1 ? '' : 's'}` : ''} are not covered by any step.
          </strong>{' '}
          The walkthrough does not mention the changes below. Review them here.
        </Notice>
      )}
      {errors.length > 0 ? (
        <section>
          <SectionTitle>Walkthrough errors</SectionTitle>
          <ul className={issueList}>
            {errors.map((e, i) => (
              <li key={i}>
                <code>{e.where}</code> {e.message}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {cov.uncoveredFiles.length > 0 ? (
        <section>
          <SectionTitle>Files with no line changes</SectionTitle>
          <ul className={issueList}>
            {cov.uncoveredFiles.map((f) => (
              <li key={f.file}>
                <code>{f.file}</code> {f.reason}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {cov.uncovered.map((u, i) => {
        const file = session.diff!.files.find((f) => f.path === u.file)!;
        const rows = file.hunks[u.hunkIndex]!.rows.length;
        return (
          <section key={i} data-testid="uncovered-region">
            <p className="mt-6 mb-2 text-muted-foreground">{describeRegion(u)}</p>
            <DiffFile file={file} segments={[{ hunkIndex: u.hunkIndex, start: u.rowStart, end: u.rowEnd, lo: 0, hi: rows - 1 }]} version={version} />
          </section>
        );
      })}
      {warnings.length > 0 ? (
        <section>
          <SectionTitle>Warnings</SectionTitle>
          <ul className={issueList}>
            {warnings.map((w, i) => (
              <li key={i}>
                <code>{w.where}</code> {w.message}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </Page>
  );
}

export function ProblemScreen({ session }: { session: SessionData }) {
  return (
    <main className="mx-auto max-w-2xl px-6 py-[8vh]" data-testid="problem-screen">
      <h1 className="mb-4 text-xl font-semibold tracking-tight">No walkthrough to show yet</h1>
      <ul className={cn(issueList, 'mb-4')}>
        {session.problems.map((p, i) => (
          <li key={i}>
            <code>{p.path}</code> {p.message}
          </li>
        ))}
      </ul>
      <p>
        Fix the file and this page reloads by itself. <code>crh validate</code> prints the same problems with hints.
      </p>
    </main>
  );
}
