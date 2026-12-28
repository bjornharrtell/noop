import { beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DATA, HOME_DIR, P, list, loadConfig, readAll, readDoc } from "../src/core";
import { FILE_BUDGET, buildRules, loadedRules, maybeCompactMemory } from "../src/rules";
import { buildPrompt } from "../src/runner";
import { memoryLine } from "../src/brain";

const hub = (files: Record<string, string>) => {
  const d = mkdtempSync(join(tmpdir(), "rules-"));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(d, rel, ".."), { recursive: true });
    writeFileSync(join(d, rel), text);
  }
  return d;
};

test("logs and archives are listed by path instead of inlined", () => {
  const d = hub({
    "policies/autonomy.md": "gate: merge needs the owner",
    "memory/principles.md": "rule P",
    "memory/lessons.md": "- override log line",
    "memory/principles-archive-2026-11-18.md": "old rule",
  });
  const { body, omitted } = buildRules(d);
  expect(body).toContain("gate: merge needs the owner");
  expect(body).toContain("rule P");
  expect(body).not.toContain("override log line");
  expect(body).not.toContain("old rule");
  expect(body).toContain(join(d, "memory/lessons.md"));
  expect(body).toContain(join(d, "memory/principles-archive-2026-11-18.md"));
  expect(omitted.map((o) => o.why).sort()).toEqual(["archive", "log"]);
});

test("the budget keeps the important files and names the ones left out", () => {
  const d = hub({
    "memory/a-notes.md": "x".repeat(3000),
    "memory/principles.md": "p".repeat(3000),
    "memory/owner.md": "o".repeat(3000),
  });
  const { body, omitted } = buildRules(d, 7000);
  expect(body.length).toBeLessThan(7000 + 500);
  expect(body).toContain("p".repeat(3000));
  expect(body).toContain("o".repeat(3000));
  expect(omitted).toEqual([{ path: "memory/a-notes.md", chars: 3000, why: "budget" }]);
  expect(body).toContain(join(d, "memory/a-notes.md"));
});

test("an oversized memory file is reported, a log of the same size is not", () => {
  const d = hub({ "memory/taste.md": "t".repeat(FILE_BUDGET + 1), "memory/lessons.md": "l".repeat(FILE_BUDGET + 1) });
  expect(buildRules(d).oversized).toEqual([{ path: "memory/taste.md", chars: FILE_BUDGET + 1 }]);
});

beforeEach(() => {
  if (!DATA.startsWith(tmpdir())) throw new Error(`Refusing to use live DATA: ${DATA}`);
  rmSync(P("tasks"), { recursive: true, force: true });
  for (const f of ["inbox", "proposed", "active", "waiting", "blocked"]) mkdirSync(P("tasks", f), { recursive: true });
  rmSync(join(HOME_DIR, "memory-compact.json"), { force: true });
});

test("compaction is queued once: not while one is open, and not again within a day", () => {
  const build = buildRules(hub({ "memory/principles.md": "p".repeat(FILE_BUDGET + 10) }));
  const now = Date.now();
  const id = maybeCompactMemory("test", build, now);
  expect(id).toBeTruthy();
  const tasks = () => ["inbox", "proposed"].flatMap((f) => list(P("tasks", f)));
  expect(tasks()).toHaveLength(1);
  const { meta, body } = readDoc(tasks()[0]);
  expect(meta.kind).toBe("memory-compact");
  expect(body).toContain("memory/principles.md");
  expect(body).toContain("memory/archive/");
  expect(body).toContain("memory-compact.diff");
  expect(maybeCompactMemory("test", build, now + 1000)).toBeNull(); // still open
  rmSync(tasks()[0]);
  expect(maybeCompactMemory("test", build, now + 3_600_000)).toBeNull(); // done, but within the cooldown
  expect(maybeCompactMemory("test", build, now + 25 * 3_600_000)).toBeTruthy();
});

test("a compaction still waiting for approval is retired once every file fits again", () => {
  const big = buildRules(hub({ "memory/taste.md": "t".repeat(FILE_BUDGET + 10) }));
  const now = Date.now();
  const id = maybeCompactMemory("test", big, now)!;
  expect(id).toBeTruthy();
  // at onboarding it waits in tasks/proposed for the owner (this test config has no gate, so put it there)
  const proposed = P("tasks", "proposed", `${id}.md`);
  const inbox = P("tasks", "inbox", `${id}.md`);
  if (existsSync(inbox)) renameSync(inbox, proposed);
  expect(maybeCompactMemory("test", big, now + 1000)).toBeNull(); // still over budget: it stays
  expect(existsSync(proposed)).toBe(true);
  expect(maybeCompactMemory("test", buildRules(hub({ "memory/taste.md": "short" })), now + 2000)).toBeNull();
  expect(existsSync(proposed)).toBe(false);
  const { meta } = readDoc(P("tasks", "rejected", `${id}.md`));
  expect(meta.approval).toBe("superseded:resolved");
  expect(meta.kind).toBe("memory-compact");
});

test("nothing is queued while every file fits", () => {
  expect(maybeCompactMemory("test", buildRules(hub({ "memory/principles.md": "short" })))).toBeNull();
});

test("rules.md counts as loaded only when the run's CLAUDE.md imports it", () => {
  const d = hub({ "rules.md": "RULES BODY", "with/CLAUDE.md": "# mine\n\n@../rules.md", "without/CLAUDE.md": "# see rules.md", "empty/x": "" });
  const file = join(d, "rules.md");
  expect(loadedRules(join(d, "with"), file)).toBe("RULES BODY");
  expect(loadedRules(join(d, "without"), file)).toBe("");
  expect(loadedRules(join(d, "empty"), file)).toBe(""); // an isolated account folder has no CLAUDE.md
  expect(loadedRules(join(d, "with"), join(d, "gone.md"))).toBe("");
  // Claude does not follow these, so the prompt has to carry the rules
  for (const line of ["@..\\\\rules.md", "@/no such/rules.md", "```\n@../rules.md\n```", "see @../rules.md later"]) {
    writeFileSync(join(d, "without", "CLAUDE.md"), `# mine\n${line}\n`);
    expect(loadedRules(join(d, "without"), file)).toBe("");
  }
  writeFileSync(join(d, "without", "CLAUDE.md"), "```\ncode\n```\n@../rules.md\r\n");
  expect(loadedRules(join(d, "without"), file)).toBe("RULES BODY");
});

test("a file already loaded whole is named, a changed or missing one is still inlined", () => {
  const d = hub({ "autonomy.md": "MUST ASK", "review.md": "review rules", "verification.md": "new wording" });
  const loaded = "MUST ASK\n\nreview rules\n\nold wording";
  const out = readAll(d, 5000, ["autonomy.md"], loaded);
  expect(out).toContain("already in your user instructions");
  expect(out.split("\n")[0]).toContain("review.md");
  expect(out).not.toContain("review rules");
  expect(out).toContain("### verification.md\nnew wording"); // rules.md is older than the hub: the prompt has the current text
  expect(out).toContain("### autonomy.md\nMUST ASK"); // the must-ask list stays in every prompt
  expect(readAll(d, 5000, ["autonomy.md"])).toContain("### review.md\nreview rules"); // Codex and the judge: as before
});

test("the task prompt drops what the run loads by itself", () => {
  for (const x of ["policies", "memory", "agents"]) mkdirSync(P(x), { recursive: true });
  writeFileSync(P("policies", "zz-once.md"), "POLICY-ONCE");
  writeFileSync(P("memory", "principles.md"), "PRINCIPLE-ONCE");
  const prompt = (rules?: string) => buildPrompt({ id: "T-1", title: "x", agent: "lead" }, "b", loadConfig(), "", undefined, undefined, rules);
  try {
    expect(prompt()).toContain("POLICY-ONCE");
    expect(prompt()).toContain("PRINCIPLE-ONCE");
    const once = prompt(buildRules().body);
    expect(once).not.toContain("POLICY-ONCE");
    expect(once).not.toContain("PRINCIPLE-ONCE");
    expect(once).toContain("zz-once.md");
  } finally { for (const f of [P("policies", "zz-once.md"), P("memory", "principles.md")]) rmSync(f, { force: true }); }
});

test("a remembered line carries the owner's date once", () => {
  expect(memoryLine("Tabs stay left.", "2026-12-27")).toBe("- Tabs stay left. _(owner, 2026-12-27, via chat)_\n");
  expect(memoryLine("- Tabs stay left. (owner, 2026-12-27, via chat, T-1)", "2026-12-27")).toBe("- Tabs stay left. (owner, 2026-12-27, via chat, T-1)\n");
  expect(memoryLine("标签靠左（老板 2026-12-27，nsh#1）", "2026-12-27")).toBe("- 标签靠左（老板 2026-12-27，nsh#1）\n");
  expect(memoryLine("Tabs stay left. (owner, 2026-12-27, via chat (T-1))", "2026-12-27")).not.toContain("_(owner");
  expect(memoryLine("Replaces the rule of (owner, 2026-11-01)", "2026-12-27")).toContain("_(owner, 2026-12-27, via chat)_");
});
