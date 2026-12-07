import { Fragment } from 'react';
import type { Step } from '../../shared/schema';
import type { SessionData, WalkthroughState } from '../../shared/types';

export interface Page {
  id: string;
  kind: 'overview' | 'step' | 'mechanical' | 'uncovered';
  label: string;
  step?: Step;
}

function statusIcon(status: string | undefined): { icon: string; label: string } {
  if (status === 'understood') return { icon: '✓', label: 'understood' };
  if (status === 'skipped') return { icon: '⤼', label: 'skipped' };
  return { icon: '○', label: 'not reviewed yet' };
}

export function Sidebar({ session, pages, current, progress, questionCounts, onSelect }: { session: SessionData; pages: Page[]; current: string; progress: WalkthroughState; questionCounts: Map<string, number>; onSelect: (id: string) => void }) {
  const cov = session.coverage;
  const uncoveredCount = cov ? cov.uncovered.length + cov.uncoveredFiles.length : null;
  let lastChapter: string | undefined;
  let stepNumber = 0;
  return (
    <nav className="sidebar" aria-label="Outline" data-testid="outline">
      <ol>
        {pages.map((p) => {
          const active = p.id === current;
          if (p.kind === 'step') {
            const step = p.step!;
            stepNumber++;
            const chapterHead = step.chapter !== lastChapter && step.chapter ? <li className="chapter">{step.chapter}</li> : null;
            lastChapter = step.chapter;
            const st = statusIcon(progress.steps[step.id]);
            const questions = questionCounts.get(step.id) ?? 0;
            return (
              <Fragment key={p.id}>
                {chapterHead}
                <li>
                  <button type="button" className={`outline-item ${active ? 'active' : ''} st-${progress.steps[step.id] ?? 'todo'}`} aria-current={active ? 'step' : undefined} onClick={() => onSelect(p.id)} data-testid={`outline-${step.id}`}>
                    <span className="st" title={st.label} aria-label={st.label}>
                      {st.icon}
                    </span>
                    <span className="outline-label">
                      {stepNumber}. {step.title}
                    </span>
                    {questions > 0 ? (
                      <span className="q-count" title={`${questions} question${questions === 1 ? '' : 's'}`}>
                        {questions}
                      </span>
                    ) : null}
                  </button>
                </li>
              </Fragment>
            );
          }
          const extra =
            p.kind === 'uncovered' ? (
              uncoveredCount === null ? (
                <span className="pill pill-warn">?</span>
              ) : uncoveredCount > 0 ? (
                <span className="pill pill-bad" data-testid="uncovered-count">
                  {uncoveredCount}
                </span>
              ) : (
                <span className="pill pill-ok" data-testid="uncovered-count">
                  0
                </span>
              )
            ) : p.kind === 'mechanical' ? (
              <span className="pill">{session.walkthrough!.mechanical.length}</span>
            ) : null;
          return (
            <li key={p.id} className={p.kind === 'overview' ? '' : 'outline-extra'}>
              <button type="button" className={`outline-item ${active ? 'active' : ''}`} aria-current={active ? 'step' : undefined} onClick={() => onSelect(p.id)} data-testid={`outline-${p.id}`}>
                <span className="st">{p.kind === 'overview' ? '◆' : p.kind === 'mechanical' ? '⚙' : '⚠'}</span>
                <span className="outline-label">{p.label}</span>
                {extra}
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
