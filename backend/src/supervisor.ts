// Stall supervisor: like a team lead chasing progress. Every ~30 minutes it looks at waiting/blocked tasks, keeps them
// going where it can (re-route away from retired/offline hosts, resume tasks whose card was already answered, requeue
// tasks that wait on nothing), and only then raises ONE decision card per root cause for what is still stuck.
// Gates are never touched: a supervisor card never sets gate_override, so merge/release/external messages stay gated.
import { existsSync, unlinkSync } from "node:fs";
import { type Cfg, type HostBeat, L, P, atFollowupLimit, journal, list, nextId, now, onlineHosts, readDoc, writeDoc } from "./core";
import { withdrawDecision } from "./decisions";
import { mergeCardPrs } from "./waits";

export type Meta = Record<string, string>;
export type Task = { meta: Meta; folder: "waiting" | "blocked"; body?: string };
export type Ctx = {
  now: number;
  online: HostBeat[];
  retired: string[];
  primaryOs: string;           // os of the host that runs wait_checks, e.g. "linux"
  maxAgeHours: number;
  maxWakes: number;
  decision: (id: string) => "open" | "closed" | undefined;
};
export type Action = "resume" | "reroute" | "repin" | "requeue" | "escalate" | "park" | "none";
export type Verdict = { id: string; cause: string; reasons: string[]; action: Action; requires?: string };

const reqs = (m: Meta) => (m.requires ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const pinnedHost = (m: Meta) => (m.host && m.host !== "any" ? m.host : reqs(m).find((r) => r.startsWith("host:"))?.slice(5));
const platform = (m: Meta) => reqs(m).find((r) => /^os:(macos|windows)$/.test(r));
const startedAt = (m: Meta) => Date.parse(m.waiting_since || m.created || "") || 0;

/** The wait_check can never answer on the host that runs it (macOS path on a Linux primary, etc.). */
export function checkUnrunnable(check: string | undefined, primaryOs: string): boolean {
  if (!check) return false;
  // "/Users/" only means a macOS home when it starts a path: "/c/Users/me" (Git Bash), "C:/Users/me" and "/mnt/c/Users/me" are local Windows paths.
  if (primaryOs !== "macos" && /(?<![A-Za-z0-9_:.~$-])\/Users\/|\bswift\b|\bxcrun\b|\bosascript\b/.test(check)) return true;
  if (primaryOs !== "windows" && /[A-Z]:\\|powershell|\.exe\b/i.test(check)) return true;
  return false;
}

/** Decide what is wrong with one waiting/blocked task and what to do first. Pure: unit-tested. */
export function classify(t: Task, ctx: Ctx): Verdict | null {
  const m = t.meta;
  const v = (cause: string, action: Action, reasons: string[], requires?: string): Verdict => ({ id: m.id, cause, reasons, action, requires });
  const capable = (r: string[]) => ctx.online.filter((h) => !ctx.retired.includes(h.host) && r.every((x) => x.split("|").some((y) => h.caps.includes(y.trim()))));
  // 1. pinned to / claimed by a retired host → move it to any host with the same remaining requirements
  const pin = pinnedHost(m);
  const gone = [pin, m.claimed_by].find((h) => h && ctx.retired.includes(h));
  if (gone && m.children && t.folder === "waiting") // delegated parent: only fix where it resumes later
    return pin === gone ? v(`host:${gone}`, "repin", [L(`pinned host ${gone} is retired`, `绑定的主机 ${gone} 已停用`)], reqs(m).filter((r) => r !== `host:${gone}`).join(",")) : null;
  if (m.children && t.folder === "waiting") return null; // delegated parent: follows its children
  if (/\bdate\b/.test(m.wait_check ?? "") && t.folder === "waiting") return null; // dated follow-up: waits for the calendar on purpose
  if (gone) {
    const rest = reqs(m).filter((r) => r !== `host:${gone}`);
    if (capable(rest).length) return v(`host:${gone}`, "reroute", [L(`pinned host ${gone} is retired`, `绑定的主机 ${gone} 已停用`)], rest.join(","));
    return v(`host:${gone}`, "escalate", [L(`pinned host ${gone} is retired and no other online host meets ${rest.join(",") || "the requirements"}`, `绑定的主机 ${gone} 已停用，且没有其他在线主机满足 ${rest.join(",") || "要求"}`)]);
  }
  // 2. blocked on a card that is already closed → the answer never reached it (unless the task already resumed on it)
  //    A next-steps menu is the exception: nobody answers it into the task (the owner's pick resumes it through
  //    closeDecision), so a closed card behind it means a newer menu replaced it. Waking it only drafts another card
  //    on top of that newer one: on 2026-11-19 two idle menu tasks ping-ponged this way for 14 hours (D-0009…D-0024,
  //    17 cards, 0 answered). Park it instead.
  if (t.folder === "blocked" && m.kind === "menu" && m.decision && ctx.decision(m.decision) === "closed")
    return v(`menu:${m.decision}`, "park", [L(`its menu card ${m.decision} was replaced by a newer one`, `它的菜单卡 ${m.decision} 已被新菜单顶替`)]);
  if (t.folder === "blocked" && m.decision && m.resumes !== m.decision && ctx.decision(m.decision) === "closed") return v(`answered:${m.decision}`, "resume", [L(`${m.decision} was answered but the task did not continue`, `${m.decision} 已回答但任务没有继续`)]);
  if (t.folder === "blocked" && m.decision && ctx.decision(m.decision) === "open") return null; // the owner has the card
  // 2b. parked on the owner: a human wait is a state, not a stall. waits.ts gives it no deadline and no timer, so a
  // clock-based card here would only add a second unanswered card about the first one (2026-11-14: 167 identical
  // "long run on <host>" cards, every one a routine copy waiting on the same unanswered card).
  if (m.wait_kind === "human") return null;
  if (t.folder === "blocked" && (m.waiting_on ?? "").match(/D-\d+/g)?.some((id) => ctx.decision(id) === "open")) return null;
  // a wake the runner already scheduled is progress too (CI waits cap at 120 minutes in waits.ts)
  if (m.wake_at && Date.parse(m.wake_at) > ctx.now) return null;
  const age = (ctx.now - startedAt(m)) / 3_600_000;
  const wakes = Number(m.wakes ?? 0);
  const reasons: string[] = [];
  if (age >= ctx.maxAgeHours) reasons.push(L(`waiting ${Math.floor(age)} hours`, `已等待 ${Math.floor(age)} 小时`));
  if (wakes >= ctx.maxWakes) reasons.push(L(`woken ${wakes} times`, `唤醒 ${wakes} 次`));
  // the host that parked the wait runs its own check (cli.ts runsCheckHere), so only a hostless wait is stuck
  const parkedOn = (m.host_caps ?? "").split(",").find((c) => c.startsWith("host:"))?.slice(5);
  if (!parkedOn && checkUnrunnable(m.wait_check, ctx.primaryOs)) reasons.push(L("the wait check cannot run on the primary, so it will never fire", "等待检查命令在主控机上无法运行，永远不会触发"));
  // 3. waits on nothing: requeue once so the agent re-decides; the second time it is a card
  if (!m.waiting_on && !m.wait_check && t.folder === "waiting") {
    if (m.supervisor_requeued) return v("no-wait", "escalate", [L("nothing recorded as being waited on", "没有记录在等什么"), ...reasons]);
    return v("no-wait", "requeue", [L("nothing recorded as being waited on", "没有记录在等什么")]);
  }
  // 4. needs a platform: re-route if another online host has it, else one card for the platform
  const plat = platform(m);
  if (plat && pin && !ctx.online.some((h) => h.host === pin) && capable(reqs(m).filter((r) => r !== `host:${pin}`)).length)
    return v(`host:${pin}`, "reroute", [L(`pinned host ${pin} is offline`, `绑定的主机 ${pin} 离线`)], reqs(m).filter((r) => r !== `host:${pin}`).join(","));
  if (!reasons.length && t.folder === "waiting") return null; // young and cycling normally
  // platform host is online but the wait_check can't run here: hand the task back to that host to check itself
  if (plat && capable([plat]).length && checkUnrunnable(m.wait_check, ctx.primaryOs) && !m.supervisor_requeued)
    return v(`platform:${plat}`, "reroute", [...reasons, L(`a ${plat} host is online, handed back to it to check`, `${plat} 主机在线，交回该主机自行检查`)], reqs(m).filter((r) => !r.startsWith("host:")).join(","));
  if (plat) return v(`platform:${plat}`, "escalate", [...reasons, capable([plat]).length ? L(`a ${plat} host is online, but the task still did not advance after being handed back`, `${plat} 主机在线，但任务交回后仍未推进`) : L(`no ${plat} host is online`, `没有在线的 ${plat} 主机`)]);
  if (!reasons.length) reasons.push(L("blocked", "被阻塞"));
  return v(`slow:${m.claimed_by || "any"}`, "escalate", reasons);
}

/** Once a platform is escalated, other waiting tasks on the same platform join the same card (even if still young),
 * so the owner gets one card for the cause instead of a new one each time another task crosses the threshold. */
export function sweepPlatform(tasks: Task[], vs: Verdict[]): Verdict[] {
  const causes = new Set(vs.filter((v) => v.action === "escalate" && v.cause.startsWith("platform:")).map((v) => v.cause));
  const have = new Set(vs.map((v) => v.id));
  // a task parked on the owner is not evidence that its platform is missing (T-1477)
  return tasks.filter((t) => t.folder === "waiting" && !t.meta.children && t.meta.wait_kind !== "human" && !have.has(t.meta.id) && causes.has(`platform:${platform(t.meta)}`))
    .map((t) => ({ id: t.meta.id, cause: `platform:${platform(t.meta)}`, reasons: [L(`also needs ${platform(t.meta)}`, `同样需要 ${platform(t.meta)}`)], action: "escalate" as const }));
}

/** One card per root cause. */
export function groupByCause(vs: Verdict[]): Map<string, Verdict[]> {
  const g = new Map<string, Verdict[]>();
  for (const x of vs) if (x.action === "escalate") g.set(x.cause, [...(g.get(x.cause) ?? []), x]);
  return g;
}

/** Tasks a previous supervisor card for this cause already covered (answered, skipped or still open) are never asked again (T-0575). */
export function alreadyAsked(cause: string, ids: string[], cards: Meta[]): string[] {
  const seen = new Set(cards.filter((c) => c.supervisor_cause === cause).flatMap((c) => (c.tasks ?? c.task ?? "").split(",")));
  return ids.filter((id) => !seen.has(id));
}

/** The standing answer for a platform/host cause: the newest closed card for it that the judge sent back (with its
    instructions) or the owner answered A. Repeating the card only re-asks a settled question (T-11114: the macOS card
    was sent back by the judge 70+ times, D-0665…D-0866, each with the same instructions). Pure: unit-tested. */
export function standingAnswer(cause: string, cards: Meta[]): Meta | undefined {
  if (!cause.startsWith("platform:") && !cause.startsWith("host:")) return undefined;
  return cards.filter((c) => c.supervisor_cause === cause && c.answered && (/^SENT BACK by judge/.test(c.answer ?? "") || /^A\b/.test((c.answer ?? "").trim())))
    .sort((a, b) => (a.answered ?? "").localeCompare(b.answered ?? "")).at(-1);
}

/** A stall card the owner never answers is re-asked by every sweep: by 2026-11-30 the hub had 178 open `slow:` cards
 *  holding 493 blocked tasks and 0 answers in 26 days. Fold the open cards of one cause into the newest of them, so the
 *  open list stops growing one card per sweep and one answer resumes every task parked behind it. Pure: unit-tested. */
export function mergeOpenCards(open: Meta[]): { keep: Meta; drop: Meta[]; tasks: string[] }[] {
  const byCause = new Map<string, Meta[]>();
  for (const c of open) if (c.supervisor_cause && c.answer === undefined) byCause.set(c.supervisor_cause, [...(byCause.get(c.supervisor_cause) ?? []), c]);
  const out: { keep: Meta; drop: Meta[]; tasks: string[] }[] = [];
  for (const cs of byCause.values()) {
    if (cs.length < 2) continue;
    const sorted = [...cs].sort((a, b) => (a.created ?? "").localeCompare(b.created ?? "") || (a.id ?? "").localeCompare(b.id ?? ""));
    const keep = sorted[sorted.length - 1];
    const tasks = [...new Set(cs.flatMap((c) => (c.tasks ?? c.task ?? "").split(",")).filter(Boolean))];
    out.push({ keep, drop: cs.filter((c) => c.id !== keep.id), tasks });
  }
  return out;
}

const CAUSE_LABEL = (c: string) =>
  c === "platform:os:macos" ? L("macOS tasks not advancing", "macOS 任务推不动") : c === "platform:os:windows" ? L("Windows tasks not advancing", "Windows 任务推不动")
    : c.startsWith("host:") ? L(`host ${c.slice(5)} unavailable`, `主机 ${c.slice(5)} 不可用`) : c === "no-wait" ? L("no wait condition recorded", "没有记录等待条件") : c.startsWith("slow:") ? L(`long run on ${c.slice(5)}`, `${c.slice(5)} 上的长时间运行`) : c;

export function cardFor(cause: string, items: { id: string; title: string; reasons: string[] }[]) {
  const lines = items.map((i) => L(`- ${i.id} ${i.title} (${i.reasons.join("; ")})`, `- ${i.id} ${i.title}（${i.reasons.join("；")}）`)).join("\n");
  const platformCause = cause.startsWith("platform:") || cause.startsWith("host:");
  const options = platformCause ? [
    L("A: Drop these native checks, record the unverified gap in the PR/task and finish the rest — the tasks end today and the gap is visible", "A: 放弃这些原生验证，在 PR/任务里记录未验证的缺口，其余部分收尾 — 任务今天结束，验证缺口公开可见"),
    L("B: Wait for the environment (the tasks continue once you unlock or log in to that machine) — they stay parked, no more reminders", "B: 等环境恢复（你解锁/登录那台机器后任务自动继续） — 任务继续挂起，不再提醒"),
    L("C: Cancel these tasks — no checks and no further follow-up", "C: 取消这些任务 — 不做验证也不再跟进"),
  ] : [
    L("A: Let each task's agent decide: finish what it can, record the state of the rest and end — nothing stays parked", "A: 由各任务的 agent 自行判断：能收尾就收尾，跑不完的记录现状后结束 — 不再挂起"),
    L("B: Wait one more round, then treat anything unfinished as A — at most a few more hours", "B: 再等一轮，之后仍未完成就按 A 处理 — 最多再等几个小时"),
    L("C: Cancel these tasks — no further follow-up", "C: 取消这些任务 — 不再跟进"),
  ];
  return {
    question: L(`${CAUSE_LABEL(cause)}: what to do with ${items.length} task(s)?`, `${CAUSE_LABEL(cause)}，${items.length} 个任务怎么办？`).slice(0, 60),
    summary: L(`${CAUSE_LABEL(cause)}. These tasks are stuck (rerouting, rerunning and the parts not needing this condition were tried first):\n${lines}\nMerge, release and external-message gates are not affected by this card.`, `${CAUSE_LABEL(cause)}，以下任务卡住（已先尝试改派、重跑、补做不依赖该条件的部分）：\n${lines}\n合并、发布、对外消息的闸门不受这张卡影响。`),
    options, recommendation: "A",
  };
}

/** How many parked tasks a stall card lists by id before it summarizes the rest. */
const CARD_TASK_LINES = 12;

const taskNum = (id: string) => Number(id.match(/^T-(\d+)/)?.[1] ?? 0);

/** A stall card's face is written once, when it is created: folding other cards in or parking new stalls on it only
 * updated the `tasks` metadata, so D-0197 still asked "what to do with 5 task(s)?" while 473 tasks were parked behind
 * it (2026-12-03). Rebuild the count in the question and the task list in the Context section whenever the card's task
 * set grows. Pure: unit-tested. */
export function refreshCardFace(card: Meta, tasks: { id: string; title?: string }[], body: string): { question?: string; body: string } {
  const n = tasks.length;
  // The 60-char cap belongs to the regenerated face, not to text the supervisor never wrote: slicing on every heal
  // truncated a hand-written question on the first pass even when no task count was rewritten (noop#505 review nit).
  const rewritten = card.question === undefined ? undefined : card.question
    .replace(/\b\d+ task\(s\)\?/, `${n} task(s)?`)
    .replace(/\d+ 个任务怎么办/, `${n} 个任务怎么办`);
  const question = rewritten === card.question ? rewritten : rewritten?.slice(0, 60);
  const head = "## Context\n";
  const start = body.indexOf(head);
  const end = body.indexOf("\n\n## Options");
  if (start < 0 || end < start) return { question, body }; // not the generated shape: leave the body alone
  const shown = [...tasks].sort((a, b) => taskNum(b.id) - taskNum(a.id)).slice(0, CARD_TASK_LINES);
  const more = n - shown.length;
  const lines = shown.map((t) => `- ${t.id}${t.title ? ` ${t.title}` : ""}`).join("\n");
  const summary = L(
    `${CAUSE_LABEL(card.supervisor_cause ?? "")}: ${n} task(s) are stuck on this cause (rerouting, rerunning and the parts not needing it were tried first). The ${shown.length} most recent are listed${more > 0 ? `; the other ${more} stay parked behind this card` : ""}:\n${lines}`,
    `${CAUSE_LABEL(card.supervisor_cause ?? "")}，共 ${n} 个任务卡住（已先尝试改派、重跑、补做不依赖该条件的部分）。下面列出最近 ${shown.length} 个${more > 0 ? `，其余 ${more} 个同样挂在这张卡后面` : ""}：\n${lines}`,
  );
  const tail = L(`\nMerge, release and external-message gates are not affected by this card.`, `\n合并、发布、对外消息的闸门不受这张卡影响。`);
  return { question, body: `${body.slice(0, start + head.length)}${summary}${tail}${body.slice(end)}` };
}

/** The chat history createOwnerTask (cli.ts) quotes into a task, up to its closing lines or the next section. */
const QUOTED_CHANNEL = /\n## The channel just before this message\n[\s\S]*?(?=\n\nThis continues T-|\n\nHandle it like |\n## |$)/g;

/** PRs a waiting task exists to land: full PR URLs in its spec (body before the first run log) or waiting_on, plus
    "<Repo> #N" in its title when the task has a repo. PRs only mentioned in the quoted channel history belong to other
    tasks (T-16804 was woken by five of them). Pure: unit-tested. */
export function trackedPrs(m: Meta, body = ""): string[] {
  const spec = `${m.title ?? ""}\n${body.split("\n## Run ")[0].replace(QUOTED_CHANNEL, "\n")}\n${m.waiting_on ?? ""}`;
  const out = new Set<string>();
  for (const x of spec.matchAll(/https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/g)) out.add(`${x[1]}#${x[2]}`);
  const repo = m.repo?.match(/^[\w.-]+\/[\w.-]+$/)?.[0];
  const t = repo && (m.title ?? "").match(/#(\d+)/);
  if (t) out.add(`${repo}#${t[1]}`);
  return [...out];
}

/** A merge is a wake-up event, not proof that all acceptance criteria are met. "STATE closedAt", e.g. "MERGED 2026-01-02T03:04:05Z" or "OPEN". */
function prState(ref: string): string {
  const [repo, n] = ref.split("#");
  try { return Bun.spawnSync(["gh", "pr", "view", n, "-R", repo, "--json", "state,closedAt", "-q", '.state + " " + (.closedAt // "")'], { stdout: "pipe", stderr: "ignore" }).stdout.toString().trim(); } catch { return ""; }
}

/** Every tracked PR was already merged or closed when the task was created: the links are background (a follow-up
    citing what its parent shipped), not PRs the task waits to land, so they never wake or close it. Pure: unit-tested. */
export const settledBeforeTask = (m: Meta, closedAt: (string | undefined)[]) =>
  closedAt.every((at) => !!at && Date.parse(at) < Date.parse(m.created ?? ""));

/** Head-commit workflow runs that will never start on their own: GitHub holds them until a maintainer clicks
    "Approve and run" (fork/first-time contributors, protected environments). One graphql call per PR. */
function ciNeedsApproval(ref: string): boolean {
  const [full, n] = ref.split("#");
  const [owner, name] = full.split("/");
  const q = `{repository(owner:"${owner}",name:"${name}"){pullRequest(number:${Number(n)}){state commits(last:1){nodes{commit{checkSuites(first:50){nodes{status conclusion}}}}}}}}`;
  try {
    const out = Bun.spawnSync(["gh", "api", "graphql", "-f", `query=${q}`], { stdout: "pipe", stderr: "ignore" }).stdout.toString();
    const pr = JSON.parse(out)?.data?.repository?.pullRequest;
    return pr?.state === "OPEN" && approvalPending(pr.commits?.nodes?.[0]?.commit?.checkSuites?.nodes ?? []);
  } catch { return false; }
}
/** Pure: unit-tested. */
export const approvalPending = (suites: { status?: string; conclusion?: string | null }[]) =>
  suites.some((x) => x.status === "WAITING" || x.conclusion === "ACTION_REQUIRED");

// ------------------------------------------------------------------ IO: one supervisor pass over the hub
const decisionState = (id: string) => existsSync(P("decisions", "open", `${id}.md`)) ? "open" as const
  : existsSync(P("decisions", "closed", `${id}.md`)) ? "closed" as const : undefined;

export type Withdrawn = { id: string; reason: string };
/** Withdraw merge cards whose every PR was merged or closed after the card was sent: the owner acted on GitHub, or another
 *  task closed the PR, and answering would change nothing (D-H0165). Settled before the card was sent → it asks something else
 *  (`held`, not `created`: a task that asks again refreshes its open card, which keeps the first card's `created`).
 *  Returns what it withdrew; the caller tells the chat once the hub has accepted it. */
export function withdrawSettledCards(host: string, readPrState: (ref: string) => string): Withdrawn[] {
  const out: Withdrawn[] = [];
  for (const p of list(P("decisions", "open"), /^D-.*\.md$/)) {
    const { meta, body } = readDoc(p);
    const prs = meta.held ? mergeCardPrs(meta, body) : []; // not held: the judge still has it
    if (!prs.length) continue;
    const read = prs.map((r) => readPrState(r).split(" "));
    if (!read.every(([s]) => s === "MERGED" || s === "CLOSED") || !read.some(([, at]) => Date.parse(at) > Date.parse(meta.held))) continue;
    const reason = prs.map((r, i) => {
      const url = `https://github.com/${r.replace("#", "/pull/")}`;
      return read[i][0] === "MERGED" ? L(`${url} is already merged`, `${url} 已合并`) : L(`${url} is already closed`, `${url} 已关闭`);
    }).join(L("; ", "；"));
    if (withdrawDecision(meta.id, reason, "supervisor")) continue;
    journal(host, L(`↩️ ${meta.id} withdrawn: ${reason}`, `↩️ ${meta.id} 已撤回：${reason}`));
    out.push({ id: meta.id, reason });
  }
  return out;
}

/** A laptop that naps comes back within minutes: leave its tasks alone that long. */
const RELEASE_PARKED_MS = 30 * 60_000;

/** Let any machine wind up a parked follow-up whose every PR was merged or closed since it was queued. It was mostly made to
 *  check that PR before the merge, on a machine that is offline (2026-12-25: 5 of 14 tasks parked for one sleeping laptop were
 *  such checks). An agent decides, not this pass: the PR may only be background to work that is still open. Left alone: what the
 *  owner asked for, a machine named in `host`, and a task whose remaining work could not become a follow-up. */
export function releaseSettledParked(cfg: Cfg, host: string, t: number, readPrState: (ref: string) => string): number {
  let n = 0;
  for (const path of list(P("tasks", "inbox"), /^T-.*\.md$/)) {
    const { meta, body } = readDoc(path);
    if (!(t - Date.parse(meta.parked ?? "") >= RELEASE_PARKED_MS) || !meta.source?.startsWith("followup:") || !meta.requires
      || (meta.host && meta.host !== "any") || atFollowupLimit(meta, cfg)) continue;
    const prs = trackedPrs(meta, body);
    const signature = prs.slice().sort().join(",");
    if (!prs.length || meta.supervisor_released === signature) continue;
    const read = prs.map((r) => readPrState(r).split(" "));
    if (!read.every(([s]) => s === "MERGED" || s === "CLOSED") || settledBeforeTask(meta, read.map(([, at]) => at))) continue;
    // a parent wakes once its children are done and does not wait for a child's own follow-up, so the rest goes back to it
    const rest = meta.parent ? "return done and say in the summary what is left, so that the parent task can plan it"
      : `return done with one follow-up that carries the rest and \`requires: ${meta.requires}\``;
    writeDoc(path, { ...meta, requires: undefined, soft_pins: undefined, parked: undefined, parked_noted: undefined,
      unservable_since: undefined, unservable: undefined, resumed: "yes", supervisor_released: signature },
      `${body}\n\n> Supervisor (${now()}): ${prs.map((r, i) => `${r} is ${read[i][0].toLowerCase()}`).join(", ")}, and no machine online has what this task needs (${meta.requires}). It may now run on any machine, only to wind it up. ` +
      `If it exists to check or land these PRs, do not run the check: return done and name what was not checked. If other work remains that needs ${meta.requires}, do not attempt it here and do not return waiting: ${rest}.\n`);
    journal(host, L(`🧭 supervisor: ${meta.id} can finish on any machine, ${prs.join(", ")} already settled`, `🧭 supervisor: ${meta.id} 改由任意机器收尾，${prs.join("、")} 已合并或关闭`));
    n++;
  }
  return n;
}

export function supervise(cfg: Cfg, host: string, t = Date.now(), readPrState = prState, needsApproval = ciNeedsApproval,
  withdrawn: Withdrawn[] = []) {
  withdrawn.push(...withdrawSettledCards(host, readPrState)); // first: the tasks it wakes are no longer blocked below
  const s = cfg.supervisor ?? {};
  const retired: string[] = s.retired_hosts ?? cfg.fleet?.retired_hosts ?? [];
  const ctx: Ctx = {
    now: t, online: onlineHosts(cfg), retired, primaryOs: process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux",
    maxAgeHours: s.max_age_hours ?? 3, maxWakes: s.max_wakes ?? 3, decision: decisionState,
  };
  const tasks: (Task & { path: string })[] = (["waiting", "blocked"] as const).flatMap((folder) =>
    list(P("tasks", folder), /^T-.*\.md$/).map((path) => ({ path, folder, ...readDoc(path) })));
  const verdicts: Verdict[] = [];
  const counts = { reroute: 0, resume: 0, requeue: 0, cards: 0, merged: 0, parked: 0 };
  let merged = 0;
  for (const task of [...tasks]) { // Wake once per merged PR set, preserving any unfinished acceptance work.
    const prs = trackedPrs(task.meta, task.body);
    if (!prs.length) continue;
    // A blocked task has already given up on its own condition; once every PR it exists for is merged or closed, the
    // owner has decided. Close it quietly instead of waking it or pinging the owner again (T-10394: T-10076 kept a
    // "stuck" notice alive for #2346 a day after the owner merged it).
    if (task.folder === "blocked" && ctx.decision(task.meta.decision ?? "") !== "open") {
      const read = prs.map((r) => readPrState(r).split(" "));
      const states = read.map(([s]) => s);
      if (!states.every((x) => x === "MERGED" || x === "CLOSED") || settledBeforeTask(task.meta, read.map(([, at]) => at))) continue;
      writeDoc(P("tasks", "done", `${task.meta.id}.md`), { ...task.meta, status: "done", finished: new Date(t).toISOString(), wake_at: undefined, claimed_by: undefined },
        `${task.body ?? ""}\n\n> Supervisor (${now()}): ${prs.join(", ")} ${states.join("/").toLowerCase()} while this task was blocked; closed without further work or notices.\n`);
      unlinkSync(task.path);
      tasks.splice(tasks.indexOf(task), 1);
      journal(host, L(`🧭 supervisor: ${task.meta.id} closed, ${prs.join(", ")} already settled`, `🧭 supervisor: ${task.meta.id} 已收尾关闭，${prs.join("、")} 已合并或关闭`)); merged++;
      continue;
    }
    if (task.meta.children || ctx.decision(task.meta.decision ?? "") === "open") continue;
    const signature = prs.slice().sort().join(",");
    // Second wait after the merge wake (T-10748: T-10690 waited 3h+ for an extra screenshot after gpui-fast#177 merged):
    // the PR is done, so extra checks become a recorded verification gap instead of another wait.
    if (task.meta.supervisor_merged_prs === signature && task.folder === "waiting") {
      const gap = task.meta.waiting_on ? ` Unfinished verification recorded as a gap: ${task.meta.waiting_on}` : "";
      writeDoc(P("tasks", "done", `${task.meta.id}.md`), { ...task.meta, status: "done", finished: new Date(t).toISOString(), wake_at: undefined, wait_kind: undefined, claimed_by: undefined, verification_gap: task.meta.waiting_on },
        `${task.body ?? ""}\n\n> Supervisor (${now()}): ${prs.join(", ")} already merged and the task waited again; closed as done.${gap}\n`);
      unlinkSync(task.path);
      tasks.splice(tasks.indexOf(task), 1);
      journal(host, L(`🧭 supervisor: ${task.meta.id} closed after waiting again on merged ${prs.join(", ")}`, `🧭 supervisor: ${task.meta.id} 的 ${prs.join("、")} 已合并却再次等待，已收尾关闭${task.meta.waiting_on ? `；验证缺口：${task.meta.waiting_on}` : ""}`)); merged++;
      continue;
    }
    if (task.meta.supervisor_merged_prs === signature) continue;
    const read = prs.map((r) => readPrState(r).split(" "));
    if (!read.every(([s]) => s === "MERGED") || settledBeforeTask(task.meta, read.map(([, at]) => at))) continue;
    writeDoc(P("tasks", "inbox", `${task.meta.id}.md`), { ...task.meta, status: undefined, finished: undefined, resumed: "yes", supervisor_merged_prs: signature, wake_at: undefined, wait_kind: undefined, claimed_by: undefined },
      `${task.body ?? ""}\n\n> Supervisor (${now()}): ${prs.join(", ")} merged while this task waited. Check remaining acceptance criteria and follow-ups; return done if the goal is met, otherwise continue the unfinished work. Do not wait for these PRs to merge again. After a merge only acceptance prerequisites remain: record any extra verification you cannot finish now (screenshots, device checks) as a verification gap in the summary and return done; returning waiting again closes this task automatically.\n`);
    unlinkSync(task.path);
    tasks.splice(tasks.indexOf(task), 1);
    journal(host, L(`🧭 supervisor: ${task.meta.id} resumed, ${prs.join(", ")} already merged`, `🧭 supervisor: ${task.meta.id} 唤醒核对收尾，${prs.join("、")} 已合并`)); merged++;
  }
  merged += releaseSettledParked(cfg, host, t, readPrState);
  for (const task of tasks) { // A machine wait on CI that GitHub holds for approval never ends by itself: tell the owner once.
    const m = task.meta;
    if (task.folder !== "waiting" || m.children || m.wait_kind === "human") continue;
    const prs = trackedPrs(m, task.body);
    const held = prs.filter((r) => needsApproval(r));
    const sig = held.slice().sort().join(",");
    if (!held.length) continue;
    const urls = held.map((r) => `https://github.com/${r.replace("#", "/pull/")}`).join(" ");
    const on = L(`approve and run the PR's CI on GitHub: ${urls}`, `在 GitHub 上批准运行 PR 的 CI（Approve and run）：${urls}`);
    writeDoc(task.path, { ...m, wait_kind: "human", wake_at: undefined, waiting_on: `${on}${m.waiting_on ? ` — ${m.waiting_on}` : ""}`, supervisor_ci_approval: sig }, task.body ?? "");
    tasks.splice(tasks.indexOf(task), 1, { ...task, meta: { ...m, wait_kind: "human" } });
    journal(host, L(`⏳ ${m.id} waiting on you: ${on} (CI has not started; the task continues once it runs)`, `⏳ ${m.id} 等你处理：${on}（CI 还没开始跑，批准后任务自动继续）`));
  }
  for (const task of tasks) {
    const v = classify(task, ctx);
    if (!v) continue;
    const { meta, body } = task;
    const back = (extra: Record<string, string | undefined>, note: string) => {
      writeDoc(P("tasks", "inbox", `${meta.id}.md`), { ...meta, claimed_by: undefined, status: undefined, wake_at: undefined, wait_kind: undefined, ...extra },
        `${body ?? ""}\n\n> Supervisor (${now()}): ${note}\n`);
      unlinkSync(task.path);
    };
    if (v.action === "reroute") {
      back({ host: "any", requires: v.requires || undefined, resumed: "yes", ...(v.cause.startsWith("platform:") ? { supervisor_requeued: "yes" } : {}) }, `${v.reasons.join("; ")}. Re-routed to any host with ${v.requires || "the remaining requirements"}; local files on the old host are gone, redo what is needed.`);
      journal(host, L(`🧭 supervisor: ${meta.id} rerouted (${v.reasons.join("; ")})`, `🧭 supervisor: ${meta.id} 改派（${v.reasons.join("；")}）`)); counts.reroute++;
    } else if (v.action === "repin") {
      writeDoc(task.path, { ...meta, host: "any", requires: v.requires || undefined }, body ?? "");
      journal(host, L(`🧭 supervisor: ${meta.id} unpinned from a retired host`, `🧭 supervisor: ${meta.id} 去掉已停用主机的绑定`)); counts.reroute++;
    } else if (v.action === "park") {
      writeDoc(P("tasks", "rejected", `${meta.id}.md`), { ...meta, approval: `superseded:${meta.decision}` },
        `${body ?? ""}\n\n> Supervisor (${now()}): ${v.reasons.join("; ")}; a resumed run would only re-ask. Parked here so the idle loop cannot reopen it.\n`);
      unlinkSync(task.path);
      journal(host, L(`🧭 supervisor: ${meta.id} parked (menu ${meta.decision} was replaced)`, `🧭 supervisor: ${meta.id} 归档（菜单 ${meta.decision} 已被顶替）`)); counts.parked++;
    } else if (v.action === "resume") {
      back({ resumed: "yes", resumes: meta.decision }, `${v.reasons.join("; ")}. Read ${meta.decision}'s answer in decisions/closed and continue accordingly.`);
      journal(host, L(`🧭 supervisor: ${meta.id} resumed (${v.reasons.join("; ")})`, `🧭 supervisor: ${meta.id} 继续（${v.reasons.join("；")}）`)); counts.resume++;
    } else if (v.action === "requeue") {
      back({ supervisor_requeued: "yes", resumed: "yes" }, `No waiting_on was recorded. Re-decide: finish what you can, or return "waiting" with a concrete waiting_on and wait_check.`);
      journal(host, L(`🧭 supervisor: ${meta.id} has no wait condition, requeued`, `🧭 supervisor: ${meta.id} 没有等待条件，重新排队`)); counts.requeue++;
    } else verdicts.push(v);
  }
  for (const x of sweepPlatform(tasks, verdicts)) verdicts.push(x);
  const cards = (["open", "closed"] as const).flatMap((f) => list(P("decisions", f)).map((p) => readDoc(p).meta));
  const byId = new Map(tasks.map((x) => [x.meta.id, x]));
  for (const m of mergeOpenCards(cards)) { // one stall card per cause, not one per sweep
    const dropped = new Set(m.drop.map((c) => c.id));
    // move every task parked on a dropped card onto the keeper first: a closed card answers its tasks, and a blocked
    // task still pointing at it would resume on the next sweep (classify: `answered:<id>`)
    for (const p of list(P("tasks", "blocked"), /^T-.*\.md$/)) {
      const { meta, body } = readDoc(p);
      if (!meta.decision || !dropped.has(meta.decision)) continue;
      writeDoc(p, { ...meta, decision: m.keep.id }, body ?? "");
    }
    for (const c of m.drop) {
      const cp = P("decisions", "open", `${c.id}.md`);
      writeDoc(P("decisions", "closed", `${c.id}.md`),
        { ...c, answer: "superseded (duplicate stall card)", answered_by: "system", answered: now(), superseded_by: m.keep.id },
        `${readDoc(cp).body ?? ""}\n## Answer (system)\nsuperseded (duplicate): the same ${CAUSE_LABEL(m.keep.supervisor_cause ?? "")} question stays open as ${m.keep.id}; one answer covers every task parked behind it.\n`);
      unlinkSync(cp);
    }
    const kp = P("decisions", "open", `${m.keep.id}.md`);
    const kbody = readDoc(kp).body ?? "";
    const face = refreshCardFace(m.keep, m.tasks.map((id) => ({ id, title: byId.get(id)?.meta.title })), kbody);
    writeDoc(kp, { ...m.keep, tasks: m.tasks.join(","), question: face.question }, face.body);
    journal(host, L(`🧭 supervisor: merged ${m.drop.length + 1} ${CAUSE_LABEL(m.keep.supervisor_cause ?? "")} cards into ${m.keep.id} (${m.tasks.length} tasks)`, `🧭 supervisor: ${CAUSE_LABEL(m.keep.supervisor_cause ?? "")} 的 ${m.drop.length + 1} 张卡合并进 ${m.keep.id}（${m.tasks.length} 个任务）`));
  }
  const openByCause = new Map<string, Meta>();
  for (const p of list(P("decisions", "open"), /^D-.*\.md$/)) {
    const { meta, body } = readDoc(p);
    if (!meta.supervisor_cause || meta.answer !== undefined) continue;
    // heal a card created before refreshCardFace existed (or edited elsewhere): it would otherwise keep showing its
    // creation count until another task joins it
    const tasks = (meta.tasks ?? meta.task ?? "").split(",").filter(Boolean).map((id) => ({ id, title: byId.get(id)?.meta.title }));
    const face = refreshCardFace(meta, tasks, body ?? "");
    if (face.question !== meta.question || face.body !== (body ?? "")) {
      writeDoc(p, { ...meta, ...(face.question !== undefined ? { question: face.question } : {}) }, face.body);
      meta.question = face.question ?? meta.question;
    }
    openByCause.set(meta.supervisor_cause, meta);
  }
  for (const [cause, vs] of groupByCause(verdicts)) {
    const fresh = alreadyAsked(cause, vs.map((x) => x.id), cards);
    if (!fresh.length) continue;
    const prec = standingAnswer(cause, cards);
    if (prec) { // settled before: apply the standing answer once per task instead of a new card (no new D-id, no judge call)
      for (const id of fresh) {
        const x = byId.get(id)!;
        if (x.meta.supervisor_precedent) continue; // applied once already: the task's own wait stands, never loop
        writeDoc(P("tasks", "inbox", `${id}.md`), { ...x.meta, claimed_by: undefined, status: undefined, wake_at: undefined, wait_kind: undefined, decision: undefined, resumed: "yes", supervisor_precedent: prec.id },
          `${x.body ?? ""}\n\n> Supervisor (${now()}): ${CAUSE_LABEL(cause)}. Settled by ${prec.id}, applied without a new card: ${prec.answer}\nIf the environment is still unusable after checking it, record the unverified gap in the PR/task and return done; do not return waiting on it again.\n`);
        unlinkSync(x.path);
        journal(host, L(`🧭 supervisor: ${id} ${CAUSE_LABEL(cause)}, applied ${prec.id} instead of a new card`, `🧭 supervisor: ${id} ${CAUSE_LABEL(cause)}，按 ${prec.id} 处理，不再发卡`)); counts.resume++;
      }
      continue;
    }
    const openCard = openByCause.get(cause);
    if (openCard) { // the cause's card is already waiting for the owner: add these tasks to it, never a second card
      const all = [...new Set([...(openCard.tasks ?? openCard.task ?? "").split(","), ...fresh])].filter(Boolean);
      for (const id of fresh) {
        const x = byId.get(id)!;
        writeDoc(P("tasks", "blocked", `${id}.md`), { ...x.meta, status: "needs_decision", decision: openCard.id, wake_at: undefined }, x.body ?? "");
        if (x.folder === "waiting") unlinkSync(x.path);
      }
      const cp = P("decisions", "open", `${openCard.id}.md`);
      const cbody = readDoc(cp).body ?? "";
      const face = refreshCardFace(openCard, all.map((id) => ({ id, title: byId.get(id)?.meta.title })), cbody);
      writeDoc(cp, { ...openCard, tasks: all.join(","), question: face.question }, face.body);
      openCard.tasks = all.join(",");
      journal(host, L(`🧭 supervisor: ${CAUSE_LABEL(cause)} → ${openCard.id} (+${fresh.join(", ")}, card already open)`, `🧭 supervisor: ${CAUSE_LABEL(cause)} → ${openCard.id}（新增 ${fresh.join("、")}，沿用未答的卡）`));
      continue;
    }
    const items = fresh.map((id) => ({ id, title: byId.get(id)!.meta.title, reasons: vs.find((x) => x.id === id)!.reasons }));
    const c = cardFor(cause, items);
    const did = nextId("D", P("decisions"));
    writeDoc(P("decisions", "open", `${did}.md`), {
      id: did, task: fresh[0], tasks: fresh.join(","), agent: "lead", host, created: now(), supervisor_cause: cause,
      question: c.question, recommendation: c.recommendation, options: c.options.join(" | "),
    }, `## Context\n${c.summary}\n\n## Options\n${c.options.map((o) => `- ${o}`).join("\n")}\n`);
    for (const id of fresh) { // parked under the card: the answer resumes every task (closeDecision reads `tasks`)
      const x = byId.get(id)!;
      writeDoc(P("tasks", "blocked", `${id}.md`), { ...x.meta, status: "needs_decision", decision: did, wake_at: undefined }, x.body ?? "");
      if (x.folder === "waiting") unlinkSync(x.path);
    }
    journal(host, `🧭 supervisor: ${CAUSE_LABEL(cause)} → ${did}（${fresh.join(", ")}）`); counts.cards++;
    cards.push({ supervisor_cause: cause, tasks: fresh.join(",") });
  }
  counts.merged = merged;
  // A pass that changed nothing stays out of the journal: it runs every 30 minutes, and on one fleet 237 of 238 summary
  // lines in a week said "resumed 0 … cards 0" — 30-40% of a workday's journal and ~90% of a weekend's, crowding real
  // events out of the journal tail every agent reads. Each action above also journals its own line.
  if (Object.values(counts).some((n) => n > 0)) journal(host, `🧭 supervisor ran: resumed ${merged} with merged PRs, ${tasks.length} waiting/blocked, rerouted ${counts.reroute}, resumed ${counts.resume}, requeued ${counts.requeue}, parked ${counts.parked}, cards ${counts.cards}`);
  return counts;
}
