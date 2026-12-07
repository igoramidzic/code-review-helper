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
  /**
   * Log each run to standard error and keep its prompt, output and error
   * output in a temporary folder. Defaults to the CRH_DEBUG environment variable.
   */
  debug?: boolean;
}

/**
 * Runs a command the user configured and streams its standard output. The
 * prompt goes to standard input; when the command contains `{promptFile}`, into a
 * temporary file whose path replaces that placeholder; and when it mentions
 * CRH_PROMPT, into that environment variable, for CLIs that take the prompt as
 * an argument but may not open files, such as `agy -p "$CRH_PROMPT"`.
 */
export function commandProvider(opts: CommandOptions): Provider {
  const usesFile = opts.run.includes('{promptFile}');
  const usesEnv = opts.run.includes('CRH_PROMPT');
  const debug = opts.debug ?? Boolean(process.env.CRH_DEBUG);
  const log = (line: string) => process.stderr.write(`[crh debug] ${line}\n`);
  return {
    name: 'command',
    label: `command (${opts.run.split(/\s+/)[0]})`,
    async *complete(request: CompletionRequest): AsyncIterable<string> {
      const prompt = renderPlainPrompt(request);
      let tempDir: string | null = null;
      let commandLine = opts.run;
      if (usesFile || debug) {
        tempDir = await mkdtemp(path.join(os.tmpdir(), 'crh-prompt-'));
        const file = path.join(tempDir, 'prompt.md');
        await writeFile(file, prompt, { encoding: 'utf8', mode: 0o600 });
        if (usesFile) commandLine = opts.run.split('{promptFile}').join(file);
      }
      const started = Date.now();
      let stdoutChars = 0;
      let fullStdout = '';
      let fullStderr = '';
      if (debug) {
        log(`running: ${commandLine}`);
        log(`cwd: ${opts.cwd}`);
        log(`prompt: ${prompt.length} characters, ${usesFile ? 'in the file above' : usesEnv ? 'in CRH_PROMPT' : 'on standard input'}; kept in ${tempDir}`);
      }

      // The command line comes from the user's own config (never from the repository), so a shell is fine.
      // The shell expands "$CRH_PROMPT" as one argument without reading quotes or $(...) inside it.
      const env = usesEnv ? { ...process.env, CRH_PROMPT: prompt } : process.env;
      const child = spawn(commandLine, { shell: true, cwd: opts.cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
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
      let blank = true;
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
        stdoutChars += text.length;
        if (text.trim()) blank = false;
        if (debug) fullStdout += text;
        notify();
      });
      child.stderr.on('data', (chunk: Buffer) => {
        stderr = (stderr + chunk.toString('utf8')).slice(-2000);
        if (debug) fullStderr += chunk.toString('utf8');
      });
      child.on('error', (err) => {
        failure ??= new ProviderError(`Could not start the command: ${err.message}`);
        finished = true;
        notify();
      });
      child.on('close', (code, signal) => {
        const rest = decoder.end();
        if (rest) queue.push(rest);
        stdoutChars += rest.length;
        if (rest.trim()) blank = false;
        if (debug) fullStdout += rest;
        const detail = stderr.trim().split('\n').slice(-6).join('\n');
        if (code !== 0 && !failure) {
          failure = new ProviderError(`The command exited with code ${code ?? 'unknown'}.${detail ? `\n${detail}` : ''}`);
        } else if (!failure && blank) {
          // Exit 0 with nothing on standard output: say so, with whatever the command printed as errors.
          failure = new ProviderError(
            `The command exited with code 0 but printed nothing on standard output.${detail ? `\nIts error output ends with:\n${detail}` : ' It printed no error output either.'}` +
              (debug ? '' : '\nRun crh with CRH_DEBUG=1 to log the command and keep its prompt and output.'),
          );
        }
        if (debug) {
          log(`exit code ${code ?? 'none'}${signal ? `, signal ${signal}` : ''} after ${((Date.now() - started) / 1000).toFixed(1)} s`);
          log(`stdout: ${stdoutChars} characters; stderr: ${fullStderr.length} characters`);
          if (fullStderr.trim()) log(`stderr ends with:\n${fullStderr.trim().split('\n').slice(-20).join('\n')}`);
        }
        finished = true;
        notify();
      });
      // A command that ignores standard input closes the pipe early; that is not an error.
      child.stdin.on('error', () => undefined);
      child.stdin.end(usesFile || usesEnv ? '' : prompt);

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
        if (debug && tempDir) {
          await writeFile(path.join(tempDir, 'stdout.txt'), fullStdout, 'utf8').catch(() => undefined);
          await writeFile(path.join(tempDir, 'stderr.txt'), fullStderr, 'utf8').catch(() => undefined);
          log(`kept prompt.md, stdout.txt and stderr.txt in ${tempDir}`);
        } else if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
      }
    },
  };
}
