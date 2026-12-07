import { randomBytes } from 'node:crypto';
import type { FSWatcher } from 'node:fs';
import { watch } from 'node:fs';
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Provider } from '../providers';
import { findFile } from '../shared/diff';
import { ANSWER_GUIDANCE, questionContextMarkdown } from '../shared/render';
import type { Step } from '../shared/schema';
import type { QaFile, QaMessage } from '../shared/types';
import { REVIEW_FILES, reviewDir } from './paths';
import type { AskInput, QaService } from './qa';
import type { LoadedReview } from './session';
import { ensureReviewDir, readJson, writeJsonAtomic } from './state';

const ID_RE = /^q-[0-9a-z-]{6,60}$/;
/** Whole changed files are added to a direct provider's prompt up to this many characters. */
const FILE_CONTEXT_CHARS = 60_000;

export function questionsDir(root: string): string {
  return path.join(reviewDir(root), REVIEW_FILES.questions);
}
export function answersDir(root: string): string {
  return path.join(reviewDir(root), REVIEW_FILES.answers);
}

export function newQuestionId(now = new Date()): string {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  return `q-${stamp}-${randomBytes(3).toString('hex')}`;
}

function history(messages: QaMessage[], stepId: string): Array<{ question: string; answer: string }> {
  return messages.filter((m) => m.stepId === stepId && m.status === 'answered' && m.answer.trim() !== '').map((m) => ({ question: m.question, answer: m.answer }));
}

/** The self-contained file a coding agent reads to answer one question. */
export function questionFileText(id: string, input: AskInput, earlier: QaMessage[]): string {
  const { review, step } = input;
  const head = review.walkthrough?.meta.head.sha;
  const where =
    review.changeset?.mode === 'refs' && head
      ? `The change under review ends at commit \`${head}\`. If that commit is not what is checked out, read files with \`git show ${head.slice(0, 12)}:<path>\`.`
      : review.changeset?.mode === 'patch'
        ? 'The change under review is a diff file; the code may not be checked out here, so rely on the excerpt below.'
        : 'The change under review is the uncommitted work in this working tree.';
  return `# Review question ${id}

A reviewer asked the question below while reading a guided walkthrough of a code change. Answer it.

Write your answer, as Markdown, to this file (create the folder if it is missing):

    .review/answers/${id}.md

Write only the answer: no front matter, and do not repeat the question. The reviewer's viewer shows the file as soon as it exists.

- ${ANSWER_GUIDANCE}
- The excerpt below shows only the hunks of this step. Open the files it names when you need more, and \`.review/journal.md\` for the author's recorded reasons. ${where}
- Say which parts of your answer come from the journal and which you inferred from the code.
- Do not change any code. The reviewer asked a question, not for a fix.

## Question

${input.question.trim()}

${questionContextMarkdown({ question: input.question, step, diff: review.changeset?.diff ?? null, journal: review.journal, history: history(earlier, step.id) })}
`;
}

async function fileContext(review: LoadedReview, step: Step): Promise<string> {
  const cs = review.changeset;
  if (!cs) return '';
  const out: string[] = [];
  let budget = FILE_CONTEXT_CHARS;
  for (const name of new Set(step.anchors.map((a) => a.file))) {
    const file = findFile(cs.diff, name);
    if (!file) continue;
    const text = await cs.readFile('new', file).catch(() => null);
    if (text === null || text.length > budget) continue;
    budget -= text.length;
    const numbered = text
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map((l, i) => `${String(i + 1).padStart(4)}  ${l}`)
      .join('\n');
    out.push(`### ${file.path} (whole file after the change)\n\n\`\`\`\n${numbered}\n\`\`\``);
  }
  return out.length ? `## Full files\n\n${out.join('\n\n')}` : '';
}

export const QA_SYSTEM = `You help a reviewer understand one step of a code change. You are given the step's explanation from a guided walkthrough, the diff rows it points at, the author's journal entries for those files when there are any, and sometimes the whole changed files.

${ANSWER_GUIDANCE}

- Refer to code as \`path:line\`.
- Say which parts of your answer come from the journal (the author's recorded reason) and which you inferred from the code.
- If the question reveals a real problem in the change, say so plainly.
- Answer in Markdown. Do not repeat the question.`;

export interface QaServiceOptions {
  root: string;
  /** Null selects the file bridge. */
  provider: Provider | null;
  /** How often the answers folder is re-read as a fallback for file-system events (ms). */
  pollMs?: number;
}

export function createQaService(opts: QaServiceOptions): QaService {
  const { root, provider } = opts;
  const file = path.join(reviewDir(root), REVIEW_FILES.qa);
  const listeners = new Set<(m: QaMessage) => void>();
  let data: QaFile | null = null;
  let writing: Promise<void> = Promise.resolve();
  let watcher: FSWatcher | null = null;
  let timer: NodeJS.Timeout | null = null;
  let scanning = false;
  const running = new Set<AbortController>();

  const load = async (): Promise<QaFile> => {
    if (!data) {
      const read = await readJson<QaFile>(file, { version: 1, walkthroughs: {} });
      data = { version: 1, walkthroughs: read.walkthroughs ?? {} };
      // A direct answer that was still streaming when the last session ended can never finish.
      for (const list of Object.values(data.walkthroughs)) {
        for (const m of list) {
          if (m.status === 'streaming') {
            m.status = 'error';
            m.error = 'The viewer was closed before this answer finished. Ask again.';
          }
        }
      }
    }
    return data;
  };
  const save = (): Promise<void> => {
    writing = writing
      .then(async () => {
        await ensureReviewDir(root);
        await writeJsonAtomic(file, data);
      })
      .catch(() => undefined);
    return writing;
  };
  const emit = (m: QaMessage) => {
    for (const l of listeners) l({ ...m });
  };

  /** Pick up answer files written by an agent. Also notices a later edit of an answer. */
  const scanAnswers = async (): Promise<void> => {
    if (scanning) return;
    scanning = true;
    try {
      let names: string[];
      try {
        names = await readdir(answersDir(root));
      } catch {
        return;
      }
      const all = Object.values((await load()).walkthroughs).flat();
      let changed = false;
      for (const name of names) {
        if (!name.endsWith('.md')) continue;
        const message = all.find((m) => m.id === name.slice(0, -3) && m.provider === 'file-bridge');
        if (!message) continue;
        const answer = (await readFile(path.join(answersDir(root), name), 'utf8').catch(() => '')).trim();
        if (answer === '' || answer === message.answer) continue;
        message.answer = answer;
        message.status = 'answered';
        message.answeredAt = new Date().toISOString();
        delete message.error;
        changed = true;
        emit(message);
      }
      if (changed) await save();
    } finally {
      scanning = false;
    }
  };

  const runDirect = async (p: Provider, message: QaMessage, input: AskInput, earlier: QaMessage[]): Promise<void> => {
    const controller = new AbortController();
    running.add(controller);
    let lastEmit = 0;
    try {
      const context = questionContextMarkdown({ question: input.question, step: input.step, diff: input.review.changeset?.diff ?? null, journal: input.review.journal, history: history(earlier, input.step.id) });
      const files = await fileContext(input.review, input.step);
      const user = [`## Question`, input.question.trim(), context, files].filter(Boolean).join('\n\n');
      for await (const chunk of p.complete({
        system: QA_SYSTEM,
        messages: [{ role: 'user', content: user }],
        maxTokens: 16000,
        signal: controller.signal,
        onRestart: () => {
          message.answer = '';
        },
      })) {
        message.answer += chunk;
        if (Date.now() - lastEmit > 120) {
          lastEmit = Date.now();
          emit(message);
        }
      }
      message.answer = message.answer.trim();
      if (message.answer === '') throw new Error('The provider returned an empty answer.');
      message.status = 'answered';
      message.answeredAt = new Date().toISOString();
    } catch (err) {
      message.status = 'error';
      message.error = (err as Error).message || 'The provider failed.';
    } finally {
      running.delete(controller);
      emit(message);
      await save();
    }
  };

  return {
    info: () => (provider ? { provider: provider.label, kind: 'direct' } : { provider: 'file-bridge', kind: 'file-bridge' }),

    async list(key) {
      return ((await load()).walkthroughs[key] ?? []).map((m) => ({ ...m }));
    },

    async ask(input) {
      const store = await load();
      const list = (store.walkthroughs[input.key] ??= []);
      const earlier = [...list];
      const message: QaMessage = {
        id: newQuestionId(),
        stepId: input.step.id,
        question: input.question.trim(),
        askedAt: new Date().toISOString(),
        status: provider ? 'streaming' : 'pending',
        answer: '',
        provider: provider ? provider.label : 'file-bridge',
      };
      if (!provider) {
        await ensureReviewDir(root);
        await mkdir(questionsDir(root), { recursive: true });
        await mkdir(answersDir(root), { recursive: true });
        await writeFile(path.join(questionsDir(root), `${message.id}.md`), questionFileText(message.id, input, earlier), 'utf8');
      }
      list.push(message);
      await save();
      if (provider) void runDirect(provider, message, input, earlier);
      return { ...message };
    },

    onUpdate(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    start() {
      if (provider) return;
      void (async () => {
        await mkdir(answersDir(root), { recursive: true }).catch(() => undefined);
        try {
          // Events make answers appear at once; the timer below covers file systems where events are unreliable.
          watcher = watch(answersDir(root), () => void scanAnswers());
          watcher.on('error', () => undefined);
        } catch {
          watcher = null;
        }
        timer = setInterval(() => void scanAnswers(), opts.pollMs ?? 2000);
        timer.unref();
        await scanAnswers();
      })();
    },

    stop() {
      watcher?.close();
      watcher = null;
      if (timer) clearInterval(timer);
      timer = null;
      for (const c of running) c.abort();
    },
  };
}

export interface OpenQuestion {
  id: string;
  /** Repository-relative, "/"-separated. */
  file: string;
  answerFile: string;
  askedAt: string;
  question: string;
}

/** Question files that have no answer file yet, oldest first. Works without a running viewer. */
export async function listOpenQuestions(root: string): Promise<OpenQuestion[]> {
  let names: string[];
  try {
    names = await readdir(questionsDir(root));
  } catch {
    return [];
  }
  const out: OpenQuestion[] = [];
  for (const name of names.sort()) {
    const id = name.replace(/\.md$/, '');
    if (!name.endsWith('.md') || !ID_RE.test(id)) continue;
    const answer = path.join(answersDir(root), name);
    const answered = await stat(answer).then(
      (s) => s.size > 0,
      () => false,
    );
    if (answered) continue;
    const full = path.join(questionsDir(root), name);
    const text = await readFile(full, 'utf8').catch(() => '');
    const question = /\n## Question\n+([\s\S]*?)\n+## /.exec(text)?.[1]?.trim() ?? '';
    out.push({
      id,
      file: `.review/${REVIEW_FILES.questions}/${name}`,
      answerFile: `.review/${REVIEW_FILES.answers}/${name}`,
      askedAt: (await stat(full)).mtime.toISOString(),
      question,
    });
  }
  return out;
}
