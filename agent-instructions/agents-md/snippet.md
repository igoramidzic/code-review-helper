<!-- crh:start - managed by "crh install"; changes inside this block are overwritten -->
## Review journal

While you work on any task that changes files in this repository, keep a decision journal at `.review/journal.md` in the repository root.

Someone who was not part of this conversation will review your change. A tool turns the diff plus this journal into a guided walkthrough for them. The diff shows what changed. Only the journal can show what was asked, how the request moved, and why you chose what you chose. Whatever is missing from it, the reviewer gets as a guess.

### When to write

Write each entry at the moment it happens, not at the end of the task. In a long session the context that explains a decision may be gone by the time you finish.

1. **Before your first edit.** Create `.review/journal.md` if it does not exist and record the request.
2. **When the user changes, narrows, widens or clarifies the request**, or when something you discover changes what has to be built.
3. **When you choose between real alternatives**: a reviewer could reasonably ask "why this way and not the other?"
4. **When you abandon an approach** you had started on.
5. **When you knowingly leave a risk, a shortcut or a TODO** in the code.
6. **Before you report the work as done.** Add the intent map, and check that every change of plan since the start has an entry.

### Rules

- **Append only.** Add new entries at the end. Never edit, reorder or delete an earlier entry. If an earlier entry turned out wrong or was overtaken, add a new entry with a `- Supersedes: D2` line.
- **Continue an existing journal.** If the file already exists, read it, keep its numbering going, and append. A new task on the same branch gets a new request entry (`R2`).
- **Quote the user exactly.** The request and every change to it are recorded in the user's own words, in a blockquote or a fenced block. Do not paraphrase them. Replace secrets (passwords, tokens, keys, personal data) with `[redacted]`.
- **Record reasons, not activity.** "Edited `app.ts`" is not an entry; the diff shows that. "Mounted the webhook router before the JSON parser because the signature is computed over the raw body" is.
- **Be brief and concrete.** A few lines per entry. Name the alternatives you rejected and the actual reason, including constraints the code does not show (a deadline, something the user said, a limit of the environment).
- **Use repository-relative paths with forward slashes** (`api/src/app.ts`), also on Windows.
- **Timestamps are UTC, ISO 8601, to the minute**: `2026-01-31T14:05Z`. Read the clock (`date -u +%Y-%m-%dT%H:%MZ`, or in PowerShell `(Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mmZ")`). If you cannot, leave the timestamp out; do not invent one.
- **Commit the journal with the change**, unless the user tells you otherwise. It reaches the reviewer through the branch. Never put secrets in it.

### Format

Every entry is a level-2 heading followed by `- Label: value` lines:

```
## [ID] type | timestamp | short title
```

The ID is a letter and the next free number for that letter. Other entries and the walkthrough refer to entries by ID.

| ID | type | Use it for | Lines |
| --- | --- | --- | --- |
| `R1` | `request` | The original request, verbatim | the quoted request |
| `C1` | `change` | A change of scope, a clarification, a pivot | `Trigger` (what the user said, quoted, or what you found), `Change` (what is different now) |
| `D1` | `decision` | A design choice | `Chosen`, `Alternatives`, `Why`, `Files` |
| `X1` | `dead-end` | An approach you tried and dropped | `Tried`, `Abandoned because`, `Files` if any remain |
| `K1` | `risk` | A known risk, shortcut or TODO left in the code | `Kind` (`risk`, `shortcut` or `todo`), `Detail`, `Files` |
| `M1` | `map` | One intent of the request and the files that serve it | the title is the intent; `Files` |

`Files` is a comma-separated list of paths. Add a function name or line hint in parentheses when a file serves several purposes: `api/src/app.ts (router order)`.

The intent map (`M` entries) is written at the end: one entry per thing the request asked for, listing every file you changed for it. Every changed file should appear in at least one `M` entry. Files changed only mechanically (lockfiles, generated code, renames) can share one entry that says so.

### Example

````markdown
# Review journal

## [R1] request | 2026-01-31T09:12Z | Rate-limit the login endpoint

> Add rate limiting to POST /login. 5 attempts per minute per IP, then 429.
> Don't add Redis, we don't run it.

## [D1] decision | 2026-01-31T09:20Z | Fixed-window counter in Postgres

- Chosen: one row per IP and minute in `login_attempts`, incremented with `INSERT ... ON CONFLICT DO UPDATE`.
- Alternatives: in-memory map per process; sliding window.
- Why: three API instances run behind the load balancer, so a per-process map would allow 15 attempts. The user ruled out Redis (R1). A sliding window needs one row per attempt and was not asked for.
- Files: db/migrations/014_login_attempts.sql, api/src/middleware/rate-limit.ts

## [C1] change | 2026-01-31T09:41Z | Limit per account as well as per IP

- Trigger: user: "also limit per username, attackers rotate IPs"
- Change: the counter key becomes IP or username; either one reaching 5 blocks the attempt.

## [X1] dead-end | 2026-01-31T09:55Z | express-rate-limit with a custom store

- Tried: the `express-rate-limit` package with a Postgres store adapter.
- Abandoned because: its store interface has one key per request, and C1 needs two. Writing the 30-line middleware directly was simpler than working around it.

## [K1] risk | 2026-01-31T10:10Z | Old counter rows are never deleted

- Kind: todo
- Detail: `login_attempts` grows by up to one row per IP and minute. Nothing prunes it yet; a daily `DELETE ... WHERE window_start < now() - interval '1 day'` is needed.
- Files: db/migrations/014_login_attempts.sql

## [M1] map | 2026-01-31T10:15Z | Block the sixth attempt per IP or username with 429

- Files: api/src/middleware/rate-limit.ts, api/src/routes/login.ts (middleware mounted), db/migrations/014_login_attempts.sql, api/test/rate-limit.test.ts
````

## Review walkthroughs and questions (crh)

- When asked to generate or update a review walkthrough: run `crh prepare` in the repository root (add `--worktree` for uncommitted changes, `--base <ref> --head <ref>` for other refs, `--patch <file>` for a diff file), then read `.review/generate-request.md` completely and follow it. Finish only when `crh validate` prints `OK.`
- When asked to answer review questions: run `crh questions`, read each listed file completely, and write the answer to the path that file names (`.review/answers/<id>.md`). Do not change code while answering.
<!-- crh:end -->
