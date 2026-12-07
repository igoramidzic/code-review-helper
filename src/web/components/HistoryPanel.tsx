import { useEffect, useRef } from 'react';
import type { JournalEntry, JournalEntryType } from '../../shared/journal';
import type { SessionData } from '../../shared/types';
import { Markdown } from './Markdown';

const SECTIONS: Array<{ type: JournalEntryType; title: string; empty: string }> = [
  { type: 'request', title: 'Original request', empty: 'The journal does not record the original request.' },
  { type: 'change', title: 'How the request changed', empty: 'No changes of scope or direction were recorded.' },
  { type: 'decision', title: 'Decisions', empty: 'No decisions were recorded.' },
  { type: 'dead-end', title: 'Dead ends', empty: 'No abandoned approaches were recorded.' },
  { type: 'risk', title: 'Risks, shortcuts and TODOs', empty: 'None recorded.' },
  { type: 'map', title: 'Intent map', empty: 'No map of goals to files was recorded.' },
  { type: 'note', title: 'Other notes', empty: '' },
];

function Entry({ entry, highlighted }: { entry: JournalEntry; highlighted: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (highlighted) ref.current?.scrollIntoView({ block: 'center' });
  }, [highlighted]);
  return (
    <div ref={ref} className={`entry ${highlighted ? 'entry-hl' : ''}`} id={`journal-${entry.id}`}>
      <p className="entry-head">
        <span className="chip static">{entry.id}</span> <strong>{entry.title}</strong>
        {entry.timestamp ? <span className="muted"> · {entry.timestamp}</span> : null}
      </p>
      <Markdown text={entry.body} />
    </div>
  );
}

export function HistoryPanel({ session, highlight, onClose }: { session: SessionData; highlight: string | null; onClose: () => void }) {
  const wt = session.walkthrough!;
  const journal = session.journal;
  return (
    <aside className="drawer drawer-wide" role="dialog" aria-label="Request and history" data-testid="history-panel">
      <header className="drawer-head">
        <h2>Request &amp; history</h2>
        <button type="button" onClick={onClose} aria-label="Close">
          Close (Esc)
        </button>
      </header>
      <div className="drawer-body">
        <section>
          <h3>Summary</h3>
          <Markdown text={wt.meta.request.summary} />
          {wt.meta.request.evolution.length > 0 ? (
            <ol className="timeline">
              {wt.meta.request.evolution.map((e, i) => (
                <li key={i}>
                  {e.when ? <span className="muted">{e.when} · </span> : null}
                  {e.change}
                  {e.trigger ? <span className="muted"> (trigger: {e.trigger})</span> : null}
                </li>
              ))}
            </ol>
          ) : null}
          <p className="muted small">Summary written by the walkthrough generator. The journal below is the author&apos;s own record.</p>
        </section>
        {!journal ? (
          <div className="notice warn">
            There is no <code>.review/journal.md</code>, so there is no first-hand record of the request or of the decisions made. Every &quot;why&quot; in this walkthrough is inferred from the code.
          </div>
        ) : (
          SECTIONS.map((s) => {
            const entries = journal.entries.filter((e) => e.type === s.type);
            if (entries.length === 0 && s.empty === '') return null;
            return (
              <section key={s.type}>
                <h3>{s.title}</h3>
                {entries.length === 0 ? <p className="muted">{s.empty}</p> : entries.map((e) => <Entry key={e.id} entry={e} highlighted={e.id === highlight} />)}
              </section>
            );
          })
        )}
      </div>
    </aside>
  );
}
