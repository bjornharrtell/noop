// A task this host has no usable account for must stay in the inbox: the picker used to check only that its CLI was
// installed, so a Claude-only task with every Claude account cooling was claimed on a host whose Codex was usable,
// found unrunnable and put back, every tick. On 2026-12-07 T-J0506 went inbox <-> active over 4,100 times in an
// evening; those claims and requeues were ~95% of the Durable Object's rows written (T-13975).
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { accounts, taskAccount } from "../src/accounts";
import { HOME_DIR, P, pickTask, writeDoc } from "../src/core";

const STATE = join(HOME_DIR, "accounts", "state.json");
const at = new Date(Date.now() - 3600_000).toISOString();
const cfg = { clis: { agents: { "rust-maintainer": ["claude"] } } } as any;
const all = () => true;
const coolClaude = () => {
  const until = new Date(Date.now() + 3600_000).toISOString();
  const cooling = Object.fromEntries(accounts(cfg, "claude").map((a) => [`${a.cli}-${a.name}`, { cooldown_until: until }]));
  mkdirSync(join(HOME_DIR, "accounts"), { recursive: true });
  writeFileSync(STATE, JSON.stringify({ seq: 0, accounts: cooling, modes: { claude: "auto", codex: "auto" } }));
};
afterEach(() => {
  rmSync(STATE, { force: true });
  for (const id of ["T-9501", "T-9502"]) rmSync(P("tasks", "inbox", `${id}.md`), { force: true });
});

test("taskAccount: a Claude-only member waits while Claude cools, even with Codex usable; others fail over", () => {
  coolClaude();
  expect(taskAccount(cfg, { agent: "rust-maintainer" }, all)).toBeNull();
  expect(taskAccount(cfg, { agent: "lead" }, all)?.cli).toBe("codex"); // no member policy: Codex may take over
  rmSync(STATE, { force: true });
  expect(taskAccount(cfg, { agent: "rust-maintainer" }, all)?.cli).toBe("claude");
});

test("pickTask with the account check skips the unrunnable task on every tick and picks the runnable one", () => {
  if (!Bun.which("claude")) return; // the CLI-installed gate already hides the task here
  coolClaude();
  writeDoc(P("tasks", "inbox", "T-9501.md"), { id: "T-9501", title: "claude only", agent: "rust-maintainer", priority: "urgent", planned: at, created: at }, "x");
  // other test files share this inbox: only this file's fixtures count here
  const ours = (m: Record<string, string>) => m.id === "T-9501" || m.id === "T-9502";
  const canStart = (m: Record<string, string>) => ours(m) && !!taskAccount(cfg, m, all);
  for (let tick = 0; tick < 5; tick++) expect(pickTask(cfg, 0, true, 0, canStart)).toBeNull(); // nothing claimed, nothing written
  expect(pickTask(cfg, 0, true, 0, ours)).toContain("T-9501"); // what the picker did before: claim it, then requeue it
  writeDoc(P("tasks", "inbox", "T-9502.md"), { id: "T-9502", title: "anyone", agent: "lead", priority: "normal", planned: at, created: at }, "y");
  if (Bun.which("codex")) expect(pickTask(cfg, 0, true, 0, canStart)).toContain("T-9502");
});
