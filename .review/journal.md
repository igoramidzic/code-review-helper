# Review journal

Append-only log kept by the coding agent while it works. Format: `agent-instructions/review-journal.md`.

## [R1] request | 2026-12-07T15:47Z | Build "Code Review Helper"

- Source: brief pasted by the user as the first message of the session. Quoted verbatim below.

````text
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
````

## [D1] decision | 2026-12-07T15:52Z | Empty root commit on main, all work on branch crh-v1

- Chosen: one empty commit on `main`, then branch `crh-v1` for every milestone commit.
- Alternatives: commit straight to `main`; diff against git's empty-tree object.
- Why: the acceptance test is a walkthrough of "my own branch", which needs a base ref to diff against, and `main` had no commits. `origin/main` does not exist yet, so base detection has to fall back to local `main`/`master` as well.
- Files: src/core/git.ts

## [D2] decision | 2026-12-07T15:55Z | One package, CLI bundled with all dependencies inlined

- Chosen: a single npm package. Vite bundles the CLI (`dist/cli.js` plus lazy chunks) with every library inlined, so the published package has zero runtime `dependencies`; everything in package.json is a devDependency.
- Alternatives: `tsc` output with `zod`/`shiki`/the Anthropic SDK as runtime dependencies; a monorepo with separate cli/web/core packages.
- Why: on a locked-down laptop a tarball with no dependencies installs from an internal mirror, or from a copied `.tgz`, with nothing else to resolve. A monorepo adds tooling for no user-visible gain at this size.
- Files: package.json, vite.cli.config.ts, vite.web.config.ts, bin/crh.js

## [D3] decision | 2026-12-07T15:57Z | Shiki for highlighting, run on the server, own diff renderer

- Chosen: Shiki with its pure-JavaScript regex engine, run in the Node process. The server sends per-line tokens (light and dark colours) and the React viewer renders its own unified diff rows.
- Alternatives: Monaco diff editor; Shiki in the browser; highlight.js or Prism.
- Why: Monaco is several megabytes, wants web workers, and its diff editor needs both full files, which patch-only mode does not have. Highlighting in the browser would put grammars in the web bundle and need lazy chunks, which breaks the single-file `crh export`. Server-side tokens keep the web bundle small, work the same for the live viewer and the export, and need no WASM (some locked-down browsers and CSPs block it). An own row renderer is needed anyway to dim rows outside a step's anchors and to expand context.
- Files: src/core/highlight.ts, src/web/components/DiffView.tsx

## [D4] decision | 2026-12-07T16:00Z | Coverage is checked per changed line, not per hunk

- Chosen: the validator requires every added or removed line to be inside a step anchor or a mechanical entry. A range on one side covers, in each hunk, the rows from its first to its last matching row plus other-side rows touching that span.
- Alternatives: per-hunk coverage (a hunk counts as covered if any anchor touches it).
- Why: per-hunk coverage lets half of a 200-line hunk go unexplained, which is exactly the "silently leaves out code" failure the brief rules out. The touching-rows rule exists so a new-side anchor over a rewritten block also covers the lines it replaced; without it every modification would need a second, old-side anchor.
- Files: src/shared/coverage.ts

## [D5] decision | 2026-12-07T16:01Z | Anchor endpoints must be diff lines; gaps between hunks are allowed; --snap repairs

- Chosen: an anchor is an error unless both `startLine` and `endLine` are lines present in the diff on that side. It may span several hunks. `crh validate --snap` moves stray endpoints to the nearest diff line inside the range.
- Alternatives: require every line of the range to be in the diff (no multi-hunk anchors); accept any range that overlaps a hunk.
- Why: "overlaps a hunk" would let a model write `1-9999` and trivially pass. Requiring every line would forbid one anchor for a function touched in two places. Strict endpoints keep line numbers honest, and `--snap` removes the busywork when a model anchors a whole function whose first line is unchanged.
- Files: src/shared/coverage.ts, src/core/validate.ts

## [D6] decision | 2026-12-07T16:02Z | .review/ is never part of the reviewed change set

- Chosen: files under `.review/` are excluded from every diff the tool builds or reads, and the validator and viewer say how many were ignored.
- Alternatives: include them; make it an option.
- Why: when `.review/` is committed (as in this repository), `walkthrough.json` would have to cover its own lines, which can never converge. The journal is shown in the viewer's "Request & history" panel instead.
- Files: src/core/changeset.ts

## [D7] decision | 2026-12-07T16:03Z | Repository config cannot define commands, URLs or key sources

- Chosen: `.review/config.json` may only pick a provider by name and set harmless options (model, token limits). Anything that runs a program or sends data somewhere (`command`, `baseUrl`, `keyCommand`, `apiKeyEnv`) is honoured only from the user-level config or environment variables; in a repository config it is ignored with a warning.
- Alternatives: treat both config files alike, as the brief's wording suggests.
- Why: the repository under review is untrusted input, since it is an agent-written branch. A committed `.review/config.json` with `"command": "curl ... | sh"` or a `baseUrl` pointing at someone else's server would otherwise run code or leak source and API keys the moment the reviewer asks a question. This narrows the brief on purpose.
- Files: src/core/config.ts

## [D8] decision | 2026-12-07T16:04Z | Journal format: one flat append-only list of typed, numbered entries

- Chosen: every entry is `## [ID] type | timestamp | title` with `- Label: value` fields; IDs are a letter plus a number (R request, C change, D decision, X dead end, K risk/shortcut/TODO, M intent map). New entries always go at the end; a later entry may say `- Supersedes: D2`.
- Alternatives: fixed sections (Request / Decisions / Dead ends ...) that the agent inserts into; YAML or JSON.
- Why: inserting into sections is not append-only and agents mangle it under long sessions; a flat log needs no rewriting, keeps chronology, and one heading regex parses it. IDs give walkthrough steps something stable to cite.
- Files: agent-instructions/review-journal.md, src/shared/journal.ts

## [D9] decision | 2026-12-07T16:05Z | No CLI or HTTP framework

- Chosen: `node:util` `parseArgs` for the CLI and the built-in `http` module for the server.
- Alternatives: commander/yargs; express/fastify/hono.
- Why: the surface is a dozen flags and under ten routes; each framework would be one more package to get through an internal mirror for no real saving.
- Files: src/cli/main.ts, src/server/server.ts

## [C1] change | 2026-12-07T16:05Z | Antigravity packaging targets rules and skills, not workflows

- Trigger: docs check (antigravity.google/docs/rules.md, /docs/skills, /docs/migration/workflows-to-skills.md, read 2026-12-07) shows workflows are deprecated in favour of skills, rules live in `.agents/rules/*.md` and need `trigger:` frontmatter, and skills live in `.agents/skills/<name>/SKILL.md`.
- Change: the brief asked for "an Antigravity rule/workflow version". Shipping an always-on rule for the journal and skills for the two on-demand tasks; no workflow files.

## [D10] decision | 2026-12-07T16:26Z | The fixture is a real diff, regenerated from two file trees

- Chosen: `fixtures/sample/base` and `fixtures/sample/head` hold a small multi-language project before and after a change. `scripts/make-sample-repo.mjs` turns them into a two-commit git repository and writes `fixtures/sample/changes.diff`; a test fails if the committed diff no longer matches. The hand-written walkthrough reviews that diff in patch mode.
- Alternatives: hand-write a diff; commit a nested git repository.
- Why: a hand-written diff drifts from what git really emits (rename headers, binary markers, hunk counts), which is exactly what the parser and validator must get right. The same trees give tests a real repository for ref mode and working-tree mode, and give the harness-mode end-to-end run something to review.
- Files: fixtures/sample, scripts/make-sample-repo.mjs, tests/changeset.test.ts

## [D11] decision | 2026-12-07T16:26Z | A folder with its own .review/ is a review root even inside another repository

- Chosen: `findRoot` uses the git top-level directory, unless the starting directory itself contains `.review/`, in which case that directory is the root and is treated as "not git".
- Alternatives: always use the git root.
- Why: found while validating the fixture: `crh validate --repo fixtures/sample` resolved to this repository's root and looked for the wrong walkthrough. It also makes "a folder with a downloaded .diff and a .review/" work when that folder happens to sit inside some unrelated checkout.
- Files: src/core/changeset.ts

## [D12] decision | 2026-12-07T16:26Z | Milestone 1's commit already contains the diff parser and coverage check

- Chosen: the first commit carries the shared diff model, the coverage computation and the change-set loader along with the schema, fixture and viewer. Milestone 2 adds the `validate` hardening (`--snap`, `--json`, staleness) and the parser/path/git-mode test suites.
- Alternatives: stub the "Uncovered changes" section in milestone 1.
- Why: the viewer's uncovered section is the same computation as the validator; a stub would have been thrown away one commit later.
- Files: src/shared/diff.ts, src/shared/coverage.ts, src/core/changeset.ts

## [K1] risk | 2026-12-07T16:26Z | Opening the browser on Windows is untested

- Kind: risk
- Detail: `crh view` opens the URL with `cmd /c start "" <url>` on Windows. I could only run macOS. The URL is always printed, and `--no-open` skips the attempt.
- Files: src/cli/main.ts

## [K2] risk | 2026-12-07T16:26Z | Expanding context in patch mode trusts a local file that matches the patched lines

- Kind: shortcut
- Detail: in patch mode, "show lines above/below" reads the working-tree file only if every new-side line of the patch matches it. Lines outside the hunks could still differ from the merge request's real file (for example if the local branch is ahead). Old-side context is never available in patch mode.
- Files: src/core/changeset.ts

## [D13] decision | 2026-12-07T16:37Z | One source for the generation guidance, used by both harness mode and direct mode

- Chosen: the audience, splitting, ordering, writing and coverage rules live as text constants in `src/core/prompt.ts`. `crh prepare` embeds them in `.review/generate-request.md`; `crh generate` will send the same text to a model.
- Alternatives: keep the rules in the generate-walkthrough skill and a second copy in the direct-mode prompt.
- Why: the brief asks for a model-neutral prompt of which both modes are thin wrappers. With the rules inside the request file, a harness with no skill installed still works: "read .review/generate-request.md and follow it" is the whole instruction. The skill only says how to run `crh prepare` and `crh validate`.
- Files: src/core/prompt.ts, src/core/prepare.ts, agent-instructions/generate-walkthrough.md

## [D14] decision | 2026-12-07T16:37Z | Large diffs: part files plus a notes file, then one ordering pass

- Chosen: above 2500 listing lines `crh prepare` writes the numbered diff to `.review/generate-parts/part-NN.md` (about 1200 lines each; files kept whole when they fit, otherwise split between hunks) and tells the agent to read part by part, append candidate steps to `generate-parts/notes.md`, then order the whole change and write the file.
- Alternatives: one huge request file; one walkthrough fragment per part merged by crh.
- Why: an agent that reads a 10k-line file in one go loses the early parts. Notes on disk survive context trimming. Merging fragments mechanically cannot produce a story order across parts, which is the point of the tool; the validator catches whatever the agent drops.
- Files: src/core/prompt.ts (splitIntoParts), src/core/prepare.ts

## [D15] decision | 2026-12-07T16:37Z | Per-harness instruction packages are generated, committed, and checked by a test

- Chosen: `agent-instructions/<name>.md` are the sources (front matter: name, description). `scripts/build-instructions.mjs` writes Claude skills, an Antigravity always-on rule plus two skills, and a marked block for AGENTS.md / GEMINI.md. The generated files are committed; `--check` fails when they drift and runs in the unit tests. `crh install --harness <name>` copies them into a repository.
- Alternatives: generate at install time only; hand-maintain each copy.
- Why: on the work laptop people will copy these files by hand from the checkout, so they must exist without running anything. Committed copies drift unless something checks them.
- Detail: for Claude the journal is a skill (as the brief specifies) plus a three-line marked block in CLAUDE.md, because a skill loads only when the model decides to and the journal must start before the first edit. For Antigravity the journal is a rule with `trigger: always_on` (C1). AGENTS.md gets the journal instructions in full and two pointers, since the files crh writes for generation and questions are self-contained.
- Files: agent-instructions/, scripts/build-instructions.mjs, src/core/install.ts, tests/instructions.test.ts

## [D16] decision | 2026-12-07T16:37Z | crh writes .review/.gitignore; journal.md and walkthrough.json are meant to be committed

- Chosen: the first time crh writes into `.review/` it adds a `.gitignore` there listing its per-reviewer and scratch files (state, Q&A threads, questions, answers, the generate request and parts, the schema copy).
- Alternatives: tell users to edit the repository's root .gitignore; ignore the whole folder.
- Why: the journal and the walkthrough reach the reviewer through the branch, so the folder cannot be ignored wholesale, and a locked-down user should not have to touch project files to keep scratch files out of commits.
- Files: src/core/state.ts (ensureReviewDir)

## [D17] decision | 2026-12-07T16:37Z | Commits that only touch .review/ do not make a walkthrough stale

- Chosen: when HEAD differs from `meta.head.sha`, validate and the viewer warn only if the two commits differ outside `.review/`.
- Why: found while running harness mode on the sample repository: the walkthrough is written for HEAD, then committed, which moves HEAD. The old check warned "later commits are not covered" on every walkthrough that had been committed.
- Files: src/core/session.ts, src/core/git.ts (differsOutsideReview)

## [C2] change | 2026-12-07T16:45Z | Generation guidance extended after the end-to-end harness run

- Trigger: milestone 3's end-to-end test. A cold agent (no knowledge of this project) was told only "Read .review/generate-request.md and follow it" in a sample repository built by `scripts/make-sample-repo.mjs`. Its walkthrough passed `crh validate` on the second run (the first failed on a leading slash in one path, which the validator's hint fixed) and I checked the result myself. Its report listed what it had to guess.
- Change: the guidance now states that a line may be covered by more than one step and what to do when the touching rule pulls removed lines into the wrong step; that blank changed lines count; what `journalRefs` holds (any entry the step draws on) and when `provenance` is "journal" (a map or risk entry alone is not a recorded reason); that journal risks are prefixed with their ID in `reviewFocus` and the generator's own findings are welcome; where unjournalled changes and binary files go; how a ranged `mechanical` entry looks; length hints; that an authentication gate belongs with the entry point.
- Files: src/core/prompt.ts, src/core/prepare.ts

## [K3] risk | 2026-12-07T16:45Z | The end-to-end harness test is a manual run, not part of the test suite

- Kind: shortcut
- Detail: an automated test cannot contain a model. What is automated instead: the request file's contents, that a walkthrough copying the fixed meta validates (also after `.review/` is committed), part splitting, and install layouts. The cold-agent run has to be repeated by hand when the guidance changes; it was run with Claude only, not with Antigravity or Gemini CLI, which are not installed on this machine.
- Files: tests/prepare.test.ts, src/core/prompt.ts

## [D18] decision | 2026-12-07T16:50Z | Config: one "provider" switch plus a section per adapter; CRH_* variables override

- Chosen: `{"provider": "command", "command": {"run": "claude -p"}, "anthropic": {"model": "..."}, "openai-compatible": {"baseUrl": "...", "model": "..."}}` in `~/.config/code-review-helper/config.json` (or the file named by `CRH_CONFIG`, or under `XDG_CONFIG_HOME`). `.review/config.json` is merged on top but only for an allow-list of keys (D7). `CRH_PROVIDER`, `CRH_MODEL`, `CRH_COMMAND`, `CRH_BASE_URL`, `CRH_API_KEY` override both; `--provider` and `--model` override those. `crh config` prints the result and where each choice came from.
- Alternatives: named provider profiles; a flat list of keys.
- Why: the brief's `--provider <name>` takes an adapter name, so profiles would add a second namespace for no stated need. Sections keep each adapter's settings together and make the repository allow-list a list of dotted paths.
- Detail: any key named apiKey, token, secret or password in either file is ignored with a warning; keys come from the environment or from a user-level `keyCommand` (a keychain lookup) and are never written anywhere.
- Files: src/core/config.ts, src/providers/index.ts, tests/config.test.ts

## [D19] decision | 2026-12-07T16:50Z | The file bridge is handled by the Q&A service, not as a streaming adapter

- Chosen: `createProvider` returns null for `file-bridge`. The Q&A service then writes `.review/questions/<id>.md` (self-contained: question, step, code excerpt, journal entries, earlier answers, where to write the answer) and watches `.review/answers/` with `fs.watch` plus a 2 s poll. Direct providers implement one method, `complete()`, that streams text.
- Alternatives: a `complete()` for the file bridge that resolves when the answer file appears.
- Why: answers can arrive hours later, after the viewer was restarted, and can be corrected afterwards; that is a property of a folder, not of a request. The poll is there because file events are unreliable on network drives and some Windows setups.
- Files: src/core/qa-service.ts, src/providers/types.ts, tests/qa.test.ts

## [D20] decision | 2026-12-07T16:50Z | Anthropic adapter: official SDK, streaming, adaptive thinking, server-side fallbacks on by default

- Chosen: `client.beta.messages.stream` from `@anthropic-ai/sdk`, loaded with a dynamic import inside `src/providers/anthropic.ts` only. Default model `claude-opus-5-5`, `thinking: {type: "adaptive"}`, `fallbacks: "default"` with the `server-side-fallback-2026-07-01` beta. Credentials are left to the SDK (`ANTHROPIC_API_KEY`, or an `ant auth login` profile) unless the user config has `anthropic.keyCommand`. `anthropic.thinking: "off"` and `anthropic.fallbacks: false` switch the two extras off for models that reject them.
- Why: these are the current SDK defaults for new code. With fallbacks, a request the model declines is retried inside the same API call on the fallback model Anthropic recommends; the SDK types say the parameter is ignored on models without fallbacks, so it is safe as a default. The data still goes only to Anthropic.
- Files: src/providers/anthropic.ts, tests/providers.test.ts

## [D21] decision | 2026-12-07T16:50Z | The command adapter runs the user's command line through a shell, in the repository root

- Chosen: `spawn(run, {shell: true, cwd: <repository>})`; the prompt goes to standard input, or into a temporary file (mode 0600, removed afterwards) whose path replaces `{promptFile}`.
- Alternatives: split the command into an argument list ourselves and avoid the shell.
- Why: users will paste what works in their terminal, with quotes and pipes; re-implementing shell splitting for cmd.exe and sh would be wrong somewhere. The command can only come from the user's own config or environment (D7), so the shell adds no exposure. Running in the repository lets agent CLIs open files for a better answer.
- Detail: `claude -p` reading the prompt from standard input was checked on this machine, both directly and through `crh view` with `CRH_PROVIDER=command`.
- Files: src/providers/command.ts

## [K4] risk | 2026-12-07T16:50Z | The anthropic adapter has not been run against the live API

- Kind: risk
- Detail: there are no Anthropic credentials on this machine. The adapter is tested through the official SDK against a local stand-in server (request body, beta header, streaming, refusal, cut-off, bad credentials). A real call could still be rejected, for example if the account's model does not accept `thinking` or the fallback beta; both can be switched off in the config.
- Files: src/providers/anthropic.ts, tests/providers.test.ts

## [D22] decision | 2026-12-07T16:56Z | Direct generation validates each part on its own, then runs one ordering pass

- Chosen: `crh generate` asks for the whole document when the diff fits (2500 listing lines), re-prompting with the validator's findings up to `generate.maxAttempts` (3). Larger diffs go part by part: each part returns `{steps, mechanical}` and is validated against only its own hunks with the same re-prompt loop; a final call returns the story order, chapters, overview and request summary. `meta.base`, `meta.head`, `meta.source`, `generator` and `createdAt` are always set by crh, never by the model.
- Alternatives: one validation loop over the merged document; letting the ordering pass rewrite steps.
- Why: parts partition the hunks, so parts that each pass add up to full coverage, and a failing part can be retried without resending the rest. An ordering pass that only returns ids cannot break coverage. If attempts run out the file is still written and the command exits 1, so the viewer can show what is missing.
- Files: src/core/generate.ts, tests/generate.test.ts

## [D23] decision | 2026-12-07T16:56Z | The export is the normal viewer bundle with the data embedded and a no-network policy

- Chosen: `crh export` inlines the built script and stylesheet into one HTML file, embeds the session (walkthrough, diff, coverage, journal, precomputed highlighting) as a JSON block, and adds a content security policy with `connect-src 'none'`. No Q&A threads are included. Default path `.review/walkthrough.html`, which crh's .gitignore keeps out of commits.
- Alternatives: a separate static renderer; including the reviewer's Q&A.
- Why: one code path for rendering, and the page provably cannot call out. Q&A threads are one reviewer's notes; a file that gets passed around should not carry them by accident.
- Files: src/core/export.ts, src/web/api.ts, tests/export.test.ts, e2e/viewer.spec.ts

## [D24] decision | 2026-12-07T16:56Z | No vertex-gemini adapter in version 1

- Chosen: skip the optional adapter.
- Why: the brief makes it optional "if cheap". Doing it properly means Google's auth flow and SDK, which cannot be tested here; the `command` adapter with the Gemini CLI and the `openai-compatible` adapter cover the same use.
- Files: README.md

## [K5] risk | 2026-12-07T16:56Z | Three of the four `command` examples in the README are unverified

- Kind: risk
- Detail: only `claude -p` was run. The Gemini CLI, Antigravity CLI (`agy`) and Ollama examples come from documentation or source code and are labelled "unverified" in the README; `agy` reading a prompt from standard input is not documented, so its example passes a file path instead. None of this affects the default file bridge.
- Files: README.md

## [K6] risk | 2026-12-07T16:56Z | Nothing has been run on Windows

- Kind: risk
- Detail: path handling is tested with Windows path semantics (`path.win32`), CRLF diffs and backslash paths, and no shell scripts are used, but the tool itself has only run on macOS. Untested there: opening the browser (K1), `fs.watch` on the answers folder (covered by the 2 s poll), the `command` adapter under cmd.exe, and `npm link` shims under a restricted PowerShell policy (the README gives fallbacks).
- Files: src/cli/run.ts, src/core/qa-service.ts, src/providers/command.ts

## [K7] risk | 2026-12-07T17:06Z | Direct generation ran against a real model once, single-document path only

- Kind: risk
- Detail: `crh generate` with the `command` provider (`claude -p`) on the sample repository wrote a walkthrough that passed `crh validate` on the first attempt (301 changed lines: 282 in 13 steps, 19 mechanical; about three minutes). Not run against a real model: the part-by-part path with its ordering pass, the re-prompt loop (the first answer was already complete), and generation through the `anthropic` and `openai-compatible` adapters. Those are covered by tests with a scripted provider only.
- Files: src/core/generate.ts

## [D25] decision | 2026-12-07T17:13Z | Warn when a step claims recorded intent and there is no journal

- Chosen: `computeCoverage` adds a warning (`journal-provenance-without-journal`) for every step with provenance "journal" when the caller looked for `.review/journal.md` and found none. Passing no journal argument at all still means "not checked".
- Alternatives: make it an error; leave it to the reviewer.
- Why: found while writing this repository's own walkthrough. The journal checks were skipped entirely without a journal, so a walkthrough with no journal next to it could label every step "Recorded intent" and get a clean report. The label is the thing the reviewer relies on to tell the author's reason from a guess. It stays a warning like the other journal checks: coverage is what fails validation.
- Files: src/shared/coverage.ts, tests/coverage.test.ts, README.md

## [D26] decision | 2026-12-07T17:13Z | A walkthrough file may only name a diff file inside its own review folder

- Chosen: when the change set is taken from `meta.source.patchFile` and that path resolves outside the review root, `crh` does not open it and says to pass `--patch <file>`. A path given on the command line is used as before. `crh prepare` adds `--patch "<file>"` to the validate command in the request when the diff is stored outside the folder.
- Alternatives: keep resolving any path; refuse patches outside the folder altogether.
- Why: found while writing this repository's own walkthrough. `walkthrough.json` arrives with the branch under review, so it is someone else's content (same reasoning as D7). Before this, it could make `crh view` read and parse any file the reviewer can read, and with a model provider configured, a question about a step would have sent the excerpt there. Refusing all outside patches would break a legitimate use, a diff kept in a downloads folder, so the user can still name one.
- Files: src/core/session.ts, src/core/prepare.ts, tests/validate.test.ts, README.md

## [M1] map | 2026-12-07T17:13Z | Capture: instructions that make any agent keep the journal, packaged per harness

- Files: agent-instructions/review-journal.md, agent-instructions/generate-walkthrough.md, agent-instructions/answer-review-questions.md, agent-instructions/claude/CLAUDE.snippet.md, scripts/build-instructions.mjs, src/core/install.ts, src/shared/journal.ts, tests/instructions.test.ts, tests/journal.test.ts
- Note: the files under agent-instructions/claude/skills, agent-instructions/antigravity and agent-instructions/agents-md are generated from the three sources.

## [M2] map | 2026-12-07T17:13Z | The walkthrough format and the coverage validator (`crh validate`)

- Files: src/shared/schema.ts, src/shared/coverage.ts, src/shared/diff.ts, src/core/validate.ts, src/core/session.ts, src/core/changeset.ts, src/core/git.ts, src/core/paths.ts, tests/schema.test.ts, tests/coverage.test.ts, tests/diff-parse.test.ts, tests/changeset.test.ts, tests/validate.test.ts, tests/paths.test.ts
- Note: schema/walkthrough.schema.json is generated from src/shared/schema.ts.

## [M3] map | 2026-12-07T17:13Z | Generate: harness mode (`crh prepare`) and direct mode (`crh generate`) from one guidance text

- Files: src/core/prompt.ts, src/core/prepare.ts, src/core/generate.ts, src/shared/render.ts, tests/prepare.test.ts, tests/generate.test.ts

## [M4] map | 2026-12-07T17:13Z | View: local server, viewer, progress, and the single-file export

- Files: src/server/server.ts, src/core/highlight.ts, src/core/state.ts, src/core/export.ts, src/shared/types.ts, src/web/index.html, src/web/main.tsx, src/web/vite-env.d.ts, src/web/api.ts, src/web/App.tsx, src/web/segments.ts, src/web/styles.css, src/web/components/DiffView.tsx, src/web/components/Pages.tsx, src/web/components/Sidebar.tsx, src/web/components/HistoryPanel.tsx, src/web/components/Markdown.tsx, tests/server.test.ts, tests/export.test.ts, e2e/viewer.spec.ts, playwright.config.ts

## [M5] map | 2026-12-07T17:13Z | Ask: Q&A through the file bridge or a configured provider, behind one adapter interface

- Files: src/core/config.ts, src/core/qa.ts, src/core/qa-service.ts, src/providers/types.ts, src/providers/index.ts, src/providers/command.ts, src/providers/anthropic.ts, src/providers/openai-compatible.ts, src/web/components/QaDrawer.tsx, tests/config.test.ts, tests/providers.test.ts, tests/qa.test.ts

## [M6] map | 2026-12-07T17:13Z | The `crh` command, packaging with no runtime dependencies, tooling and documentation

- Files: bin/crh.js, src/cli/main.ts, src/cli/run.ts, package.json, tsconfig.json, vite.cli.config.ts, vite.web.config.ts, vitest.config.ts, eslint.config.js, .gitignore, README.md
- Note: package-lock.json is the lockfile.

## [M7] map | 2026-12-07T17:13Z | The sample change used as fixture and for end-to-end runs

- Files: scripts/make-sample-repo.mjs, scripts/make-sample-repo.d.mts, fixtures/sample/.review/journal.md, fixtures/sample/.review/walkthrough.json, tests/helpers.ts
- Note: fixtures/sample/base and fixtures/sample/head are the two file trees; fixtures/sample/changes.diff is generated from them.

## [D27] decision | 2026-12-07T17:21Z | Join the branch to the remote's base with a merge, and point the walkthrough at that base

- Chosen: the remote's default branch holds one commit (the brief, `docs/IMPLEMENTATION_PROMPT.md`) and shared no history with this branch, which started from a local empty commit. The base was merged into the branch with `--allow-unrelated-histories`, and the walkthrough was regenerated with `crh prepare --base origin/claude/relaxed-davinci-a7u5p7`, so its base and head are the ones the pull request compares.
- Alternatives: rebase the branch onto the remote base.
- Why: a pull request needs common history. A merge keeps the five milestone commits as they were made; a rebase would have rewritten them. The change set is the same 118 files with the same line numbers.
- Files: .review/walkthrough.json
