# AI_WORKFLOW

> **Draft for the candidate, not yet final.** Sections marked `[TODO: ...]` must be replaced with what actually happened when you built this, in your own words. Delete this note before submitting.

## 1. Why I used AI, and what I decided myself

I used Claude to scaffold the project: the `package.json` and TypeScript setup, the Express wiring, and a first pass at the tests. I also used it to review my extraction regex and to explain the `node:sqlite` API, which I had not used before.

I decided these parts myself:
- **The data model.** I kept a `changes` log and marked removed items `inactive` instead of deleting them, because the brief says not to lose older history. [TODO: say whether this was your decision or one you accepted after pushback, and why.]
- **Goals are single-valued and superseded, not deleted.** I chose this to handle "a student changes their mind".
- **Atomic writes.** One note = one transaction, with the AI call kept outside the transaction so a slow model does not hold the database.
- **Trust boundary.** Model output is treated as untrusted and validated, with a rule-based fallback.

I did not let AI choose the database or the extraction strategy. [TODO: confirm or correct this.]

## 2. How I used AI to think through the problem

**Example 1: schema design.** [TODO: paste the real prompt you sent when planning the tables, and say what you changed after reading the answer.]

**Example 2: a goal changes.** [TODO: paste your real prompt about "the student changes their mind". Note what the first suggestion was and what you kept or rejected.]

**Example 3: duplicates.** [TODO: paste the real prompt about duplicate notes. Explain why you chose a unique index on the note hash rather than comparing text on every request.]

**A mistake I caught.** [TODO: describe a real bad suggestion from the AI. Candidates from this build: an early version of the goal logic recorded a `superseded` change even when there was no previous goal, so the first goal showed the wrong action. I fixed it and added the first-goal case to the logic. Confirm this matches what you saw, or replace it with your own example.]

## 3. What I would do next

If 50,000 students started sending notes with real AI calls, I expect these problems first:

1. **Latency and cost.** Every note would wait on a model call. I would move extraction to a background queue, return `202 Accepted` immediately, and cache results by note hash. I would also use a smaller model for simple notes.
2. **AI mistakes.** The model will sometimes invent skills or misread "dropped". I would store `extracted` output for every update so bad extractions can be audited, add a confidence field, and ask for confirmation on goal changes instead of applying them silently.
3. **Concurrent updates.** Two notes for the same student can arrive at the same moment. SQLite handles this with a single writer, which will not scale. I would move to Postgres and use a per-student lock or optimistic versioning on the profile row, so the second update sees the first one's result.

Other things I would add: a per-student rate limit, retention rules for the notes text (it is personal data), and a way to reprocess old notes when the extractor improves.
