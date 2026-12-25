import { z } from "zod";

/**
 * The structure we expect from "AI" (or from the rule-based fallback).
 * Every model response is validated against this before it touches the database.
 */
export const ExtractionSchema = z.object({
  skills: z.array(z.string().trim().min(1).max(60)).max(20).default([]),
  interests: z.array(z.string().trim().min(1).max(80)).max(20).default([]),
  experiences: z.array(z.string().trim().min(1).max(160)).max(20).default([]),
  goals: z.array(z.string().trim().min(1).max(120)).max(1).default([]), // a student has one current goal
  removals: z
    .array(
      z.object({
        category: z.enum(["interest", "experience"]),
        value: z.string().trim().min(1).max(120),
      }),
    )
    .max(20)
    .default([]),
});

export type Extraction = z.infer<typeof ExtractionSchema>;

export type ParseResult = { ok: true; data: Extraction } | { ok: false; reason: string };

/**
 * Accepts either a raw string from a model (possibly wrapped in ```json fences) or an already-parsed value,
 * and returns either valid data or a human-readable reason it was rejected.
 */
export function parseModelOutput(raw: unknown): ParseResult {
  let value: unknown = raw;

  if (typeof raw === "string") {
    const unfenced = raw
      .trim()
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/, "");
    try {
      value = JSON.parse(unfenced);
    } catch {
      return { ok: false, reason: "model output is not valid JSON" };
    }
  }

  const result = ExtractionSchema.safeParse(value);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("; ");
    return { ok: false, reason: `model output failed validation: ${details}` };
  }
  return { ok: true, data: result.data };
}

// ---------------------------------------------------------------------------
// Rule-based extractor: works offline, free, and deterministic. It is the fallback
// whenever no AI extractor is configured or the AI output is rejected.
// ---------------------------------------------------------------------------

const KNOWN_TECH = [
  "TypeScript", "JavaScript", "Node.js", "Express", "NestJS", "React", "Next.js", "Vue", "Angular",
  "Python", "FastAPI", "Django", "Java", "Spring", "C#", ".NET", "ASP.NET", "Go", "Rust",
  "SQL", "PostgreSQL", "MySQL", "MongoDB", "SQLite", "Redis", "Docker", "Git", "Linux",
  "AWS", "Cloudflare Workers", "GraphQL", "REST", "Tailwind CSS",
];

const TECH_PATTERNS = KNOWN_TECH.map((name) => ({
  name,
  pattern: new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(name)}(?![\\p{L}\\p{N}])`, "iu"),
}));

const LEADING_FILLER = /^(?:(?:i|also|then|now|just|recently|we)\s+)+/i;

export function ruleBasedExtract(text: string): Extraction {
  const skills: string[] = [];
  const interests: string[] = [];
  const experiences: string[] = [];
  const goals: string[] = [];
  const removals: Extraction["removals"] = [];

  // 1) Known technologies anywhere in the note.
  for (const tech of TECH_PATTERNS) {
    if (tech.pattern.test(text)) skills.push(tech.name);
  }

  // 2) Clause-by-clause patterns ("dropped X", "now want Y", "built Z", ...).
  for (const raw of splitClauses(text)) {
    const clause = raw.replace(LEADING_FILLER, "").trim();
    if (!clause) continue;

    let m: RegExpMatchArray | null;

    if ((m = clause.match(/^(?:dropped|quit|stopped|left)\s+(?:the\s+|my\s+|a\s+)?(.+)$/i))) {
      removals.push({ category: "interest", value: tidy(m[1]) });
      continue;
    }

    // "want to learn X" is a skill being learned, not a career goal.
    if ((m = clause.match(/^(?:want|wanna|would like)\s+to\s+(?:learn|study|understand)\s+(.+)$/i))) {
      skills.push(tidy(m[1]));
      continue;
    }

    if (
      (m = clause.match(
        /^(?:want|wanna|aim|hope|plan|would like)\s+(?:to\s+)?(?:(?:get|find|land|become|be|work as|work on|work in|work)\s+)?(?:an?\s+|the\s+|my\s+)?(.+)$/i,
      ))
    ) {
      goals.push(tidy(m[1]));
      continue;
    }

    if (
      (m = clause.match(
        /^(?:love|like|enjoy|into|interested in|passionate about|joined|joining|part of)\s+(?:the\s+|a\s+|my\s+)?(.+)$/i,
      ))
    ) {
      interests.push(tidy(m[1]));
      continue;
    }

    if ((m = clause.match(/^(?:know|use|used|learning|learned|studying|studied)\s+(.+)$/i))) {
      skills.push(tidy(m[1]));
      continue;
    }

    if (/\b(?:built|build|created|create|made|make|developed|develop|wrote|shipped|designed)\s+/i.test(clause)) {
      experiences.push(capitalize(tidy(clause)));
    }
  }

  return ExtractionSchema.parse({
    skills: unique(skills).slice(0, 20),
    interests: unique(interests).slice(0, 20),
    experiences: unique(experiences).slice(0, 20),
    goals: goals.slice(0, 1),
    removals: removals.slice(0, 20),
  });
}

/** Normalised key used to recognise "the same item" (case, spacing and punctuation do not matter). */
export function toKey(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}+#. ]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function splitClauses(text: string): string[] {
  // Split on ! ? ; newline, commas, full stops followed by space/end (so "Node.js" stays intact), and " and ".
  return text
    .split(/(?:[!?;\n,]|\.(?=\s|$))+|\s+and\s+/i)
    .map((part) => part.trim())
    .filter(Boolean);
}

function tidy(value: string): string {
  return value.replace(/\s+/g, " ").replace(/[.\s]+$/, "").trim().slice(0, 120);
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function unique(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const key = toKey(item);
    if (key && !seen.has(key)) {
      seen.add(key);
      out.push(item);
    }
  }
  return out;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
