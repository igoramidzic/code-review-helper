import type { Step } from '../shared/schema';
import type { QaMessage } from '../shared/types';
import type { LoadedReview } from './session';

export interface AskInput {
  /** Walkthrough key (head SHA) the thread belongs to. */
  key: string;
  review: LoadedReview;
  step: Step;
  question: string;
}

/** What the server needs from the Q&A layer; implemented in qa-service.ts. */
export interface QaService {
  info(): { provider: string; kind: 'file-bridge' | 'direct' };
  list(key: string): Promise<QaMessage[]>;
  ask(input: AskInput): Promise<QaMessage>;
  onUpdate(listener: (message: QaMessage) => void): () => void;
  start(): void;
  stop(): void;
}
