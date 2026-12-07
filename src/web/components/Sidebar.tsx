import { ArrowBendUpRightIcon, BookOpenTextIcon, CheckCircleIcon, CircleIcon, GearSixIcon, WarningIcon } from '@phosphor-icons/react';
import { Fragment, useEffect, useRef } from 'react';
import type { Step } from '../../shared/schema';
import type { SessionData, WalkthroughState } from '../../shared/types';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

export interface Page {
  id: string;
  kind: 'overview' | 'step' | 'mechanical' | 'uncovered';
  label: string;
  step?: Step;
}

function StatusIcon({ status }: { status: string | undefined }) {
  if (status === 'understood') return <CheckCircleIcon weight="fill" className="text-positive" aria-label="understood" />;
  if (status === 'skipped') return <ArrowBendUpRightIcon aria-label="skipped" />;
  return <CircleIcon aria-label="not reviewed yet" />;
}

/** Raised and marked at the left for the current page; muted for the rest, like the app header's links. */
const itemClass = (active: boolean, done = false) =>
  cn(
    'flex w-full items-start gap-2 px-2.5 py-1.5 text-left text-xs/snug transition-colors outline-none hover:bg-muted focus-visible:ring-1 focus-visible:ring-ring/50 [&>svg]:mt-px [&>svg]:size-4 [&>svg]:shrink-0',
    active ? 'bg-muted font-medium text-foreground shadow-[inset_2px_0_0_var(--foreground)] dark:bg-foreground/10' : done ? 'text-muted-foreground' : 'text-foreground/85',
    !active && '[&>svg]:text-muted-foreground',
  );

const countBadge = 'h-5 min-w-5 shrink-0 px-1.5 tabular-nums';

export function Sidebar({ session, pages, current, progress, questionCounts, onSelect }: { session: SessionData; pages: Page[]; current: string; progress: WalkthroughState; questionCounts: Map<string, number>; onSelect: (id: string) => void }) {
  const cov = session.coverage;
  const uncoveredCount = cov ? cov.uncovered.length + cov.uncoveredFiles.length : null;
  let lastChapter: string | undefined;
  let stepNumber = 0;
  let firstExtra = true;

  // Keep the current page in sight as the keyboard moves through the outline: scroll only when it is out of view,
  // and bring a chapter's heading along with its first step.
  const nav = useRef<HTMLElement>(null);
  const placed = useRef(false);
  useEffect(() => {
    const list = nav.current;
    const item = list?.querySelector<HTMLElement>('[aria-current="step"]')?.closest('li');
    if (!list || !item) return;
    const prev = item.previousElementSibling as HTMLElement | null;
    const origin = list.getBoundingClientRect().top - list.scrollTop;
    const top = (prev?.dataset.chapter !== undefined ? prev : item).getBoundingClientRect().top - origin;
    const bottom = item.getBoundingClientRect().bottom - origin;
    const margin = 24;
    let to: number | null = null;
    if (top - margin < list.scrollTop) to = top - margin;
    else if (bottom + margin > list.scrollTop + list.clientHeight) to = bottom + margin - list.clientHeight;
    if (to !== null) list.scrollTo({ top: Math.max(0, to), behavior: placed.current ? 'smooth' : 'instant' });
    placed.current = true;
  }, [current]);

  return (
    <nav ref={nav} className="w-72 shrink-0 overflow-y-auto border-r bg-background px-2 pt-3 pb-6 max-[1100px]:w-60" aria-label="Outline" data-testid="outline">
      <ol className="grid gap-px">
        {pages.map((p) => {
          const active = p.id === current;
          if (p.kind === 'step') {
            const step = p.step!;
            stepNumber++;
            const chapterHead =
              step.chapter !== lastChapter && step.chapter ? <li data-chapter="" className="mx-2.5 mt-4 mb-1 text-[0.6875rem] font-medium tracking-wider text-muted-foreground uppercase">{step.chapter}</li> : null;
            lastChapter = step.chapter;
            const status = progress.steps[step.id];
            const questions = questionCounts.get(step.id) ?? 0;
            return (
              <Fragment key={p.id}>
                {chapterHead}
                <li>
                  <button type="button" className={itemClass(active, status !== undefined)} aria-current={active ? 'step' : undefined} onClick={() => onSelect(p.id)} data-testid={`outline-${step.id}`}>
                    <StatusIcon status={status} />
                    <span className="min-w-0 flex-1">
                      <span className="text-muted-foreground tabular-nums">{stepNumber}.</span> {step.title}
                    </span>
                    {questions > 0 ? (
                      <Badge variant="secondary" className={countBadge} title={`${questions} question${questions === 1 ? '' : 's'}`}>
                        {questions}
                      </Badge>
                    ) : null}
                  </button>
                </li>
              </Fragment>
            );
          }
          const extra =
            p.kind === 'uncovered' ? (
              uncoveredCount === null ? (
                <Badge variant="outline" className={cn(countBadge, 'border-warning/50 text-warning')}>
                  ?
                </Badge>
              ) : uncoveredCount > 0 ? (
                <Badge variant="destructive" className={countBadge} data-testid="uncovered-count">
                  {uncoveredCount}
                </Badge>
              ) : (
                <Badge variant="outline" className={cn(countBadge, 'border-positive/40 text-positive')} data-testid="uncovered-count">
                  0
                </Badge>
              )
            ) : p.kind === 'mechanical' ? (
              <Badge variant="secondary" className={countBadge}>
                {session.walkthrough!.mechanical.length}
              </Badge>
            ) : null;
          const separated = p.kind !== 'overview' && firstExtra;
          if (p.kind !== 'overview') firstExtra = false;
          const Icon = p.kind === 'overview' ? BookOpenTextIcon : p.kind === 'mechanical' ? GearSixIcon : WarningIcon;
          return (
            <li key={p.id} className={cn(separated && 'mt-3 border-t pt-3', p.kind === 'overview' && 'mb-1')}>
              <button type="button" className={itemClass(active)} aria-current={active ? 'step' : undefined} onClick={() => onSelect(p.id)} data-testid={`outline-${p.id}`}>
                <Icon />
                <span className="min-w-0 flex-1">{p.label}</span>
                {extra}
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
