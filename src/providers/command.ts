import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { CompletionRequest, Provider } from './types';
import { ProviderError, renderPlainPrompt } from './types';

export interface CommandOptions {
  /** The user's own command line, e.g. `claude -p` or `mytool --file "{promptFile}"`. */
  run: string;
  timeoutSeconds: number;
  /** Working directory: the repository under review, so agent CLIs can open its files. */
  cwd: string;
}

/**
 * Runs a command the user configured and streams its standard output. The
 * prompt goes to standard input, or, when the command contains `{promptFile}`,
 * into a temporary file whose path replaces that placeholder.
 */
export function commandProvider(opts: CommandOptions): Provider {
  const usesFile = opts.run.includes('{promptFile}');
  return {
    name: 'command',
    label: `command (${opts.run.split(/\s+/)[0]})`,
    async *complete(request: CompletionRequest): AsyncIterable<string> {
      const prompt = renderPlainPrompt(request);
      let tempDir: string | null = null;
      let commandLine = opts.run;
      if (usesFile) {
        tempDir = await mkdtemp(path.join(os.tmpdir(), 'crh-prompt-'));
        const file = path.join(tempDir, 'prompt.md');
        await writeFile(file, prompt, { encoding: 'utf8', mode: 0o600 });
        commandLine = opts.run.split('{promptFile}').join(file);
      }

      // The command line comes from the user's own config (never from the repository), so a shell is fine.
      const child = spawn(commandLine, { shell: true, cwd: opts.cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      const queue: string[] = [];
      let finished = false;
      let failure: Error | null = null;
      let stderr = '';
      let wake: (() => void) | null = null;
      const notify = () => {
        wake?.();
        wake = null;
      };
      const decoder = new StringDecoder('utf8');
      const kill = (why: string) => {
        failure ??= new ProviderError(why);
        child.kill();
      };
      const timer = setTimeout(() => kill(`The command did not finish within ${opts.timeoutSeconds} seconds and was stopped.`), opts.timeoutSeconds * 1000);
      const onAbort = () => kill('Cancelled.');
      request.signal?.addEventListener('abort', onAbort, { once: true });

      child.stdout.on('data', (chunk: Buffer) => {
        const text = decoder.write(chunk);
        if (text) queue.push(text);
        notify();
      });
      child.stderr.on('data', (chunk: Buffer) => {
        stderr = (stderr + chunk.toString('utf8')).slice(-2000);
      });
      child.on('error', (err) => {
        failure ??= new ProviderError(`Could not start the command: ${err.message}`);
        finished = true;
        notify();
      });
      child.on('close', (code) => {
        const rest = decoder.end();
        if (rest) queue.push(rest);
        if (code !== 0 && !failure) {
          const detail = stderr.trim().split('\n').slice(-6).join('\n');
          failure = new ProviderError(`The command exited with code ${code ?? 'unknown'}.${detail ? `\n${detail}` : ''}`);
        }
        finished = true;
        notify();
      });
      // A command that ignores standard input closes the pipe early; that is not an error.
      child.stdin.on('error', () => undefined);
      child.stdin.end(usesFile ? '' : prompt);

      try {
        for (;;) {
          while (queue.length) yield queue.shift()!;
          if (finished) break;
          await new Promise<void>((resolve) => (wake = resolve));
        }
        if (failure) throw failure;
      } finally {
        clearTimeout(timer);
        request.signal?.removeEventListener('abort', onAbort);
        if (!finished) child.kill();
        if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
      }
    },
  };
}
