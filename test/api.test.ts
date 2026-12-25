
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { after, before, describe, it } from "node:test";
import { createApp } from "../src/app.js";
import { openDatabase } from "../src/db.js";
import { ProfileService, type Extractor } from "../src/profile-service.js";
import { ruleBasedExtract } from "../src/extract.js";

const NOTE =
  "I dropped biology club, built a Discord bot in TypeScript, and now want a remote backend internship.";

let server: Server;
let base: string;

async function start(extractor?: Extractor) {
  const service = new ProfileService(openDatabase(":memory:"), extractor);
  server = createApp(service).listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function post(studentId: string, body: unknown, raw?: string) {
  const res = await fetch(`${base}/students/${studentId}/updates`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: raw ?? JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as any };
}

async function getProfile(studentId: string) {
  const res = await fetch(`${base}/students/${studentId}/profile`);
  return { status: res.status, json: (await res.json()) as any };
}

describe("EduLens student profile API", () => {
  before(() => start());
  after(() => new Promise((resolve) => server.close(resolve)));

  it("applies a normal note and returns a profile with a change log", async () => {
    const created = await post("farouk", { text: NOTE });
    assert.equal(created.status, 201);
    assert.equal(created.json.duplicate, false);
    assert.equal(created.json.extractionSource, "rules");

    const changes = created.json.changes as Array<{ action: string; category: string; value: string }>;
    assert.ok(changes.some((c) => c.category === "skill" && c.value === "TypeScript"));
    assert.ok(changes.some((c) => c.category === "experience" && c.value === "Built a Discord bot in TypeScript"));
    assert.ok(changes.some((c) => c.category === "goal" && c.value === "remote backend internship"));

    const profile = await getProfile("farouk");
    assert.equal(profile.status, 200);
    assert.equal(profile.json.profile.goal.value, "remote backend internship");
    assert.equal(profile.json.profile.goal.sourceNote, NOTE);
    assert.ok(profile.json.profile.skills.some((s: { value: string }) => s.value === "TypeScript"));
    assert.ok(profile.json.recentChanges.length >= 3);
    assert.equal(profile.json.recentChanges[0].note, NOTE);
  });

  it("keeps history when a goal changes and applies an identical note only once", async () => {
    const first = await post("sara", { text: "I now want a backend internship in Cairo." });
    assert.equal(first.status, 201);

    const second = await post("sara", { text: "Now I want a data engineering job." });
    assert.equal(second.status, 201);
    const superseded = second.json.changes.find((c: { action: string }) => c.action === "superseded");
    assert.equal(superseded.value, "data engineering job");
    assert.equal(superseded.previousValue, "backend internship in Cairo");

    const profile = await getProfile("sara");
    assert.equal(profile.json.profile.goal.value, "data engineering job");
    assert.ok(
      profile.json.recentChanges.some(
        (c: { action: string; previousValue: string }) =>
          c.action === "superseded" && c.previousValue === "backend internship in Cairo",
      ),
      "old goal should remain visible in the change log",
    );

    const repeat = await post("sara", { text: "Now   I want a data engineering job." });
    assert.equal(repeat.status, 200);
    assert.equal(repeat.json.duplicate, true);
    assert.deepEqual(repeat.json.changes, []);
  });

  it("removes an interest the student dropped", async () => {
    await post("omar", { text: "I joined the biology club." });
    assert.equal((await getProfile("omar")).json.profile.interests.length, 1);

    const dropped = await post("omar", { text: "I dropped biology club." });
    assert.equal(dropped.status, 201);
    assert.ok(dropped.json.changes.some((c: { action: string }) => c.action === "deactivated"));
    assert.equal((await getProfile("omar")).json.profile.interests.length, 0);
  });

  it("rejects bad input with helpful errors and keeps serving requests", async () => {
    assert.equal((await post("layla", { text: "   " })).json.error.code, "validation_failed");
    assert.equal((await post("layla", { text: "x".repeat(1001) })).status, 400);
    assert.equal((await post("layla", { text: 42 })).json.error.message, "text must be a string");
    assert.equal((await post("layla", {})).json.error.message, "text is required");

    const broken = await post("layla", null, "{ this is not json");
    assert.equal(broken.status, 400);
    assert.equal(broken.json.error.code, "invalid_json");

    const badId = await post("bad id!", { text: NOTE });
    assert.equal(badId.json.error.code, "invalid_student_id");

    assert.equal((await getProfile("nobody-here")).status, 404);

    assert.equal((await post("layla", { text: NOTE })).status, 201);
  });
});

describe("rule-based extraction edge cases", () => {
  it("treats 'want to learn X' as a skill, not a goal", () => {
    const result = ruleBasedExtract("I want to learn Rust.");
    assert.deepEqual(result.goals, []);
    assert.ok(result.skills.some((s) => s.toLowerCase() === "rust"));
    assert.ok(result.skills.some((s) => s === "Rust"));
  });

  it("recognizes a technology the student is learning as a skill", () => {
    const result = ruleBasedExtract("I am learning React.");
    assert.ok(result.skills.some((s) => s === "React"));
    assert.deepEqual(result.goals, []);
  });

  it("recognizes becoming a backend developer as a goal", () => {
    const result = ruleBasedExtract("I want to become a backend developer.");
    assert.ok(result.goals.some((g) => g.toLowerCase().includes("backend developer")));
  });

  it("recognizes a Discord bot as an experience", () => {
    const result = ruleBasedExtract("I built a Discord bot using TypeScript.");
    assert.ok(result.experiences.some((e) => e.toLowerCase().includes("discord bot")));
    assert.ok(result.skills.some((s) => s === "TypeScript"));
  });

  it("recognizes dropped React as an interest removal", () => {
    const result = ruleBasedExtract("I dropped React.");
    assert.ok(
      result.removals.some(
        (r) => r.category === "interest" && r.value.toLowerCase() === "react",
      ),
    );
  });
});

describe("AI output handling", () => {
  const cases: Array<[string, Extractor]> = [
    ["invalid JSON text", () => "{ skills: [TypeScript"],
    ["wrong field types", () => ({ skills: "TypeScript", goals: "a" })],
    ["extractor throws", () => { throw new Error("upstream timeout"); }],
  ];

  for (const [label, extractor] of cases) {
    it(`falls back to rules when the AI returns ${label}`, async () => {
      await start(extractor);
      try {
        const res = await post("ai-student", { text: NOTE });
        assert.equal(res.status, 201);
        assert.equal(res.json.extractionSource, "rules_fallback");
        assert.ok(res.json.changes.some((c: { category: string }) => c.category === "goal"));
      } finally {
        await new Promise((resolve) => server.close(resolve));
      }
    });
  }

  it("accepts valid AI output when it matches the schema", async () => {
    await start(() =>
      JSON.stringify({
        skills: ["Python"],
        interests: [],
        experiences: [],
        goals: ["ML engineer"],
        removals: [],
      }),
    );
    try {
      const res = await post("ai-ok", { text: "anything" });
      assert.equal(res.json.extractionSource, "ai");
      assert.ok(res.json.changes.some((c: { value: string }) => c.value === "ML engineer"));
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
