// Wait tiers, routine silence and merge cards: pure rules the daemon applies (kept here so they are unit-tested).

/** A wait on a person (owner clicks merge, answers a card, publishes by hand) vs. a wait on a machine (CI, a deploy). */
import { L } from "./core";

/** event: a days-long external event (a stable release, someone else merging upstream); wait_check wakes it, the clock is a daily fallback. */
export type WaitKind = "human" | "ci" | "event";

const HUMAN = /owner|老板|CEO|你(来|手动|点|合并|确认|发布)|手动|人工|manual|by hand|decision|决策|决定|approv|批准|确认后|answer|回复卡/i;

const EVENT = /正式版|下(一|个)+(个)?(正式)?(版本|版)|发版|release (is )?(out|published|tagged)|next (stable )?release|upstream (merge|release)|上游(合并|发布)|等.{0,12}(发布|上线)/i;
const MACHINE = /\bCI\b|workflow|actions\/runs|gh (pr|run) checks|构建|测试运行/i;

export function waitKind(res: { wait_kind?: string; waiting_on?: string }): WaitKind {
  if (res.wait_kind === "human" || res.wait_kind === "event") return res.wait_kind;
  const on = res.waiting_on ?? "";
  // agents label every non-human wait "ci"; a wait on a release days away must not wake like a CI run (T-10651)
  if (EVENT.test(on) && !MACHINE.test(on)) return "event";
  if (res.wait_kind === "ci") return "ci";
  return HUMAN.test(on) ? "human" : "ci";
}

/** Clock fallback for an event wait: the agent's expected date (wait_until) within 30 days, else 24 hours. */
export const EVENT_FALLBACK_MIN = 24 * 60;

/** Poll interval for a CI wait_check after `checks` earlier polls: 5 → 10 → 20 → 40 minutes, then stays at 40. */
export const backoffMinutes = (checks: number) => 5 * 2 ** Math.min(3, Math.max(0, checks));

/** A CI wait whose wait_check the daemon polls wakes its agent on the clock only after this long without a change. */
export const CHECKED_FALLBACK_MIN = 120;

/** Wake-ups after which a task stops cycling and is parked as blocked. */
export const MAX_WAKES = 6;
export const tooManyWakes = (wakes: number) => wakes > MAX_WAKES;

/** A human wait has no deadline: it wakes only on an event (its wait_check changes, the owner answers or writes). */
export function waitMeta(res: { wait_kind?: string; waiting_on?: string; wait_minutes?: number; wait_check?: string; wait_until?: string }, now = Date.now()) {
  const kind = waitKind(res);
  if (kind === "human") return { kind, wake_at: undefined as string | undefined, minutes: 0 };
  if (kind === "event") {
    const until = Date.parse(res.wait_until ?? "");
    const at = until > now + 60 * 60_000 && until < now + 30 * 86_400_000 ? until : now + EVENT_FALLBACK_MIN * 60_000;
    return { kind, wake_at: new Date(at).toISOString(), minutes: Math.round((at - now) / 60_000) };
  }
  const minutes = Math.min(120, Math.max(5, Number(res.wait_minutes) || 15));
  return { kind, wake_at: new Date(now + minutes * 60_000).toISOString(), minutes };
}

/** Merge cards are never answered by the judge: its answer cannot open the merge gate, so the owner clicks anyway. */
export function isMergeCard(meta: { question?: string; options?: string; kind?: string }): boolean {
  if (meta.kind === "menu") return false;
  return /合并|\bmerge\b/i.test(meta.question ?? "");
}

/** An option that merges a PR ("现在合并 https://…/pull/75 — …"). Cards ask neutral questions ("#75 怎么处理？"), so the
 *  question alone does not show that the answer needs the merge gate (D-1764, D-1774). */
export const mergesPr = (option: string): boolean =>
  /(?:(?<![不别未已]|不要|没有)合并(?!进|到)|(?<!not |n't |without )\bmerge\b(?! main| into))[^，。；;—\n]{0,120}(?:\/pull\/|#)\d+/i.test(option);

/** A merge card that asks for more than the merge itself: a release, a revert, what to do once it is merged. */
const BEYOND_MERGE = /发布|发版|并发|再发|上线|部署|回滚|撤销|重开|已合并|合并(了|之?后)|release|publish|deploy|revert|reopen|merged|after .*merg/i;

/** "owner/repo#N" of every PR a merge card asks about: those its question names plus every PR linked in its options. Empty
 *  when that is not certain (a "#12" whose repository is not on the card) or when the question or an option goes beyond
 *  the merge (BEYOND_MERGE), so such a card is never taken back for its PR's state alone. */
export function mergeCardPrs(meta: { question?: string; options?: string; kind?: string }, body = ""): string[] {
  const q = meta.question ?? "", options = meta.options ?? "";
  if (!isMergeCard(meta) || BEYOND_MERGE.test(`${q}\n${options}`)) return [];
  const links = (s: string) => [...s.matchAll(/github\.com\/([\w.-]+\/[\w.-]+)\/(pull|issues)\/(\d+)/g)].map((m) => ({ ref: `${m[1]}#${m[3]}`, n: m[3], pr: m[2] === "pull" }));
  const all = links(`${q}\n${options}\n${body}`);
  const out = new Set(links(`${q}\n${options}`).filter((l) => l.pr).map((l) => l.ref));
  for (const m of q.replace(/https?:\S+/g, "").matchAll(/(?:([\w.-]+\/[\w.-]+))?#(\d+)/g)) {
    if (m[1]) { out.add(`${m[1]}#${m[2]}`); continue; }
    const hits = [...new Set(all.filter((l) => l.n === m[2]).map((l) => l.ref))];
    if (hits.length !== 1) return [];
    if (all.some((l) => l.ref === hits[0] && l.pr)) out.add(hits[0]);
  }
  return [...out];
}

/** First line of a merge card: the PR link and what the owner has to do. */
export function mergeHeadline(text: string): string {
  const url = text.match(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/)?.[0];
  return url ? L(`${url} needs you to merge`, `${url} 需要你点合并`) : L("needs you to merge", "需要你点合并");
}

/** A routine run that changed nothing: journal it, do not send it to the owner's channel. */
export const NO_CHANGE = /(本轮)?(没有|未|无)(做)?(任何)?(修改|改动|变化|推送|新)|无变化|nothing (new|changed|to do)|no changes?\b/i;
/** A line only the owner can act on (the Slack watch writes it, src/slack.ts) is news even in a "nothing new" run. */
const NEEDS_OWNER = /(?<!不)需要老板处理\**[：:]/;
export const isNoChangeRoutine = (source: string | undefined, summary: string) =>
  /^routine:/.test(source ?? "") && NO_CHANGE.test(summary) && !NEEDS_OWNER.test(summary);

const FOLLOW_UP_AT = /(?:^|\n\n)## Owner follow-up \d{4}-\d{2}-\d{2}T/g;
const RUN_AT = /\n\n## Run \d{4}-\d{2}-\d{2}T/;
/** Whether a run that started from this task text answers a message the owner added (brain.ts writes them): no run since
 *  that message has given its result. A split into sub-tasks, a card (the judge may answer it unseen) and a checkpoint at the
 *  work limit are not the result yet. */
export function answersFollowUp(body: string): boolean {
  const last = [...body.matchAll(FOLLOW_UP_AT)].pop();
  if (!last) return false;
  return body.slice(last.index).split(RUN_AT).slice(1)
    .every((run) => /^[^\n]*\n\*\*(delegated|needs_decision)\*\*/.test(run) || run.includes(`\n${CHECKPOINT_NOTE}\n`));
}
/** The line in the run section of a run that ended at the work limit and will resume (cli.ts). */
export const CHECKPOINT_NOTE = "Checkpoint: the work limit ended this run.";

/** Re-parked on the same thing after a wake: nothing changed, so it is not news for the owner's channel. */
export const sameWaitAgain = (meta: { resumed?: string; waiting_on?: string; wakes?: string }, waitingOn: string | undefined) =>
  meta.resumed === "yes" && (meta.waiting_on ?? "").trim() !== "" && (meta.waiting_on ?? "").trim() === (waitingOn ?? "").trim();

/** Capabilities only a specific machine has: a followup that needs one is a check the fleet can still run elsewhere. */
export const VERIFY_CAP = /^(os:macos|os:windows|windows-vm|ios|android)$/;
