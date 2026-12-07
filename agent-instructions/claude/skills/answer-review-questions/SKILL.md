---
name: answer-review-questions
description: "Answer the questions a reviewer asked in the crh review viewer. Use when asked to answer review questions, when the user says they asked something in the walkthrough viewer, or when there are files in .review/questions/ without a matching file in .review/answers/."
---

<!-- Generated from agent-instructions/answer-review-questions.md by scripts/build-instructions.mjs. Edit the source, not this file. -->

# Answer review questions

A reviewer reading a walkthrough in the `crh` viewer can ask a question about the step in front of them. With no model configured, the viewer saves each question as a file and waits for an answer file to appear. You write that answer.

## Steps

1. **Find the open questions.** Run `crh questions` in the repository root. It lists every question that has no answer yet, with the path of its file. Without `crh` on the PATH: an open question is a file `.review/questions/<id>.md` for which `.review/answers/<id>.md` does not exist.

2. **Read the question file completely.** It is self-contained: the question, the walkthrough step it was asked on, the code of that step with line numbers, the related journal entries, and earlier questions on the same step.

3. **Work out the answer from the code.** The question file shows only the step's hunks. Open the files it names in the repository when you need more, and read `.review/journal.md` for the author's reasons. If the review is of a branch that is not checked out, read files with `git show <head sha>:<path>`; the head commit is in `.review/walkthrough.json` under `meta.head.sha`.

4. **Write the answer** to the path the question file names, `.review/answers/<id>.md`, as Markdown. Write only the answer: no front matter, no repetition of the question. The viewer shows it under the question within a few seconds.

5. Answer the remaining open questions the same way, oldest first.

## How to answer

- The reader is a senior engineer who reads code fluently but may not know this part of the stack. Skip language basics; explain the framework idiom, library behaviour or system property the question turns on.
- Be specific to this code: name the functions, files and lines involved (`api/src/app.ts:14`).
- Say which parts of the answer come from the journal (the author's recorded reason) and which you inferred from the code.
- If the question cannot be settled from the repository, say what is missing and what would settle it. Do not guess.
- If the question reveals a real problem in the change, say so plainly.
- Keep it short: a few paragraphs at most, with a small code excerpt only when it carries the point.
- Do not change any code while answering. The reviewer asked a question; they did not ask for a fix.
