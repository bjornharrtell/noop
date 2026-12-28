import { beforeEach, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { P, recentJournal } from "../src/core";

// The data dir is shared across test files, and others journal under today's date,
// which sorts after the fixed dates below and would push them out of the last two days.
beforeEach(() => {
  rmSync(P("journal"), { recursive: true, force: true });
  mkdirSync(P("journal"), { recursive: true });
});

test("the prompt's recent journal is the latest days, even when agents left other notes in journal/", () => {
  mkdirSync(P("journal"), { recursive: true });
  writeFileSync(P("journal", "2999-01-01.md"), "- 10:00 day one\n");
  writeFileSync(P("journal", "2999-01-02.md"), "- 10:00 day two\n");
  // agent-written notes sort after the dated files by name
  writeFileSync(P("journal", "T-0001.md"), "task note\n");
  writeFileSync(P("journal", "uptime-watch-T-0002.md"), "uptime note\n");
  const text = recentJournal();
  expect(text).toContain("day one");
  expect(text).toContain("day two");
  expect(text).not.toContain("uptime note");
});

test("the prompt's journal leaves out scheduler bookkeeping and starts on a whole line", () => {
  const keep = ["▶ T-1 Pigsy/claude: fix", "✅ T-1 fixed", "⏳ T-2 waiting", "⏸ T-3 → D-0001: merge?", "  ↳ T-4 → reviewer: check",
    "↩️ judge sent back D-0002: slower than main", "↩️ D-0003 已由 reviewer 撤回：PR 已合并", "↻ T-8 rerun with the owner's follow-up",
    "🧭 supervisor: T-9 已收尾", "♻️ self-update aaa → bbb overrode local changes: saved", "⏰ 本机时钟比服务器慢 5 分钟"];
  const drop = ["🅿️ T-5 parked until a worker can satisfy ios", "🧭 T-5 planned: any host", "♻️ requeued T-6 (host pc offline)",
    "↩️ T-6：本次运行的结果不采用，任务已由另一次运行接手",
    "↩️ 收回 T-6：它被重新排队时仍在本机运行", "⏰ T-6 等待结束，重新排队检查", "⏰ routine `x` → T-6 (lead)", "💾 T-6 工作窗口结束", "⏰ routine `x` skipped: T-1 still queued/running", "↻ T-7 requeued (claude/api: quota)",
    "⏸ 30 个任务在排队，一个都没启动", "claude-api hit usage limit → cooldown until 00:02", "🟢 daemon started (ios)"];
  writeFileSync(P("journal", "2999-01-04.md"), [...drop, ...keep].map((l) => `- 10:00 \`pc\` ${l}`).join("\n") + "\n");
  const text = recentJournal();
  for (const l of keep) expect(text).toContain(l);
  for (const l of drop) expect(text).not.toContain(l);

  writeFileSync(P("journal", "2999-01-04.md"), Array.from({ length: 300 }, (_, i) => `- 10:00 \`pc\` ✅ T-${i} done`).join("\n") + "\n");
  const long = recentJournal();
  expect(long.startsWith("- 10:00 ")).toBe(true);
  expect(long).toContain("T-299 done");
  expect(long.length).toBeLessThanOrEqual(3500);
});

test("a task's timeline in the app reads the daily journal, not the agent notes after it", async () => {
  const { status } = await import("../src/server");
  mkdirSync(P("tasks", "done"), { recursive: true });
  writeFileSync(P("tasks", "done", "T-0003.md"), "---\nid: T-0003\ntitle: t\nfinished: 2999-01-01T00:00:00Z\n---\n\nbody\n");
  writeFileSync(P("journal", "2999-01-03.md"), "- 10:00 `pc` ✅ T-0003 did it\n");
  writeFileSync(P("journal", "uptime-watch-T-0004.md"), "uptime note\n");
  expect(status().recent.find((t) => t.id === "T-0003")?.steps).toHaveLength(1);
});
