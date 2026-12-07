---
name: generate-walkthrough
description: "Generate a guided review walkthrough (.review/walkthrough.json) of the changes on a branch, in the working tree, or in a .diff file, using the crh tool. Use when asked to prepare, generate or update a code review walkthrough, a review guide, or a \"story\" of a change for a reviewer."
---

<!-- Generated from agent-instructions/generate-walkthrough.md by scripts/build-instructions.mjs. Edit the source, not this file. -->

# Generate a review walkthrough

`crh` (Code Review Helper) turns a change into a step-by-step walkthrough a reviewer reads in a local viewer. You write the walkthrough; `crh` prepares the request and checks your result. Nothing is sent anywhere: everything goes through files in `.review/`.

## Steps

1. **Prepare the request.** In the repository root run one of:

   ```
   crh prepare                              # current branch against the merge-base with origin/main or origin/master
   crh prepare --base <ref> --head <ref>    # two named refs
   crh prepare --worktree                   # uncommitted changes
   crh prepare --patch <file.diff>          # a diff file, when the branch is not available locally
   ```

   Add `--context "<text>"` or `--context-file <file>` to pass on anything the user told you about the change (a ticket, a description). If `crh` is not on the PATH, use `npx code-review-helper` in its place (the package is `code-review-helper`; never run `npx crh`, which is a different package), or ask the user where code-review-helper is checked out and run `node <that folder>/bin/crh.js`.

2. **Follow the request file.** `crh prepare` writes `.review/generate-request.md` and prints its path. Read that file completely and do what it says. It contains the diff with line numbers, the journal if there is one, the writing rules, and the exact output format. For a large change it points to part files under `.review/generate-parts/`; read all of them.

3. **Write `.review/walkthrough.json`**, as the request file describes.

4. **Validate, and repeat until it passes.** Run the validate command the request file gives (normally `crh validate`). It parses the real diff and reports every changed line that no step covers and every range that does not match the diff. Fix what it reports and run it again. `crh validate --snap` repairs ranges whose endpoints fall just outside a hunk. Do not report the walkthrough as done until the command prints `OK.`

5. **Tell the user** that the walkthrough is ready and that `crh view` opens it.

## What makes a good walkthrough

The request file has the full rules. The ones that matter most:

- Order the steps as a story (entry point, then data and contracts, then core logic, then wiring, then tests), not in file order.
- Group by concept. One step may point at ranges in several files.
- Take the reason for each change from `.review/journal.md` when it is recorded there and cite the entry IDs. When it is not, say what the code appears to do and mark the step as `"provenance": "inferred"`. Never present a guess as the author's recorded intent.
- Cover every changed line: each one is either inside a step or listed under `mechanical` with a one-line reason.
- Write for a senior engineer who may not know this part of the stack: skip language basics, explain framework idioms.
