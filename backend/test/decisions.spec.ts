// Judge shadow mode + learning loop: every routed decision records the judge's answer; owner answers score it.
import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const W = mkdtempSync(join(tmpdir(), "hub-decisions-"));
let judgeReply: any = null;
const sent: string[] = [];
const realRunner = await import("../src/runner");
mock.module("../src/runner", () => ({ ...realRunner, ask: async () => judgeReply }));
const realNotify = await import("../src/notify");
mock.module("../src/notify", () => ({ ...realNotify, openDecisionIds: () => new Set<string>(), pollReplies: async () => [], notify: async (t: string) => { sent.push(t); return ["test"]; } }));

let core: typeof import("../src/core"), dec: typeof import("../src/decisions"), auto: typeof import("../src/autonomy");
beforeAll(async () => {
  process.env.HUB_DATA ||= join(W, "data"); // backend/test/preload.ts normally sets a temp dir already
  process.env.HUB_SYNC = "local";
  core = await import("../src/core");
  if (!core.DATA.startsWith(tmpdir())) throw new Error(`DATA=${core.DATA} is not a temp dir; refusing to touch real data`);
  for (const d of ["decisions/open", "decisions/closed"]) rmSync(core.P(d), { recursive: true, force: true });
  rmSync(core.P("memory", "lessons.md"), { force: true });
  dec = await import("../src/decisions");
  auto = await import("../src/autonomy");
  for (const d of ["decisions/open", "decisions/closed", "tasks/blocked", "tasks/inbox", "memory", "journal", "logs/runs"])
    mkdirSync(join(core.DATA, d), { recursive: true });
});
afterAll(() => { // the data dir is shared with every other test file: leave the clean slate beforeAll took
  for (const d of ["decisions/open", "decisions/closed"]) rmSync(core.P(d), { recursive: true, force: true });
  rmSync(W, { recursive: true, force: true });
});

const cfg = { judge: { enabled: true } } as any; // autonomy level defaults to onboarding → shadow mode
const open = (rec = "A", question = "Merge?") => dec.openDecision({ id: "T-0001", agent: "lead" }, { status: "blocked", summary: "ctx", question, recommendation: rec, options: ["A: merge", "B: wait"] } as any, "h");
const closed = (id: string) => core.readDoc(core.P("decisions", "closed", `${id}.md`)).meta;
const lessons = () => (existsSync(core.P("memory", "lessons.md")) ? readFileSync(core.P("memory", "lessons.md"), "utf8") : "");

test("judge hold is still recorded and scored against the owner", async () => {
  judgeReply = { verdict: "hold", answer: "B: wait", reason: "release gate" };
  const id = open("A");
  await dec.routeDecision(id, cfg, "h");
  const o = core.readDoc(core.P("decisions", "open", `${id}.md`)).meta;
  expect(o.shadow_verdict).toBe("hold");
  expect(o.shadow_answer).toBe("B: wait");
  // the card: the question, the agent's account, its recommendation; never the judge's reason for asking
  expect(sent.at(-1)).toContain("Merge?");
  expect(sent.at(-1)).toContain("建议：*A*");
  expect(sent.at(-1)).not.toContain("release gate");
  dec.closeDecision(id, "B", "owner(chat)");
  expect(closed(id).shadow_agree).toBe("yes");
  // owner chose differently from the agent's recommendation → lesson appended (precedents() lists it too)
  expect(closed(id).overrode_recommendation).toBe("yes");
  expect(lessons()).toContain(`${id} [lead]`);
  expect(core.precedents()).toContain(`${id} [lead] Q: Merge?`);
});

test("shadow decided verdict feeds judgeAccuracy; agreeing with the recommendation adds no lesson", async () => {
  judgeReply = { verdict: "decided", answer: "A", reason: "precedent", cite: "D-0001" };
  const before = lessons();
  const id = open("A");
  await dec.routeDecision(id, cfg, "h");
  expect(existsSync(core.P("decisions", "open", `${id}.md`))).toBe(true); // onboarding: still asks the owner
  dec.closeDecision(id, "A: merge", "owner(cli@h)");
  expect(closed(id).shadow_verdict).toBe("decided");
  expect(closed(id).shadow_agree).toBe("yes");
  expect(lessons()).toBe(before);
  const acc = auto.judgeAccuracy();
  expect(acc.samples).toBe(2);
  expect(acc.would_decide).toBe(1);
  expect(acc.scored).toBe(2); // the held decision is scored too
  expect(acc.agreed).toBe(2);
});

test("judge failure is recorded as error; judge auto-decision keeps its shadow fields and is not self-scored", async () => {
  judgeReply = null;
  const id = open();
  await dec.routeDecision(id, cfg, "h");
  expect(core.readDoc(core.P("decisions", "open", `${id}.md`)).meta.shadow_verdict).toBe("error");
  dec.closeDecision(id, "B", "owner(chat)");
  expect(closed(id).shadow_agree).toBeUndefined();

  judgeReply = { verdict: "decided", answer: "A", reason: "precedent" };
  const id2 = open("A", "Which fix?"); // merge cards are always held (rule D), so a non-merge card
  await dec.routeDecision(id2, { ...cfg, autonomy: { level: "trusted" } }, "h");
  expect(closed(id2).answered_by).toBe("judge");
  expect(closed(id2).shadow_verdict).toBe("decided");
  expect(closed(id2).shadow_agree).toBeUndefined();
});

test("choice() normalises option answers", () => {
  expect(dec.choice("B: wait")).toBe("B");
  expect(dec.choice(" a ")).toBe("A");
  expect(dec.choice("1, 3")).toBe("1,3");
  expect(dec.choice("Approve it")).toBe("approve it");
});

test("linkRefs links PR references using the repositories the decision mentions", () => {
  const opts = "A: squash 合并 https://github.com/longbridge/nsh/pull/747 — 发布";
  expect(dec.linkRefs("合并 nsh #747 吗？", undefined, opts)).toBe("合并 [nsh#747](https://github.com/longbridge/nsh/pull/747) 吗？");
  expect(dec.linkRefs("见 PR #747", undefined, opts)).toBe("见 PR [#747](https://github.com/longbridge/nsh/pull/747)");
  expect(dec.linkRefs("改 a/b#3", undefined, "")).toBe("改 [a/b#3](https://github.com/a/b/pull/3)");
  // an unknown repository, an existing link and no repository at all stay as they are
  expect(dec.linkRefs("见 other#3 与 [#9](u)", undefined, opts)).toBe("见 other#3 与 [#9](u)");
  expect(dec.linkRefs("见 #5", undefined, "")).toBe("见 #5");
});

test("ignoring a question closes it without a lesson and hands the call back to the agent", async () => {
  judgeReply = { verdict: "hold", reason: "owner call" };
  const before = lessons();
  const id = open("A");
  core.writeDoc(core.P("tasks", "blocked", "T-0001.md"), { id: "T-0001", title: "t" }, "body");
  expect(dec.ignoreDecision(id, "owner(chat)")).toBe(true);
  expect(closed(id).ignored).toBe("yes");
  expect(closed(id).overrode_recommendation).toBeUndefined();
  expect(lessons()).toBe(before);
  expect(existsSync(core.P("tasks", "blocked", "T-0001.md"))).toBe(false);
  expect(existsSync(core.P("tasks", "rejected", "T-0001.md"))).toBe(false);
  const t = core.readDoc(core.P("tasks", "inbox", "T-0001.md"));
  expect(t.meta.gate_override).toBeUndefined();
  expect(t.body).toContain("NOT a rejection");
  expect(dec.ignoreDecision(id, "owner(chat)")).toBe(false);
});

test("D: the judge never answers a merge card, even when allowed to decide", async () => {
  judgeReply = { verdict: "decided", answer: "A", reason: "precedent", cite: "D-0107" };
  sent.length = 0;
  const id = dec.openDecision({ id: "T-0002", agent: "reviewer" }, { status: "needs_decision", summary: "https://github.com/huacnlee/omamail/pull/457 fixes x",
    question: "现在合并 omamail #457 吗？", recommendation: "A", options: ["A: merge", "B: wait"] } as any, "h");
  await dec.routeDecision(id, { judge: { enabled: true }, autonomy: { level: "trusted" } } as any, "h");
  expect(existsSync(core.P("decisions", "open", `${id}.md`))).toBe(true);
  expect(sent.at(-1)!.split("\n")[0]).toBe("https://github.com/huacnlee/omamail/pull/457 需要你点合并");
});

test("D: the judge does not answer a neutral question with an option that merges a PR (D-1774)", async () => {
  const trusted = { judge: { enabled: true }, autonomy: { level: "trusted" } } as any;
  const ask = async (answer: string) => {
    judgeReply = { verdict: "decided", answer, reason: "precedent", cite: "D-1772" };
    const id = dec.openDecision({ id: "T-0003", agent: "rust-maintainer" }, { status: "needs_decision", summary: "ctx", question: "Spotish #75 怎么处理？", recommendation: "A",
      options: ["A: 现在合并 https://github.com/huacnlee/spotish/pull/75 — 不发布新版本", "B: 先不合并 https://github.com/huacnlee/spotish/pull/75 — 继续用 NSH 0.10"] } as any, "h");
    await dec.routeDecision(id, trusted, "h");
    return existsSync(core.P("decisions", "open", `${id}.md`)); // still open: held for the owner
  };
  expect(await ask("A")).toBe(true);
  expect(await ask("现在合并 https://github.com/huacnlee/spotish/pull/75")).toBe(true); // the option's text without its letter
  expect(await ask("B")).toBe(false);
});

test("followups of an owner-answered idle menu count as the owner's pick; a skipped or judged menu does not", () => {
  const menuTask = (tid: string) => {
    const id = dec.openDecision({ id: tid, agent: "chief-of-staff", kind: "menu" }, { status: "needs_decision", summary: "idle", question: "Which next actions?", recommendation: "1", options: ["1. a", "2. b"] } as any, "h");
    core.writeDoc(core.P("tasks", "blocked", `${tid}.md`), { id: tid, agent: "chief-of-staff", kind: "menu", source: "idle", decision: id }, "menu");
    return id;
  };
  const resumed = (tid: string) => core.readDoc(core.P("tasks", "inbox", `${tid}.md`)).meta;
  dec.closeDecision(menuTask("T-0301"), "all", "owner(chat)");
  expect(dec.ownerPickedMenu(resumed("T-0301"))).toBe(true);
  dec.ignoreDecision(menuTask("T-0302"), "owner(chat)");
  expect(dec.ownerPickedMenu(resumed("T-0302"))).toBe(false);
  dec.closeDecision(menuTask("T-0303"), "1", "judge");
  expect(dec.ownerPickedMenu(resumed("T-0303"))).toBe(false);
  expect(dec.ownerPickedMenu({ id: "T-0304", kind: "menu" })).toBe(false); // first run: nothing answered yet
});

test("a task that asks twice refreshes its card instead of opening a second one", async () => {
  const r = { status: "needs_decision", summary: "ctx", question: "Which CIDR?", recommendation: "1", options: ["1: fill it", "2: skip"] } as any;
  const first = dec.openDecision({ id: "T-0008", agent: "chief-of-staff", kind: "menu" }, r, "h");
  const again = dec.openDecision({ id: "T-0008", agent: "chief-of-staff", kind: "menu" }, { ...r, question: "W8 verified, which CIDR?" }, "h");
  expect(again).toBe(first);
  const open = core.list(core.P("decisions", "open")).filter((p) => core.readDoc(p).meta.task === "T-0008");
  expect(open.length).toBe(1);
  expect(core.readDoc(open[0]).meta.question).toBe("W8 verified, which CIDR?");
});

test("a different task still gets its own card", () => {
  const r = { status: "needs_decision", summary: "ctx", question: "Merge?", recommendation: "A", options: ["A: merge", "B: wait"] } as any;
  const a = dec.openDecision({ id: "T-0010", agent: "lead" }, r, "h");
  const b = dec.openDecision({ id: "T-0011", agent: "lead" }, r, "h");
  expect(a).not.toBe(b);
});

test("a routine that re-asks its standing question refreshes one card and lists both runs", () => {
  const r = (summary: string) => ({ status: "needs_decision", summary, question: "焦点文件改哪几项？", recommendation: "1", options: ["1. a", "2. b"] }) as any;
  const first = dec.openDecision({ id: "T-0012", agent: "chief-of-staff", source: "routine:focus-check" }, r("week 1"), "h");
  const again = dec.openDecision({ id: "T-0013", agent: "chief-of-staff", source: "routine:focus-check" }, r("week 2, new evidence"), "h");
  expect(again).toBe(first);
  const card = core.readDoc(core.P("decisions", "open", `${first}.md`)).meta;
  expect(card.tasks).toBe("T-0012,T-0013");
  expect(card.source).toBe("routine:focus-check");
  expect(card.question).toBe("焦点文件改哪几项？");
  expect(core.readDoc(core.P("decisions", "open", `${first}.md`)).body).toContain("week 2, new evidence");
});

test("cards opened before the source was stored are matched through their task", () => {
  core.writeDoc(core.P("tasks", "blocked", "T-0020.md"), { id: "T-0020", agent: "ops-watcher", source: "routine:security-check" }, "scan 1");
  const old = dec.openDecision({ id: "T-0020", agent: "ops-watcher", source: "routine:security-check" }, { status: "needs_decision", summary: "scan 1", question: "修复高风险？", recommendation: "A", options: ["A: fix", "B: accept"] } as any, "h");
  // D-0201 was written before the card recorded `source`: drop it, as the older code would have.
  const path = core.P("decisions", "open", `${old}.md`);
  const { meta, body } = core.readDoc(path);
  core.writeDoc(path, { ...meta, source: undefined }, body);
  const neu = dec.openDecision({ id: "T-0021", agent: "ops-watcher", source: "routine:security-check" }, { status: "needs_decision", summary: "scan 2", question: "修复高风险?", recommendation: "A", options: ["A: fix", "B: accept"] } as any, "h");
  expect(neu).toBe(old);
  expect(core.readDoc(path).meta.tasks).toBe("T-0020,T-0021");
});

test("the same question from a different routine still gets its own card", () => {
  const r = { status: "needs_decision", summary: "ctx", question: "Merge?", recommendation: "A", options: ["A: merge", "B: wait"] } as any;
  const a = dec.openDecision({ id: "T-0014", agent: "lead", source: "routine:triage-inbound" }, r, "h");
  const b = dec.openDecision({ id: "T-0015", agent: "lead", source: "routine:own-prs-ci" }, r, "h");
  expect(a).not.toBe(b);
});

test("the same routine asking a different question still gets its own card", () => {
  const q = (question: string) => ({ status: "needs_decision", summary: "ctx", question, recommendation: "A", options: ["A: yes", "B: no"] }) as any;
  const a = dec.openDecision({ id: "T-0016", agent: "architect", source: "routine:evolve" }, q("清理记忆吗？"), "h");
  const b = dec.openDecision({ id: "T-0017", agent: "architect", source: "routine:evolve" }, q("合并这个补丁吗？"), "h");
  expect(a).not.toBe(b);
});

test("a fresh menu card closes the older unanswered one and parks its idle task", () => {
  const r = (q: string) => ({ status: "needs_decision", summary: "idle", question: q, recommendation: "1", options: ["1. a", "2. b"] }) as any;
  core.writeDoc(core.P("tasks", "blocked", "T-0401.md"), { id: "T-0401", agent: "chief-of-staff", kind: "menu", source: "idle" }, "old menu");
  const old = dec.openDecision({ id: "T-0401", agent: "chief-of-staff", kind: "menu" }, r("What next?"), "h");
  const neu = dec.openDecision({ id: "T-0402", agent: "chief-of-staff", kind: "menu" }, r("What next?"), "h");
  expect(existsSync(core.P("decisions", "open", `${old}.md`))).toBe(false);
  expect(closed(old).answer).toBe("superseded (refreshed)");
  expect(closed(old).answered_by).toBe("system");
  expect(existsSync(core.P("decisions", "open", `${neu}.md`))).toBe(true);
  expect(existsSync(core.P("tasks", "blocked", "T-0401.md"))).toBe(false);
  expect(core.readDoc(core.P("tasks", "rejected", "T-0401.md")).meta.approval).toBe("superseded:T-0402");
});

import { answerAccepts, chosenOptions, pickedLabels } from "../src/decisions";
test("multi-select answers by position or 全部 pick the offered options (D-0021/D-0024)", () => {
  const letters = "A: [lead] engine — 30 min | B: [lead] edges — 30 min | C: [lead] walkthrough — 30 min | D: [reporter] OMS — 20 min";
  const numbers = "1. [lead] attribution — 30 min | 2. [lead] verify — 30 min";
  // owner answered "1,2,3" against A/B/C/D: means A,B,C — includes the recommendation, not an override
  expect(pickedLabels(letters, "1,2,3")).toEqual(["A", "B", "C"]);
  expect(answerAccepts(letters, "A", "1,2,3")).toBe(true);
  expect(answerAccepts(letters, "D", "1,2,3")).toBe(false);
  // "1，2  但是注意…" — free-text condition after the picks does not change the picks
  expect(answerAccepts(letters, "A", "1，2  但是注意master已经合并了新的PR提交")).toBe(true);
  expect(pickedLabels(letters, "A 但是这次切换到使用vmpal的mcp")).toEqual(["A"]);
  // "全部" picks every offered option, including the recommendation
  expect(pickedLabels(numbers, "全部")).toEqual(["1", "2"]);
  expect(answerAccepts(numbers, "1", "全部")).toBe(true);
  expect(answerAccepts(numbers, "2", "全部")).toBe(true);
  // genuine overrides still read as overrides
  expect(answerAccepts(numbers, "1", "2")).toBe(false);
  expect(answerAccepts(letters, "A", "B")).toBe(false);
  expect(answerAccepts(letters, "A", "随便改改")).toBe(false);
  // recommendation and answer are both mapped onto the offered labels (letter recommendation on numeric options)
  expect(answerAccepts(numbers, "A", "A")).toBe(true);
  expect(answerAccepts(numbers, "A", "1")).toBe(true);
  expect(answerAccepts(letters, "1", "A")).toBe(true);
  // "all…" only means every option as a whole answer, not a sentence starting with "all right"
  expect(pickedLabels(numbers, "all right, use 2")).toEqual(["all right, use 2"]);
  expect(answerAccepts(numbers, "1", "all right, use 2")).toBe(false);
  expect(pickedLabels(letters, "A,B")).toEqual(["A", "B"]);
  expect(answerAccepts(letters, "B", "A,B")).toBe(true);
  expect(pickedLabels(letters, "A,1")).toEqual(["A"]);
  // a letter list only when it is the whole answer: these sentences start with a letter + comma but pick only that letter
  expect(pickedLabels(letters, "B, a small fix first")).toEqual(["B"]);
  expect(answerAccepts(letters, "A", "B, a small fix first")).toBe(false);
  expect(answerAccepts(letters, "B", "B, a small fix first")).toBe(true);
  expect(pickedLabels(letters, "B，A 不行")).toEqual(["B"]);
  expect(answerAccepts(letters, "A", "B，A 不行")).toBe(false);
  expect(pickedLabels(letters, "A, I agree")).toEqual(["A"]);
  expect(answerAccepts(letters, "A", "A, I agree")).toBe(true);
  expect(pickedLabels(letters, "A, B.")).toEqual(["A", "B"]);
  expect(chosenOptions("A: merge now | B: request changes | C: leave open", "B, a small fix first")).toContain("> B: request changes");
  expect(chosenOptions("A: merge now | B: request changes | C: leave open", "B, a small fix first")).not.toContain("A: merge now");
  expect(chosenOptions("A: merge now | B: request changes | C: leave open", "B，A 不行")).not.toContain("A: merge now");
  // an option label the parser cannot read must keep its slot: with "A（推荐）：…" first, "A" still means the first option
  const labelled = "A（推荐）：Fix it first | B：Merge as is | C：Close";
  expect(chosenOptions(labelled, "A")).toContain("> A（推荐）：Fix it first");
  expect(chosenOptions(labelled, "A")).not.toContain("Merge as is");
  expect(chosenOptions(labelled, "1")).toContain("> A（推荐）：Fix it first");
  expect(chosenOptions(labelled, "1")).not.toContain("Merge as is");
  expect(chosenOptions(labelled, "2")).toContain("> B：Merge as is");
  expect(chosenOptions(labelled, "2")).not.toContain("Close");
  expect(chosenOptions(labelled, "全部")).toContain("> A（推荐）：Fix it first");
  expect(chosenOptions(labelled, "全部")).toContain("> B：Merge as is");
  expect(chosenOptions(labelled, "全部")).toContain("> C：Close");
  expect(pickedLabels(labelled, "2")).toEqual(["B"]);
  expect(answerAccepts(labelled, "A", "A")).toBe(true);
  expect(answerAccepts(labelled, "A", "1")).toBe(true);
  expect(answerAccepts(labelled, "A", "B")).toBe(false);
  expect(answerAccepts(labelled, "B", "2")).toBe(true);
  expect(answerAccepts(labelled, "B", "A")).toBe(false);
});
test("chosenOptions quotes the picked option text (D-1180)", () => {
  const opts = "A: 不接受，回复作者在应用侧实现 — 不新增公开 API | B: 接受这个 API — 长期兼容 | C: 只接受部分平台";
  expect(chosenOptions(opts, "A")).toContain("> A: 不接受");
  expect(chosenOptions(opts, "A")).not.toContain("B: 接受");
  expect(chosenOptions(opts, "随便改改")).toBe("");
  expect(chosenOptions("1: x | 2: y | 3: z", "1,3")).toContain("> 3: z");
  // numbers by position against letter labels, and 全部 → every option text
  expect(chosenOptions(opts, "1,3")).toContain("> A: 不接受");
  expect(chosenOptions(opts, "1,3")).toContain("> C: 只接受部分平台");
  expect(chosenOptions("1: x | 2: y", "全部")).toContain("> 2: y");
});

test("amendDecision updates the closed decision record, shadow score, and precedents", async () => {
  judgeReply = { verdict: "hold", answer: "A", reason: "scope call" };
  core.writeDoc(core.P("tasks", "blocked", "T-0501.md"), { id: "T-0501", agent: "lead" }, "ship acme/core-api change");
  const id = dec.openDecision(
    { id: "T-0501", agent: "lead" },
    { status: "needs_decision", summary: "ctx", question: "Ship approach A or B for acme/core-api?", recommendation: "A", options: ["A: keep simple path", "B: full rewrite"] } as any,
    "h",
  );
  await dec.routeDecision(id, cfg, "h");
  dec.closeDecision(id, "B", "owner(chat)");
  expect(closed(id).answer).toBe("B");
  expect(closed(id).shadow_agree).toBe("no");
  expect(closed(id).overrode_recommendation).toBe("yes");
  expect(core.precedents()).toContain(`${id} [lead] Q: Ship approach A or B for acme/core-api?\n  → **B**`);

  const tid = dec.amendDecision(id, "A", "owner(chat)");
  expect(tid).toBe("T-0501");
  expect(closed(id).answer).toBe("A");
  expect(closed(id).shadow_agree).toBe("yes");
  expect(closed(id).overrode_recommendation).toBeUndefined();
  expect(closed(id).amended).toBe("yes");
  const closedBody = core.readDoc(core.P("decisions", "closed", `${id}.md`)).body;
  expect(closedBody).toContain("## Answer (owner(chat))\nB");
  expect(closedBody).toContain("## Owner correction (owner(chat))\nA");
  expect(core.precedents()).toContain(`${id} [lead] Q: Ship approach A or B for acme/core-api?\n  → **A**`);
  expect(core.precedents()).not.toContain(`${id} [lead] Q: Ship approach A or B for acme/core-api?\n  → **B**`);
  const taskBody = core.readDoc(core.P("tasks", "inbox", "T-0501.md")).body;
  expect(taskBody).toContain("> A: keep simple path");

  // Amending from recommendation A to non-recommendation B flips shadow_agree and overrode_recommendation back
  expect(dec.amendDecision(id, "B", "owner(chat)")).toBe("T-0501");
  expect(closed(id).answer).toBe("B");
  expect(closed(id).shadow_agree).toBe("no");
  expect(closed(id).overrode_recommendation).toBe("yes");

  // Non-owner amendment clears stale owner scoring fields instead of leaving retracted values
  expect(dec.amendDecision(id, "A", "system")).toBe("T-0501");
  expect(closed(id).answer).toBe("A");
  expect(closed(id).shadow_agree).toBeUndefined();
  expect(closed(id).overrode_recommendation).toBeUndefined();
});

test("amendDecision clears ignored flag and updates closed card when task is active", () => {
  core.writeDoc(core.P("tasks", "blocked", "T-0503.md"), { id: "T-0503", agent: "lead" }, "check api");
  const id = dec.openDecision(
    { id: "T-0503", agent: "lead" },
    { status: "needs_decision", summary: "ctx", question: "Proceed?", recommendation: "A", options: ["A: go", "B: stop"] } as any,
    "h",
  );
  dec.ignoreDecision(id, "owner(chat)");
  expect(closed(id).ignored).toBe("yes");
  // Simulate task already claimed into active when owner corrects
  core.writeDoc(core.P("tasks", "active", "T-0503.md"), { id: "T-0503", agent: "lead" }, "running");
  rmSync(core.P("tasks", "inbox", "T-0503.md"));
  expect(dec.amendDecision(id, "A", "owner(chat)")).toBe("T-0503");
  expect(closed(id).answer).toBe("A");
  expect(closed(id).ignored).toBeUndefined();
  expect(closed(id).amended).toBe("yes");
  expect(core.readDoc(core.P("tasks", "active", "T-0503.md")).body).toContain("> A: go");
});

test("amendDecision leaves closed card untouched when the task is missing", () => {
  const id = dec.openDecision(
    { id: "T-0502", agent: "lead" },
    { status: "needs_decision", summary: "ctx", question: "Missing task?", recommendation: "A", options: ["A: yes", "B: no"] } as any,
    "h",
  );
  dec.closeDecision(id, "A", "owner(chat)");
  expect(dec.amendDecision(id, "B", "owner(chat)")).toBeNull();
  expect(closed(id).answer).toBe("A");
  expect(closed(id).amended).toBeUndefined();
});
