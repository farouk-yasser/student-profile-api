import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export type Db = DatabaseSync;

/**
 * Opens (and creates if needed) the SQLite database and makes sure the schema exists.
 *
 * Tables:
 *  - students:       one row per student id.
 *  - updates:        every accepted note, stored verbatim. Used for de-duplication and as the audit trail.
 *  - profile_items:  current and past profile entries (skills, interests, experiences, goals).
 *                    Nothing is hard-deleted: entries are marked inactive/superseded so history survives.
 *  - changes:        an append-only log of what each note changed ("what changed recently").
 */
export function openDatabase(path: string): Db {
  if (path !== ":memory:") {
    mkdirSync(dirname(path), { recursive: true });
  }

  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;

    CREATE TABLE IF NOT EXISTS students (
      id         TEXT PRIMARY KEY,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS updates (
      id                INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id        TEXT NOT NULL REFERENCES students(id),
      raw_text          TEXT NOT NULL,
      text_hash         TEXT NOT NULL,
      extraction_source TEXT NOT NULL,
      created_at        TEXT NOT NULL,
      UNIQUE (student_id, text_hash)          -- the same note cannot be applied twice
    );

    CREATE TABLE IF NOT EXISTS profile_items (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id       TEXT NOT NULL REFERENCES students(id),
      category         TEXT NOT NULL CHECK (category IN ('skill', 'interest', 'experience', 'goal')),
      value            TEXT NOT NULL,
      value_key        TEXT NOT NULL,         -- normalised value, used for matching duplicates
      status           TEXT NOT NULL CHECK (status IN ('active', 'inactive', 'superseded')),
      source_update_id INTEGER NOT NULL REFERENCES updates(id),
      created_at       TEXT NOT NULL,
      updated_at       TEXT NOT NULL
    );

    -- At most one active copy of the same item per student. This is the database-level guard against duplicates.
    CREATE UNIQUE INDEX IF NOT EXISTS one_active_item
      ON profile_items (student_id, category, value_key)
      WHERE status = 'active';

    CREATE TABLE IF NOT EXISTS changes (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id     TEXT NOT NULL REFERENCES students(id),
      update_id      INTEGER NOT NULL REFERENCES updates(id),
      action         TEXT NOT NULL CHECK (action IN ('added', 'reactivated', 'superseded', 'deactivated')),
      category       TEXT NOT NULL,
      value          TEXT NOT NULL,
      previous_value TEXT,
      created_at     TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS changes_by_student ON changes (student_id, id);
  `);

  return db;
}
