# Code Review Helper (`crh`)

`crh` turns the changes on a branch into a guided walkthrough that a reviewer steps through, one concept at a time: why this piece exists, how it works, what to look at closely, next to the exact lines of the diff. It is built for reviewing changes written by coding agents, in parts of the stack the reviewer does not work in every day.

It runs entirely on your machine, from a local git clone:

- no GitLab or GitHub credentials, no browser extension, nothing that needs admin rights;
- no telemetry and no outbound network, unless you configure a model provider yourself;
- fully usable with **no API key**: your coding agent (Antigravity, Claude Code, Gemini CLI, Cursor ...) does the model work, and talks to `crh` through plain files.

## How it works

Three pieces, joined only by files in a `.review/` folder at the repository root.

| Piece | What happens | File |
| --- | --- | --- |
| **Capture** | While an agent writes code, it keeps a short decision journal: the request in the user's words, how it changed, choices and rejected alternatives, dead ends, known risks, which files serve which intent. | `.review/journal.md` |
| **Generate** | The diff plus the journal become an ordered list of steps with exact line ranges. A deterministic validator checks that every changed line is in a step or explicitly listed as mechanical. | `.review/walkthrough.json` |
| **View** | A local web page on `127.0.0.1` shows the story next to the highlighted diff, tracks progress, and lets you ask questions about the step in front of you. | `.review/state.json`, `.review/questions/`, `.review/answers/` |

`journal.md` and `walkthrough.json` are meant to be committed with the branch, so a reviewer gets them from the clone. Everything else in `.review/` is per-reviewer and is kept out of commits by a `.review/.gitignore` that `crh` writes.

## Install

You need Node.js 20 or newer. Git is needed for everything except reviewing a `.diff` file.

```bash
npm install -g code-review-helper
```

That puts `crh` on your PATH. The package has **no runtime dependencies** and no install scripts, so it installs the same way through an internal npm mirror. To try it without installing, run `npx code-review-helper --help`.

### From a checkout

```bash
git clone https://github.com/igoramidzic/code-review-helper.git
```

```bash
cd code-review-helper
```

```bash
npm ci
```

```bash
npm run build
```

```bash
npm link
```

`npm ci` uses whatever registry your npm is configured for (an internal mirror works; all packages are mainstream, none is native). `npm link` puts `crh` on your PATH in your user profile. If you would rather not link, every command also works as `node <checkout>/bin/crh.js ...` or `npx <checkout> ...`.

If a machine can reach neither the registry nor a mirror, build once somewhere else, run `npm pack`, copy the `.tgz` over and `npm install -g ./code-review-helper-0.1.0.tgz`, or just copy the folder with its `dist/` and call `node bin/crh.js`.

## Quick start: Antigravity at work, no API key

Five minutes, nothing leaves the machine.

1. **Tell the agent to keep a journal** (once per repository). In the repository you work in:

   ```bash
   crh install --harness antigravity
   ```

   This writes `.agents/rules/review-journal.md` (an always-on rule) and two skills under `.agents/skills/`. From now on the agent records the request, its decisions and its shortcuts in `.review/journal.md` as it works. Commit these files if your team wants everyone's agent to do the same.

2. **Do the work with the agent as usual**, and commit. The journal is committed with it.

3. **Generate the walkthrough.** In a terminal in the repository:

   ```bash
   crh prepare
   ```

   Then say to the agent:

   > Read .review/generate-request.md and follow it.

   The request file contains the diff with line numbers, the journal, the writing rules and the output format. The agent writes `.review/walkthrough.json` and runs `crh validate` until every changed line is covered. (With the skills installed you can also just say "generate the review walkthrough".)

4. **Read it.**

   ```bash
   crh view
   ```

   Your browser opens on a `http://127.0.0.1:<port>/?token=...` address. `j` / `k` or the arrow keys move between steps, `u` marks a step understood, `s` skips it, `o` toggles the outline, `h` shows the request and how it changed.

5. **Ask questions.** Press `?` on a step and type. The question is saved as `.review/questions/<id>.md` with the step, its code and the related journal entries. Tell the agent:

   > Answer the pending review questions.

   The answer appears in the viewer as soon as the agent writes `.review/answers/<id>.md`. Or use **Copy question with context** and paste it into any chat you are allowed to use.

### Reviewing a colleague's branch

- If their branch already has `.review/walkthrough.json`: check the branch out (or `git worktree add ../review their-branch`) and run `crh view`.
- If it does not: check it out and do steps 3 to 5 yourself. Without a journal every step is marked "Inferred from code".
- To compare other refs without checking out: `crh prepare --base origin/main --head origin/their-branch`.
- If you cannot fetch the branch at all: open the merge request in GitLab, add `.diff` to its URL, save the page as a file in an empty folder, and run `crh prepare --patch mr-123.diff` there. No git needed. Keep the diff file in that folder: a walkthrough may only name a diff inside its own folder, and for one stored elsewhere you have to pass `--patch <file>` to `crh validate` and `crh view` as well.

## Quick start: Claude on my personal machine

1. In the repository:

   ```bash
   crh install --harness claude
   ```

   This adds three skills under `.claude/skills/` and a three-line block in `CLAUDE.md` that makes Claude Code start the journal before its first edit.

2. Work with Claude Code as usual. Then either stay in harness mode (say "generate the review walkthrough"; no key involved), or let `crh` call a model itself:

3. **Direct mode through the Claude Code CLI.** Create `~/.config/code-review-helper/config.json`:

   ```json
   { "provider": "command", "command": { "run": "claude -p" } }
   ```

   ```bash
   crh generate
   ```

   ```bash
   crh view
   ```

   `crh generate` sends the diff and the journal to the command, checks the answer with the validator, and sends it back with the findings until it passes (three attempts by default). In the viewer, answers to your questions now stream in directly.

4. **Or direct mode through the Anthropic API.**

   ```json
   { "provider": "anthropic", "anthropic": { "model": "claude-opus-5-5" } }
   ```

   Sign in with `ant auth login`, or set `ANTHROPIC_API_KEY`. (If Claude Code warns that its own `/login` is expiring or has ended, run `/login` there first: otherwise Claude Code can switch to the `ant` sign-in without asking, which sends the conversation so far to the Console organization and bills it.)

To switch models for one run: `crh generate --provider anthropic --model claude-sonnet-5-5`, or set `CRH_PROVIDER` / `CRH_MODEL`.

## Commands

| Command | What it does |
| --- | --- |
| `crh prepare` | Writes `.review/generate-request.md` for your agent to follow. Large diffs are split into part files with a multi-pass procedure. `--context "<text>"` / `--context-file <file>` pass on a ticket or description. |
| `crh generate` | Writes `.review/walkthrough.json` by calling the configured provider, re-prompting with validator findings. Large diffs go part by part, then one ordering pass. |
| `crh validate` | Parses the real diff and fails (exit 1) if any changed line is neither in a step nor under `mechanical`, or if a range does not match the diff. `--snap` moves endpoints that sit just outside a hunk onto the nearest diff line. `--json` for scripts. |
| `crh view` | Starts the viewer. `--port <n>`, `--no-open`, `--provider`, `--model`. |
| `crh export` | Writes `.review/walkthrough.html` (or `--out <file>`): one self-contained, read-only page that opens from disk and makes no requests. |
| `crh questions` | Lists questions that have no answer yet. |
| `crh install --harness <claude\|antigravity\|agents-md\|gemini>` | Copies the agent instructions into the repository. |
| `crh config` | Shows which provider is in effect, where that came from, and whether a key is available. Never prints a key. |
| `crh diff` | Prints the change set with explicit old/new line numbers. |
| `crh schema` | Prints the JSON Schema of `walkthrough.json` (also in `schema/walkthrough.schema.json`). |

Choosing the change set (`prepare`, `generate`):

- default: from the merge-base of `origin/main` (or `origin/master`, `main`, `master`) with `HEAD`, to `HEAD`;
- `--base <ref> --head <ref>`: two refs;
- `--worktree`: uncommitted changes, including untracked files;
- `--patch <file>`: a `.diff` or `.patch` file.

`validate`, `view` and `export` read the change set from the walkthrough itself. All commands take `--repo <dir>`. Files under `.review/` are never part of the reviewed change.

## What the validator guarantees

A walkthrough that silently skips code is worse than no walkthrough, so coverage is checked by code, not by a model:

- every added and every removed line of the diff must be inside a step's anchor or listed under `mechanical` with a reason;
- every anchor must name a file in the diff and start and end on lines that appear in it;
- files with no text changes (binary files, pure renames, mode changes) must be listed under `mechanical`;
- a step that claims its reason comes from the journal without citing an entry, cites an entry that is not in the journal, or makes the claim when there is no journal at all, gets a warning.

Whatever is still uncovered is shown in the viewer as its own **Uncovered changes** section, with the code. Nothing is hidden.

Each step is labelled **Recorded intent** or **Inferred from code**, so you can tell the author's recorded reason from the generator's guess.

## Providers

The provider decides who answers questions in the viewer and who writes the walkthrough in `crh generate`.

| Provider | Needs | Notes |
| --- | --- | --- |
| `file-bridge` (default) | nothing | Questions and the generation request are files; your agent answers. No network. |
| `command` | a command line of yours | The prompt goes to the command's standard input; into a temporary file whose path replaces `{promptFile}`; or, when the command mentions `CRH_PROMPT`, into that environment variable (use it as `"$CRH_PROMPT"`, in double quotes). The answer is whatever the command prints. Runs in the repository root. |
| `anthropic` | `ant auth login` or `ANTHROPIC_API_KEY` | Official SDK, streamed. Default model `claude-opus-5-5`. |
| `openai-compatible` | a base URL and a model | Any endpoint that speaks chat completions: a company gateway, Ollama, LM Studio, vLLM. Plain HTTPS, no SDK. |

A `vertex-gemini` adapter is not included; use `command` with the Gemini CLI, or an OpenAI-compatible gateway.

### Configuration

Settings are read in this order, later ones winning:

1. `~/.config/code-review-helper/config.json` (on Windows `%USERPROFILE%\.config\code-review-helper\config.json`; `CRH_CONFIG` names another file);
2. `.review/config.json` in the repository, for the provider name, model and limits **only**;
3. `CRH_PROVIDER`, `CRH_MODEL`, `CRH_COMMAND`, `CRH_BASE_URL`, `CRH_API_KEY`;
4. `--provider` and `--model`.

```json
{
  "provider": "command",
  "command": { "run": "claude -p", "timeoutSeconds": 600 },
  "anthropic": { "model": "claude-opus-5-5", "thinking": "adaptive", "fallbacks": true },
  "openai-compatible": { "baseUrl": "http://localhost:11434/v1", "model": "your-model", "apiKeyEnv": "MY_GATEWAY_KEY" },
  "generate": { "maxAttempts": 3 }
}
```

Two rules protect you when you review someone else's repository:

- **A repository cannot make `crh` run a program or send code somewhere.** `command.run`, `baseUrl`, `apiKeyEnv` and `keyCommand` are honoured only from your own config file or environment. If `.review/config.json` sets them they are ignored and `crh` says so.
- **Keys never live in files.** They come from environment variables, or from a `keyCommand` in your own config that prints the key (a keychain lookup, for example `security find-generic-password -s crh -w` on macOS or `secret-tool lookup service crh` on Linux). An `apiKey` entry in a config file is ignored with a warning. `crh` never writes a key anywhere.

`crh view` and `crh generate` print which provider they use and where the setting came from before anything is sent.

About the `anthropic` provider: requests use adaptive thinking and opt in to Anthropic's server-side fallbacks, which means a request the model declines is retried on the fallback model Anthropic recommends, inside the same API call. Set `"fallbacks": false` or `"thinking": "off"` to turn either off (older models may reject them).

### `command` examples

| Tool | `command.run` | Status |
| --- | --- | --- |
| Claude Code | `claude -p` | **Verified** on the machine this was built on: flag from `claude --help`, prompt read from standard input, used end to end through `crh view`. |
| Gemini CLI | `gemini -p "Follow the instructions given on standard input."` | **Unverified.** From the Gemini CLI documentation (`-p/--prompt` is appended to piped standard input). Not run. |
| Antigravity CLI | `agy -p "$CRH_PROMPT"` | **Verified**, run without a terminal. `agy -p` won't read the prompt from standard input (it exits 2). Don't point it at a `{promptFile}` either: headless agy refuses its `read_file` tool unless the folder is trusted, then exits 0 having printed nothing. `"$CRH_PROMPT"` hands it the prompt as an argument, so it needs no tool. Before 0.2.2, `agy -p "$(cat {promptFile})"` does the same: the shell reads the file, not agy. Very long prompts may hit the system's argument size limit (about 1 MB on macOS, 128 KB per argument on Linux). At work, the default file bridge needs no CLI at all. |
| Ollama | `ollama run <model>` | **Unverified.** `ollama run <model>` reads a piped prompt according to its source code. Not run. Ollama also serves an OpenAI-compatible API, usable with the `openai-compatible` provider. |

Check an example yourself before relying on it:

```bash
echo "Reply with the word pong" | claude -p
```

If a command fails or answers with nothing ("The command exited with code 0 but printed nothing"), run crh with `CRH_DEBUG=1`. Each run then logs to the terminal what was run, in which folder, its exit code, how long it took and the end of its error output. Its prompt, standard output and error output are kept in a `crh-prompt-*` folder under the system temp folder, so you can run the same command on the same prompt yourself:

```bash
CRH_DEBUG=1 npx code-review-helper view
```

## The journal

The format is one flat, append-only list of numbered entries, so that an agent never has to rewrite earlier text:

```markdown
## [D2] decision | 2026-01-31T09:20Z | Idempotency through a unique constraint, not a cache

- Chosen: ...
- Alternatives: ...
- Why: ...
- Files: db/migrations/002_events.sql, api/src/routes/webhooks.ts
```

`R` entries hold the request verbatim, `C` changes to it, `D` decisions, `X` dead ends, `K` risks, shortcuts and TODOs, `M` the map from intent to files. The full instructions an agent follows are in [agent-instructions/review-journal.md](agent-instructions/review-journal.md).

| Harness | `crh install --harness` | Result |
| --- | --- | --- |
| Antigravity | `antigravity` | `.agents/rules/review-journal.md` (`trigger: always_on`), `.agents/skills/generate-walkthrough/`, `.agents/skills/answer-review-questions/` |
| Claude Code | `claude` | `.claude/skills/{review-journal,generate-walkthrough,answer-review-questions}/SKILL.md` and a marked block in `CLAUDE.md` |
| Codex, Cursor, others that read `AGENTS.md` | `agents-md` | a marked block in `AGENTS.md` |
| Gemini CLI | `gemini` | the same block in `GEMINI.md` |

You can also copy the files by hand from `agent-instructions/`. They are generated from the three source files in that folder by `npm run build:instructions`; a test fails when a copy is out of date. Running `crh install` again updates the files; in `AGENTS.md`, `GEMINI.md` and `CLAUDE.md` only the block between the `crh:start` and `crh:end` markers is touched.

This repository keeps its own journal in [.review/journal.md](.review/journal.md), and its own walkthrough next to it.

## Sharing a walkthrough

```bash
crh export
```

writes a single HTML file with the walkthrough, the diff and its highlighting inlined. It works from disk or as an attachment, has no Q&A, keeps progress in the browser that opens it, and carries a content security policy that forbids every network request. It contains the diff, so share it only with people who may see the code.

## Security and privacy

- The viewer binds to `127.0.0.1` only, on a random free port, and every request for data needs the per-session token from the printed URL (only the empty app shell is served without it). The token is removed from the address bar once the page has it. Requests with a foreign `Host` header are refused.
- The page is served with a content security policy that allows connections only back to itself. It loads no fonts, scripts or images from anywhere else.
- Only files that are part of the diff can be read through the viewer.
- With the default provider nothing leaves the machine. With a provider configured, the diff, the journal and your questions go to that provider and nowhere else.
- No telemetry, no update check.

## Troubleshooting on locked-down machines

| Symptom | What to do |
| --- | --- |
| `npm ci` cannot reach a registry, or the mirror lacks a package | Build on another machine and bring the result over: the `npm pack` tarball or the folder including `dist/`. Running `crh` needs only Node. |
| `npm link` is not permitted, or `crh` is "not recognized" | Call `node C:\path\to\code-review-helper\bin\crh.js ...`. Or put a one-line `crh.cmd` in a folder on your PATH: `@node "C:\path\to\code-review-helper\bin\crh.js" %*` |
| PowerShell refuses to run `crh.ps1` (execution policy) | Use `crh.cmd` explicitly, or `node ...\bin\crh.js`, or run from `cmd.exe`. |
| The browser does not open | The URL is printed; copy it. `crh view --no-open` skips the attempt. |
| The page says "Missing or wrong session token" | Open the exact URL from the current `crh view` run. The token changes every time. |
| The page does not load at all | A proxy setting may be capturing local addresses. Use the `127.0.0.1` URL as printed (not `localhost`) and exclude `127.0.0.1` from the proxy (`NO_PROXY=127.0.0.1`). Try `--port 8123` if a port range is blocked. |
| "Could not find origin/main ..." | Pass `--base <ref>`, for example `--base origin/develop`. |
| You cannot fetch the branch | Save the merge request's `.diff` and use `--patch`. This works in a folder that is not a git repository. |
| "The walkthrough names a diff file outside this folder" | The walkthrough was made from a diff stored elsewhere. `crh` opens a file outside the review folder only when you name it: add `--patch <file>`, or move the diff into the folder and run `crh prepare --patch` again. |
| "contains N separate commits" for a `.patch` file | That is `git format-patch` output. Use the `.diff` URL instead, which is one combined diff. |
| An answer does not show up | The file must be `.review/answers/<id>.md` with the id of the question. On network drives file events can be missed; the viewer re-reads the folder every two seconds. |
| The agent does not keep the journal | Check that the rule or skill files from `crh install` are in the repository the agent has open, then start a new agent session. |
| Line numbers look wrong on Windows | `crh` reads line numbers from git's own diff and handles CRLF files. If a walkthrough was written by hand, `crh validate --snap` fixes endpoints that are off by a line or two. |
| You want proof that nothing is sent | `crh config` shows the provider. With `file-bridge` there is no code path that opens an outbound connection. |

## Development

```bash
npm run check
```

runs the TypeScript compiler, ESLint and the unit tests (Vitest).

```bash
npm run build
```

```bash
npm run test:e2e
```

runs the Playwright smoke tests against the built viewer (`npx playwright install chromium-headless-shell` once).

Layout:

- `src/shared/` pure code used by the CLI, the server and the browser: diff parser, coverage check, schema, journal parser.
- `src/core/` git access, change sets, prepare, generate, export, config, Q&A service.
- `src/providers/` the provider adapters. Vendor SDKs may be imported only here (an ESLint rule enforces it).
- `src/server/` the local HTTP server. `src/web/` the React viewer. `src/cli/` the command line.
- `fixtures/sample/` a small sample change (base tree, head tree, diff, journal, walkthrough). `node scripts/make-sample-repo.mjs <dir>` turns it into a real git repository to try things on.

Not in version 1: posting comments to GitLab or GitHub, multiple users, hosting, authentication beyond the local token, mobile layouts.
