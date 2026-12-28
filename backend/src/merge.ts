// `noop pr merge`: the only way an agent merges a PR without an owner card.
// `gh pr merge` stays hard-gated for every repo (gates.ts). The owner lists the repos whose green PRs agents may merge
// in config.toml `[gates] agent_merge = ["owner/repo", …]`; this command checks the repo and the PR in code, then
// merges pinned to the head SHA it checked. Repos not listed (e.g. longbridge/nsh) still need an owner decision.
import type { Cfg } from "./core";

export type PrState = {
  state: string;
  isDraft: boolean;
  mergeable: string; // MERGEABLE | CONFLICTING | UNKNOWN
  mergeStateStatus?: string; // BLOCKED when a required check or review is missing, even if every reported check is green
  reviewDecision: string | null;
  headRefOid: string;
  statusCheckRollup: { __typename?: string; name?: string; context?: string; status?: string; conclusion?: string; state?: string; detailsUrl?: string }[];
  /** Workflow runs on the head commit; without them every reported check counts. */
  runs?: WorkflowRun[];
};

/** One entry of `repos/{repo}/actions/runs`. A re-run keeps its id and gets a new run_started_at. */
export type WorkflowRun = { id: number; name?: string | null; workflow_id: number; event: string; status: string; conclusion: string | null; run_started_at: string };

const repoList = (v: unknown): string[] => [v ?? []].flat().map((r) => String(r).trim().toLowerCase()).filter(Boolean);

/** `[gates] direct_push`: repos without review or CI (docs) where agents write straight to the default branch,
 *  e.g. longbridge/nsh-docs (owner T-13717, 2026-12-06: "以后 nsh-docs 不需要开 PR，直接合并"). */
export const directPushRepos = (cfg: Cfg): string[] => repoList(cfg.gates?.direct_push);

/** Repos whose PRs `noop pr merge` may merge: `[gates] agent_merge` plus `direct_push`. */
export const agentMergeRepos = (cfg: Cfg): string[] => [...new Set([...repoList(cfg.gates?.agent_merge), ...directPushRepos(cfg)])];

/** `https://github.com/o/r/pull/12`, `o/r#12`, or `12` with `-R o/r`. */
export function parsePrRef(ref: string, repo?: string): { repo: string; number: number } | null {
  const url = ref.match(/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/i);
  if (url) return { repo: url[1].toLowerCase(), number: Number(url[2]) };
  const short = ref.match(/^([\w.-]+\/[\w.-]+)#(\d+)$/);
  if (short) return { repo: short[1].toLowerCase(), number: Number(short[2]) };
  if (/^\d+$/.test(ref) && repo && /^[\w.-]+\/[\w.-]+$/.test(repo)) return { repo: repo.toLowerCase(), number: Number(ref) };
  return null;
}

const GREEN = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"]);

/** Finds the runs on a head that a newer run of the same workflow and event replaced: `old` maps each to the newest one,
 *  `by` lists those newest ones. By run, not by check name: a run canceled early reports jobs under their unexpanded
 *  `name:` expression. */
function replacedRuns(runs: WorkflowRun[]): { old: Map<string, string>; by: WorkflowRun[] } {
  const groups = Map.groupBy(runs, (r) => `${r.workflow_id} ${r.event}`);
  const old = new Map<string, string>();
  const by: WorkflowRun[] = [];
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const [newest, ...rest] = group.sort((a, b) => Date.parse(b.run_started_at) - Date.parse(a.run_started_at) || b.id - a.id);
    by.push(newest);
    for (const r of rest) old.set(String(r.id), String(newest.id));
  }
  return { old, by };
}

/** Every reason the PR may not be merged by an agent; empty = allowed. Pure, so it is tested without GitHub. */
export function mergeRefusals(cfg: Cfg, repo: string, pr: PrState | null): string[] {
  const allowed = agentMergeRepos(cfg);
  if (!allowed.includes(repo.toLowerCase()))
    return [`${repo} is not in [gates] agent_merge (${allowed.join(", ") || "empty"}): the owner merges it, ask with needs_decision`];
  if (!pr) return ["could not read the PR"];
  const why: string[] = [];
  if (pr.state !== "OPEN") why.push(`PR is ${pr.state}`);
  if (pr.isDraft) why.push("PR is a draft");
  if (pr.mergeable === "CONFLICTING") why.push("PR has merge conflicts");
  if (pr.reviewDecision === "CHANGES_REQUESTED") why.push("a review requested changes");
  if (pr.mergeStateStatus === "BLOCKED") why.push("branch protection blocks it (a required check or review is missing)");
  const checks = pr.statusCheckRollup ?? [];
  // direct_push repos have no CI by design: a PR there is merged as soon as it is conflict-free
  if (!checks.length && !directPushRepos(cfg).includes(repo.toLowerCase())) why.push("no CI checks reported (fork runs waiting for approval show none): wait or ask the owner");
  const { old, by } = replacedRuns(pr.runs ?? []);
  // The newer run is judged as a whole too: its jobs may not be reported yet
  for (const r of by) {
    const name = `newest run of ${r.name ?? "workflow"} (${r.event})`;
    if (r.status !== "completed") why.push(`${name} is still running`);
    else if (!GREEN.has((r.conclusion ?? "").toUpperCase())) why.push(`${name} ${r.conclusion ?? "has no result"}`);
  }
  const runOf = (c: (typeof checks)[number]) => c.detailsUrl?.match(/\/actions\/runs\/(\d+)/)?.[1] ?? "";
  for (const c of checks) {
    const name = c.name ?? c.context ?? "check";
    // CheckRun: status + conclusion; StatusContext: state
    const done = c.__typename === "StatusContext" || c.state ? (c.state ?? "") : c.status === "COMPLETED" ? (c.conclusion ?? "") : "";
    if (!done || done === "PENDING" || done === "EXPECTED") why.push(`${name} is still running`);
    else if (!GREEN.has(done)) {
      // In a replaced run a canceled check says nothing; a failed one is only answered by a real success, not by a skip
      const newest = old.get(runOf(c));
      if (newest && (done === "CANCELLED" || checks.some((n) => runOf(n) === newest && n.name === c.name && n.conclusion === "SUCCESS"))) continue;
      why.push(`${name} ${done.toLowerCase()}`);
    }
  }
  return why;
}

async function gh(args: string[]): Promise<{ code: number; out: string; err: string }> {
  const p = Bun.spawn(["gh", ...args], { stdout: "pipe", stderr: "pipe" });
  const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  return { code: await p.exited, out, err };
}

export async function prMergeCmd(cfg: Cfg, ref: string, o: { repo?: string; method?: string; dryRun?: boolean }): Promise<string> {
  const target = parsePrRef(ref, o.repo);
  if (!target) throw new Error("usage: noop pr merge <PR url | owner/repo#N | N -R owner/repo> [--method squash|merge|rebase] [--dry-run]");
  const method = o.method ?? "squash";
  if (!["squash", "merge", "rebase"].includes(method)) throw new Error(`unknown --method ${method}`);
  const label = `${target.repo}#${target.number}`;
  let pr: PrState | null = null;
  if (agentMergeRepos(cfg).includes(target.repo)) {
    const r = await gh(["pr", "view", String(target.number), "-R", target.repo, "--json", "state,isDraft,mergeable,mergeStateStatus,reviewDecision,headRefOid,statusCheckRollup"]);
    if (r.code !== 0) throw new Error(`gh pr view ${label} failed: ${r.err.trim()}`);
    pr = JSON.parse(r.out) as PrState;
    const runs = await gh(["api", `repos/${target.repo}/actions/runs?head_sha=${pr.headRefOid}&per_page=100`, "--jq", "[.workflow_runs[] | {id, name, workflow_id, event, status, conclusion, run_started_at}]"]);
    if (runs.code === 0) pr.runs = JSON.parse(runs.out) as WorkflowRun[];
  }
  const why = mergeRefusals(cfg, target.repo, pr);
  if (why.length) throw new Error(`refused to merge ${label}:\n- ${why.join("\n- ")}`);
  if (o.dryRun) return `would merge ${label} at ${pr!.headRefOid.slice(0, 9)} (--${method}): allowed`;
  const r = await gh(["pr", "merge", String(target.number), "-R", target.repo, `--${method}`, "--match-head-commit", pr!.headRefOid]);
  if (r.code !== 0) throw new Error(`gh pr merge ${label} failed: ${(r.err || r.out).trim()}`);
  return `merged ${label} at ${pr!.headRefOid.slice(0, 9)} (--${method})`;
}

/** owner/repo from a GitHub remote URL (https or ssh). */
export function repoFromRemote(url: string): string | null {
  const m = url.trim().match(/^(?:https:\/\/(?:[^@/]+@)?|ssh:\/\/git@|git@)github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i);
  return m ? m[1].toLowerCase() : null;
}

async function git(cwd: string, args: string[]): Promise<{ code: number; out: string; err: string }> {
  const p = Bun.spawn(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  return { code: await p.exited, out, err };
}

/** `noop push`: push the checkout's HEAD to origin's default branch, only for `[gates] direct_push` repos.
 *  `git push origin main` stays gated for agents everywhere; this checks the repo in code first. */
export async function pushCmd(cfg: Cfg, cwd: string, o: { dryRun?: boolean } = {}): Promise<string> {
  // --push: the URL git really pushes to (pushurl / pushInsteadOf), every one of them must be listed
  const remote = await git(cwd, ["remote", "get-url", "--push", "--all", "origin"]);
  if (remote.code !== 0) throw new Error(`no origin remote in ${cwd}`);
  const urls = remote.out.split("\n").map((u) => u.trim()).filter(Boolean);
  const repos = urls.map(repoFromRemote);
  const allowed = directPushRepos(cfg);
  const bad = urls.filter((_, i) => !repos[i] || !allowed.includes(repos[i]!));
  if (!urls.length || bad.length)
    throw new Error(`${bad.join(", ") || "origin"} is not in [gates] direct_push (${allowed.join(", ") || "empty"}): open a PR instead`);
  const repo = repos[0]!;
  const head = await git(cwd, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  const branch = head.code === 0 ? head.out.trim().replace(/^origin\//, "") : "main";
  const sha = (await git(cwd, ["rev-parse", "HEAD"])).out.trim();
  if (o.dryRun) return `would push ${sha.slice(0, 9)} to ${repo} ${branch}: allowed`;
  const r = await git(cwd, ["push", "origin", `HEAD:refs/heads/${branch}`]);
  if (r.code !== 0) throw new Error(`git push to ${repo} ${branch} failed (fetch, rebase onto origin/${branch}, retry): ${(r.err || r.out).trim()}`);
  return `pushed ${sha.slice(0, 9)} to ${repo} ${branch}`;
}

/** Prompt lines for agents, only when the owner listed repos. */
export function mergePrompt(cfg: Cfg): string {
  const repos = repoList(cfg.gates?.agent_merge);
  const direct = directPushRepos(cfg);
  if (!repos.length && !direct.length) return "";
  const directText = direct.length
    ? `In ${direct.join(", ")} the owner wants no PRs: commit, \`git pull --rebase\` onto the default branch, then run \`noop push\` in the checkout (it pushes HEAD to the default branch; any \`git push\` to main or master stays denied). Their open PRs merge with \`noop pr merge\` without waiting for CI.\n\n`
    : "";
  if (!repos.length) return `# Merging PRs\n${directText}`;
  return `# Merging PRs
\`gh pr merge\` is denied to you unless an owner decision approved it. In ${repos.join(", ")} the owner lets agents merge green PRs: run \`noop pr merge <PR url>\` (add \`--method merge|rebase\` if the repo disallows squash). It merges only an open, non-draft PR without conflicts or requested changes whose CI checks all passed, pinned to the head it checked. If it refuses, do not work around it: wait for CI or ask the owner. Every other repo still needs the owner's decision.

${directText}`;
}
