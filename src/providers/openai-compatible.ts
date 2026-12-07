import type { CompletionRequest, Provider } from './types';
import { ProviderError } from './types';

export interface OpenAiCompatibleOptions {
  /** e.g. "http://localhost:11434/v1" or a company gateway. "/chat/completions" is appended. */
  baseUrl: string;
  model: string;
  maxTokens: number | null;
  apiKey?: string;
}

interface StreamChunk {
  choices?: Array<{ delta?: { content?: string | null }; finish_reason?: string | null }>;
  error?: { message?: string };
}

/**
 * Any endpoint that speaks the OpenAI chat-completions protocol (company
 * gateways, Ollama, LM Studio, vLLM ...). Plain fetch and server-sent events:
 * no vendor SDK.
 */
export function openAiCompatibleProvider(opts: OpenAiCompatibleOptions): Provider {
  const url = `${opts.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  let host = url;
  try {
    host = new URL(url).host;
  } catch {
    // reported when the request is made
  }
  return {
    name: 'openai-compatible',
    label: `openai-compatible (${opts.model} at ${host})`,
    async *complete(request: CompletionRequest): AsyncIterable<string> {
      if (!/^https?:\/\//i.test(url)) throw new ProviderError(`"${opts.baseUrl}" is not an http(s) URL.`);
      let response: Response;
      try {
        response = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'text/event-stream', ...(opts.apiKey ? { authorization: `Bearer ${opts.apiKey}` } : {}) },
          body: JSON.stringify({
            model: opts.model,
            stream: true,
            messages: [{ role: 'system', content: request.system }, ...request.messages],
            ...(opts.maxTokens ? { max_tokens: opts.maxTokens } : {}),
          }),
          ...(request.signal ? { signal: request.signal } : {}),
        });
      } catch (err) {
        throw new ProviderError(`Could not reach ${host}: ${(err as Error).message}`);
      }
      if (!response.ok || !response.body) {
        const detail = (await response.text().catch(() => '')).slice(0, 500);
        throw new ProviderError(`${host} answered ${response.status} ${response.statusText}.${detail ? `\n${detail}` : ''}`);
      }

      const decoder = new TextDecoder();
      let buffer = '';
      let truncated = false;
      const handle = function* (line: string): Generator<string> {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) return;
        const data = trimmed.slice(5).trim();
        if (data === '' || data === '[DONE]') return;
        let chunk: StreamChunk;
        try {
          chunk = JSON.parse(data) as StreamChunk;
        } catch {
          return;
        }
        if (chunk.error) throw new ProviderError(`${host} reported an error: ${chunk.error.message ?? 'unknown'}`);
        const choice = chunk.choices?.[0];
        if (choice?.finish_reason === 'length') truncated = true;
        if (choice?.delta?.content) yield choice.delta.content;
      };
      for await (const bytes of response.body as unknown as AsyncIterable<Uint8Array>) {
        buffer += decoder.decode(bytes, { stream: true });
        let newline: number;
        while ((newline = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, newline);
          buffer = buffer.slice(newline + 1);
          yield* handle(line);
        }
      }
      yield* handle(buffer + decoder.decode());
      if (truncated) throw new ProviderError('The answer was cut off at the token limit. Raise "openai-compatible.maxTokens" in the config.');
    },
  };
}
