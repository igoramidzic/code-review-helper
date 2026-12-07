import { useEffect, useRef, useState } from 'react';
import { questionForClipboard } from '../../shared/render';
import type { Step } from '../../shared/schema';
import type { QaMessage, SessionData } from '../../shared/types';
import { CheckIcon, CopyIcon, PaperPlaneRightIcon } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Textarea } from '@/components/ui/textarea';
import { Markdown } from './Markdown';
import { Notice } from './Notice';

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

export function QaDrawer({ session, step, messages, onAsk, onClose }: { session: SessionData; step: Step | null; messages: QaMessage[]; onAsk: (question: string) => Promise<void>; onClose: () => void }) {
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const fileBridge = session.qa.kind === 'file-bridge';

  useEffect(() => {
    input.current?.focus();
  }, [step?.id]);

  // Radix would focus the first button; the question box is where to start.
  const focusInput = (e: Event) => {
    e.preventDefault();
    input.current?.focus();
  };

  const submit = async () => {
    const question = draft.trim();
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

  const copy = async () => {
    if (!step) return;
    const history = messages.filter((m) => m.status === 'answered').map((m) => ({ question: m.question, answer: m.answer }));
    const ok = await copyText(questionForClipboard({ question: draft.trim() || '(write your question here)', step, diff: session.diff, journal: session.journal, history }));
    setCopied(ok);
    if (!ok) setError('Copying was blocked by the browser.');
    setTimeout(() => setCopied(false), 2500);
  };

  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="w-full sm:max-w-md" onOpenAutoFocus={focusInput} data-testid="qa-drawer">
        <SheetHeader className="border-b">
          <SheetTitle>Questions</SheetTitle>
          <SheetDescription>{step ? <>About: <span className="font-medium text-foreground">{step.title}</span></> : 'Open a step to ask a question about it.'}</SheetDescription>
        </SheetHeader>
        {step ? (
          <>
            <div className="flex-1 overflow-y-auto p-4">
              {messages.length === 0 ? <p className="text-muted-foreground">No questions on this step yet. The step&apos;s explanation, its code and the related journal entries are sent along with your question.</p> : null}
              {messages.map((m) => (
                <div key={m.id} className="mb-4" data-testid="qa-item">
                  <p className="mb-1.5 ml-8 bg-muted px-3 py-2 whitespace-pre-wrap">{m.question}</p>
                  {m.status === 'answered' || m.status === 'streaming' ? (
                    <div className="mr-8 bg-card px-3 py-2 ring-1 ring-foreground/10" data-testid="qa-answer">
                      <Markdown text={m.answer || '…'} />
                      <p className="mt-1.5 text-xs text-muted-foreground">{m.status === 'streaming' ? 'answering…' : `answered by ${m.provider}`}</p>
                    </div>
                  ) : m.status === 'error' ? (
                    <>
                      {m.answer ? (
                        <div className="mr-8 mb-1.5 bg-card px-3 py-2 ring-1 ring-foreground/10">
                          <Markdown text={m.answer} />
                        </div>
                      ) : null}
                      <Notice tone="error" data-testid="qa-error">
                        {m.error ?? 'The provider failed.'}
                      </Notice>
                    </>
                  ) : (
                    <Notice data-testid="qa-pending">
                      <strong className="font-medium">Waiting for your agent.</strong> The question was saved as <code>.review/questions/{m.id}.md</code>. In your agent (Antigravity, Claude Code, …) say: <em>&quot;answer the pending review questions&quot;</em>. The answer appears here as soon as <code>.review/answers/{m.id}.md</code> is written.
                    </Notice>
                  )}
                </div>
              ))}
            </div>
            <SheetFooter className="border-t">
              <Textarea
                ref={input}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void submit();
                }}
                placeholder="Ask about this step…"
                rows={3}
                className="field-sizing-fixed resize-y"
                data-testid="qa-input"
              />
              {error ? <Notice tone="error">{error}</Notice> : null}
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => void submit()} disabled={busy || draft.trim() === ''} data-testid="qa-ask">
                  <PaperPlaneRightIcon data-icon="inline-start" />
                  {fileBridge ? 'Save question for my agent' : `Ask ${session.qa.provider}`} <Kbd className="bg-primary-foreground/15 text-primary-foreground">Ctrl+Enter</Kbd>
                </Button>
                <Button variant="outline" onClick={() => void copy()} data-testid="qa-copy" title="Copies the question with the step, its code and journal excerpts, ready to paste into any chat">
                  {copied ? <CheckIcon data-icon="inline-start" /> : <CopyIcon data-icon="inline-start" />}
                  {copied ? 'Copied' : 'Copy question with context'}
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">{fileBridge ? 'No API key needed: questions are answered by your own agent through files in .review/.' : `Answers stream from the "${session.qa.provider}" provider you configured.`}</p>
            </SheetFooter>
          </>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}
