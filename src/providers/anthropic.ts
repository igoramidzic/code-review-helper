import type { CompletionRequest, Provider } from './types';
import { ProviderError } from './types';

export interface AnthropicOptions {
  model: string;
  /** Overrides the per-request default when set. */
  maxTokens: number | null;
  thinking: 'adaptive' | 'off';
  /** Retry a declined request on Anthropic's recommended fallback model, inside the same API call. */
  fallbacks: boolean;
  /** Only when the user configured a key command; otherwise the SDK finds ANTHROPIC_API_KEY or an "ant auth login" profile. */
  apiKey?: string;
}

/** Claude through the official SDK, streamed. The SDK is loaded only when this provider is used. */
export function anthropicProvider(opts: AnthropicOptions): Provider {
  return {
    name: 'anthropic',
    label: `anthropic (${opts.model})`,
    async *complete(request: CompletionRequest): AsyncIterable<string> {
      const { default: Anthropic } = await import('@anthropic-ai/sdk');
      const client = new Anthropic(opts.apiKey ? { apiKey: opts.apiKey } : {});
      try {
        const stream = client.beta.messages.stream(
          {
            model: opts.model,
            max_tokens: opts.maxTokens ?? request.maxTokens ?? 32000,
            system: request.system,
            messages: request.messages,
            ...(opts.thinking === 'adaptive' ? { thinking: { type: 'adaptive' as const } } : {}),
            ...(opts.fallbacks ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
          },
          request.signal ? { signal: request.signal } : {},
        );
        for await (const event of stream) {
          if (event.type === 'content_block_start' && event.content_block.type === 'fallback') {
            // The first model declined part-way; the fallback model answers from the start.
            request.onRestart?.();
          } else if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
            yield event.delta.text;
          }
        }
        const message = await stream.finalMessage();
        if (message.stop_reason === 'refusal') {
          const category = message.stop_details?.category;
          throw new ProviderError(`The model declined this request${category ? ` (category: ${category})` : ''}.`);
        }
        if (message.stop_reason === 'max_tokens') {
          throw new ProviderError('The answer was cut off at the token limit. Raise "anthropic.maxTokens" in the config, or ask something narrower.');
        }
      } catch (err) {
        if (err instanceof ProviderError) throw err;
        if (err instanceof Anthropic.AuthenticationError) {
          throw new ProviderError('Anthropic rejected the credentials. Run "ant auth login", or set ANTHROPIC_API_KEY.');
        }
        if (err instanceof Anthropic.APIError) {
          throw new ProviderError(`Anthropic API error${err.status ? ` ${err.status}` : ''}: ${err.message}`);
        }
        if (err instanceof Anthropic.AnthropicError) throw new ProviderError(err.message);
        throw err;
      }
    },
  };
}
