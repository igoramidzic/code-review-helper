/**
 * The one interface every model provider implements. Nothing outside
 * src/providers/ imports a vendor SDK or knows how a provider is reached.
 */

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface CompletionRequest {
  system: string;
  messages: ChatMessage[];
  /** Upper bound for the answer; adapters apply their own default when absent. */
  maxTokens?: number;
  signal?: AbortSignal;
  /** Called when everything yielded so far must be discarded because the provider started the answer again. */
  onRestart?: () => void;
}

export interface Provider {
  /** Adapter name: "command", "anthropic", "openai-compatible". */
  readonly name: string;
  /** Shown to the reviewer, e.g. "anthropic (claude-opus-5-5)". Never contains a key. */
  readonly label: string;
  /** Streams the answer as text chunks. Throws ProviderError for anything the user can act on. */
  complete(request: CompletionRequest): AsyncIterable<string>;
}

export class ProviderError extends Error {}

/** One prompt document, for providers that take plain text rather than a message list. */
export function renderPlainPrompt(request: CompletionRequest): string {
  const parts: string[] = [request.system.trim()];
  const earlier = request.messages.slice(0, -1);
  const last = request.messages[request.messages.length - 1];
  if (earlier.length) {
    parts.push('---', '# Earlier in this conversation');
    for (const m of earlier) parts.push(`**${m.role === 'user' ? 'Reviewer' : 'Assistant'}:**\n\n${m.content.trim()}`);
  }
  if (last) parts.push('---', last.content.trim());
  return `${parts.join('\n\n')}\n`;
}
