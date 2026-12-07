import { ArrowsInSimpleIcon, ArrowsOutSimpleIcon, ArrowUpIcon, CheckIcon, CopyIcon, XIcon } from '@phosphor-icons/react';
import type { KeyboardEvent } from 'react';
import { useEffect, useRef, useState } from 'react';
import { questionForClipboard } from '../../shared/render';
import type { Step } from '../../shared/schema';
import type { QaMessage, SessionData } from '../../shared/types';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Markdown } from './Markdown';
import { Notice } from './Notice';

// Questions about the current step, as a chat window that opens from a
// launcher in the bottom right corner and stays open while you move between
// steps. Each step keeps its own conversation.

const MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = MAC ? '⌘' : 'Ctrl';

const SUGGESTIONS = ['Why was it done this way and not another way?', 'What could break because of this change?', 'How would I test this by hand?'];

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Older or locked-down browsers: fall back to a hidden textarea.
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  }
}

/** The pulsing dot beside the chat's name. */
function LiveDot() {
  return (
    <span className="relative size-2 shrink-0 bg-positive">
      <span className="absolute inset-0 animate-ping bg-positive opacity-60 [animation-duration:2.4s]" />
    </span>
  );
}

export function QaLauncher({ open, onOpen }: { open: boolean; onOpen: () => void }) {
  return (
    <button type="button" className="qa-launcher" data-state={open ? 'open' : 'closed'} aria-haspopup="dialog" aria-expanded={open} onClick={onOpen} data-testid="qa-launcher">
      <LiveDot />
      Ask about this step
      <Kbd className="bg-primary-foreground/15 text-primary-foreground">?</Kbd>
    </button>
  );
}

export function QaChat({
  session,
  step,
  messages,
  open,
  focusSignal,
  onAsk,
  onClose,
}: {
  session: SessionData;
  step: Step | null;
  messages: QaMessage[];
  open: boolean;
  /** Changes each time the chat is opened or asked for; each change moves focus to the text box. */
  focusSignal: number;
  onAsk: (question: string) => Promise<void>;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const fileBridge = session.qa.kind === 'file-bridge';

  useEffect(() => {
    if (!open || !focusSignal) return;
    const timer = setTimeout(() => input.current?.focus({ preventScroll: true }), 60);
    return () => clearTimeout(timer);
  }, [open, focusSignal]);

  // Keep the newest message in view as questions go out and answers stream in.
  const last = messages[messages.length - 1];
  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, last?.answer, last?.status, step?.id]);

  // Escape steps back one level: out of the expanded view first, then closed (by the app).
  useEffect(() => {
    if (!open || !expanded) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setExpanded(false);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, expanded]);

  const send = async (text: string) => {
    const question = text.trim();
    if (!question || !step || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onAsk(question);
      setDraft('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send the question.');
    } finally {
      setBusy(false);
    }
  };

  // Enter sends. Cmd+Enter (Ctrl+Enter elsewhere) or Shift+Enter starts a new line.
  // While an input method is composing (Japanese, Chinese, Korean), Enter confirms the character instead.
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
    if (e.shiftKey) return;
    e.preventDefault();
    if (e.metaKey || e.ctrlKey) {
      const el = e.currentTarget;
      const { selectionStart: start, selectionEnd: end } = el;
      setDraft(`${draft.slice(0, start)}\n${draft.slice(end)}`);
      requestAnimationFrame(() => el.setSelectionRange(start + 1, start + 1));
      return;
    }
    void send(draft);
  };

  const copy = async () => {
    if (!step) return;
    const history = messages.filter((m) => m.status === 'answered').map((m) => ({ question: m.question, answer: m.answer }));
    const ok = await copyText(questionForClipboard({ question: draft.trim() || '(write your question here)', step, diff: session.diff, journal: session.journal, history }));
    setCopied(ok);
    if (!ok) setError('Copying was blocked by the browser.');
    setTimeout(() => setCopied(false), 2500);
  };

  return (
    <>
      {/* Expanded, the page dims behind the chat; a click on it shrinks the chat back to its corner. */}
      <div className="qa-shade" data-state={open && expanded ? 'open' : 'closed'} onClick={() => setExpanded(false)} />
      <section className="qa-popup" data-state={open ? 'open' : 'closed'} data-expanded={expanded ? '' : undefined} inert={!open} role="dialog" aria-label="Questions about this step" data-testid="qa-drawer">
        <header className="flex shrink-0 items-center gap-3 border-b px-4 py-2.5">
          <div className="min-w-0 flex-1">
            <h2 className="flex items-center gap-2.5 text-sm font-semibold tracking-tight">
              <LiveDot />
              Ask about this step
            </h2>
            {step ? <p className="mt-0.5 truncate pl-[1.125rem] text-xs text-muted-foreground">{step.title}</p> : null}
          </div>
          <div className="-mr-1.5 flex shrink-0 items-center gap-0.5">
            <Button variant="ghost" size="icon-sm" onClick={() => setExpanded((v) => !v)} aria-label={expanded ? 'Shrink the chat' : 'Expand the chat'} title={expanded ? 'Shrink' : 'Expand'} className="max-sm:hidden">
              {expanded ? <ArrowsInSimpleIcon /> : <ArrowsOutSimpleIcon />}
            </Button>
            <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label="Close" title="Close (Esc)">
              <XIcon />
            </Button>
          </div>
        </header>

        <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <div className="qa-column flex min-h-full flex-col px-4 py-4">
            {!step ? (
              <p className="m-auto max-w-xs text-center text-muted-foreground">Open a step to ask a question about it.</p>
            ) : messages.length === 0 ? (
              <>
                <div className="flex flex-1 flex-col justify-center py-4">
                  <p className="text-base font-semibold tracking-tight">What would you like to know?</p>
                  <p className="mt-1.5 text-muted-foreground">
                    The step&apos;s explanation, its code and the related journal entries go along with your question.{' '}
                    {fileBridge ? 'Your own coding agent answers it through files in .review/, so no API key is needed.' : `Answers stream from the "${session.qa.provider}" provider you configured.`}
                  </p>
                </div>
                {/* Keyed so the rows animate in again for each step. */}
                <div className="flex flex-col gap-1.5" key={step.id}>
                  {SUGGESTIONS.map((s, i) => (
                    <button
                      key={s}
                      type="button"
                      disabled={busy}
                      onClick={() => void send(s)}
                      className="group flex w-full animate-in items-center gap-2.5 border px-3 py-2 text-left text-xs fade-in-0 slide-in-from-bottom-2 transition-colors fill-mode-backwards hover:border-input hover:bg-muted disabled:pointer-events-none"
                      style={{ animationDelay: `${60 + i * 50}ms` }}
                    >
                      <span className="min-w-0 flex-1">{s}</span>
                      <ArrowUpIcon className="size-3.5 shrink-0 rotate-45 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
                    </button>
                  ))}
                </div>
              </>
            ) : (
              <div className="grid gap-5">
                {messages.map((m) => (
                  <div key={m.id} className="grid gap-2" data-testid="qa-item">
                    <p className="ml-10 justify-self-end bg-muted px-3 py-2 whitespace-pre-wrap">{m.question}</p>
                    {m.status === 'answered' || m.status === 'streaming' ? (
                      <div data-testid="qa-answer">
                        <Markdown text={m.answer || '…'} />
                        <p className="mt-1.5 text-xs text-muted-foreground">{m.status === 'streaming' ? 'answering…' : `answered by ${m.provider}`}</p>
                      </div>
                    ) : m.status === 'error' ? (
                      <>
                        {m.answer ? <Markdown text={m.answer} /> : null}
                        <Notice tone="error" className="mb-0" data-testid="qa-error">
                          {m.error ?? 'The provider failed.'}
                        </Notice>
                      </>
                    ) : (
                      <Notice className="mb-0" data-testid="qa-pending">
                        <strong className="font-medium">Waiting for your agent.</strong> The question was saved as <code>.review/questions/{m.id}.md</code>. In your agent (Antigravity, Claude Code, …) say: <em>&quot;answer the pending review questions&quot;</em>. The answer appears here as soon as <code>.review/answers/{m.id}.md</code> is written.
                      </Notice>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {step ? (
          <div className="qa-column w-full shrink-0 px-3 pb-3">
            {error ? <Notice tone="error" className="mb-2">{error}</Notice> : null}
            <form
              className="flex flex-col border border-input bg-card transition-colors focus-within:border-ring"
              onSubmit={(e) => {
                e.preventDefault();
                void send(draft);
              }}
            >
              <textarea
                ref={input}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={onKeyDown}
                placeholder="Ask about this step…"
                rows={1}
                aria-label="Your question"
                className="field-sizing-content max-h-48 min-h-12 resize-none bg-transparent px-3 pt-3 pb-1 outline-none placeholder:text-muted-foreground/60"
                data-testid="qa-input"
              />
              <div className="flex items-center gap-2 px-2 pt-1 pb-2">
                <p className="flex-1 pl-1 text-[0.75rem] text-muted-foreground max-sm:hidden">
                  Enter to send · {MOD} Enter for a new line
                </p>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button type="button" variant="ghost" size="icon-sm" className="ml-auto" onClick={() => void copy()} aria-label="Copy question with context" data-testid="qa-copy">
                      {copied ? <CheckIcon /> : <CopyIcon />}
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="top">{copied ? 'Copied' : 'Copy the question with the step, its code and journal excerpts, to paste into any chat'}</TooltipContent>
                </Tooltip>
                <Button type="submit" size="icon-sm" disabled={busy || draft.trim() === ''} aria-label={fileBridge ? 'Save question for my agent' : `Ask ${session.qa.provider}`} title={fileBridge ? 'Save question for my agent' : `Ask ${session.qa.provider}`} data-testid="qa-ask">
                  <ArrowUpIcon weight="bold" />
                </Button>
              </div>
            </form>
          </div>
        ) : null}
      </section>
    </>
  );
}
