import { useEffect, useRef, useState } from 'react';
import { questionForClipboard } from '../../shared/render';
import type { Step } from '../../shared/schema';
import type { QaMessage, SessionData } from '../../shared/types';
import { Markdown } from './Markdown';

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
    <aside className="drawer" role="dialog" aria-label="Questions about this step" data-testid="qa-drawer">
      <header className="drawer-head">
        <h2>Questions</h2>
        <button type="button" onClick={onClose} aria-label="Close">
          Close (Esc)
        </button>
      </header>
      {!step ? (
        <div className="drawer-body">
          <p className="muted">Open a step to ask a question about it.</p>
        </div>
      ) : (
        <>
          <div className="drawer-body">
            <p className="muted small">
              About: <strong>{step.title}</strong>
            </p>
            {messages.length === 0 ? <p className="muted">No questions on this step yet. The step&apos;s explanation, its code and the related journal entries are sent along with your question.</p> : null}
            {messages.map((m) => (
              <div key={m.id} className="qa-item" data-testid="qa-item">
                <p className="qa-q">{m.question}</p>
                {m.status === 'answered' || m.status === 'streaming' ? (
                  <div className="qa-a" data-testid="qa-answer">
                    <Markdown text={m.answer || '…'} />
                    {m.status === 'streaming' ? <p className="muted small">answering…</p> : <p className="muted small">answered by {m.provider}</p>}
                  </div>
                ) : m.status === 'error' ? (
                  <>
                    {m.answer ? (
                      <div className="qa-a">
                        <Markdown text={m.answer} />
                      </div>
                    ) : null}
                    <div className="notice error" data-testid="qa-error">
                      {m.error ?? 'The provider failed.'}
                    </div>
                  </>
                ) : (
                  <div className="notice info" data-testid="qa-pending">
                    <strong>Waiting for your agent.</strong> The question was saved as <code>.review/questions/{m.id}.md</code>. In your agent (Antigravity, Claude Code, …) say: <em>&quot;answer the pending review questions&quot;</em>. The answer appears here as soon as <code>.review/answers/{m.id}.md</code> is written.
                  </div>
                )}
              </div>
            ))}
          </div>
          <footer className="drawer-foot">
            <textarea
              ref={input}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void submit();
              }}
              placeholder="Ask about this step…"
              rows={3}
              data-testid="qa-input"
            />
            {error ? <p className="notice error">{error}</p> : null}
            <div className="drawer-actions">
              <button type="button" className="primary" onClick={() => void submit()} disabled={busy || draft.trim() === ''} data-testid="qa-ask">
                {fileBridge ? 'Save question for my agent' : `Ask ${session.qa.provider}`} <kbd>Ctrl+Enter</kbd>
              </button>
              <button type="button" onClick={() => void copy()} data-testid="qa-copy" title="Copies the question with the step, its code and journal excerpts, ready to paste into any chat">
                {copied ? 'Copied ✓' : 'Copy question with context'}
              </button>
            </div>
            <p className="muted small">{fileBridge ? 'No API key needed: questions are answered by your own agent through files in .review/.' : `Answers stream from the "${session.qa.provider}" provider you configured.`}</p>
          </footer>
        </>
      )}
    </aside>
  );
}
