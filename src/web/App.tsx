import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { JournalEntry } from '../shared/journal';
import type { QaMessage, SessionData, StepStatus, WalkthroughState } from '../shared/types';
import { askQuestion, clearTokenCache, fetchSession, isExport, persistState, subscribe } from './api';
import { HistoryPanel } from './components/HistoryPanel';
import { MechanicalPage, OverviewPage, ProblemScreen, StepPage, UncoveredPage } from './components/Pages';
import { QaDrawer } from './components/QaDrawer';
import type { Page } from './components/Sidebar';
import { Sidebar } from './components/Sidebar';

type Theme = 'light' | 'dark';

function initialTheme(): Theme {
  try {
    const saved = localStorage.getItem('crh-theme');
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // ignore
  }
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

const KEYS: Array<[string, string]> = [
  ['j  or  →', 'Next'],
  ['k  or  ←', 'Back'],
  ['u', 'Mark understood and go on'],
  ['s', 'Skip this step for now'],
  ['?', 'Ask a question about this step'],
  ['o', 'Show or hide the outline'],
  ['h', 'Request & history'],
  ['Esc', 'Close a panel'],
];

export function App() {
  const [session, setSession] = useState<SessionData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  const load = useCallback((reload = false) => {
    fetchSession(reload)
      .then((s) => {
        setSession(s);
        setError(null);
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
  }, []);

  useEffect(() => load(), [load]);

  useEffect(
    () =>
      subscribe({
        onQa: (message) =>
          setSession((s) => {
            if (!s) return s;
            const exists = s.qa.messages.some((m) => m.id === message.id);
            const messages = exists ? s.qa.messages.map((m) => (m.id === message.id ? message : m)) : [...s.qa.messages, message];
            return { ...s, qa: { ...s.qa, messages } };
          }),
        onReload: () => {
          clearTokenCache();
          setVersion((v) => v + 1);
          load();
        },
      }),
    [load],
  );

  if (error) {
    return (
      <main className="problem">
        <h1>Cannot reach the review server</h1>
        <p>{error}</p>
        <p>
          Start it again with <code>crh view</code> and open the exact URL it prints (it contains a one-time token).
        </p>
      </main>
    );
  }
  if (!session) return <main className="problem">Loading…</main>;
  if (!session.walkthrough) return <ProblemScreen session={session} />;
  return <Review key={session.walkthrough.meta.head.sha} session={session} setSession={setSession} version={version} />;
}

function Review({ session, setSession, version }: { session: SessionData; setSession: (fn: (s: SessionData | null) => SessionData | null) => void; version: number }) {
  const wt = session.walkthrough!;
  const pages = useMemo<Page[]>(() => {
    const list: Page[] = [{ id: 'overview', kind: 'overview', label: 'Overview' }];
    for (const step of wt.steps) list.push({ id: step.id, kind: 'step', label: step.title, step });
    if (wt.mechanical.length > 0) list.push({ id: 'mechanical', kind: 'mechanical', label: 'Mechanical changes' });
    list.push({ id: 'uncovered', kind: 'uncovered', label: 'Uncovered changes' });
    return list;
  }, [wt]);

  const [progress, setProgress] = useState<WalkthroughState>(session.state);
  const [current, setCurrent] = useState<string>(() => (session.state.current && pages.some((p) => p.id === session.state.current) ? session.state.current : 'overview'));
  const [outline, setOutline] = useState(true);
  const [panel, setPanel] = useState<'none' | 'qa' | 'history' | 'keys'>('none');
  const [highlight, setHighlight] = useState<string | null>(null);
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const main = useRef<HTMLDivElement>(null);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem('crh-theme', theme);
    } catch {
      // ignore
    }
  }, [theme]);

  const index = Math.max(0, pages.findIndex((p) => p.id === current));
  const page = pages[index]!;
  const step = page.kind === 'step' ? page.step! : null;

  // Save progress shortly after it changes; it is keyed by the head SHA.
  const firstSave = useRef(true);
  const unsaved = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (firstSave.current) {
      firstSave.current = false;
      return;
    }
    const save = (flush = false) => {
      unsaved.current = null;
      void persistState(wt.meta.head.sha, { ...progress, current }, flush).catch(() => undefined);
    };
    unsaved.current = () => save(true);
    const timer = setTimeout(save, 250);
    return () => clearTimeout(timer);
  }, [progress, current, wt.meta.head.sha]);

  // A reload or a closed tab inside the 250 ms above must not lose the position.
  useEffect(() => {
    const flush = () => unsaved.current?.();
    window.addEventListener('pagehide', flush);
    return () => window.removeEventListener('pagehide', flush);
  }, []);

  const go = useCallback(
    (id: string) => {
      setCurrent(id);
      main.current?.scrollTo({ top: 0 });
    },
    [],
  );
  const move = useCallback(
    (delta: number) => {
      const next = pages[Math.min(pages.length - 1, Math.max(0, index + delta))]!;
      go(next.id);
    },
    [pages, index, go],
  );
  const mark = useCallback(
    (status: StepStatus) => {
      if (!step) return;
      setProgress((p) => ({ ...p, steps: { ...p.steps, [step.id]: status } }));
      move(1);
    },
    [step, move],
  );
  const clearMark = useCallback(() => {
    if (!step) return;
    setProgress((p) => {
      const steps = { ...p.steps };
      delete steps[step.id];
      return { ...p, steps };
    });
  }, [step]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing = target && (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT' || target.isContentEditable);
      if (e.key === 'Escape') {
        setPanel('none');
        (document.activeElement as HTMLElement | null)?.blur();
        return;
      }
      if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
      switch (e.key) {
        case 'j':
        case 'ArrowRight':
          move(1);
          break;
        case 'k':
        case 'ArrowLeft':
          move(-1);
          break;
        case 's':
          mark('skipped');
          break;
        case 'u':
          mark('understood');
          break;
        case 'o':
          setOutline((v) => !v);
          break;
        case 'h':
          setHighlight(null);
          setPanel((p) => (p === 'history' ? 'none' : 'history'));
          break;
        case '?':
          if (!isExport) setPanel('qa');
          break;
        default:
          return;
      }
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [move, mark]);

  const journalEntries = useMemo(() => new Map<string, JournalEntry>((session.journal?.entries ?? []).map((e) => [e.id, e])), [session.journal]);
  const questionCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const m of session.qa.messages) counts.set(m.stepId, (counts.get(m.stepId) ?? 0) + 1);
    return counts;
  }, [session.qa.messages]);

  const total = wt.steps.length;
  const understood = wt.steps.filter((s) => progress.steps[s.id] === 'understood').length;
  const skipped = wt.steps.filter((s) => progress.steps[s.id] === 'skipped').length;
  const uncovered = session.coverage ? session.coverage.uncovered.length + session.coverage.uncoveredFiles.length : 0;

  const ask = async (question: string) => {
    if (!step) return;
    const message: QaMessage = await askQuestion(step.id, question);
    setSession((s) => (s && !s.qa.messages.some((m) => m.id === message.id) ? { ...s, qa: { ...s.qa, messages: [...s.qa.messages, message] } } : s));
  };

  const status = step ? progress.steps[step.id] : undefined;

  return (
    <div className={`app ${outline ? 'with-outline' : ''}`}>
      <header className="topbar">
        <button type="button" className="ghost" onClick={() => setOutline((v) => !v)} aria-pressed={outline} title="Show or hide the outline (o)" data-testid="toggle-outline">
          ☰ Outline <kbd>o</kbd>
        </button>
        <div className="title">
          <strong>{wt.meta.title ?? session.repoName}</strong>
          {session.readOnly ? <span className="pill">read-only export</span> : null}
        </div>
        <div className="progress" title={`${understood} understood, ${skipped} skipped, ${total - understood - skipped} to go`} data-testid="progress">
          <div className="bar" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={understood}>
            <span className="bar-done" style={{ width: `${(understood / total) * 100}%` }} />
            <span className="bar-skip" style={{ width: `${(skipped / total) * 100}%` }} />
          </div>
          <span className="progress-text" data-testid="progress-text">
            {understood}/{total} understood{skipped ? ` · ${skipped} skipped` : ''}
          </span>
        </div>
        {uncovered > 0 ? (
          <button type="button" className="pill pill-bad" onClick={() => go('uncovered')} data-testid="uncovered-alert">
            ⚠ {uncovered} uncovered
          </button>
        ) : null}
        <button type="button" className="ghost" onClick={() => setPanel(panel === 'history' ? 'none' : 'history')} data-testid="open-history">
          Request &amp; history <kbd>h</kbd>
        </button>
        {!isExport ? (
          <button type="button" className="ghost" onClick={() => setPanel(panel === 'qa' ? 'none' : 'qa')} data-testid="open-qa">
            Ask <kbd>?</kbd>
          </button>
        ) : null}
        <button type="button" className="ghost" onClick={() => setPanel(panel === 'keys' ? 'none' : 'keys')} data-testid="open-keys">
          Keys
        </button>
        <button type="button" className="ghost" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')} title="Switch between light and dark">
          {theme === 'dark' ? '☀' : '☾'}
        </button>
      </header>

      {outline ? <Sidebar session={session} pages={pages} current={page.id} progress={progress} questionCounts={questionCounts} onSelect={go} /> : null}

      <div className="main" ref={main}>
        {page.kind === 'overview' ? <OverviewPage session={session} onOpenHistory={() => setPanel('history')} /> : null}
        {step ? (
          <StepPage
            key={step.id}
            session={session}
            step={step}
            index={wt.steps.indexOf(step)}
            total={total}
            journalEntries={journalEntries}
            version={version}
            onOpenEntry={(id) => {
              setHighlight(id);
              setPanel('history');
            }}
          />
        ) : null}
        {page.kind === 'mechanical' ? <MechanicalPage session={session} version={version} /> : null}
        {page.kind === 'uncovered' ? <UncoveredPage session={session} version={version} /> : null}
      </div>

      <footer className="navbar">
        <button type="button" onClick={() => move(-1)} disabled={index === 0} data-testid="nav-back">
          ← Back <kbd>k</kbd>
        </button>
        <span className="nav-pos">
          {index + 1} / {pages.length}
          {status ? (
            <button type="button" className="link" onClick={clearMark} title="Clear this mark">
              {status === 'understood' ? '✓ understood' : '⤼ skipped'} (undo)
            </button>
          ) : null}
        </span>
        <button type="button" onClick={() => mark('skipped')} disabled={!step} data-testid="nav-skip" title="Come back to this later">
          Skip <kbd>s</kbd>
        </button>
        <button type="button" className="primary" onClick={() => mark('understood')} disabled={!step} data-testid="nav-understood">
          ✓ Understood <kbd>u</kbd>
        </button>
        <button type="button" onClick={() => move(1)} disabled={index === pages.length - 1} data-testid="nav-next">
          Next → <kbd>j</kbd>
        </button>
      </footer>

      {panel === 'history' ? <HistoryPanel session={session} highlight={highlight} onClose={() => setPanel('none')} /> : null}
      {panel === 'qa' && !isExport ? <QaDrawer session={session} step={step} messages={step ? session.qa.messages.filter((m) => m.stepId === step.id) : []} onAsk={ask} onClose={() => setPanel('none')} /> : null}
      {panel === 'keys' ? (
        <aside className="drawer" role="dialog" aria-label="Keyboard shortcuts" data-testid="keys-panel">
          <header className="drawer-head">
            <h2>Keyboard shortcuts</h2>
            <button type="button" onClick={() => setPanel('none')}>
              Close (Esc)
            </button>
          </header>
          <div className="drawer-body">
            <table className="keys">
              <tbody>
                {KEYS.filter(([k]) => !(isExport && k === '?')).map(([k, label]) => (
                  <tr key={k}>
                    <td>
                      <kbd>{k}</kbd>
                    </td>
                    <td>{label}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="muted small">Progress is saved in {isExport ? 'this browser' : '.review/state.json'} and restored when you come back.</p>
          </div>
        </aside>
      ) : null}
    </div>
  );
}
