import type { CoverageReport } from './coverage';
import type { ParsedDiff } from './diff';
import type { Journal } from './journal';
import type { SchemaProblem, Walkthrough } from './schema';

/** One syntax-highlighted token: text, light-theme colour, dark-theme colour. */
export type Tok = [text: string, light: string, dark: string];

/** Tokens per line number for the lines of a file that appear in the diff. */
export interface FileTokens {
  old: Record<number, Tok[]>;
  new: Record<number, Tok[]>;
}

export interface ContextLine {
  line: number;
  text: string;
  tokens?: Tok[];
  /** True when the line is itself an added (new side) or removed (old side) line of the diff. */
  changed: boolean;
}

export interface ContextResponse {
  lines: ContextLine[];
  totalLines: number;
}

export type StepStatus = 'understood' | 'skipped';

export interface WalkthroughState {
  /** Id of the page the reviewer was last on (a step id, or "overview", "mechanical", "uncovered"). */
  current: string | null;
  steps: Record<string, StepStatus>;
  updatedAt: string | null;
}

export interface StateFile {
  version: 1;
  /** Keyed by the walkthrough's head SHA. */
  walkthroughs: Record<string, WalkthroughState>;
}

export type QaStatus = 'pending' | 'streaming' | 'answered' | 'error';

export interface QaMessage {
  id: string;
  stepId: string;
  question: string;
  askedAt: string;
  status: QaStatus;
  answer: string;
  answeredAt?: string;
  /** Name of the provider that was asked ("file-bridge", "claude-cli", ...). */
  provider: string;
  error?: string;
}

export interface QaFile {
  version: 1;
  walkthroughs: Record<string, QaMessage[]>;
}

export interface ChangeSetInfo {
  mode: 'refs' | 'worktree' | 'patch';
  base: { ref?: string; sha: string };
  head: { ref?: string; sha: string };
  patchFile?: string;
  ignored: string[];
  warnings: string[];
  /** Set when the walkthrough was written for a different diff than the one found now. */
  stale: string | null;
}

export interface SessionData {
  crhVersion: string;
  /** True for `crh export` pages: no server, no Q&A, progress kept in the browser only. */
  readOnly: boolean;
  repoName: string;
  walkthrough: Walkthrough | null;
  /** Why there is no walkthrough (missing file, invalid JSON, schema problems). */
  problems: SchemaProblem[];
  diff: ParsedDiff | null;
  diffError: string | null;
  coverage: CoverageReport | null;
  journal: Journal | null;
  changeset: ChangeSetInfo | null;
  state: WalkthroughState;
  qa: {
    provider: string;
    /** "file-bridge" = answered by the user's agent through files; "direct" = streamed from a model. */
    kind: 'file-bridge' | 'direct';
    messages: QaMessage[];
  };
  /** Present only in exports, where there is no server to ask. */
  tokens?: Record<string, FileTokens | null>;
}

export const EMPTY_STATE: WalkthroughState = { current: null, steps: {}, updatedAt: null };
