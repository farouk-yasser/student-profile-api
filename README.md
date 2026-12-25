# EduLens – Student Profile API

A small REST service that turns short student notes into a structured, auditable profile.

- `POST /students/:id/updates` – send a note, get back what changed
- `GET /students/:id/profile` – current profile plus a "what changed recently" log

Stack: Node.js 22 + TypeScript, Express, Zod, and SQLite (built-in `node:sqlite`, so no native build step).
No paid AI key is needed: extraction is rule-based by default, and an AI extractor can be plugged in.

## Run it

Requirements: Node.js **22.13+** (for the built-in `node:sqlite` module).

```bash
npm install
cp .env.example .env     # optional: PORT and DATABASE_PATH
npm start                # http://localhost:3000
```

Run the tests:

```bash
npm test                 # 9 tests: happy path, history, de-duplication, bad input, AI fallback
npm run typecheck
```

## Try the endpoints

```bash
# 1. Send a note
curl -X POST http://localhost:3000/students/farouk/updates \
  -H "content-type: application/json" \
  -d '{"text":"I dropped biology club, built a Discord bot in TypeScript, and now want a remote backend internship."}'

# 2. Send a note that changes the goal
curl -X POST http://localhost:3000/students/farouk/updates \
  -H "content-type: application/json" \
  -d '{"text":"I now want to work as a .NET backend developer. I know Node.js and SQLite."}'

# 3. Get the profile and the change log
curl http://localhost:3000/students/farouk/profile

# Bad input returns a helpful error instead of crashing
curl -X POST http://localhost:3000/students/farouk/updates \
  -H "content-type: application/json" -d '{"text":"   "}'
# -> 400 {"error":{"code":"validation_failed","message":"text must not be empty"}}
```

Sending the exact same note twice returns `200` with `"duplicate": true` and no new changes.

## Response shapes

`POST` returns `201` (or `200` for a duplicate):

```json
{
  "studentId": "farouk",
  "duplicate": false,
  "updateId": 1,
  "extractionSource": "rules",
  "extracted": { "skills": ["TypeScript"], "interests": [], "experiences": ["Built a Discord bot in TypeScript"], "goals": ["remote backend internship"], "removals": [{ "category": "interest", "value": "biology club" }] },
  "changes": [
    { "action": "added", "category": "skill", "value": "TypeScript", "previousValue": null }
  ]
}
```

`action` is one of `added`, `reactivated`, `superseded` (a goal was replaced; `previousValue` holds the old goal), or `deactivated` (an interest was dropped).

`GET` returns the active `profile` (skills, interests, experiences, one goal), each item with the `sourceNote` that produced it, plus `recentChanges` (the last 20 changes, newest first).

Errors use one shape: `{ "error": { "code": "...", "message": "..." } }`. Codes: `validation_failed`, `invalid_json`, `invalid_student_id`, `student_not_found`, `payload_too_large`, `not_found`, `internal_error`.

## Design decisions

**Data model (four tables).**
- `updates` stores every accepted note verbatim. It is the audit trail, and a unique `(student_id, text_hash)` index stops the same note from being applied twice.
- `profile_items` holds skills, interests, experiences and goals. Nothing is hard-deleted. Items are marked `inactive` (dropped) or `superseded` (replaced goal), so history is never lost.
- `changes` is an append-only log that powers "what changed recently" and links each change to the note that caused it.
- A partial unique index allows only one *active* copy of an item per student. This is the database-level guard against duplicates.

**Goals are single-valued.** A new goal supersedes the old one, and the change log keeps both. Setting the same goal again changes nothing.

**Duplicates.** Notes are compared after whitespace normalisation and lowercasing. Items already active are skipped, not re-added, and "dropped X" only deactivates something that exists.

**Consistency.** All writes for one note happen inside one `BEGIN IMMEDIATE` transaction, so a note is either fully applied or not at all. The AI call happens *outside* the transaction so a slow model never holds the database lock.

**AI output is untrusted.** Whatever an extractor returns is parsed (fenced JSON is accepted) and validated with a Zod schema (types, lengths, max 1 goal). If it is not valid JSON, fails the schema, or the call throws, the service falls back to the rule-based extractor and records `extractionSource: "rules_fallback"`. The request still succeeds.

**Rule-based extractor.** It recognises known technologies anywhere in the note, and clause patterns such as `built…`, `now want…`, `dropped…`, `joined…` and `I know…`. It is deliberately simple and English-only. Its limits are listed below.

## Plugging in a real AI model

`ProfileService` takes an optional `extractor: (text) => unknown | Promise<unknown>`. Return the JSON shape from `src/extract.ts` (`skills`, `interests`, `experiences`, `goals`, `removals`) and it is validated automatically. To wire one up, pass the extractor in `src/server.ts`. I did not run a live model call for this submission, so that path is tested only with a stubbed extractor (see the `AI output handling` tests).

## Limitations / known trade-offs

- Only English notes are understood. Arabic notes would fall back to the known-tech dictionary alone.
- "Dropped X" matches on the exact normalised name, so "dropped the club" will not match "joined the biology club".
- Identical notes are blocked forever for a student. A student who really wants to repeat a note would need a small tweak to the wording.
- SQLite handles one writer at a time. That is fine for this size; at 50k students with AI calls, see the notes in `AI_WORKFLOW.md`.
