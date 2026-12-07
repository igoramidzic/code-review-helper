import type { ResolvedConfig } from '../core/config';
import { runKeyCommand } from '../core/config';
import { anthropicProvider } from './anthropic';
import { commandProvider } from './command';
import { openAiCompatibleProvider } from './openai-compatible';
import type { Provider } from './types';
import { ProviderError } from './types';

export type { ChatMessage, CompletionRequest, Provider } from './types';
export { ProviderError } from './types';

/**
 * Build the provider the configuration selects. Returns null for the file
 * bridge, which is not a model call: questions and generation requests are
 * handed to the user's coding agent through files in `.review/`.
 */
export async function createProvider(config: ResolvedConfig, root: string, env: NodeJS.ProcessEnv = process.env): Promise<Provider | null> {
  switch (config.provider) {
    case 'file-bridge':
      return null;
    case 'command': {
      if (!config.command.run) {
        throw new ProviderError(
          `The "command" provider needs a command. Add {"command": {"run": "claude -p"}} to ${config.files.user}, or set CRH_COMMAND.` +
            (config.ignored.includes('command.run') ? ' (A command in .review/config.json is ignored: a repository must not be able to run programs on your machine.)' : ''),
        );
      }
      return commandProvider({ run: config.command.run, timeoutSeconds: config.command.timeoutSeconds, cwd: root });
    }
    case 'anthropic': {
      const apiKey = config.anthropic.keyCommand ? await keyFrom(config.anthropic.keyCommand) : undefined;
      return anthropicProvider({
        model: config.anthropic.model,
        maxTokens: config.anthropic.maxTokens,
        thinking: config.anthropic.thinking,
        fallbacks: config.anthropic.fallbacks,
        ...(apiKey ? { apiKey } : {}),
      });
    }
    case 'openai-compatible': {
      if (!config.openai.baseUrl || !config.openai.model) {
        throw new ProviderError(
          `The "openai-compatible" provider needs a base URL and a model. Add {"openai-compatible": {"baseUrl": "http://localhost:11434/v1", "model": "..."}} to ${config.files.user}.` +
            (config.ignored.includes('openai-compatible.baseUrl') ? ' (A base URL in .review/config.json is ignored: a repository must not be able to choose where your code is sent.)' : ''),
        );
      }
      const apiKey = config.openai.keyCommand ? await keyFrom(config.openai.keyCommand) : env.CRH_API_KEY || env[config.openai.apiKeyEnv] || undefined;
      return openAiCompatibleProvider({ baseUrl: config.openai.baseUrl, model: config.openai.model, maxTokens: config.openai.maxTokens, ...(apiKey ? { apiKey } : {}) });
    }
  }
}

async function keyFrom(command: string): Promise<string> {
  try {
    return await runKeyCommand(command);
  } catch (err) {
    throw new ProviderError((err as Error).message);
  }
}
