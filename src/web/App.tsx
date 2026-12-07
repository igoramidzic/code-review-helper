import { ArrowBendUpRightIcon, ArrowCounterClockwiseIcon, ArrowLeftIcon, ArrowRightIcon, ChatCircleIcon, CheckIcon, ClockCounterClockwiseIcon, KeyboardIcon, MoonIcon, SidebarSimpleIcon, SunIcon, WarningIcon } from '@phosphor-icons/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { JournalEntry } from '../shared/journal';
import type { QaMessage, SessionData, StepStatus, WalkthroughState } from '../shared/types';
import { askQuestion, clearTokenCache, fetchSession, isExport, persistState, subscribe } from './api';
import { HistoryPanel } from './components/HistoryPanel';
import { MechanicalPage, OverviewPage, ProblemScreen, StepPage, UncoveredPage } from './components/Pages';
import { QaChat, QaLauncher } from './components/QaChat';
import type { Page } from './components/Sidebar';
import { Sidebar } from './components/Sidebar';
import { Notice } from './components/Notice';
import { Badge } from './components/ui/badge';
import { Button } from './components/ui/button';
import { Kbd, KbdGroup } from './components/ui/kbd';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from './components/ui/sheet';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './components/ui/tooltip';
import { cn } from './lib/utils';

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
  ['u', 'Mark understood and go on (again to undo)'],
  ['s', 'Skip this step for now (again to undo)'],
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
      <main className="mx-auto max-w-2xl px-6 py-[8vh]">
        <h1 className="mb-3 text-xl font-semibold tracking-tight">Cannot reach the review server</h1>
        <Notice tone="error">{error}</Notice>
        <p className="mt-3">
          Start it again with <code>crh view</code> and open the exact URL it prints (it contains a one-time token).
        </p>
      </main>
    );
  }
  if (!session) return <main className="mx-auto max-w-2xl px-6 py-[8vh] text-muted-foreground">Loading…</main>;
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
  const [panel, setPanel] = useState<'none' | 'history' | 'keys'>('none');
  // The questions chat sits beside the page rather than over it, so it can stay open while moving between steps.
  const [chatOpen, setChatOpen] = useState(false);
  const [chatFocus, setChatFocus] = useState(0);
  const openChat = useCallback(() => {
    setChatOpen(true);
    setChatFocus((n) => n + 1);
  }, []);
  const [highlight, setHighlight] = useState<string | null>(null);
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const main = useRef<HTMLDivElement>(null);
  const panelRef = useRef(panel);
  panelRef.current = panel;

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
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

  // Where navigation is heading: a page change lands a frame later, after the transition's snapshot, so quick repeated
  // presses must count from here rather than from the page still on screen.
  const target = useRef(page.id);
  const navCount = useRef(0);
  // Moving between pages scrolls the old page up and out and the new one in from below, or the other way when going back.
  const go = useCallback(
    (id: string) => {
      const to = pages.findIndex((p) => p.id === id);
      const from = Math.max(0, pages.findIndex((p) => p.id === target.current));
      target.current = id;
      const show = () => {
        setCurrent(id);
        main.current?.scrollTo({ top: 0 });
      };
      const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      if (to === from || reduced || !document.startViewTransition) {
        show();
        return;
      }
      const nav = (navCount.current += 1);
      document.documentElement.dataset.nav = to > from ? 'forward' : 'back';
      const transition = document.startViewTransition(() => flushSync(show));
      // A quick second move starts its own transition before this one ends; leave its direction alone.
      void transition.finished.finally(() => {
        if (navCount.current === nav) delete document.documentElement.dataset.nav;
      });
    },
    [pages],
  );
  const move = useCallback(
    (delta: number) => {
      const from = Math.max(0, pages.findIndex((p) => p.id === target.current));
      const next = pages[Math.min(pages.length - 1, Math.max(0, from + delta))]!;
      go(next.id);
    },
    [pages, go],
  );
  // Marking a step moves on; marking it the same way again undoes the mark and stays.
  const mark = useCallback(
    (status: StepStatus) => {
      if (!step) return;
      if (progress.steps[step.id] === status) {
        setProgress((p) => {
          const steps = { ...p.steps };
          delete steps[step.id];
          return { ...p, steps };
        });
        return;
      }
      setProgress((p) => ({ ...p, steps: { ...p.steps, [step.id]: status } }));
      move(1);
    },
    [step, move, progress.steps],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing = target && (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT' || target.isContentEditable);
      if (e.key === 'Escape') {
        // One level at a time: an open sheet first, then the chat.
        if (panelRef.current !== 'none') setPanel('none');
        else setChatOpen(false);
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
          if (!isExport) openChat();
          break;
        default:
          return;
      }
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [move, mark, openChat]);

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
    <TooltipProvider>
      <div className="grid h-full grid-rows-[auto_1fr_auto]">
        <header className="z-20 flex h-12 shrink-0 items-center gap-1 border-b bg-background/90 px-3 backdrop-blur supports-[backdrop-filter]:bg-background/75 sm:gap-2">
          <Button variant="ghost" size="sm" onClick={() => setOutline((v) => !v)} aria-pressed={outline} title="Show or hide the outline (o)" data-testid="toggle-outline" className={cn(outline ? 'text-foreground' : 'text-muted-foreground')}>
            <SidebarSimpleIcon data-icon="inline-start" />
            <span className="sr-only xl:not-sr-only">Outline</span> <Kbd className="hidden xl:inline-flex">o</Kbd>
          </Button>
          <div className="mr-auto flex min-w-0 items-center gap-2 pl-1">
            <strong className="truncate text-sm font-semibold tracking-tight">{wt.meta.title ?? session.repoName}</strong>
            {session.readOnly ? <Badge variant="outline">read-only export</Badge> : null}
          </div>
          <div className="hidden items-center gap-2 md:flex" title={`${understood} understood, ${skipped} skipped, ${total - understood - skipped} to go`} data-testid="progress">
            <div className="flex h-1.5 w-36 overflow-hidden bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={understood}>
              <span className="bg-positive transition-all" style={{ width: `${(understood / total) * 100}%` }} />
              <span className="bg-muted-foreground/40 transition-all" style={{ width: `${(skipped / total) * 100}%` }} />
            </div>
            <span className="text-xs whitespace-nowrap text-muted-foreground tabular-nums" data-testid="progress-text">
              {understood}/{total} understood{skipped ? ` · ${skipped} skipped` : ''}
            </span>
          </div>
          {uncovered > 0 ? (
            <Button variant="destructive" size="sm" onClick={() => go('uncovered')} data-testid="uncovered-alert">
              <WarningIcon data-icon="inline-start" />
              {uncovered} uncovered
            </Button>
          ) : null}
          <Button variant="ghost" size="sm" onClick={() => setPanel(panel === 'history' ? 'none' : 'history')} data-testid="open-history">
            <ClockCounterClockwiseIcon data-icon="inline-start" />
            <span className="sr-only xl:not-sr-only">Request &amp; history</span> <Kbd className="hidden xl:inline-flex">h</Kbd>
          </Button>
          {!isExport ? (
            <Button variant="ghost" size="sm" onClick={() => (chatOpen ? setChatOpen(false) : openChat())} aria-pressed={chatOpen} data-testid="open-qa">
              <ChatCircleIcon data-icon="inline-start" />
              <span className="sr-only xl:not-sr-only">Ask</span> <Kbd className="hidden xl:inline-flex">?</Kbd>
            </Button>
          ) : null}
          <Button variant="ghost" size="sm" onClick={() => setPanel(panel === 'keys' ? 'none' : 'keys')} data-testid="open-keys">
            <KeyboardIcon data-icon="inline-start" />
            <span className="sr-only xl:not-sr-only">Keys</span>
          </Button>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon-sm" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')} aria-label="Switch between light and dark">
                {theme === 'dark' ? <SunIcon /> : <MoonIcon />}
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">{theme === 'dark' ? 'Light mode' : 'Dark mode'}</TooltipContent>
          </Tooltip>
        </header>

        <div className="flex min-h-0">
          {outline ? <Sidebar session={session} pages={pages} current={page.id} progress={progress} questionCounts={questionCounts} onSelect={go} /> : null}

          <div className="page-view min-w-0 flex-1 overflow-y-auto" ref={main}>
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
        </div>

        <footer className="flex items-center gap-2 border-t bg-background px-4 py-2">
          <Button variant="outline" onClick={() => move(-1)} disabled={index === 0} data-testid="nav-back">
            <ArrowLeftIcon data-icon="inline-start" />
            Back <Kbd>k</Kbd>
          </Button>
          <span className="mr-auto ml-2 flex items-center gap-3 text-xs text-muted-foreground tabular-nums">
            {index + 1} / {pages.length}
            {status ? (
              <Badge variant="outline" className={cn(status === 'understood' ? 'border-positive/40 text-positive' : 'text-muted-foreground')} data-testid="nav-status">
                {status === 'understood' ? <CheckIcon /> : <ArrowBendUpRightIcon />}
                {status}
              </Badge>
            ) : null}
          </span>
          {status === 'skipped' ? (
            <Button variant="outline" onClick={() => mark('skipped')} data-testid="nav-skip" title="Clear the skip mark">
              <ArrowCounterClockwiseIcon data-icon="inline-start" />
              Undo skip <Kbd>s</Kbd>
            </Button>
          ) : (
            <Button variant="outline" onClick={() => mark('skipped')} disabled={!step} data-testid="nav-skip" title="Come back to this later">
              Skip <Kbd>s</Kbd>
            </Button>
          )}
          {status === 'understood' ? (
            <Button variant="outline" onClick={() => mark('understood')} data-testid="nav-understood" title="Mark this step as not understood yet">
              <ArrowCounterClockwiseIcon data-icon="inline-start" />
              Undo understood <Kbd>u</Kbd>
            </Button>
          ) : (
            <Button onClick={() => mark('understood')} disabled={!step} data-testid="nav-understood">
              <CheckIcon data-icon="inline-start" />
              Understood <Kbd className="bg-primary-foreground/15 text-primary-foreground">u</Kbd>
            </Button>
          )}
          <Button variant="outline" onClick={() => move(1)} disabled={index === pages.length - 1} data-testid="nav-next">
            Next <Kbd>j</Kbd>
            <ArrowRightIcon data-icon="inline-end" />
          </Button>
        </footer>

        {panel === 'history' ? <HistoryPanel session={session} highlight={highlight} onClose={() => setPanel('none')} /> : null}
        {!isExport ? (
          <>
            {step ? <QaLauncher open={chatOpen} onOpen={openChat} /> : null}
            <QaChat session={session} step={step} messages={step ? session.qa.messages.filter((m) => m.stepId === step.id) : []} open={chatOpen} focusSignal={chatFocus} onAsk={ask} onClose={() => setChatOpen(false)} />
          </>
        ) : null}
        {panel === 'keys' ? (
          <Sheet open onOpenChange={(open) => !open && setPanel('none')}>
            <SheetContent aria-describedby={undefined} data-testid="keys-panel">
              <SheetHeader className="border-b">
                <SheetTitle>Keyboard shortcuts</SheetTitle>
              </SheetHeader>
              <div className="flex-1 overflow-y-auto p-4">
                <table className="w-full">
                  <tbody>
                    {KEYS.filter(([k]) => !(isExport && k === '?')).map(([k, label]) => (
                      <tr key={k} className="border-b last:border-0">
                        <td className="py-2 pr-4 whitespace-nowrap">
                          <KbdGroup>
                            {k.split(/\s+or\s+/).map((key, i) => (
                              <Kbd key={i}>{key}</Kbd>
                            ))}
                          </KbdGroup>
                        </td>
                        <td className="py-2">{label}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="mt-4 text-xs text-muted-foreground">Progress is saved in {isExport ? 'this browser' : '.review/state.json'} and restored when you come back.</p>
              </div>
            </SheetContent>
          </Sheet>
        ) : null}
      </div>
    </TooltipProvider>
  );
}
