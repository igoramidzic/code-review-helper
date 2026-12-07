# Build "Code Review Helper": guided, story-style walkthroughs of agent-written changes

You are building a new project from an empty repository. Read this whole brief before you start. Where it leaves a choice open, make the decision yourself and write it down (see "Dogfood the journal" below). Ask me only if you are truly blocked.

## The problem

When a coding agent opens a merge request, the diff is often too large for a human reviewer to hold in their head. Reading files in alphabetical order, the way diff viewers show them, doesn't tell you why anything changed or in what order the pieces make sense.

## What we're building

A local tool that turns a branch's changes into a **guided walkthrough** that a reviewer steps through like a story. Each step shows one coherent piece of the change (a function, a group of related hunks, a file) and explains **why** it exists and **how** it works. The reviewer can:

- go **next / back**, and **jump** to any step from an outline
- **skip** a step they're comfortable with, or mark it understood
- **ask follow-up questions** about the current step and get answers in context
- see their progress, and pick up where they left off

**Audience:** a senior engineer who reads code fluently but isn't necessarily an expert in every part of the stack (for example a backend engineer reviewing React, Terraform, or SQL migrations). Don't explain what a for-loop is. Do explain framework-specific idioms, non-obvious library behaviour, and anything a reviewer from another part of the stack would need in order to judge correctness.

## Hard constraints (read carefully: these shape the architecture)

1. **Locked-down corporate laptop.** The main user works on a bank-issued Windows laptop. Assume:
   - The tool may **not** be able to reach the GitLab API, so merge requests are reviewed from a **local git clone**. Never require GitLab or GitHub credentials. Remote integrations, if any, are optional extras.
   - Chrome Web Store installs and unpacked extensions may be blocked by policy, and admin rights are unavailable. **Don't build a browser extension or anything that needs installing as admin.**
   - Node.js LTS and an internal npm mirror are probably available, but keep dependencies few and mainstream. No native modules (no node-gyp), no Electron, no Python requirement.
   - It must work on **Windows, macOS and Linux**: use `path` APIs and no bash-only scripts, and test path handling with backslashes.
   - **No telemetry and no outbound network** except calls to an LLM provider the user explicitly configured. Source code must never go anywhere else.
2. **LLM-agnostic.** At work the only sanctioned AI is **Google Antigravity** (`agy`) with Gemini models, and there may be **no API key** at all, only the IDE agent. On a personal machine the user wants to switch freely between Claude (Claude Code CLI or the Anthropic API), Gemini, or others. So:
   - The tool must be fully usable with **no API key**, by having the user's existing agent harness do the LLM work through files (see "Harness mode").
   - Direct model calls go through one small **provider adapter** interface. Nothing outside the adapters may import a vendor SDK.

## Architecture: three decoupled pieces joined by plain files

```
 (1) CAPTURE (while coding)        (2) GENERATE (before review)        (3) VIEW (during review)
 agent keeps a decision journal --> agent/CLI writes walkthrough.json --> local web viewer
 .review/journal.md                 validated against a schema           + follow-up Q&A
```

Everything lives in a `.review/` folder in the repository under review (it should be git-ignorable or committable, the user's choice). Because the pieces only talk through files, any harness (Antigravity, Claude Code, Gemini CLI, Cursor…) can do pieces 1 and 2, and the viewer never cares which model was used.

### (1) Capture: a portable "review journal" instruction set

The user's second idea: earlier in the pipeline, the coding agent should write down the reasoning that a reviewer will later need. Create `agent-instructions/review-journal.md`: a self-contained, model-neutral instruction file that tells any coding agent to keep `.review/journal.md` up to date while it works, with:

- the **original request**, quoted verbatim, with a timestamp
- **how the request changed over time**: each clarification, scope change or pivot, what triggered it, and when
- **decisions**: what was chosen, the alternatives considered, and why (one entry per meaningful choice, short)
- **dead ends**: things tried and abandoned, and why
- **known risks, shortcuts, and TODOs** the reviewer should look at
- a **map of intent to files**: which files and areas serve which goal

Keep the journal format simple, append-only markdown with light structure (headings plus a few fixed field labels) so that both humans and the generator can read it. Ship the same content packaged for each harness, generated from one source by a script, so the copies never drift apart:

- `agent-instructions/claude/skills/review-journal/SKILL.md` (Claude Code skill format, with frontmatter)
- an `AGENTS.md` / `GEMINI.md` snippet that can be pasted in
- an Antigravity rule/workflow version. Check Antigravity's current docs for the format it expects. If you can't confirm it, ship the plain-markdown version and document how to paste it in as a rule.

### (2) Generate: walkthrough.json

**Input** is the change set, chosen in any of these ways:
- `--base <ref> --head <ref>` in a local repository (default: merge-base of `origin/main` or `origin/master` with `HEAD`; auto-detect which exists)
- the working tree's uncommitted changes
- a **`.diff` / `.patch` file** (important: on GitLab the user can often download an MR's patch from the browser by adding `.diff` to the MR URL, even when API access is blocked). Patch-only mode still has to work when the files aren't available locally; it just shows less surrounding context.

Plus `.review/journal.md` if present, plus optional free-text context from the user (for example the ticket description pasted in).

**Output** is `.review/walkthrough.json`, defined by a **versioned JSON Schema** (write it with zod or similar and export the JSON Schema file too). At minimum:

- `meta`: schema version, base/head SHAs, generator (harness/model name as free text), created-at, and a summary of the original request and how it evolved (from the journal)
- `overview`: the story in a few sentences, plus a suggested reading order with the reason for it
- `steps[]`, each with:
  - `id`, `title`, and an optional `chapter` grouping
  - `anchors[]`: `{file, startLine, endLine, side: "old"|"new"}` pointing into the diff
  - `why`: the reason this change exists, linked to journal decision IDs when the journal has one
  - `how`: how it works, written for a senior engineer from another part of the stack
  - `contextNotes[]`: short explanations of stack-specific concepts the reader may not know (for example "React `useEffect` cleanup runs before the next effect")
  - `reviewFocus[]`: what to scrutinise here (risks, edge cases, security, things the agent was unsure of)
  - `provenance`: `"journal"` (stated by the authoring agent) vs `"inferred"` (reconstructed by the generator from the code). **Show this in the UI**, because reviewers need to know whether a "why" is recorded intent or an after-the-fact guess.
- `mechanical[]`: a bucket for hunks that don't deserve a step (lockfiles, generated code, renames, formatting), each with a one-line reason

**Coverage validator (non-negotiable):** write a deterministic `validate` command that parses the real diff and fails if any changed hunk is neither covered by a step anchor nor listed in `mechanical`, or if an anchor points at lines that aren't in the diff. A walkthrough that silently leaves out code is worse than none. The viewer must also show any uncovered hunks in an "Uncovered changes" section, so nothing can hide.

**Story-ordering guidance for the generator prompt:** lead with the entry point or the user-visible behaviour, then the data model and contracts, then core logic, then wiring and config, then tests (or show tests next to the code they cover when that reads better). Group by *concept*, not by file. Prefer steps of one function or one coherent hunk group; split anything a reviewer can't take in at once.

**Two ways to produce it:**

- **Harness mode (default, no API key).** `crh prepare` writes `.review/generate-request.md`: a complete, self-contained prompt that includes the diff (or instructions to run the git command, if the diff is huge), the journal, the schema, the ordering guidance and the output path. The user tells their agent (Antigravity, Claude Code, whatever) "follow .review/generate-request.md". The agent writes `walkthrough.json`, then runs `crh validate` and fixes any gaps itself. Also ship this as an installable skill/rule, like the journal instructions.
- **Direct mode (optional).** `crh generate --provider <name>` calls an adapter, validates the result, and re-prompts the model with the validator's errors up to N times.

Large diffs: chunk by file or concept, generate the steps in passes, then run a final ordering pass. Design for diffs of several thousand lines.

### (3) View: local web viewer

**Decision already made: a local web app served on localhost by the CLI**, not a Chrome extension and not React Native. Reasons: extensions are likely blocked by policy on the work laptop and can't reach a local git checkout anyway; React Native targets phones, and you don't review a 3,000-line diff on a phone; a localhost page runs in any browser with no install beyond `npx`/Node. Don't revisit this unless you hit a hard blocker, and if you do, record why in the journal.

- Stack: TypeScript everywhere. React + Vite for the UI. A small Node HTTP server (built-in `http` or a single lightweight framework) that the CLI starts. Use a proper diff/code renderer with syntax highlighting (for example Shiki, or Monaco's diff editor if the bundle size is acceptable; record your choice and the reason). Bind to `127.0.0.1` only, on a random free port, with a per-session token in the URL, so other local processes and users can't read the code.
- Layout: an outline/progress sidebar (chapters, steps, done/skipped state); a main pane with the step's narrative (why / how / context notes / review focus / provenance badge) next to the anchored diff hunks, with expandable surrounding context; and a Q&A drawer.
- Navigation: keyboard first (`j`/`k` or arrow keys for next/back, `s` skip, `u` mark understood, `?` to ask, `o` outline), plus buttons. Make every control obvious to discover.
- A "Request & history" panel showing the original request and how it changed (from the journal).
- Progress persists per walkthrough (keyed by head SHA) in `.review/state.json`, so it survives restarts and works offline.
- **Follow-up questions** go through the same adapter abstraction, with a **file bridge** as the default:
  - **File bridge (works with no API key):** asking a question writes `.review/questions/<id>.md` with the question, the step, the anchored code and the relevant journal excerpts. The user tells their agent "answer the pending review questions" (ship a skill/rule for that too). The agent writes `.review/answers/<id>.md`, and the viewer watches the folder and shows the answer inline. There's also a one-click "Copy question with context" button for pasting into any chat.
  - **Direct providers:** if one is configured, the answer streams into the drawer.
  - Q&A threads are saved alongside the walkthrough.
- `crh export` writes a single self-contained static HTML file (walkthrough plus diff embedded, read-only, no Q&A) for sharing with a colleague or attaching to the MR.

## Provider adapters

One interface, roughly `complete({system, messages, maxTokens, stream}) -> AsyncIterable<string>`, picked through `.review/config.json` or `~/.config/code-review-helper/config.json` (env vars override it). Implement:

1. `file-bridge`: the default, described above (Q&A only; generation in this mode is harness mode).
2. `command`: **the key agnostic adapter.** It runs a user-configured shell command, writes the prompt to stdin (or a temp file, using a `{promptFile}` placeholder) and reads the answer from stdout. This covers `claude -p`, `gemini -p`, an Antigravity CLI if `agy` offers a headless mode, Ollama, and so on, with no code changes. Document example configs for each, but **verify each CLI's flags** from its `--help` or docs instead of guessing. If you can't verify one, label the example "unverified".
3. `anthropic`: the Anthropic Messages API through the official SDK, with the model chosen in config (no hard-coded default beyond a sensible current one).
4. `openai-compatible`: a base URL plus model, which covers many gateways and local servers.
5. Optional, if cheap: `vertex-gemini`.

Keys come only from env vars or the OS keychain, and never get written to `.review/`.

## Deliverables and milestones

Work in this order, committing at each milestone with the tests passing:

1. **Schema plus fixture plus viewer.** The walkthrough schema, a hand-written realistic fixture (about 10 steps over a multi-language diff), and the viewer rendering it with navigation, skip, progress and the uncovered-changes section.
2. **Diff ingestion plus validator.** Git ref mode, working-tree mode and patch-file mode; the hunk parser; `crh validate` with clear error output. Unit tests, including Windows paths, renames, binary files, deleted files and CRLF.
3. **Capture and harness generation.** The journal instructions with their per-harness packaging, `crh prepare`, and the generation skill/rule. End-to-end test: run harness mode yourself on a sample repository and check the output passes `validate`.
4. **Q&A.** The file bridge with the folder watcher, the copy-with-context button, and the `command` and `anthropic` adapters.
5. **Polish.** `crh export`, the `openai-compatible` adapter, the README (a 5-minute quick start for **both** the "Antigravity at work, no API key" and "Claude on my personal machine" setups), and a troubleshooting section for locked-down machines.

CLI name: `crh` (code-review-helper). It should run with `npx` from a local checkout and also through `npm link`.

Quality bar: strict TypeScript, ESLint, Vitest for unit tests, and one Playwright smoke test for the viewer. CI config is optional. Keep the build output small enough that installing from an internal npm mirror is painless.

## Dogfood the journal

From your first commit, keep `.review/journal.md` in **this** repository by following the journal instructions you're building: record this brief as the original request, plus your decisions, dead ends and changes of direction. When you finish, generate a walkthrough of your own branch in harness mode, make sure it passes `crh validate`, and leave it in place. That's the acceptance test: I'll review your work using the tool you built.

## Out of scope for v1

Posting comments back to GitLab/GitHub, multi-user review, hosting, authentication beyond the localhost token, and mobile.
