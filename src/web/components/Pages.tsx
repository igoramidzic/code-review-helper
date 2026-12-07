import { describeRegion } from '../../shared/coverage';
import type { JournalEntry } from '../../shared/journal';
import type { Step } from '../../shared/schema';
import type { SessionData } from '../../shared/types';
import type { RangeLike } from '../segments';
import { segmentsForRanges, wholeFileSegments } from '../segments';
import { DiffFile } from './DiffView';
import { Markdown } from './Markdown';

export function ProvenanceBadge({ provenance }: { provenance: Step['provenance'] }) {
  return provenance === 'journal' ? (
    <span className="badge badge-journal" data-testid="provenance" title="The reason was written down by the agent that made the change, in .review/journal.md, at the time it made it.">
      ● Recorded intent
    </span>
  ) : (
    <span className="badge badge-inferred" data-testid="provenance" title="No recorded reason was found. This explanation was reconstructed from the code by the walkthrough generator and may be wrong.">
      ◌ Inferred from code
    </span>
  );
}

function CodeFor({ session, ranges, version }: { session: SessionData; ranges: RangeLike[]; version: number }) {
  if (!session.diff) {
    return (
      <div className="notice warn">
        <strong>The diff could not be loaded.</strong> {session.diffError}
        <ul>
          {ranges.map((r, i) => (
            <li key={i}>
              <code>{r.file}</code> {r.side} lines {r.startLine}-{r.endLine}
            </li>
          ))}
        </ul>
      </div>
    );
  }
  const { groups, missing } = segmentsForRanges(session.diff, ranges);
  return (
    <>
      {missing.length > 0 ? (
        <div className="notice error">
          <strong>These ranges do not match the diff:</strong>
          <ul>
            {missing.map((r, i) => (
              <li key={i}>
                <code>{r.file}</code> {r.side} lines {r.startLine}-{r.endLine}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {groups.map((g) => (
        <DiffFile key={g.file.path} file={g.file} segments={g.segments} version={version} />
      ))}
    </>
  );
}

export function StepPage({ session, step, index, total, journalEntries, onOpenEntry, version }: { session: SessionData; step: Step; index: number; total: number; journalEntries: Map<string, JournalEntry>; onOpenEntry: (id: string) => void; version: number }) {
  return (
    <article className="page step-page" data-testid="step-page">
      <header className="page-head">
        <p className="eyebrow">
          Step {index + 1} of {total}
          {step.chapter ? ` · ${step.chapter}` : ''}
        </p>
        <h1 data-testid="step-title">{step.title}</h1>
      </header>
      <div className="step-columns">
        <div className="narrative">
          <section>
            <h2>
              Why <ProvenanceBadge provenance={step.provenance} />
            </h2>
            <Markdown text={step.why} />
            {step.journalRefs.length > 0 ? (
              <p className="refs">
                Journal:{' '}
                {step.journalRefs.map((ref) => (
                  <button key={ref} type="button" className="chip" onClick={() => onOpenEntry(ref)} title={journalEntries.get(ref)?.title ?? 'Open in Request & history'}>
                    {ref}
                    {journalEntries.get(ref)?.title ? ` · ${journalEntries.get(ref)!.title}` : ''}
                  </button>
                ))}
              </p>
            ) : null}
          </section>
          <section>
            <h2>How</h2>
            <Markdown text={step.how} />
          </section>
          {step.contextNotes.length > 0 ? (
            <section>
              <h2>Context notes</h2>
              <dl className="notes">
                {step.contextNotes.map((n, i) => (
                  <div key={i}>
                    <dt>{n.topic}</dt>
                    <dd>
                      <Markdown text={n.note} />
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ) : null}
          {step.reviewFocus.length > 0 ? (
            <section className="focus">
              <h2>Review focus</h2>
              <ul>
                {step.reviewFocus.map((f, i) => (
                  <li key={i}>
                    <Markdown text={f} />
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
        <div className="code-pane">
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
    <article className="page prose-page" data-testid="overview-page">
      <header className="page-head">
        <p className="eyebrow">Overview</p>
        <h1>{wt.meta.title ?? `Changes in ${session.repoName}`}</h1>
      </header>
      {cs?.stale ? <div className="notice warn">{cs.stale}</div> : null}
      {session.diffError ? (
        <div className="notice error">
          <strong>The diff could not be loaded, so coverage is unknown.</strong> {session.diffError}
        </div>
      ) : null}
      <section>
        <h2>The story</h2>
        <Markdown text={wt.overview.story} />
      </section>
      <section>
        <h2>Why this reading order</h2>
        <Markdown text={wt.overview.readingOrder} />
      </section>
      <section>
        <h2>The request</h2>
        <Markdown text={wt.meta.request.summary} />
        <p>
          <button type="button" className="link" onClick={onOpenHistory}>
            Open Request &amp; history (h)
          </button>
        </p>
      </section>
      <section>
        <h2>About this walkthrough</h2>
        <dl className="facts">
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
          <div key={i} className="notice warn">
            {w}
          </div>
        ))}
      </section>
      <p className="hint">
        Press <kbd>j</kbd> or <kbd>→</kbd> to start.
      </p>
    </article>
  );
}

export function MechanicalPage({ session, version }: { session: SessionData; version: number }) {
  const wt = session.walkthrough!;
  return (
    <article className="page prose-page" data-testid="mechanical-page">
      <header className="page-head">
        <p className="eyebrow">Not part of the story</p>
        <h1>Mechanical changes</h1>
      </header>
      <p>The generator judged that these changes need no explanation. Open any of them to check.</p>
      {wt.mechanical.map((m, i) => {
        const file = session.diff?.files.find((f) => f.path === m.file || f.oldPath === m.file);
        const ranges = m.ranges?.map((r) => ({ ...r, file: m.file }));
        const segments = file ? (ranges && session.diff ? (segmentsForRanges(session.diff, ranges).groups[0]?.segments ?? []) : wholeFileSegments(file)) : [];
        return (
          <details key={i} className="mechanical">
            <summary>
              <code>{m.file}</code>
              {m.ranges ? <span className="muted"> ({m.ranges.map((r) => `${r.side} ${r.startLine}-${r.endLine}`).join(', ')})</span> : null}
              <span className="reason">{m.reason}</span>
            </summary>
            {file ? <DiffFile file={file} segments={segments} version={version} /> : <p className="notice error">This file is not in the diff.</p>}
          </details>
        );
      })}
    </article>
  );
}

export function UncoveredPage({ session, version }: { session: SessionData; version: number }) {
  const cov = session.coverage;
  if (!cov || !session.diff) {
    return (
      <article className="page prose-page" data-testid="uncovered-page">
        <header className="page-head">
          <p className="eyebrow">Coverage</p>
          <h1>Uncovered changes</h1>
        </header>
        <div className="notice error">
          <strong>Coverage could not be checked</strong> because the diff is not available. {session.diffError}
        </div>
      </article>
    );
  }
  const errors = cov.issues.filter((i) => i.severity === 'error');
  const warnings = cov.issues.filter((i) => i.severity === 'warning');
  const clean = cov.uncovered.length === 0 && cov.uncoveredFiles.length === 0;
  return (
    <article className="page prose-page" data-testid="uncovered-page">
      <header className="page-head">
        <p className="eyebrow">Coverage</p>
        <h1>Uncovered changes</h1>
      </header>
      {clean ? (
        <div className="notice ok" data-testid="coverage-ok">
          <strong>Nothing is hidden.</strong> All {cov.stats.changedLines} changed lines in {cov.stats.files} files are either explained in a step ({cov.stats.stepLines}) or listed as mechanical ({cov.stats.mechanicalLines}). This is checked against the real diff, not against what the walkthrough claims.
        </div>
      ) : (
        <div className="notice error" data-testid="coverage-bad">
          <strong>
            {cov.stats.uncoveredLines} changed line{cov.stats.uncoveredLines === 1 ? '' : 's'}
            {cov.uncoveredFiles.length ? ` and ${cov.uncoveredFiles.length} file${cov.uncoveredFiles.length === 1 ? '' : 's'}` : ''} are not covered by any step.
          </strong>{' '}
          The walkthrough does not mention the changes below. Review them here.
        </div>
      )}
      {errors.length > 0 ? (
        <section>
          <h2>Walkthrough errors</h2>
          <ul className="issues">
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
          <h2>Files with no line changes</h2>
          <ul className="issues">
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
            <p className="muted">{describeRegion(u)}</p>
            <DiffFile file={file} segments={[{ hunkIndex: u.hunkIndex, start: u.rowStart, end: u.rowEnd, lo: 0, hi: rows - 1 }]} version={version} />
          </section>
        );
      })}
      {warnings.length > 0 ? (
        <section>
          <h2>Warnings</h2>
          <ul className="issues">
            {warnings.map((w, i) => (
              <li key={i}>
                <code>{w.where}</code> {w.message}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </article>
  );
}

export function ProblemScreen({ session }: { session: SessionData }) {
  return (
    <main className="problem" data-testid="problem-screen">
      <h1>No walkthrough to show yet</h1>
      <ul className="issues">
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
