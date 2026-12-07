import { exec } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { REVIEW_FILES, reviewDir } from './paths';

/**
 * Provider configuration. Two files and the environment:
 *
 *   ~/.config/code-review-helper/config.json   the user's own settings (trusted)
 *   <repo>/.review/config.json                 travels with the repository (NOT trusted)
 *   CRH_* environment variables                override both
 *
 * A repository under review is someone else's content, so its config file may
 * only choose among providers the user has set up and tune model and limits.
 * It can never define a command to run, a URL to send code to, or where a key
 * comes from. API keys are never read from, or written to, either file.
 */

export const PROVIDER_NAMES = ['file-bridge', 'command', 'anthropic', 'openai-compatible'] as const;
export type ProviderName = (typeof PROVIDER_NAMES)[number];

export type Source = 'default' | 'user config' | '.review/config.json' | 'environment' | 'command line';

export interface ResolvedConfig {
  provider: ProviderName;
  providerSource: Source;
  command: { run: string | null; timeoutSeconds: number };
  anthropic: { model: string; maxTokens: number | null; thinking: 'adaptive' | 'off'; fallbacks: boolean; keyCommand: string | null };
  openai: { baseUrl: string | null; model: string | null; apiKeyEnv: string; keyCommand: string | null; maxTokens: number | null };
  generate: { maxAttempts: number };
  files: { user: string; userFound: boolean; repo: string; repoFound: boolean };
  /** Settings in .review/config.json that were ignored because only user-level config may set them. */
  ignored: string[];
  problems: string[];
}

export const DEFAULT_ANTHROPIC_MODEL = 'claude-opus-5-5';

type Json = Record<string, unknown>;

/** Dotted paths a repository-level config may set. Everything else in it is ignored and reported. */
const REPO_ALLOWED = new Set([
  'provider',
  'command.timeoutSeconds',
  'anthropic.model',
  'anthropic.maxTokens',
  'anthropic.thinking',
  'anthropic.fallbacks',
  'openai-compatible.model',
  'openai-compatible.maxTokens',
  'generate.maxAttempts',
]);

export function userConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  if (env.CRH_CONFIG) return path.resolve(env.CRH_CONFIG);
  const base = env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(base, 'code-review-helper', 'config.json');
}

async function readConfigFile(file: string, problems: string[]): Promise<Json | null> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch {
    return null;
  }
  try {
    const data: unknown = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
    if (typeof data !== 'object' || data === null || Array.isArray(data)) throw new Error('expected a JSON object');
    return data as Json;
  } catch (err) {
    problems.push(`${file} is not valid JSON and was ignored: ${(err as Error).message}`);
    return null;
  }
}

function flatten(obj: Json, prefix = ''): Array<[string, unknown]> {
  const out: Array<[string, unknown]> = [];
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (typeof v === 'object' && v !== null && !Array.isArray(v)) out.push(...flatten(v as Json, key));
    else out.push([key, v]);
  }
  return out;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined);
const posInt = (v: unknown): number | undefined => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : undefined);

export interface ConfigOverrides {
  provider?: string;
  model?: string;
}

export async function loadConfig(root: string, overrides: ConfigOverrides = {}, env: NodeJS.ProcessEnv = process.env): Promise<ResolvedConfig> {
  const problems: string[] = [];
  const ignored: string[] = [];
  const userFile = userConfigPath(env);
  const repoFile = path.join(reviewDir(root), REVIEW_FILES.config);
  const user = await readConfigFile(userFile, problems);
  const repo = await readConfigFile(repoFile, problems);

  const settings = new Map<string, { value: unknown; source: Source }>();
  for (const [file, data, source] of [
    [userFile, user, 'user config'],
    [repoFile, repo, '.review/config.json'],
  ] as const) {
    if (!data) continue;
    for (const [key, value] of flatten(data)) {
      if (/(^|\.)(apiKey|api_key|key|token|secret|password)$/i.test(key)) {
        problems.push(`${file}: "${key}" was ignored. Keys are never read from config files; use an environment variable or a "keyCommand" in the user config.`);
        continue;
      }
      if (source === '.review/config.json' && !REPO_ALLOWED.has(key)) {
        ignored.push(key);
        continue;
      }
      settings.set(key, { value, source });
    }
  }
  const get = (key: string) => settings.get(key)?.value;

  let provider: ProviderName = 'file-bridge';
  let providerSource: Source = 'default';
  const candidates: Array<[unknown, Source]> = [
    [get('provider'), settings.get('provider')?.source ?? 'default'],
    [env.CRH_PROVIDER, 'environment'],
    [overrides.provider, 'command line'],
  ];
  for (const [value, source] of candidates) {
    const name = str(value);
    if (!name) continue;
    if ((PROVIDER_NAMES as readonly string[]).includes(name)) {
      provider = name as ProviderName;
      providerSource = source;
    } else {
      problems.push(`Unknown provider "${name}" (${source}). Known providers: ${PROVIDER_NAMES.join(', ')}.`);
    }
  }

  const modelOverride = str(overrides.model) ?? str(env.CRH_MODEL);
  const thinking = get('anthropic.thinking');
  return {
    provider,
    providerSource,
    command: {
      run: str(env.CRH_COMMAND) ?? str(get('command.run')) ?? null,
      timeoutSeconds: posInt(get('command.timeoutSeconds')) ?? 600,
    },
    anthropic: {
      model: (provider === 'anthropic' ? modelOverride : undefined) ?? str(get('anthropic.model')) ?? DEFAULT_ANTHROPIC_MODEL,
      maxTokens: posInt(get('anthropic.maxTokens')) ?? null,
      thinking: thinking === 'off' || thinking === false ? 'off' : 'adaptive',
      fallbacks: get('anthropic.fallbacks') !== false,
      keyCommand: str(get('anthropic.keyCommand')) ?? null,
    },
    openai: {
      baseUrl: str(env.CRH_BASE_URL) ?? str(get('openai-compatible.baseUrl')) ?? null,
      model: (provider === 'openai-compatible' ? modelOverride : undefined) ?? str(get('openai-compatible.model')) ?? null,
      apiKeyEnv: str(get('openai-compatible.apiKeyEnv')) ?? 'OPENAI_API_KEY',
      keyCommand: str(get('openai-compatible.keyCommand')) ?? null,
      maxTokens: posInt(get('openai-compatible.maxTokens')) ?? null,
    },
    generate: { maxAttempts: posInt(get('generate.maxAttempts')) ?? 3 },
    files: { user: userFile, userFound: user !== null, repo: repoFile, repoFound: repo !== null },
    ignored,
    problems,
  };
}

/** Run the user's key command (e.g. a keychain lookup) and return what it prints. The value is never logged or stored. */
export function runKeyCommand(command: string): Promise<string> {
  return new Promise((resolve, reject) => {
    exec(command, { timeout: 20_000, windowsHide: true, maxBuffer: 64 * 1024 }, (err, stdout) => {
      const key = stdout.toString().trim();
      if (err) reject(new Error(`The key command failed (exit ${err.code ?? 'unknown'}). Run it yourself to see why.`));
      else if (key === '') reject(new Error('The key command printed nothing.'));
      else resolve(key);
    });
  });
}

/** What `crh config` prints. Shows where each choice came from, and never a key. */
export function describeConfig(c: ResolvedConfig, env: NodeJS.ProcessEnv = process.env): string {
  const out: string[] = [];
  out.push(`Provider: ${c.provider}  (from ${c.providerSource})`);
  out.push('');
  out.push(`User config:  ${c.files.user}${c.files.userFound ? '' : '  (not found)'}`);
  out.push(`Repo config:  ${c.files.repo}${c.files.repoFound ? '' : '  (not found)'}`);
  out.push('');
  switch (c.provider) {
    case 'file-bridge':
      out.push('Questions are written to .review/questions/ and answered by your coding agent in .review/answers/.');
      out.push('Walkthroughs are generated with "crh prepare". No key, no network.');
      break;
    case 'command':
      out.push(`Command:  ${c.command.run ?? '(not set: add {"command": {"run": "..."}} to the user config, or set CRH_COMMAND)'}`);
      out.push(
        `Prompt:   ${c.command.run?.includes('{promptFile}') ? 'written to a temporary file whose path replaces {promptFile}' : c.command.run?.includes('CRH_PROMPT') ? 'passed in the CRH_PROMPT environment variable' : 'sent on standard input'}`,
      );
      out.push(`Timeout:  ${c.command.timeoutSeconds} s`);
      break;
    case 'anthropic':
      out.push(`Model:     ${c.anthropic.model}`);
      out.push(`Thinking:  ${c.anthropic.thinking}`);
      out.push(`Fallbacks: ${c.anthropic.fallbacks ? 'on (a request the model declines is retried on the fallback model Anthropic recommends)' : 'off'}`);
      out.push(
        `Key:       ${c.anthropic.keyCommand ? 'from the key command in the user config' : env.ANTHROPIC_API_KEY ? 'ANTHROPIC_API_KEY is set' : env.ANTHROPIC_AUTH_TOKEN ? 'ANTHROPIC_AUTH_TOKEN is set' : 'no key variable set; the SDK will look for an "ant auth login" profile'}`,
      );
      break;
    case 'openai-compatible':
      out.push(`Base URL: ${c.openai.baseUrl ?? '(not set: add {"openai-compatible": {"baseUrl": "..."}} to the user config, or set CRH_BASE_URL)'}`);
      out.push(`Model:    ${c.openai.model ?? '(not set)'}`);
      out.push(
        `Key:      ${c.openai.keyCommand ? 'from the key command in the user config' : env.CRH_API_KEY ? 'CRH_API_KEY is set' : env[c.openai.apiKeyEnv] ? `${c.openai.apiKeyEnv} is set` : `none (${c.openai.apiKeyEnv} is not set; fine for local servers that need no key)`}`,
      );
      break;
  }
  if (c.provider !== 'file-bridge') {
    out.push('', 'The diff, the journal and your questions are sent to this provider and nowhere else.');
  }
  if (c.ignored.length) {
    out.push('', `Ignored in .review/config.json (only the user config may set these): ${c.ignored.join(', ')}`);
  }
  for (const p of c.problems) out.push('', `WARN  ${p}`);
  return out.join('\n');
}
