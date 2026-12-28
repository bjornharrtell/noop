// Past the follow-up depth limit a result's followups are not created: the run is told so up front, and what it still
// asked for is recorded instead of vanishing (the finish path itself is covered by backend/test/e2e.sh).
import { expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { atFollowupLimit, P, readDoc, writeDoc } from "../src/core";
import { buildPrompt } from "../src/runner";
import { droppedFollowups, withoutDropped } from "../src/cli";

const cfg = {} as any;

test("the limit starts where the followups of a result stop being created", () => {
  expect(atFollowupLimit({}, cfg)).toBe(false);
  expect(atFollowupLimit({ depth: "3" }, cfg)).toBe(false); // its followups land at depth 4, still allowed
  expect(atFollowupLimit({ depth: "4" }, cfg)).toBe(true);
  expect(atFollowupLimit({ depth: "1" }, { fleet: { max_followup_depth: 1 } } as any)).toBe(true);
  expect(atFollowupLimit({ depth: "4" }, { fleet: { max_followup_depth: 6 } } as any)).toBe(false);
});

test("only a task at the limit is told its followups will not be created", () => {
  mkdirSync(P("agents", "lead"), { recursive: true });
  const prompt = (depth: string) => buildPrompt({ id: "T-5", title: "x", agent: "lead", depth }, "body", cfg);
  expect(prompt("3")).not.toContain("# Follow-up limit");
  expect(prompt("4")).toContain("# Follow-up limit");
  expect(prompt("4")).toContain("Name anything left that needs its own task in the summary");
});

test("followups not created are kept with their full text", () => {
  expect(droppedFollowups([], true)).toBe("");
  const note = droppedFollowups([{ title: "Retry the import", body: "Line one\nline two\n", agent: "maintainer" }, { title: "Recheck tonight" }], true);
  expect(note).toStartWith("\n### Followups not created (follow-up depth limit reached)\n");
  expect(note).toContain("- **Retry the import** → maintainer\n  Line one\n  line two");
  expect(note).toEndWith("line two\n- **Recheck tonight** → (same agent)\n");
  expect(droppedFollowups([{ title: "ninth" }], false)).toContain("(over 8 per result)");
});

test("a rerun finds the record it already wrote, after the task file trims its end", () => {
  const note = droppedFollowups([{ title: "Recheck tonight", body: "After the game\n" }], true);
  const path = P("tasks", "done", "T-9.md");
  writeDoc(path, { id: "T-9" }, `spec\n\n## Run 2026-01-01T00:00:00Z · builder · codex\n**done** — ok\n${note}`);
  expect(readDoc(path).body.includes(note.trim())).toBe(true);
});

test("consolidation drops only the record, keeping the summary and the notes after it", () => {
  const note = droppedFollowups([{ title: "Retry the import", body: "Step one\n\nstep two" }, { title: "Recheck tonight" }], true);
  const run = `2026-01-01T00:00:00Z · builder · codex\n**waiting** — CI pending\n${note}`;
  expect(withoutDropped(`${run}\n**Waiting on:** CI\n\nClosed as done: verification gap recorded`))
    .toBe("2026-01-01T00:00:00Z · builder · codex\n**waiting** — CI pending\n\n**Waiting on:** CI\n\nClosed as done: verification gap recorded");
  expect(withoutDropped(run.trimEnd())).toBe("2026-01-01T00:00:00Z · builder · codex\n**waiting** — CI pending\n");
});
