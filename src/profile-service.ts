import { createHash } from "node:crypto";
import type { Db } from "./db.js";
import { parseModelOutput, ruleBasedExtract, toKey, type Extraction } from "./extract.js";

export type Category = "skill" | "interest" | "experience" | "goal";
export type ExtractionSource = "ai" | "rules" | "rules_fallback";
export type ChangeAction = "added" | "reactivated" | "superseded" | "deactivated";

export interface Change {
  action: ChangeAction;
  category: Category;
  value: string;
  previousValue: string | null;
}

export interface UpdateResult {
  duplicate: boolean;
  updateId: number;
  extractionSource: ExtractionSource | null;
  extracted: Extraction | null;
  changes: Change[];
}

export interface ProfileItem {
  value: string;
  sourceUpdateId: number;
  sourceNote: string;
  updatedAt: string;
}

export interface Profile {
  studentId: string;
  profile: {
    skills: ProfileItem[];
    interests: ProfileItem[];
    experiences: ProfileItem[];
    goal: ProfileItem | null;
  };
  recentChanges: Array<Change & { id: number; updateId: number; note: string; createdAt: string }>;
}

/** Anything that turns note text into an object. A real LLM call would be plugged in here. */
export type Extractor = (text: string) => unknown | Promise<unknown>;

const RECENT_CHANGES_LIMIT = 20;

interface ItemRow {
  id: number;
  value: string;
  value_key: string;
}

export class ProfileService {
  constructor(
    private readonly db: Db,
    private readonly extractor?: Extractor,
  ) {}

  /**
   * Applies one student note to their profile.
   * - Identical notes (after whitespace normalisation) are applied only once.
   * - AI output is validated; if it is broken, the rule-based extractor is used instead.
   * - All database writes for one note happen in a single transaction.
   */
  async addUpdate(studentId: string, rawText: string): Promise<UpdateResult> {
    const text = rawText.replace(/\s+/g, " ").trim();
    const hash = sha256(text.toLowerCase());

    const existingId = this.findUpdateId(studentId, hash);
    if (existingId !== null) {
      return { duplicate: true, updateId: existingId, extractionSource: null, extracted: null, changes: [] };
    }

    // Extraction (possibly a slow network call) happens outside the transaction on purpose.
    const { data, source } = await this.extract(text);

    try {
      return this.transaction(() => this.apply(studentId, text, hash, data, source));
    } catch (err) {
      // Two identical notes raced each other; the unique index stopped the second one.
      if (err instanceof Error && /UNIQUE constraint failed: updates/.test(err.message)) {
        const id = this.findUpdateId(studentId, hash);
        if (id !== null) {
          return { duplicate: true, updateId: id, extractionSource: null, extracted: null, changes: [] };
        }
      }
      throw err;
    }
  }

  getProfile(studentId: string): Profile | null {
    const student = this.db.prepare("SELECT id FROM students WHERE id = ?").get(studentId);
    if (!student) return null;

    const items = this.db
      .prepare(
        `SELECT p.category, p.value, p.source_update_id, p.updated_at, u.raw_text AS note
           FROM profile_items p
           JOIN updates u ON u.id = p.source_update_id
          WHERE p.student_id = ? AND p.status = 'active'
          ORDER BY p.id`,
      )
      .all(studentId) as unknown as Array<{
      category: Category;
      value: string;
      source_update_id: number;
      updated_at: string;
      note: string;
    }>;

    const toItem = (row: (typeof items)[number]): ProfileItem => ({
      value: row.value,
      sourceUpdateId: row.source_update_id,
      sourceNote: row.note,
      updatedAt: row.updated_at,
    });

    const changes = this.db
      .prepare(
        `SELECT c.id, c.action, c.category, c.value, c.previous_value, c.update_id, c.created_at, u.raw_text AS note
           FROM changes c
           JOIN updates u ON u.id = c.update_id
          WHERE c.student_id = ?
          ORDER BY c.id DESC
          LIMIT ?`,
      )
      .all(studentId, RECENT_CHANGES_LIMIT) as unknown as Array<{
      id: number;
      action: ChangeAction;
      category: Category;
      value: string;
      previous_value: string | null;
      update_id: number;
      created_at: string;
      note: string;
    }>;

    const goalRow = items.find((item) => item.category === "goal");

    return {
      studentId,
      profile: {
        skills: items.filter((i) => i.category === "skill").map(toItem),
        interests: items.filter((i) => i.category === "interest").map(toItem),
        experiences: items.filter((i) => i.category === "experience").map(toItem),
        goal: goalRow ? toItem(goalRow) : null,
      },
      recentChanges: changes.map((c) => ({
        id: c.id,
        action: c.action,
        category: c.category,
        value: c.value,
        previousValue: c.previous_value,
        updateId: c.update_id,
        note: c.note,
        createdAt: c.created_at,
      })),
    };
  }

  // -------------------------------------------------------------------------
  // internals
  // -------------------------------------------------------------------------

  private async extract(text: string): Promise<{ data: Extraction; source: ExtractionSource }> {
    if (!this.extractor) {
      return { data: ruleBasedExtract(text), source: "rules" };
    }

    try {
      const parsed = parseModelOutput(await this.extractor(text));
      if (parsed.ok) return { data: parsed.data, source: "ai" };
      console.warn(`[extract] AI output rejected, using rules: ${parsed.reason}`);
    } catch (err) {
      console.warn("[extract] AI extractor failed, using rules:", err);
    }
    return { data: ruleBasedExtract(text), source: "rules_fallback" };
  }

  private apply(
    studentId: string,
    text: string,
    hash: string,
    data: Extraction,
    source: ExtractionSource,
  ): UpdateResult {
    const now = new Date().toISOString();

    this.db
      .prepare("INSERT INTO students (id, created_at) VALUES (?, ?) ON CONFLICT(id) DO NOTHING")
      .run(studentId, now);

    const updateId = Number(
      this.db
        .prepare(
          `INSERT INTO updates (student_id, raw_text, text_hash, extraction_source, created_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(studentId, text, hash, source, now).lastInsertRowid,
    );

    const changes: Change[] = [];
    const record = (change: Change | null) => {
      if (!change) return;
      changes.push(change);
      this.db
        .prepare(
          `INSERT INTO changes (student_id, update_id, action, category, value, previous_value, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(studentId, updateId, change.action, change.category, change.value, change.previousValue, now);
    };

    // Removals first, so "dropped X" and "joined X" in the same note resolve in reading order.
    for (const removal of data.removals) {
      record(this.deactivate(studentId, updateId, removal.category, removal.value, now));
    }

    if (data.goals[0]) {
      const goalChange = this.replaceGoal(studentId, updateId, data.goals[0], now);
      record(goalChange);
    }

    for (const skill of data.skills) {
      record(this.activate(studentId, updateId, "skill", skill, now));
    }
    for (const interest of data.interests) {
      record(this.activate(studentId, updateId, "interest", interest, now));
    }
    for (const experience of data.experiences) {
      record(this.activate(studentId, updateId, "experience", experience, now));
    }

    return { duplicate: false, updateId, extractionSource: source, extracted: data, changes };
  }

  /** Makes an item active. Returns null if it already was (nothing changed). */
  private activate(
    studentId: string,
    updateId: number,
    category: Category,
    value: string,
    now: string,
  ): Change | null {
    const key = toKey(value);
    if (this.findItem(studentId, category, key, "active")) return null;

    const past = this.db
      .prepare(
        `SELECT id, value_key, value FROM profile_items
          WHERE student_id = ? AND category = ? AND value_key = ? AND status != 'active'
          ORDER BY id DESC LIMIT 1`,
      )
      .get(studentId, category, key) as ItemRow | undefined;

    if (past) {
      this.db
        .prepare(
          `UPDATE profile_items SET status = 'active', value = ?, source_update_id = ?, updated_at = ? WHERE id = ?`,
        )
        .run(value, updateId, now, past.id);
      return { action: "reactivated", category, value, previousValue: null };
    }

    this.db
      .prepare(
        `INSERT INTO profile_items (student_id, category, value, value_key, status, source_update_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'active', ?, ?, ?)`,
      )
      .run(studentId, category, value, key, updateId, now, now);
    return { action: "added", category, value, previousValue: null };
  }

  /** Marks an active item inactive (kept in the table for history). */
  private deactivate(
    studentId: string,
    updateId: number,
    category: Category,
    value: string,
    now: string,
  ): Change | null {
    const item = this.findItem(studentId, category, toKey(value), "active");
    if (!item) return null;

    this.db
      .prepare(`UPDATE profile_items SET status = 'inactive', source_update_id = ?, updated_at = ? WHERE id = ?`)
      .run(updateId, now, item.id);
    return { action: "deactivated", category, value: item.value, previousValue: null };
  }

  /** A student has one current goal. The old one is superseded, not deleted. */
  private replaceGoal(studentId: string, updateId: number, value: string, now: string): Change | null {
    const key = toKey(value);
    const current = this.db
      .prepare(`SELECT id, value, value_key FROM profile_items WHERE student_id = ? AND category = 'goal' AND status = 'active'`)
      .get(studentId) as ItemRow | undefined;

    if (current?.value_key === key) return null; // same goal repeated

    if (!current) {
      return this.activate(studentId, updateId, "goal", value, now); // first goal ever
    }

    this.db
      .prepare(`UPDATE profile_items SET status = 'superseded', updated_at = ? WHERE id = ?`)
      .run(now, current.id);
    this.activate(studentId, updateId, "goal", value, now);

    return { action: "superseded", category: "goal", value, previousValue: current.value };
  }

  private findItem(
    studentId: string,
    category: Category,
    key: string,
    status: "active",
  ): ItemRow | undefined {
    return this.db
      .prepare(
        `SELECT id, value, value_key FROM profile_items
          WHERE student_id = ? AND category = ? AND value_key = ? AND status = ?`,
      )
      .get(studentId, category, key, status) as ItemRow | undefined;
  }

  private findUpdateId(studentId: string, hash: string): number | null {
    const row = this.db
      .prepare("SELECT id FROM updates WHERE student_id = ? AND text_hash = ?")
      .get(studentId, hash) as { id: number } | undefined;
    return row ? row.id : null;
  }

  private transaction<T>(work: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.db.exec("COMMIT");
      return result;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
