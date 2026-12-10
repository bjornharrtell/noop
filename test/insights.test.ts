import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { computeInsights, dismissVerify, parseExperiments, verifyKey } from "../src/insights";
import { readFileSync } from "node:fs";

const NOW = Date.parse("2026-12-04T12:00:00Z");
const iso = (daysAgo: number) => new Date(NOW - daysAgo * 86400e3).toISOString().replace(/\.\d+Z$/, "Z");

test("insights: unchecked results by machine, newest first, and only experiments due within a week", () => {
  const root = mkdtempSync(join(tmpdir(), "insights-"));
  for (const d of ["tasks/done", "memory"]) mkdirSync(join(root, d), { recursive: true });
  const task = (id: string, meta: Record<string, string>, result: string, body = "做点事，完成后待验收") =>
    writeFileSync(join(root, "tasks", "done", `${id}.md`), `---\nid: ${id}\ntitle: ${id} title\n${Object.entries(meta).map(([k, v]) => `${k}: ${v}`).join("\n")}\n---\n${body}\n\n## Run ${iso(1)} · h · claude\n**done** — ${result}\n`);
  task("T-0001", { finished: iso(1), source: "owner@chat" }, "修好了。还没验证：macOS 真实窗口没看");
  task("T-0002", { finished: iso(5), source: "owner@chat" }, "修好了，没在真机上验证 iPhone 布局，macOS 正常");
  task("T-0003", { finished: iso(3), source: "owner@chat" }, "合并了，macOS 上未验证");
  task("T-0004", { finished: iso(2), source: "owner@chat" }, "发布了，安装包没装过，未验证"); // no machine named: not shown
  task("T-0005", { finished: iso(1), source: "owner@chat" }, "all good"); // its body says 待验收, its result does not
  task("T-0006", { finished: iso(1), source: "routine:x" }, "Windows 上没验证");
  task("T-0007", { finished: iso(20), source: "owner@chat" }, "Windows 上没验证"); // outside the 14 days
  task("T-0009", { finished: iso(4), source: "owner@chat" }, "修好了登录页。\n\n未验证：Android 模拟器没跑");
  task("T-0008", { finished: iso(1), source: "owner@chat", verification_gap: "Linux 真窗口截图" }, "done");
  writeFileSync(join(root, "memory/experiments.md"), [
    "# x", "",
    "- Sweep · link · 5/week · 2026-12-06 · planner · running · now: 3 this week",
    "- Later · link · opens · 2026-12-30 · planner · running",
    "- Overdue · link · one action · 2026-12-01 · planner · running",
    "- Board · #536 · opens · 2026-12-05 · planner · killed 2026-12-04",
  ].join("\n"));

  const r = computeInsights(root, NOW);
  expect(r.verify).toEqual([
    { key: "macos", ids: ["T-0001", "T-0003"], oldestDays: 3, oldest: [{ id: "T-0003", title: "T-0003 title", days: 3 }, { id: "T-0001", title: "T-0001 title", days: 1 }], tasks: [{ id: "T-0001", title: "T-0001 title", days: 1 }, { id: "T-0003", title: "T-0003 title", days: 3 }] },
    { key: "ios", ids: ["T-0002"], oldestDays: 5, oldest: [{ id: "T-0002", title: "T-0002 title", days: 5 }], tasks: [{ id: "T-0002", title: "T-0002 title", days: 5 }] },
    { key: "android", ids: ["T-0009"], oldestDays: 4, oldest: [{ id: "T-0009", title: "T-0009 title", days: 4 }], tasks: [{ id: "T-0009", title: "T-0009 title", days: 4 }] },
    { key: "screenshot", ids: ["T-0008"], oldestDays: 1, oldest: [{ id: "T-0008", title: "T-0008 title", days: 1 }], tasks: [{ id: "T-0008", title: "T-0008 title", days: 1 }] },
  ]);
  expect(r.experiments.map((e) => [e.name, e.daysLeft, e.current])).toEqual([["Overdue", -3, ""], ["Sweep", 2, "3 this week"]]);
  expect(JSON.stringify(r)).not.toContain("metrics");

  // the owner ignores one: it leaves Insights for good, the rest stay; unknown or repeated ids change nothing
  expect(dismissVerify(["T-0003", "T-9999", "bad"], root, NOW)).toEqual(["T-0003"]);
  expect(readFileSync(join(root, "tasks/done/T-0003.md"), "utf8")).toContain("verified: owner 2026-12-04 for ");
  expect(dismissVerify(["T-0003"], root, NOW)).toEqual([]);
  expect(computeInsights(root, NOW).verify.find((g) => g.key === "macos")).toMatchObject({ key: "macos", ids: ["T-0001"] });

  // reopened and delivered again: the old dismissal does not cover the new delivery
  const f = join(root, "tasks/done/T-0003.md");
  writeFileSync(f, readFileSync(f, "utf8").replace(/^finished: .*$/m, `finished: ${new Date(NOW - 3600_000).toISOString()}`));
  expect(computeInsights(root, NOW).verify.find((g) => g.key === "macos")?.ids).toEqual(["T-0003", "T-0001"]);
});

test("verifyKey: phone checks win over the Mac they run on, and an unnamed machine is dropped", () => {
  expect(verifyKey("Catalyst 拖选未验证，macOS 正常")).toBe("ios");
  expect(verifyKey("Android 模拟器截图没验证")).toBe("android");
  expect(verifyKey("没在真机 App 上确认，未验证")).toBe(null);
  expect(verifyKey("macOS 一切正常")).toBe(null);
  expect(verifyKey("drag scenarios not verified on macOS")).toBe("macos");
  expect(verifyKey("two windows side by side, unverified on macOS")).toBe("macos");
  expect(verifyKey("在iOS上未验证")).toBe("ios");
});

test("parseExperiments ignores headings and keeps a state with separators", () => {
  expect(parseExperiments("# h\n- a · b · c · 2026-12-18 · p · kept · evidence", NOW)[0].state).toBe("kept · evidence");
  expect(parseExperiments("- a · b · c · 2026-12-18 · p · running · 当前：0 次", NOW)[0]).toMatchObject({ state: "running", current: "0 次", daysLeft: 14 });
});
