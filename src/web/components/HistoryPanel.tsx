import { useEffect, useRef } from 'react';
import type { JournalEntry, JournalEntryType } from '../../shared/journal';
import type { SessionData } from '../../shared/types';
import { Badge } from '@/components/ui/badge';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { cn } from '@/lib/utils';
import { Markdown } from './Markdown';
import { Notice } from './Notice';

const sectionTitle = 'mt-6 mb-2 text-[0.6875rem] font-medium tracking-wider text-muted-foreground uppercase';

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
    <div ref={ref} className={cn('mb-2 bg-card px-3 py-2.5 ring-1 ring-foreground/10', highlighted && 'ring-2 ring-foreground')} id={`journal-${entry.id}`}>
      <p className="mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
        <Badge variant="outline" className="font-mono">
          {entry.id}
        </Badge>
        <strong className="font-medium">{entry.title}</strong>
        {entry.timestamp ? <span className="text-muted-foreground">· {entry.timestamp}</span> : null}
      </p>
      <Markdown text={entry.body} />
    </div>
  );
}

export function HistoryPanel({ session, highlight, onClose }: { session: SessionData; highlight: string | null; onClose: () => void }) {
  const wt = session.walkthrough!;
  const journal = session.journal;
  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent aria-describedby={undefined} className="w-full sm:max-w-2xl" data-testid="history-panel">
        <SheetHeader className="border-b">
          <SheetTitle>Request &amp; history</SheetTitle>
        </SheetHeader>
        <div className="flex-1 overflow-y-auto p-4 [&>section:first-child>h3]:mt-0">
          <section>
            <h3 className={sectionTitle}>Summary</h3>
            <Markdown text={wt.meta.request.summary} />
            {wt.meta.request.evolution.length > 0 ? (
              <ol className="mt-2 list-decimal pl-5">
                {wt.meta.request.evolution.map((e, i) => (
                  <li key={i}>
                    {e.when ? <span className="text-muted-foreground">{e.when} · </span> : null}
                    {e.change}
                    {e.trigger ? <span className="text-muted-foreground"> (trigger: {e.trigger})</span> : null}
                  </li>
                ))}
              </ol>
            ) : null}
            <p className="mt-2 text-xs text-muted-foreground">Summary written by the walkthrough generator. The journal below is the author&apos;s own record.</p>
          </section>
          {!journal ? (
            <Notice tone="warn" className="mt-4">
              There is no <code>.review/journal.md</code>, so there is no first-hand record of the request or of the decisions made. Every &quot;why&quot; in this walkthrough is inferred from the code.
            </Notice>
          ) : (
            SECTIONS.map((s) => {
              const entries = journal.entries.filter((e) => e.type === s.type);
              if (entries.length === 0 && s.empty === '') return null;
              return (
                <section key={s.type}>
                  <h3 className={sectionTitle}>{s.title}</h3>
                  {entries.length === 0 ? <p className="text-muted-foreground">{s.empty}</p> : entries.map((e) => <Entry key={e.id} entry={e} highlighted={e.id === highlight} />)}
                </section>
              );
            })
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
