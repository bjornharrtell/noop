import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { P, list, readDoc, writeDoc } from "../src/core";
import { sweepPlatform, alreadyAsked, standingAnswer, mergeOpenCards, cardFor, checkUnrunnable, classify, groupByCause, supervise, refreshCardFace, type Ctx, type Task } from "../src/supervisor";
import { closeDecision, ignoreDecision } from "../src/decisions";

const H = 3_600_000;
const NOW = Date.parse("2026-11-07T04:00:00Z");
const mac = { host: "huacnlee-macbook", caps: ["os:macos", "host:huacnlee-macbook"], seen: "", busy: 0, version: "1" };
const lin = { host: "lb", caps: ["os:linux", "host:lb"], seen: "", busy: 0, version: "1" };
const old = { host: "omarchy-jason", caps: ["os:linux", "host:omarchy-jason"], seen: "", busy: 0, version: "1" };
const ctx = (o: Partial<Ctx> = {}): Ctx => ({ now: NOW, online: [mac, lin, old], retired: ["omarchy-jason"], primaryOs: "linux",
  maxAgeHours: 3, maxWakes: 3, decision: () => undefined, ...o });
const task = (m: Record<string, string>, folder: "waiting" | "blocked" = "waiting"): Task =>
  ({ folder, meta: { title: m.id, created: new Date(NOW - H).toISOString(), waiting_on: "x", wait_check: "true", ...m } });

// Every test file shares one throwaway hub (see backend/test/preload.ts), and reroute/resume move tasks into
// tasks/inbox with their host requirement stripped. A leftover there is a pickable task, so a later
// file's pickTask() test would pick it up instead of its own fixture. Remove what this file created.
// The cards supervise() opens go too: their summary names merge gates (合并), so a later file's search over
// decisions would find them.
afterAll(() => {
  for (const id of ["T-0101", "T-0102", "T-0103", "T-0201", "T-0202", "T-0301", "T-0811", "T-0812", "T-0821", "T-0822"]) for (const f of ["inbox", "waiting", "blocked"]) rmSync(P("tasks", f, `${id}.md`), { force: true });
  for (const f of ["open", "closed"]) for (const p of list(P("decisions", f))) if (readDoc(p).meta.supervisor_cause) rmSync(p, { force: true });
  for (const h of ["lb2", "lb3"]) rmSync(P("fleet", "hosts", `${h}.json`), { force: true });
});

test("young, normally cycling waits are left alone", () => {
  expect(classify(task({ id: "T-1", requires: "os:linux", wakes: "1" }), ctx())).toBeNull();
});

test("flags age, wake count and macOS checks that can never run on the Linux primary", () => {
  const a = classify(task({ id: "T-1", created: new Date(NOW - 5 * H).toISOString() }), ctx())!;
  expect(a.action).toBe("escalate");
  expect(a.reasons[0]).toContain("5 小时");
  expect(classify(task({ id: "T-2", wakes: "3" }), ctx())!.reasons).toContain("唤醒 3 次");
  expect(checkUnrunnable("swift /Users/jason/x/display.swift", "linux")).toBe(true);
  expect(checkUnrunnable("gh pr checks 1 -R o/r", "linux")).toBe(false);
  const m = classify(task({ id: "T-3", requires: "os:macos", wait_check: "test -f /Users/jason/a" }), ctx())!;
  expect(m.cause).toBe("platform:os:macos");
});

test("a Windows path under Users is a local path on a Windows primary, not a macOS path", () => {
  const win = { host: "winbox", caps: ["os:windows", "host:winbox"], seen: "", busy: 0, version: "1" };
  // Git Bash, MSYS, WSL and drive-letter spellings all contain the text "/Users/" but are ordinary local paths.
  expect(checkUnrunnable("bash -c 'grep -q DONE /c/Users/testuser/work/chain.log'", "windows")).toBe(false);
  expect(checkUnrunnable("grep -q DONE C:/Users/testuser/work/chain.log", "windows")).toBe(false);
  expect(checkUnrunnable("test -f /mnt/c/Users/testuser/a", "linux")).toBe(false);
  // A real macOS home path is still unrunnable anywhere but macOS, at the start of the command or after a quote or space.
  expect(checkUnrunnable("/Users/jason/bin/check.sh", "windows")).toBe(true);
  expect(checkUnrunnable("cat '/Users/jason/a'", "linux")).toBe(true);
  expect(checkUnrunnable("test -f /Users/jason/a", "windows")).toBe(true);
  // The incident: a young Windows task whose check reads a Git Bash path was handed back to the inbox ("cannot run on
  // the primary"), lost its state, and later became a "Windows tasks not advancing" card. It must be left alone.
  const young = task({ id: "T-1", requires: "os:windows", wakes: "1", wait_check: "bash -c 'grep -q DONE /c/Users/testuser/chain.log'" });
  expect(classify(young, ctx({ primaryOs: "windows", online: [win] }))).toBeNull();
});

test("keep going first: retired host → reroute, answered card → resume, no waiting_on → requeue once", () => {
  const r = classify(task({ id: "T-1", requires: "host:omarchy-jason", claimed_by: "omarchy-jason" }), ctx())!;
  expect([r.action, r.requires]).toEqual(["reroute", ""]);
  const b = classify(task({ id: "T-2", decision: "D-1" }, "blocked"), ctx({ decision: () => "closed" }))!;
  expect(b.action).toBe("resume");
  expect(classify(task({ id: "T-3", decision: "D-1" }, "blocked"), ctx({ decision: () => "open" }))).toBeNull();
  expect(classify(task({ id: "T-4", waiting_on: "", wait_check: "" }), ctx())!.action).toBe("requeue");
  expect(classify(task({ id: "T-4", waiting_on: "", wait_check: "", supervisor_requeued: "yes" }), ctx())!.action).toBe("escalate");
  expect(classify(task({ id: "T-5", children: "T-6" }), ctx())).toBeNull(); // delegated parent
});

test("a next-steps menu whose card was replaced is parked, never woken to ask again", () => {
  // 2026-11-19: T-0059 and T-0062 each closed the other's menu card, so every tick one of them was "answered but
  // did not continue" → resumed → raised a card that replaced the other → 17 cards in 14 hours, none answered.
  const closed = ctx({ decision: () => "closed" });
  const m = classify(task({ id: "T-1", decision: "D-9", kind: "menu", source: "idle" }, "blocked"), closed)!;
  expect(m.action).toBe("park");
  expect(m.cause).toBe("menu:D-9");
  // an ordinary task on a closed card still resumes: that path carries a real answer into the run
  expect(classify(task({ id: "T-2", decision: "D-9" }, "blocked"), closed)!.action).toBe("resume");
  // a menu task woken by the owner's own answer arrives in the inbox, not blocked; open cards keep it parked
  expect(classify(task({ id: "T-3", decision: "D-9", kind: "menu" }, "blocked"), ctx({ decision: () => "open" }))).toBeNull();
});

test("parked on the owner: human waits and blocked waits naming an open card are never clock-escalated", () => {
  const late = { created: new Date(NOW - 5 * H).toISOString() }; // well past maxAgeHours
  expect(classify(task({ id: "T-1", ...late, wait_kind: "human" }), ctx())).toBeNull();
  expect(classify(task({ id: "T-2", ...late, wait_kind: "human" }, "blocked"), ctx())).toBeNull();
  expect(classify(task({ id: "T-3", ...late, waiting_on: "等待主人答复 decisions/open/D-9.md" }, "blocked"),
    ctx({ decision: (d) => (d === "D-9" ? "open" : undefined) }))).toBeNull();
  // an answered card still resumes first (the refresh path), even when parked on the owner
  const r = classify(task({ id: "T-4", ...late, wait_kind: "human", decision: "D-7" }, "blocked"),
    ctx({ decision: (d) => (d === "D-7" ? "closed" : undefined) }))!;
  expect(r.action).toBe("resume");
  // a wake the runner already scheduled is progress; an overdue one is a stall again
  expect(classify(task({ id: "T-5", ...late, wake_at: new Date(NOW + H).toISOString() }), ctx())).toBeNull();
  expect(classify(task({ id: "T-6", ...late, wake_at: new Date(NOW - H).toISOString() }), ctx())!.action).toBe("escalate");
});

test("a platform card does not sweep in tasks that are parked on the owner", () => {
  const stuck = task({ id: "T-1", requires: "os:macos", wakes: "4" });
  const parked = task({ id: "T-2", requires: "os:macos", wait_kind: "human" });
  const vs = [classify(stuck, ctx())!];
  expect(vs[0].cause).toBe("platform:os:macos");
  expect(sweepPlatform([stuck, parked], vs)).toEqual([]); // the human wait is not evidence that macOS is missing
  expect(sweepPlatform([stuck, task({ id: "T-3", requires: "os:macos" })], vs).map((v) => v.id)).toEqual(["T-3"]);
});

test("groups by cause: all macOS-desktop tasks share one card", () => {
  const vs = ["T-1", "T-2", "T-3"].map((id) => classify(task({ id, requires: "os:macos", wakes: "5" }), ctx())!);
  vs.push(classify(task({ id: "T-9", requires: "os:linux", wakes: "4", claimed_by: "lb" }), ctx())!);
  const g = groupByCause(vs);
  expect([...g.keys()].sort()).toEqual(["platform:os:macos", "slow:lb"]);
  expect(g.get("platform:os:macos")!.map((v) => v.id)).toEqual(["T-1", "T-2", "T-3"]);
  const c = cardFor("platform:os:macos", g.get("platform:os:macos")!.map((v) => ({ id: v.id, title: v.id, reasons: v.reasons })));
  expect(c.options.length).toBeGreaterThanOrEqual(2);
  expect(c.recommendation).toBe("A");
  expect(c.question).toContain("macOS");
});

test("dedupe: tasks covered by an earlier card for the same cause (answered, skipped or open) are not asked again", () => {
  const cards: Record<string, string>[] = [{ supervisor_cause: "platform:os:macos", tasks: "T-1,T-2", answer: "忽略" }, { supervisor_cause: "no-wait", tasks: "T-3" }];
  expect(alreadyAsked("platform:os:macos", ["T-1", "T-2", "T-3"], cards)).toEqual(["T-3"]);
  expect(alreadyAsked("platform:os:macos", ["T-1"], cards)).toEqual([]);
});

test("supervise(): one card per cause, never twice; answering resumes every task without opening a gate", () => {
  mkdirSync(P("journal"), { recursive: true });
  for (const f of ["waiting", "blocked", "inbox"]) mkdirSync(P("tasks", f), { recursive: true });
  mkdirSync(P("decisions", "open"), { recursive: true }); mkdirSync(P("decisions", "closed"), { recursive: true });
  mkdirSync(P("fleet", "hosts"), { recursive: true });
  const seen = new Date().toISOString();
  writeFileSync(P("fleet", "hosts", "huacnlee-macbook.json"), JSON.stringify({ ...mac, seen }));
  writeFileSync(P("fleet", "hosts", "lb.json"), JSON.stringify({ ...lin, seen }));
  const t0 = new Date(Date.now() - 10 * H).toISOString();
  for (const id of ["T-0101", "T-0102"]) writeDoc(P("tasks", "waiting", `${id}.md`), { id, title: id, requires: "os:macos", created: t0, waiting_on: "Mac 桌面", wait_check: "swift /Users/j/d.swift", supervisor_requeued: "yes" }, "body");
  writeDoc(P("tasks", "waiting", "T-0103.md"), { id: "T-0103", title: "old", requires: "host:omarchy-jason", claimed_by: "omarchy-jason", created: t0, waiting_on: "x" }, "body");
  const cfg = { supervisor: { retired_hosts: ["omarchy-jason"] }, fleet: {} };
  const first = supervise(cfg, "lb");
  expect(first.reroute).toBe(1);
  expect(existsSync(P("tasks", "inbox", "T-0103.md"))).toBe(true);
  const open = list(P("decisions", "open")).map((p) => readDoc(p).meta).filter((m) => m.supervisor_cause === "platform:os:macos");
  expect(open.length).toBe(1);
  expect(open[0].tasks).toBe("T-0101,T-0102");
  expect(supervise(cfg, "lb").cards).toBe(0); // open card: not again
  ignoreDecision(open[0].id, "owner(chat)");
  for (const id of ["T-0101", "T-0102"]) {
    const m = readDoc(P("tasks", "inbox", `${id}.md`)).meta;
    expect(m.gate_override).toBeUndefined();
    // the agent waits again on the same Mac: still covered by the skipped card, so no new card
    writeDoc(P("tasks", "waiting", `${id}.md`), { ...m, wakes: "9" }, "b");
  }
  expect(supervise(cfg, "lb").cards).toBe(0);
  expect(readFileSync(P("journal", `${new Date().toLocaleDateString("sv-SE")}.md`), "utf8")).toContain("supervisor ran");
});

test("supervise(): a pass that changes nothing writes no summary line", () => {
  mkdirSync(P("journal"), { recursive: true });
  for (const f of ["waiting", "blocked", "inbox"]) mkdirSync(P("tasks", f), { recursive: true });
  mkdirSync(P("decisions", "open"), { recursive: true }); mkdirSync(P("decisions", "closed"), { recursive: true });
  const day = P("journal", `${new Date().toLocaleDateString("sv-SE")}.md`);
  const lines = () => (existsSync(day) ? readFileSync(day, "utf8") : "").split("\n").filter((l) => l.includes("supervisor ran")).length;
  const before = lines();
  const c = supervise({ fleet: {} }, "lb");
  expect(Object.values(c).every((n) => n === 0)).toBe(true);
  expect(lines()).toBe(before);
});

test("standing answer: a platform card the judge sent back or the owner answered A settles the cause", () => {
  const sent = { id: "D-1", supervisor_cause: "platform:os:macos", answered: "2026-11-24T10:00:00Z", answer: "SENT BACK by judge: check the Mac, else A" };
  const owner = { id: "D-2", supervisor_cause: "platform:os:macos", answered: "2026-11-24T12:00:00Z", answer: "A" };
  const other = { id: "D-3", supervisor_cause: "platform:os:macos", answered: "2026-11-24T13:00:00Z", answer: "放 Linux 上做" };
  expect(standingAnswer("platform:os:macos", [sent, owner, other])?.id).toBe("D-2");
  expect(standingAnswer("platform:os:macos", [sent])?.id).toBe("D-1");
  expect(standingAnswer("platform:os:macos", [other, { id: "D-4", supervisor_cause: "platform:os:macos", tasks: "T-1" }])).toBeUndefined();
  expect(standingAnswer("slow:lb", [{ ...sent, supervisor_cause: "slow:lb" }])).toBeUndefined(); // only platform/host causes
});

test("mergeOpenCards: a cause's open stall cards fold into the newest, keeping every task", () => {
  const a = { id: "D-0100", supervisor_cause: "slow:mbp", tasks: "T-1,T-2", created: "2026-11-10T00:00:00Z" };
  const b = { id: "D-0200", supervisor_cause: "slow:mbp", tasks: "T-3", created: "2026-11-20T00:00:00Z" };
  const plat = { id: "D-0201", supervisor_cause: "platform:os:macos", tasks: "T-4", created: "2026-11-21T00:00:00Z" };
  const menu = { id: "D-0202", kind: "menu", question: "x", created: "2026-11-22T00:00:00Z" };
  const answered = { id: "D-0199", supervisor_cause: "slow:mbp", tasks: "T-9", created: "2026-11-09T00:00:00Z", answer: "A" };
  expect(mergeOpenCards([a, b, plat, menu, answered])).toEqual([{ keep: b, drop: [a], tasks: ["T-1", "T-2", "T-3"] }]);
  expect(mergeOpenCards([plat, menu])).toEqual([]);
});

test("supervise(): folds open stall cards of one cause into the newest and parks a new stall on the open card", () => {
  const seen = new Date().toISOString();
  writeFileSync(P("fleet", "hosts", "lb.json"), JSON.stringify({ ...lin, seen }));
  writeDoc(P("decisions", "open", "D-0801.md"), { id: "D-0801", task: "T-0801", tasks: "T-0801", agent: "lead", host: "lb", created: "2026-11-01T00:00:00Z", supervisor_cause: "slow:lb", question: "q", options: "A | B" }, "ctx");
  writeDoc(P("decisions", "open", "D-0802.md"), { id: "D-0802", task: "T-0802", tasks: "T-0802", agent: "lead", host: "lb", created: "2026-11-20T00:00:00Z", supervisor_cause: "slow:lb", question: "q", options: "A | B" }, "ctx");
  writeDoc(P("tasks", "blocked", "T-0801.md"), { id: "T-0801", title: "t", agent: "lead", claimed_by: "lb", status: "needs_decision", decision: "D-0801", created: "2026-11-01T00:00:00Z" }, "b");
  writeDoc(P("tasks", "blocked", "T-0802.md"), { id: "T-0802", title: "t", agent: "lead", claimed_by: "lb", status: "needs_decision", decision: "D-0802", created: "2026-11-20T00:00:00Z" }, "b");
  const t0 = new Date(Date.now() - 10 * H).toISOString();
  writeDoc(P("tasks", "waiting", "T-0803.md"), { id: "T-0803", title: "new stall", agent: "lead", claimed_by: "lb", created: t0, waiting_on: "slow thing", wait_check: "true" }, "b");
  supervise({ fleet: {}, supervisor: { max_age_hours: 3 } }, "lb");
  const gone = readDoc(P("decisions", "closed", "D-0801.md")).meta;
  expect(gone.superseded_by).toBe("D-0802");
  expect(gone.answered_by).toBe("system");
  expect(readDoc(P("tasks", "blocked", "T-0801.md")).meta.decision).toBe("D-0802"); // moved with its card, never resumed
  expect(readDoc(P("tasks", "blocked", "T-0803.md")).meta.decision).toBe("D-0802"); // new stall attached, no second card
  expect(readDoc(P("decisions", "open", "D-0802.md")).meta.tasks!.split(",").sort()).toEqual(["T-0801", "T-0802", "T-0803"]);
  expect(list(P("decisions", "open")).filter((p) => readDoc(p).meta.supervisor_cause === "slow:lb")).toHaveLength(1);
});

test("refreshCardFace: a card that absorbed tasks states the full count, not the count it was created with", () => {
  const card = { id: "D-0197", supervisor_cause: "slow:mbp", question: "mbp 上的长时间运行，5 个任务怎么办？" };
  const body = "## Context\nold face\n\n## Options\n- A: a\n";
  const tasks = Array.from({ length: 20 }, (_, i) => ({ id: `T-${String(i + 1).padStart(4, "0")}`, title: `t${i + 1}` }));
  const out = refreshCardFace(card, tasks, body);
  expect(out.question).toContain("20 个任务怎么办");
  expect(out.body).toContain("- T-0020 t20"); // newest first
  expect(out.body).toContain("- T-0009");
  expect(out.body).not.toContain("- T-0008 "); // only the 12 most recent are listed
  expect(out.body.match(/^- T-/gm)).toHaveLength(12);
  expect(out.body).toContain("8"); // "the other 8 stay parked"
  expect(out.body).toContain("## Options");
  expect(out.body).not.toContain("old face");
  // a hand-written body (no generated Context/Options shape) and a question without a count are left alone
  const plain = refreshCardFace(card, tasks, "ctx");
  expect(plain.body).toBe("ctx");
  expect(refreshCardFace({ id: "D-1", question: "q" }, tasks, body).question).toBe("q");
  // a hand-written question longer than the cap survives the first heal; only a rewritten count is capped
  const longQ = "这是一段由人写进卡片的很长的问题说明，用来确认首次刷新不会把它截断到六十个字符以内，因为它不是 supervisor 生成的。";
  expect(refreshCardFace({ id: "D-1", question: longQ }, tasks, body).question).toBe(longQ);
});

test("supervise(): a card that absorbs a new stall rewrites its face to the full task count", () => {
  const seen = new Date().toISOString();
  mkdirSync(P("fleet", "hosts"), { recursive: true });
  writeFileSync(P("fleet", "hosts", "lb2.json"), JSON.stringify({ ...lin, host: "lb2", caps: ["os:linux", "host:lb2"], seen }));
  writeDoc(P("decisions", "open", "D-0811.md"), { id: "D-0811", task: "T-0811", tasks: "T-0811", agent: "lead", host: "lb2", created: "2026-11-01T00:00:00Z", supervisor_cause: "slow:lb2", question: "lb2 上的长时间运行，1 个任务怎么办？", options: "A | B" }, "## Context\nold face\n\n## Options\n- A: a\n");
  writeDoc(P("tasks", "blocked", "T-0811.md"), { id: "T-0811", title: "stuck one", agent: "lead", claimed_by: "lb2", status: "needs_decision", decision: "D-0811", created: "2026-11-01T00:00:00Z" }, "b");
  const t0 = new Date(Date.now() - 10 * H).toISOString();
  writeDoc(P("tasks", "waiting", "T-0812.md"), { id: "T-0812", title: "new stall", agent: "lead", claimed_by: "lb2", created: t0, waiting_on: "slow thing", wait_check: "true" }, "b");
  supervise({ fleet: {}, supervisor: { max_age_hours: 3 } }, "lb2");
  const card = readDoc(P("decisions", "open", "D-0811.md"));
  expect(card.meta.tasks).toBe("T-0811,T-0812");
  expect(card.meta.question).toContain("2 个任务怎么办");
  expect(card.body).toContain("T-0812 new stall");
  expect(card.body).toContain("T-0811 stuck one");
  expect(card.body).not.toContain("old face");
});

test("supervise(): heals an existing card left with its creation count, and only once", () => {
  const seen = new Date().toISOString();
  mkdirSync(P("fleet", "hosts"), { recursive: true });
  writeFileSync(P("fleet", "hosts", "lb3.json"), JSON.stringify({ ...lin, host: "lb3", caps: ["os:linux", "host:lb3"], seen }));
  writeDoc(P("decisions", "open", "D-0821.md"), { id: "D-0821", task: "T-0821", tasks: "T-0821,T-0822", agent: "lead", host: "lb3", created: "2026-11-20T00:00:00Z", supervisor_cause: "slow:lb3", question: "lb3 上的长时间运行，5 个任务怎么办？", options: "A | B" }, "## Context\nold face\n\n## Options\n- A: a\n");
  for (const n of ["T-0821", "T-0822"]) writeDoc(P("tasks", "blocked", `${n}.md`), { id: n, title: n === "T-0821" ? "one" : "two", agent: "lead", claimed_by: "lb3", status: "needs_decision", decision: "D-0821", created: "2026-11-20T00:00:00Z" }, "b");
  supervise({ fleet: {}, supervisor: { max_age_hours: 3 } }, "lb3");
  const card = readDoc(P("decisions", "open", "D-0821.md"));
  expect(card.meta.question).toContain("2 个任务怎么办");
  expect(card.body).toContain("T-0822 two");
  expect(card.body).not.toContain("old face");
  const before = readFileSync(P("decisions", "open", "D-0821.md"), "utf8");
  supervise({ fleet: {}, supervisor: { max_age_hours: 3 } }, "lb3"); // healed already: no rewrite
  expect(readFileSync(P("decisions", "open", "D-0821.md"), "utf8")).toBe(before);
});

test("supervise(): a settled platform cause resumes new tasks with the standing answer instead of a new card, once", () => {
  const seen = new Date().toISOString();
  writeFileSync(P("fleet", "hosts", "huacnlee-macbook.json"), JSON.stringify({ ...mac, seen }));
  writeFileSync(P("fleet", "hosts", "lb.json"), JSON.stringify({ ...lin, seen }));
  writeDoc(P("decisions", "closed", "D-0901.md"), { id: "D-0901", supervisor_cause: "platform:os:macos", tasks: "T-0900", answered: seen, answer: "SENT BACK by judge: do it on Linux, record the gap (A)" }, "x");
  const t0 = new Date(Date.now() - 10 * H).toISOString();
  writeDoc(P("tasks", "waiting", "T-0301.md"), { id: "T-0301", title: "mac fix", requires: "os:macos", created: t0, waiting_on: "Mac", wait_check: "false", supervisor_requeued: "yes" }, "body");
  const r = supervise({ fleet: {} }, "lb");
  expect(r.cards).toBe(0);
  const back = readDoc(P("tasks", "inbox", "T-0301.md"));
  expect(back.meta.supervisor_precedent).toBe("D-0901");
  expect(back.body).toContain("do it on Linux");
  // waits again on the Mac: no second resume, no card
  rmSync(P("tasks", "inbox", "T-0301.md"));
  writeDoc(P("tasks", "waiting", "T-0301.md"), { ...back.meta, resumed: "", wakes: "9" }, "b");
  const again = supervise({ fleet: {} }, "lb");
  expect(again.cards).toBe(0);
  expect(existsSync(P("tasks", "waiting", "T-0301.md"))).toBe(true);
});

test("supervise(): a replaced menu task goes to tasks/rejected instead of coming back as a new card", () => {
  const id = "T-9501-test";
  const blocked = P("tasks", "blocked", `${id}.md`);
  const rejected = P("tasks", "rejected", `${id}.md`);
  const card = P("decisions", "closed", "D-9501.md");
  try {
    mkdirSync(P("tasks", "rejected"), { recursive: true });
    writeDoc(blocked, { id, title: "Propose next actions (fleet idle)", agent: "chief-of-staff", kind: "menu", source: "idle", decision: "D-9501", created: new Date(NOW).toISOString() }, "menu");
    writeDoc(card, { id: "D-9501", kind: "menu", task: id, answer: "superseded by D-9502", answered_by: "chief-of-staff" }, "c");
    const n = supervise({}, "test", NOW, () => "OPEN");
    expect(n.parked).toBe(1);
    expect(n.resume).toBe(0);
    expect(existsSync(blocked)).toBe(false);
    expect(existsSync(P("tasks", "inbox", `${id}.md`))).toBe(false);
    expect(readDoc(rejected).meta.approval).toBe("superseded:D-9501");
    expect(supervise({}, "test", NOW, () => "OPEN").parked).toBe(0); // gone: never parked twice
  } finally { for (const p of [blocked, rejected, P("tasks", "inbox", `${id}.md`), card]) rmSync(p, { force: true }); }
});

test("closeDecision on a supervisor card never sets gate_override", () => {
  writeDoc(P("decisions", "open", "D-9001.md"), { id: "D-9001", task: "T-0201", tasks: "T-0201,T-0202", supervisor_cause: "no-wait", question: "q" }, "c");
  for (const id of ["T-0201", "T-0202"]) writeDoc(P("tasks", "blocked", `${id}.md`), { id, title: id, decision: "D-9001" }, "b");
  closeDecision("D-9001", "A", "owner(chat)");
  for (const id of ["T-0201", "T-0202"]) {
    const m = readDoc(P("tasks", "inbox", `${id}.md`)).meta;
    expect(m.resumes).toBe("D-9001");
    expect(m.gate_override).toBeUndefined();
  }
});

for (const [action, resolve] of [
  ["answering", (id: string) => closeDecision(id, "A", "owner(chat)")],
  ["ignoring", (id: string) => ignoreDecision(id, "owner(chat)")],
] as const) {
  test(`${action} a supervisor card coalesces identical scheduled waits`, () => {
    const card = "D-9600";
    const base = {
      source: "routine:observe", agent: "observer", host: "any", wait_kind: "human",
      waiting_on: "decisions/open/D-9000.md", wait_check: "test -f decisions/closed/D-9000.md", decision: card,
      finished: "2026-01-15T12:00:00Z", claimed_by: "host", cli_used: "cli",
    };
    const transcript = "Observe current state.\n\n```md\n\n## Run 2026-01-12T12:00:00Z · host · cli\n**waiting** — Example\n```\n";
    const fixtures = [
      { id: "T-9601", created: "2026-01-01", extra: {}, spec: "Observe current state." },
      { id: "T-9602", created: "2026-01-02", extra: {}, spec: "Observe current state." },
      { id: "T-9603", created: "2026-01-03", extra: {}, spec: "Observe current state." },
      { id: "T-9604", created: "2026-01-04", extra: { wait_check: "test -f changed" }, spec: "Observe current state." },
      { id: "T-9605", created: "2026-01-05", extra: { source: "owner" }, spec: "Observe current state." },
      { id: "T-9606", created: "2026-01-06", extra: {}, spec: "Observe only one service." },
      { id: "T-9607", created: "2026-01-07", extra: {}, spec: transcript + "Use staging." },
      { id: "T-9608", created: "2026-01-08", extra: {}, spec: transcript + "Use production." },
      { id: "T-9609", created: "2026-01-09", extra: {}, spec: "Observe current state." },
      { id: "T-9610", created: "2026-01-10", extra: {}, spec: "Observe current state.\n\n## Run 2026-01-13T12:00:00Z · host · cli\n**failed** — Earlier attempt" },
      { id: "T-9611", created: "2026-01-11", extra: { claimed_by: "other-host" }, spec: "Observe current state." },
    ];
    const ids = fixtures.map(({ id }) => id);
    const cardPath = (state: string) => P("decisions", state, `${card}.md`);
    const taskPath = (state: string, id: string) => P("tasks", state, `${id}.md`);
    try {
      writeDoc(cardPath("open"), {
        id: card, task: "T-9602", tasks: ids.join(","), supervisor_cause: "slow:test", question: "Continue?",
      }, "context");
      for (const { id, created, extra, spec } of fixtures)
        writeDoc(taskPath("blocked", id), { ...base, ...extra, id, created },
          `${spec}\n\n## Run 2026-01-15T12:00:00Z · ${extra.claimed_by ?? "host"} · cli\n**waiting** — Evidence from ${id}`);
      mkdirSync(cardPath("closed"));
      expect(() => resolve(card)).toThrow();
      expect(existsSync(cardPath("open"))).toBe(true);
      expect(ids.every(id => existsSync(taskPath("blocked", id)))).toBe(true);
      rmSync(cardPath("closed"), { recursive: true });

      mkdirSync(taskPath("rejected", "T-9609"), { recursive: true });
      expect(resolve(card)).toBe(true);
      expect(existsSync(cardPath("open"))).toBe(false);
      for (const id of ["T-9601", "T-9603"]) {
        expect(existsSync(taskPath("inbox", id))).toBe(false);
        const { meta, body } = readDoc(taskPath("rejected", id));
        expect(meta.approval).toBe("superseded:T-9602");
        expect(body).toContain(`Evidence from ${id}`);
      }
      for (const id of ["T-9602", "T-9604", "T-9605", "T-9606", "T-9607", "T-9608", "T-9609", "T-9610", "T-9611"]) {
        const { meta } = readDoc(taskPath("inbox", id));
        expect(meta.resumes).toBe(card);
        expect(meta.gate_override).toBeUndefined();
      }
      expect(readDoc(cardPath("closed")).meta.tasks).toBe(ids.join(","));
    } finally {
      for (const id of ids) for (const state of ["blocked", "rejected", "inbox"]) rmSync(taskPath(state, id), { recursive: true, force: true });
      for (const state of ["open", "closed"]) rmSync(cardPath(state), { recursive: true, force: true });
    }
  });
}

test("dated follow-ups are exempt; a delegated parent on a retired host is re-pinned; young same-platform tasks join the card", () => {
  expect(classify(task({ id: "T-1", wakes: "9", wait_check: "test $(date +%Y%m%d) -lt 20261114" }), ctx())).toBeNull();
  const p = classify(task({ id: "T-2", children: "T-3", requires: "host:omarchy-jason" }), ctx())!;
  expect([p.action, p.requires]).toEqual(["repin", ""]);
  const young = task({ id: "T-4", requires: "os:macos" });
  const stuck = classify(task({ id: "T-5", requires: "os:macos", wakes: "7" }), ctx())!;
  expect(classify(young, ctx())).toBeNull();
  expect(sweepPlatform([young], [stuck]).map((v) => [v.id, v.cause])).toEqual([["T-4", "platform:os:macos"]]);
});

test("macOS host online + wait_check unrunnable on the primary: hand back to the Mac once, not a card", () => {
  const m = { id: "T-1", requires: "os:macos", created: new Date(NOW - 10 * H).toISOString(), waiting_on: "x", wait_check: "test -f /Users/j/done" };
  expect(classify(task(m), ctx())!.action).toBe("reroute");
  expect(classify(task({ ...m, supervisor_requeued: "yes" }), ctx())!.action).toBe("escalate");
});

import { trackedPrs } from "../src/supervisor";
test("trackedPrs reads PR urls from spec and repo #N from title, not from run logs", () => {
  const body = "PR: https://github.com/huacnlee/noop/pull/182 (branch x)\n\n## Run 2026\nsee https://github.com/longbridge/nsh/pull/9";
  expect(trackedPrs({ title: "Noop #182：验收并合并", repo: "huacnlee/noop" }, body)).toEqual(["huacnlee/noop#182"]);
  expect(trackedPrs({ title: "NSH #1846：放大后变糊" }, "no pr yet")).toEqual([]);
});

test("trackedPrs ignores PRs that only appear in the quoted channel history", () => {
  const pr = (n: number) => `https://github.com/longbridge/nsh/pull/${n}`;
  const body = (asked: string, end: string) => `The owner (CEO) said in chat:\n\n> ${asked}\n\n## The channel just before this message\nThe owner writes tersely.\n\n- [14:59] Pigsy (T-1): merged ${pr(1)}\n- [15:05] Pigsy (T-2): opened ${pr(2)}\n${end}`;
  const handle = "\nHandle it like a capable chief of staff.";
  expect(trackedPrs({ title: "Send a link" }, body("send this link", handle))).toEqual([]);
  // the owner's own message, the lines after the history and waiting_on still count
  expect(trackedPrs({ title: "x" }, body(`merge ${pr(3)}`, `\nThis continues T-9 (done): see ${pr(4)}\n${handle}`))).toEqual(["longbridge/nsh#3", "longbridge/nsh#4"]);
  expect(trackedPrs({ title: "x", waiting_on: `CI of ${pr(2)}` }, body("fix it", handle))).toEqual(["longbridge/nsh#2"]);
  expect(trackedPrs({ title: "x" }, body("fix it", `${handle}\n\n## Owner added\n${pr(5)}`))).toEqual(["longbridge/nsh#5"]);
});


test("merged PRs wake a task once for acceptance checks; waiting again afterwards closes it with a verification gap", () => {
  const id = "T-9406-test";
  const waiting = P("tasks", "waiting", `${id}.md`);
  const inbox = P("tasks", "inbox", `${id}.md`);
  const done = P("tasks", "done", `${id}.md`);
  try {
    writeDoc(waiting, { id, title: "Verify screenshot", waiting_on: "Need screenshot", wait_kind: "human", created: new Date(NOW).toISOString() }, "PR: https://github.com/huacnlee/noop/pull/182");
    supervise({}, "test", NOW, () => "OPEN", () => false);
    expect(existsSync(waiting)).toBe(true);
    supervise({}, "test", NOW, () => "MERGED", () => false);
    expect(existsSync(waiting)).toBe(false);
    expect(existsSync(done)).toBe(false);
    const resumed = readDoc(inbox);
    expect(resumed.meta.resumed).toBe("yes");
    expect(resumed.body).toContain("Check remaining acceptance criteria");
    rmSync(inbox);
    writeDoc(waiting, { ...resumed.meta, waiting_on: "Need screenshot", wait_kind: "ci" }, resumed.body!);
    supervise({}, "test", NOW, () => { throw new Error("Must not recheck a handled merge"); }, () => false);
    expect(existsSync(waiting)).toBe(false);
    expect(existsSync(inbox)).toBe(false);
    const closed = readDoc(done);
    expect(closed.meta.status).toBe("done");
    expect(closed.body).toContain("verification recorded as a gap: Need screenshot");
  } finally {
    for (const path of [waiting, inbox, done]) rmSync(path, { force: true });
  }
});

import { settledBeforeTask } from "../src/supervisor";
test("PRs merged before the task was created are background: they never wake or close it", () => {
  const created = new Date(NOW).toISOString();
  const before = new Date(NOW - H).toISOString(), after = new Date(NOW + H).toISOString();
  expect(settledBeforeTask({ created }, [before])).toBe(true);
  expect(settledBeforeTask({ created }, [before, after])).toBe(false);
  expect(settledBeforeTask({ created }, [before, undefined])).toBe(false); // the other PR is still open
  expect(settledBeforeTask({}, [before])).toBe(false); // no creation time: keep the old behaviour
  const id = "T-9407-test";
  const waiting = P("tasks", "waiting", `${id}.md`);
  const blocked = P("tasks", "blocked", `${id}-b.md`);
  const inbox = P("tasks", "inbox", `${id}.md`);
  const done = [P("tasks", "done", `${id}.md`), P("tasks", "done", `${id}-b.md`)];
  const gate = "[ $(date -u +%s) -lt 1794000000 ]"; // waits for tonight's game, not for a PR
  const body = "Shipped in https://github.com/acme/core-api/pull/7; verify it during tonight's game.";
  try {
    writeDoc(waiting, { id, title: "Verify core-api #7 live", waiting_on: "tonight's game", wait_kind: "human", wait_check: gate, created }, body);
    writeDoc(blocked, { id: `${id}-b`, title: "Verify core-api #7 live", status: "blocked", waiting_on: "tonight's game", wait_kind: "human", created }, body);
    for (let i = 0; i < 2; i++) supervise({}, "test", NOW, () => `MERGED ${before}`, () => false);
    expect([existsSync(waiting), existsSync(blocked), existsSync(inbox), ...done.map(existsSync)]).toEqual([true, true, false, false, false]);
    // a PR the task does wait on still wakes it once it merges
    writeDoc(waiting, { id, title: "Verify core-api #7 live", waiting_on: "core-api #8", wait_kind: "human", wait_check: gate, created }, `${body}\nFix: https://github.com/acme/core-api/pull/8`);
    supervise({}, "test", NOW, (r) => r.endsWith("#7") ? `MERGED ${before}` : `MERGED ${after}`, () => false);
    expect(existsSync(waiting)).toBe(false);
    expect(readDoc(inbox).meta.supervisor_merged_prs).toBe("acme/core-api#7,acme/core-api#8");
  } finally {
    for (const path of [waiting, blocked, inbox, ...done]) rmSync(path, { force: true });
  }
});

import { releaseSettledParked } from "../src/supervisor";
test("a parked follow-up whose PRs are all settled is wound up on any machine", () => {
  const created = new Date(NOW - 2 * H).toISOString(), parked = new Date(NOW - H).toISOString();
  const after = new Date(NOW - H).toISOString(), before = new Date(NOW - 3 * H).toISOString();
  const id = (n: number) => `T-9905${n}-test`, inbox = (n: number) => P("tasks", "inbox", `${id(n)}.md`);
  const add = (n: number, m: Record<string, string> = {}, pr = 7) => writeDoc(inbox(n), { id: id(n), title: "Measure on the Mac", agent: "lead", host: "any",
    requires: "bench,os:macos", source: "followup:T-1", created, parked, parked_noted: "bench,os:macos", ...m }, `Measure https://github.com/acme/core-api/pull/${pr} before it merges.`);
  const states = (r: string) => r.endsWith("#7") ? `MERGED ${after}` : r.endsWith("#8") ? "OPEN " : r.endsWith("#9") ? `CLOSED ${before}` : "";
  const release = () => releaseSettledParked({}, "test", NOW, states);
  const kept: [string, Record<string, string>, number?][] = [
    ["its PR is still open", {}, 8], ["the PR was settled before the task was queued", {}, 9], ["GitHub could not be read", {}, 10],
    ["the owner asked for it", { source: "owner@chat" }], ["the owner named the machine", { host: "macbook" }],
    ["a machine for it is online", { parked: "" }], ["the machine left a moment ago", { parked: new Date(NOW - 60_000).toISOString() }],
    ["its remaining work could not become a follow-up", { depth: "4" }],
  ];
  try {
    add(0);
    add(1, { supervisor_merged_prs: "acme/core-api#7", parent: "T-1" }); // woken by the merge before it was parked
    kept.forEach(([, m, pr], i) => add(i + 2, m, pr));
    expect(release()).toBe(2);
    const { meta, body } = readDoc(inbox(0));
    expect([meta.requires, meta.parked, meta.parked_noted].filter(Boolean)).toEqual([]);
    expect(body).toContain("acme/core-api#7 is merged");
    expect(body).toContain("requires: bench,os:macos");
    expect(readDoc(inbox(1)).body).toContain("the parent task can plan it");
    kept.forEach(([why], i) => expect([why, readDoc(inbox(i + 2)).meta.requires]).toEqual([why, "bench,os:macos"]));
    writeDoc(inbox(0), { ...meta, requires: "bench", parked }, body); // put back on the machine: the same PRs release it once
    expect(release()).toBe(0);
  } finally {
    for (let n = 0; n < kept.length + 2; n++) rmSync(inbox(n), { force: true });
  }
});

import { approvalPending } from "../src/supervisor";
test("CI held for approval turns a machine wait into a visible owner wait", () => {
  expect(approvalPending([{ status: "WAITING" }, { status: "QUEUED" }])).toBe(true);
  expect(approvalPending([{ status: "COMPLETED", conclusion: "ACTION_REQUIRED" }])).toBe(true);
  expect(approvalPending([{ status: "IN_PROGRESS" }, { status: "COMPLETED", conclusion: "SUCCESS" }])).toBe(false);
  const id = "T-9810-test";
  const waiting = P("tasks", "waiting", `${id}.md`);
  try {
    writeDoc(waiting, { id, title: "NSH #2126 review", waiting_on: "CI", wait_kind: "ci", wait_check: "gh pr checks 2126 -R longbridge/nsh", created: new Date(NOW).toISOString() }, "PR: https://github.com/longbridge/nsh/pull/2126");
    supervise({}, "test", NOW, () => "OPEN", () => true);
    const m = readDoc(waiting).meta;
    expect(m.wait_kind).toBe("human");
    expect(m.waiting_on).toContain("https://github.com/longbridge/nsh/pull/2126");
    supervise({}, "test", NOW, () => "OPEN", () => { throw new Error("human waits are not rechecked"); });
  } finally { rmSync(waiting, { force: true }); }
});

test("a blocked task closes quietly once its PRs are merged or closed, even with children", () => {
  const id = "T-10394-test";
  const blocked = P("tasks", "blocked", `${id}.md`);
  const inbox = P("tasks", "inbox", `${id}.md`);
  const done = P("tasks", "done", `${id}.md`);
  try {
    writeDoc(blocked, { id, title: "NSH #2346：macOS screenshots", status: "blocked", children: "T-H0041", decision: "D-none", resumes: "D-none", waiting_on: "display", created: new Date(NOW).toISOString() }, "PR https://github.com/longbridge/nsh/pull/2346 needs shots");
    supervise({}, "test", NOW, () => "MERGED", () => false);
    expect(existsSync(blocked)).toBe(false);
    expect(existsSync(inbox)).toBe(false);
    expect(readDoc(done).meta.status).toBe("done");
  } finally {
    for (const path of [blocked, inbox, done]) rmSync(path, { force: true });
  }
});

test("an answered card does not resume a blocked task that already resumed on it", () => {
  const ctx = { now: NOW, online: [], retired: [], primaryOs: "linux", maxAgeHours: 3, maxWakes: 3, decision: () => "closed" as const } as any;
  expect(classify({ folder: "blocked", meta: { id: "T-x", decision: "D-1", resumes: "D-1" } }, ctx)?.action).not.toBe("resume");
  expect(classify({ folder: "blocked", meta: { id: "T-x", decision: "D-1" } }, ctx)?.action).toBe("resume");
});
