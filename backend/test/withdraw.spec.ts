// D-H0165 asked how to merge a PR that was then closed as a duplicate; nothing could take the card back, and the owner
// answered it with "why was it closed?". Withdrawing closes such a card without ever answering it.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DATA, P, list, precedents, readDoc, writeDoc } from "../src/core";
import { closeDecision, commitWithdrawal, openDecision, withdrawDecision } from "../src/decisions";
import { answerFromChat, ackInbound } from "../src/server";
import { withdrawSettledCards } from "../src/supervisor";
import { mergeCardPrs } from "../src/waits";

const dirs = ["tasks/blocked", "tasks/inbox", "decisions/open", "decisions/closed"];
const clean = () => { for (const d of dirs) { rmSync(P(d), { recursive: true, force: true }); mkdirSync(P(d), { recursive: true }); } };
beforeEach(() => {
  if (!DATA.startsWith(tmpdir())) throw new Error(`Refusing to use live DATA: ${DATA}`);
  clean();
  for (const d of ["memory", "journal"]) mkdirSync(P(d), { recursive: true });
});
afterAll(clean);

const PR = "https://github.com/acme/app/pull/12";
const card = (task: Record<string, string> = {}, res: Record<string, unknown> = {}) => {
  const t = { id: "T-0900", agent: "lead", source: "routine:issue-triage", ...task };
  const id = openDecision(t, { status: "needs_decision", summary: `About ${PR}`, question: "App #12 怎么合并？", recommendation: "A", options: [`A: 合并 ${PR}`, "B: 先不合并"], ...res } as any, "h");
  // a gate opened by an earlier card must not survive the withdrawal either
  writeDoc(P("tasks", "blocked", `${t.id}.md`), { ...t, status: "needs_decision", decision: id, gate_override: "D-0001" }, "body");
  const f = P("decisions", "open", `${id}.md`), d = readDoc(f);
  writeDoc(f, { ...d.meta, created: "2026-12-01T00:00:00Z", held: "2026-12-01T00:01:00Z" }, d.body);
  return id;
};
const isOpen = (id: string) => existsSync(P("decisions", "open", `${id}.md`));

test("withdrawing takes the card off the pending list and wakes its task with the reason, approving nothing", () => {
  const id = card();
  expect(withdrawDecision(id, "#12 was closed\nas a duplicate of #11", "reviewer")).toBeNull();
  expect(isOpen(id)).toBe(false);
  expect(existsSync(P("tasks", "blocked", "T-0900.md"))).toBe(false);
  const woken = readDoc(P("tasks", "inbox", "T-0900.md"));
  expect(woken.body).toContain("**#12 was closed as a duplicate of #11**");
  expect(woken.body).toContain("approves nothing");
  // the merge gate opens on gate_override (cli.ts → runAgent): an owner answer sets it, a withdrawal never does
  expect(woken.meta.gate_override).toBeUndefined();
  const closed = readDoc(P("decisions", "closed", `${id}.md`)).meta;
  expect(closed).toMatchObject({ answered_by: "system", withdrawn: "yes", withdrawn_by: "reviewer" });
  expect(precedents()).not.toContain(id);
});

test("the owner's answer to the same card does open the gate (the contrast the withdrawal relies on)", () => {
  const id = card();
  closeDecision(id, "A", "owner(chat)");
  expect(readDoc(P("tasks", "inbox", "T-0900.md")).meta.gate_override).toBe(id);
});

test("a reason that reads like an answer still approves nothing", () => {
  const id = card();
  expect(withdrawDecision(id, "A", "lead")).toBeNull();
  expect(readDoc(P("tasks", "inbox", "T-0900.md")).meta.gate_override).toBeUndefined();
  expect(readDoc(P("decisions", "closed", `${id}.md`)).meta.answered_by).toBe("system");
});

test("an answered, withdrawn or unknown card, and one without a reason, is refused and left as it was", () => {
  const id = card();
  expect(withdrawDecision(id, "  ", "lead")).toContain("reason");
  expect(isOpen(id)).toBe(true);
  closeDecision(id, "B", "owner(chat)");
  const before = readFileSync(P("decisions", "closed", `${id}.md`), "utf8");
  expect(withdrawDecision(id, "too late", "lead")).toContain("already answered by owner(chat): B");
  expect(readFileSync(P("decisions", "closed", `${id}.md`), "utf8")).toBe(before);
  expect(withdrawDecision("D-9999", "x", "lead")).toContain("no such decision");
  expect(withdrawDecision("../tasks/T-1", "x", "lead")).toContain("not a decision card");
  const other = card({ id: "T-0901" });
  withdrawDecision(other, "gone", "lead");
  expect(withdrawDecision(other, "again", "lead")).toContain("already withdrawn");
});

test("an answer the owner already sent, still queued, wins over a withdrawal", () => {
  const id = card();
  answerFromChat(id, "B", false);
  try {
    expect(withdrawDecision(id, "x", "lead")).toContain("just came in");
    expect(withdrawSettledCards("lb", () => "MERGED 2026-12-02T00:00:00Z")).toEqual([]);
    expect(isOpen(id)).toBe(true);
  } finally { ackInbound(1); }
});

test("a commit that lost a race: the owner's answer stands, a card merely put back is withdrawn again, an unreachable hub waits", async () => {
  const id = card();
  const open = P("decisions", "open", `${id}.md`), was = readDoc(open);
  withdrawDecision(id, "gone", "lead");
  let n = 0;
  expect(await commitWithdrawal(id, "gone", "lead", async () => { if (n++) return true; writeDoc(open, was.meta, was.body); return false; })).toBeNull();
  expect(n).toBe(2);
  expect(isOpen(id)).toBe(false);
  expect(await commitWithdrawal(id, "gone", "lead", async () => false)).toBeNull();
  const owner = async () => { writeDoc(P("decisions", "closed", `${id}.md`), { ...was.meta, answer: "A", answered_by: "owner(chat)" }, was.body); return false; };
  expect(await commitWithdrawal(id, "gone", "lead", owner)).toContain("answered meanwhile (A)");
});

test("reply cards, menus and stall cards stay the owner's", () => {
  const slack = card({ source: "routine:slack-watch" });
  const menu = card({ id: "T-0902", kind: "menu" });
  const stall = card({ id: "T-0903" });
  const f = P("decisions", "open", `${stall}.md`), d = readDoc(f);
  writeDoc(f, { ...d.meta, supervisor_cause: "slow:lb" }, d.body);
  for (const id of [slack, menu, stall]) {
    expect(withdrawDecision(id, "x", "lead")).toContain("only the owner closes it");
    expect(isOpen(id)).toBe(true);
  }
  expect(list(P("tasks", "inbox"))).toEqual([]);
});

test("a merge card names the PRs of its question and options; anything uncertain names none", () => {
  const q = (question: string, options = "", body = "") => mergeCardPrs({ question, options }, body);
  expect(q("App #12 怎么合并？", `A: 合并 ${PR}，https://github.com/acme/app/issues/9 随之关闭`)).toEqual(["acme/app#12"]);
  expect(q("现在合并 app #12 吗？", "A: 合并", `See ${PR}`)).toEqual(["acme/app#12"]);
  expect(q("Merge acme/app#12 now?")).toEqual(["acme/app#12"]);
  expect(q("合并这两项吗？", `A: ${PR} | B: https://github.com/acme/kit/pull/3`)).toEqual(["acme/app#12", "acme/kit#3"]);
  // the asked PR has no link, or two repositories have that number: the merged PR an option cites must not decide
  expect(q("合并 #13 吗？", `A: 合并，${PR} 已先合`)).toEqual([]);
  expect(q("合并 #12 吗？", "", `${PR} https://github.com/acme/kit/pull/12`)).toEqual([]);
  expect(q("合并 app #12 并发布吗？", `A: ${PR}`)).toEqual([]);
  expect(q("合并 app #12 吗？", `A: 合并 ${PR}，合并后发布 0.10.1 | B: 只合并`)).toEqual([]);
  expect(q("app #12 合并后，旧 API 删不删？", `A: ${PR}`)).toEqual([]);
  expect(q("回滚已合并的 #12 吗？", `A: ${PR}`)).toEqual([]);
  expect(q("#12 收不收？", `A: ${PR}`)).toEqual([]);
});

test("a merge card is withdrawn once every PR it names was merged or closed after it was sent", () => {
  const run = (state: Record<string, string>) => withdrawSettledCards("lb", (r) => state[r] ?? "");
  const id = card({}, { options: [`A: 合并 ${PR}`, "B: 换 https://github.com/acme/app/pull/14"] });
  run({}); // GitHub unreachable
  run({ "acme/app#12": "CLOSED 2026-12-02T00:00:00Z", "acme/app#14": "OPEN " });
  run({ "acme/app#12": "CLOSED 2026-11-02T00:00:00Z", "acme/app#14": "MERGED 2026-12-01T00:00:30Z" }); // settled before the card was (re)sent
  expect(isOpen(id)).toBe(true);
  expect(run({ "acme/app#12": "CLOSED 2026-12-02T00:00:00Z", "acme/app#14": "MERGED 2026-12-02T00:00:00Z" }))
    .toEqual([{ id, reason: `${PR} 已关闭；https://github.com/acme/app/pull/14 已合并` }]);
  expect(isOpen(id)).toBe(false);
  expect(readDoc(P("tasks", "inbox", "T-0900.md")).body).toContain(`${PR} 已关闭`);
  const slack = card({ source: "routine:slack-watch" });
  run({ "acme/app#12": "MERGED 2026-12-02T00:00:00Z" });
  expect(isOpen(slack)).toBe(true);
});

test("noop withdraw: an agent can take a card back, tells the chat, and cannot use `noop decide`", () => {
  const home = mkdtempSync(join(tmpdir(), "noop-withdraw-"));
  try {
    const data = join(home, "data");
    for (const d of [...dirs, "journal"]) mkdirSync(join(data, d), { recursive: true });
    const file = (p: string) => join(data, p);
    writeDoc(file("decisions/open/D-0007.md"), { id: "D-0007", task: "T-0900", agent: "lead", question: "Merge #12?", options: "A: merge | B: wait" }, "ctx\n");
    writeDoc(file("tasks/blocked/T-0900.md"), { id: "T-0900", agent: "lead", decision: "D-0007" }, "body");
    const noop = (...a: string[]) => {
      const r = Bun.spawnSync([process.execPath, join(import.meta.dir, "../src/cli.ts"), ...a], { stdout: "pipe", stderr: "pipe",
        env: { ...process.env, NOOP_HOME: home, HUB_DATA: data, HUB_SYNC: "local", HUB_NO_MEDIC: "1", NOOP_AGENT: "reviewer" } });
      return { code: r.exitCode, err: r.stderr.toString() };
    };
    expect(noop("decide", "D-0007", "A")).toMatchObject({ code: 1, err: expect.stringContaining("only the owner answers a card") });
    expect(existsSync(file("decisions/open/D-0007.md"))).toBe(true);
    expect(noop("withdraw", "D-0007").code).toBe(2);
    expect(noop("withdraw", "D-0007", "#12", "was closed")).toMatchObject({ code: 0 });
    expect(readDoc(file("decisions/closed/D-0007.md")).meta).toMatchObject({ withdrawn: "yes", withdrawn_by: "reviewer", answered_by: "system" });
    expect(existsSync(file("tasks/inbox/T-0900.md"))).toBe(true);
    const feed = readdirSync(join(home, "feed")).map((f) => readFileSync(join(home, "feed", f), "utf8")).join("");
    expect(JSON.parse(feed.trim())).toMatchObject({ kind: "system", ref: "D-0007", withdrawn: "#12 was closed" });
    expect(noop("withdraw", "D-0007", "again")).toMatchObject({ code: 1, err: expect.stringContaining("already withdrawn") });
  } finally { rmSync(home, { recursive: true, force: true }); }
});
