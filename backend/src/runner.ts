// Builds the prompt for an agent, runs Claude Code / Codex headless, parses the structured result.
import { leaseHeld, registerAgent, unregisterAgent } from "./bench";
import { prioritized } from "./priority";
import { scoped } from "./scope";
import { usesTaskTmp } from "./tasktmp";
import { stallCheck, suspendedMs } from "./stall";
import { FLAGS_PER_DAY } from "./briefing";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { codexMessage, codexTurnError } from "./codex-output";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import {
  type Cfg, type PlanItem, HOME_DIR, L, P, ROOT, agentActivity, agentName, atFollowupLimit, precedents, readPolicies, readMemory, readIf, unshim, readTail, recentJournal, signature,
  promptStdin, DEFAULT_CLAUDE_MODEL,
} from "./core";
import { claudeDisallowed } from "./gates";
import { mergePrompt } from "./merge";
import { channelPrompt } from "./channels";
import { claudeMcpConfig, codexMcpLaunch, mcpServers, usableMcp, withOAuth } from "../../src/state/mcp-servers";
import { accountEnv, claudeAuthArgs, onAccounts } from "./accounts";
import { sharedSecrets } from "./secrets";
import { slackDir } from "./slack";
import { discordDir } from "./discord";

export type Result = {
  status: "done" | "needs_decision" | "failed" | "delegated" | "waiting";
  wait_minutes?: number;
  waiting_on?: string;
  wait_check?: string;
  wait_kind?: "human" | "ci" | "event";
  wait_until?: string;
  summary: string;
  question?: string;
  options?: string[];
  recommendation?: string;
  lessons?: string[];
  attachments?: string[];
  /** Ask for a place in the owner's Briefing (backend/src/briefing.ts); rationed per agent. */
  attention?: { reason: "risk" | "milestone" | "blocker"; why: string };
  channels?: unknown[];
  followups?: { title: string; body?: string; agent?: string; priority?: string; repo?: string; requires?: string; host?: string }[];
};

export type RunLimits = {
  totalMinutes: number;
  workMinutes: number;
  checkpointMinutes: number;
  checkpointAt: string;
  hardAt: string;
};

export function runLimits(cfg: Cfg, started = Date.now()): RunLimits {
  const totalMinutes = Math.max(1, Number(cfg.clis?.timeout_minutes) || 60);
  const configured = Number(cfg.clis?.checkpoint_minutes);
  const requested = Number.isFinite(configured) ? Math.max(0, configured) : (totalMinutes >= 30 ? 10 : 0);
  const checkpointMinutes = Math.min(Math.max(0, totalMinutes - 5), requested);
  const workMinutes = totalMinutes - checkpointMinutes;
  return {
    totalMinutes, workMinutes, checkpointMinutes,
    checkpointAt: new Date(started + workMinutes * 60_000).toISOString(),
    hardAt: new Date(started + totalMinutes * 60_000).toISOString(),
  };
}

export function deadlinePrompt(limits: RunLimits): string {
  const reserve = limits.checkpointMinutes
    ? `The final ${limits.checkpointMinutes} minutes are reserved for emergency checkpoint recovery; the process is stopped at ${limits.hardAt}.`
    : `The process is stopped at ${limits.hardAt}.`;
  return `The task has a ${limits.totalMinutes}-minute hard limit. Finish normally or return a structured result before ${limits.checkpointAt}.
If work may outlive that checkpoint deadline, save durable progress first, then return \`waiting\` with a quick read-only \`wait_check\` whose exit code changes when the wait is over. ${reserve}`;
}

const RESULT_SPEC = () => `Finish the work, then end your final reply with EXACTLY one fenced \`\`\`json block:
{
  "status": "done" | "needs_decision" | "failed" | "delegated" | "waiting",   // delegated = you split the work into followups and want to be woken up to consolidate when they finish; waiting = see below
  "waiting_on": "waiting only: what you wait for and how to check it, e.g. CI run https://github.com/o/r/actions/runs/123 (gh run view 123)",
  "wait_kind": "waiting only: human when it waits on a person (the owner merging, publishing, answering) — then it wakes only on an event, never on a timer; ci for machines (CI, deploys); event for days-long external events (a stable release, someone else merging) — wakes when wait_check changes, else once a day or at wait_until",
  "wait_until": "event only, optional: ISO date the event is expected (e.g. the next release day); the latest fallback wake-up",
  "wait_minutes": 15,   // waiting only: latest time to wake you to check again (5-120)
  "wait_check": "waiting only: a quick read-only shell command whose exit code changes when the wait is over, e.g. gh pr checks 123 -R o/r (exits 8 while pending); the daemon runs it every few minutes and wakes you as soon as it changes",
  "summary": "1-3 sentences: what you did / found (links to PRs, commits, files). For needs_decision this is all the owner reads before choosing: say what the PR / change does and what is at stake, the facts they need to choose (not why it needs them, they know)",
  "question": "needs_decision only: one short sentence (under 30 characters) naming what to decide, e.g. Merge gpui-fast #97 now?; name PRs/issues with their full URL in summary and options",
  "options": ["A: <recommended> — consequence", "B: ... — consequence"],
  "recommendation": "A",
  "lessons": ["durable lesson for your own memory (optional)"],
  "attachments": ["/abs/path/screenshot.png", "/abs/path/recording.mp4", "/abs/path/report.md"],   // optional: shown to the owner with the message; a long report goes as a .md file the owner opens in the chat, never as "see file"
  "attention": {"reason": "risk" | "milestone" | "blocker", "why": "one sentence"},   // optional, rare: see # Briefing below
  "channels": ["existing-slug", {"name": "New topic", "goal": "what it is for"}],   // see # Channels; [] when none fits
  "followups": [{"title": "...", "body": "...", "agent": "<agent id>", "priority": "normal", "difficulty": "hard if it needs deep engineering/design work", "requires": "a capability tag only when it cannot run elsewhere: os:macos (macOS), ios (iOS simulator), android (Android emulator), os:windows|windows-vm (Windows), bench (benchmarks). Use only these words, and one machine must have all of them; a need without a tag (a real phone) goes in the body; omit otherwise"}]
}
Write summary, question, options in the owner's language (${L("English", "Simplified Chinese")} unless the owner writes otherwise), plain text, no emoji; keep identifiers, links and code as they are.
Only use needs_decision after doing all preparation that does not depend on the answer.
When what you did makes an open card pointless (yours or another agent's: you closed, merged or replaced the PR it asks about), withdraw it so the owner does not answer it for nothing: \`noop withdraw D-0001 "<one-line reason in the owner's language>"\`. It approves nothing and wakes the task that asked.
A verification gap another machine can close (macOS real window, iOS/Android emulator, Windows): add that check as a followup with its \`requires\` tag and a definition of done, and name the open check in one short clause of the summary.
If this task is a followup of a task that is still open (source followup:<id>) and you find a code change is needed, do not open a parallel PR for the same change: check gh pr list --author @me for the parent's open PR, push to that branch or report the needed change in your summary; the parent may already be fixing it (T-13646: Noop #567 and #568 were the same commit from parent and followup).
Never sit idle waiting on something slow (GitHub Actions/CI, a release, a review, a deploy): if the next step needs it, return "waiting" with waiting_on, wait_minutes and wait_check. If the PR's workflow runs are held for "Approve and run" (gh run list shows status waiting / action_required, gh pr checks shows nothing), CI will never start by itself: return wait_kind "human" and say in waiting_on that the owner must approve the run, with the PR link. Once the PR this task exists for is merged, the task is done: never return waiting for extra verification and never add post-merge verification followups (screenshots, device checks, re-measurements of a merged PR); name any unverified part in the summary and return done.
The run ends as soon as your own turn ends with none of your own background tasks left: a sub-agent's background commands do not keep it alive and are killed then (T-14139 lost a whole review this way). Have sub-agents run builds and tests in the foreground and report only once they have the result, and never end a turn "waiting for" a sub-agent's background command without the json block.
Before returning "waiting", do every part of the task that does not depend on the condition (other platforms, docs, tests, screenshots, the next PR): implement and let CI verify rather than wait for a host. Waiting on another PR to merge is not a reason to stop: build on its branch or merge it locally, and note the dependency.
The machine then runs other work and wakes you later with your notes; check the condition first, then continue from where you left off.

# Briefing
The owner reads a short Briefing of conclusions in order. Tasks the owner started and decision cards enter it automatically; do not set "attention" for them. Set "attention" only when the owner must know this result even though nobody asked: "risk" (something is about to break, be lost or cost money), "milestone" (a goal the owner set is reached) or "blocker" (work is stuck on something only the owner can clear). Each agent gets ${FLAGS_PER_DAY} flags per 24 hours, routine tasks may only flag a blocker, and a flag over the allowance arrives as a normal message. The owner can mark a flag "not important", which takes one flag off your next day: flagging ordinary progress wastes the owner's attention and lowers the owner's trust in every flag you raise.`;

/** `skills`: names Codex would load from a `$name` in this text (see `unmentionSkills`); the task itself keeps its `$`.
 *  `rules`: the rules.md this run loads by itself (loadedRules); what is in it is not repeated here. */
export function buildPrompt(meta: Record<string, string>, body: string, cfg: Cfg, resourceNote = "", limits = runLimits(cfg),
  skills = codexSkillNames(meta.workspace || ROOT), rules = ""): string {
  const agent = meta.agent || "lead";
  const host = meta.claimed_by || "?";
  const shared = `You are **${agentName(agent)}**, a permanent member of ${cfg.owner?.name ?? "the owner"}'s AI agent fleet, running headless on host \`${host}\`.
The fleet coordinates through the shared hub folder at ${ROOT} (tasks/, journal/, decisions/, agents/). Read it when you need context; you do not message other agents — you leave traces (commits in project repos, journal lines, follow-up tasks) that they pick up.
The hub folder is not a git repository: files you write there (reports/, memory) are synced to the cloud by the daemon after your run. Never git add/commit them, and never report a task as failed because the hub has no git metadata.

# Your profile
${readTail(P("agents", agent, "profile.md"))}

# Your memory
${readTail(P("agents", agent, "memory.md"), 8000) || "(empty)"}

# Fleet-wide policy
${readPolicies(rules)}

# Owner profile & principles
${readMemory(rules)}

# Owner decision precedents (follow them; never re-ask a decided question)
${precedents(25) || "(none yet)"}

# Recent fleet journal
${recentJournal() || "(empty)"}

# Fleet roster (for follow-up routing)
${rosterLine()}

# External signature (MANDATORY)
Anything you post outside the hub — GitHub PR/issue/review comments, PR descriptions, Slack, Discord, email, OKR entries — must end with this exact line, after a blank line:
${signature(agent, host, cfg, meta.model)}
Git commits you create must carry the trailer:  Agent: ${agent}
Outside the hub you are Noop: never use your agent name (${agentName(agent)}) or any other agent's name in GitHub text, commits or messages.

${mergePrompt(cfg)}# Resource budget
${resourceNote}

# Run deadline
${deadlinePrompt(limits)}

${channelPrompt()}

`;
  return `${unmentionSkills(shared, skills)}# Task ${meta.id}: ${meta.title}
Working directory: ${workspaceNote(meta, ROOT)}   Host capabilities: ${meta.host_caps ?? ""}
Priority: ${meta.priority}   Source: ${meta.source}

${body}

${RESULT_SPEC()}${atFollowupLimit(meta, cfg) ? FOLLOWUP_LIMIT_NOTE : ""}`;
}

const FOLLOWUP_LIMIT_NOTE = `

# Follow-up limit
This task is at the fleet's follow-up depth limit: followups you return (verification checks included) are not created, and "delegated" has nothing to wait for. Finish the work in this run. Name anything left that needs its own task in the summary instead of returning it as a followup, and never tell anyone a follow-up task was created.`;

function rosterLine(): string {
  return readdirSync(P("agents"), { withFileTypes: true }).filter((d) => d.isDirectory())
    .map((d) => {
      const prof = readIf(P("agents", d.name, "profile.md"), 100000);
      const first = prof.split("\n").find((l) => l.startsWith("# ")) ?? d.name;
      return `- \`${d.name}\` ${agentName(d.name)}: ${first.replace(/^# /, "")}`;
    }).join("\n")
    + "\n- `medic` Qianli 千里眼 (system role, not routable): host self-repair — wakes when install, self-update or the daemon breaks, fixes it and opens a framework PR (backend/src/medic.ts)";
}

/** workspace-write only covers the cwd and /tmp; agents also need project checkouts, scratch, the hub, its feed
 *  (where `noop notify` appends) and cargo's caches.
 *  `workDirs` is the owner's `[resources].work_dirs`: wherever they keep their repos, not only the default `~/work`. */
export function codexWritableDirs(home = homedir(), workDirs: string[] = [], root = ROOT): string[] {
  const configured = workDirs.map((d) => d.replace(/^~/, home));
  // created here: a machine that never listened has neither, and a sandboxed run cannot create them itself
  for (const d of [slackDir(), discordDir()]) try { mkdirSync(d, { recursive: true }); } catch {}
  const dirs = [join(home, "work"), join(home, ".noop", "work"), join(home, ".agent-hub", "work"), root, join(root, "..", "feed"), join(home, ".cargo"),
    slackDir(), discordDir(), // `noop slack|discord reply` records what it sent there
    ...configured];
  const real = dirs.filter((d) => existsSync(d)).map((d) => realpathSync(d));
  return [...new Set(real)];
}

/** The owner's shared MCP servers (Settings → MCP) this machine can run: enabled, with every variable they name set
 *  (by the team's shared keys or this machine's environment). */
export function sharedMcp(cfg: Cfg, env: Record<string, string | undefined> = process.env) {
  return usableMcp(withOAuth(mcpServers((cfg as { mcp_servers?: unknown }).mcp_servers), env), env).use;
}

/** `mcpArgs`: the MCP flags of this run (see `mcpLaunch`); none when left out (status views, model lookups). */
export function cliCommand(cli: string, cfg: Cfg, gateOverride = false, mcpArgs: string[] = []): string[] {
  const c = cfg.clis?.[cli] ?? {};
  if (Array.isArray(c.command)) return c.command;
  if (cli === "claude") {
    const cmd = ["claude", "-p", "--output-format", "stream-json", "--verbose", "--permission-mode", c.permission_mode ?? "bypassPermissions"];
    cmd.push("--model", c.model ?? DEFAULT_CLAUDE_MODEL);
    // the agent signature is the only attribution; drop Claude Code's own "Generated with" / co-author lines
    cmd.push("--settings", JSON.stringify({ attribution: { commit: "", pr: "" }, includeCoAuthoredBy: false }));
    const deny = claudeDisallowed(cfg, gateOverride);
    if (deny.length) cmd.push("--disallowedTools", ...deny);
    cmd.push(...mcpArgs);
    return cmd;
  }
  if (cli === "codex") {
    // non-interactive: workspace-write sandbox with network, never ask for approval
    const cmd = ["codex", "exec", "--json", "--skip-git-repo-check", "--sandbox", "workspace-write",
      "-c", 'approval_policy="never"', "-c", "sandbox_workspace_write.network_access=true"];
    for (const dir of codexWritableDirs(homedir(), [...(cfg.resources?.work_dirs ?? []), ...(cfg.resources?.workspace_dir ? [cfg.resources.workspace_dir] : [])])) cmd.push("--add-dir", dir);
    if (c.model) cmd.push("-m", c.model);
    cmd.push(...mcpArgs);
    return [...cmd, "-"];
  }
  throw new Error(`unknown cli ${cli}`);
}

/** Codex loads every installed skill a `$name` token names, anywhere in its prompt and backticks or not
 *  (codex-rs/skills/src/mentions.rs). Hub text goes into every run, so one note quoting `$some-skill` would load that
 *  skill into every Codex task: drop the `$` before installed skill names there. Other `$` tokens (shell variables) stay. */
export function unmentionSkills(text: string, skills: Set<string>): string {
  // again until stable: dropping one `$` can join two tokens into a new name ("$a:$b" → "$a:b")
  for (let prev = ""; prev !== text;) [prev, text] = [text, text.replace(/\$+([A-Za-z0-9_:-]+)/g, (m, name) => (skills.has(name) ? name : m))];
  return text;
}

/** The skill names Codex can load for a run in `cwd`: user, system, admin and repo skills (`.agents/skills` and
 *  `.codex/skills` from the cwd up), and plugin skills, which are named `<plugin>:<skill>`.
 *  shortcut: reads the daemon's CODEX_HOME, not a rotated account's; pass that home here if their skills ever differ. */
export function codexSkillNames(cwd: string, codexHome = process.env.CODEX_HOME ?? join(homedir(), ".codex"), home = homedir()): Set<string> {
  const names = new Set<string>();
  const ls = (dir: string) => { try { return readdirSync(dir, { withFileTypes: true }); } catch { return []; } };
  const walk = (dir: string, depth: number, prefix = "") => {
    for (const e of ls(dir)) {
      const p = join(dir, e.name);
      if (e.name === "SKILL.md") {
        let md = ""; try { md = readFileSync(p, "utf8"); } catch {} // one unreadable skill must not stop every prompt
        const front = md.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? "";
        names.add(prefix + (front.match(/^name:[ \t]*["']?([A-Za-z0-9_:-]+)["']?[ \t]*$/m)?.[1] ?? basename(dir)));
      }
      else if (depth > 0 && (e.isDirectory() || e.isSymbolicLink())) walk(p, depth - 1, prefix);
    }
  };
  const roots = [join(codexHome, "skills"), join(home, ".agents", "skills"), "/etc/codex/skills"];
  for (let d = resolve(cwd); ; d = dirname(d)) {
    roots.push(join(d, ".agents", "skills"), join(d, ".codex", "skills"));
    if (d === dirname(d)) break;
  }
  for (const r of roots) walk(r, 3);
  const cache = join(codexHome, "plugins", "cache"); // <marketplace>/<plugin>/<version>/skills/…/SKILL.md
  for (const m of ls(cache)) for (const p of ls(join(cache, m.name))) walk(join(cache, m.name, p.name), 5, `${p.name}:`);
  return names;
}

/** The model a CLI is started with: an explicit `--model`/`-m`, else Codex's own config default. */
export function startModel(cli: string, cmd: string[], codexHome?: string): string | undefined {
  codexHome ??= process.env.CODEX_HOME ?? join(homedir(), ".codex");
  const i = cmd.findIndex((c) => c === "--model" || c === "-m");
  if (i >= 0 && cmd[i + 1]) return cmd[i + 1];
  if (cli === "codex") return readIf(join(codexHome, "config.toml"), 100000).match(/^\s*model\s*=\s*"([^"]+)"/m)?.[1];
  return undefined;
}

/** Where the task runs and where scratch goes. Every Noop working copy lives under ~/.noop/work so the owner can
 *  delete them all at once; the owner's own checkouts (and the folders around them) are never written to. */
export function workspaceNote(meta: Record<string, string | undefined>, root = ROOT, platform: string = process.platform): string {
  const ws = meta.workspace || root;
  const repoLine = !meta.repo || !meta.workspace ? ws
    : !statSync(join(ws, ".git"), { throwIfNoEntry: false })?.isFile() // a linked worktree has a .git file, a clone a folder
    ? `${ws} — a folder for this task; Noop made no git worktree of ${meta.repo} in it. If you need the code and it is not there yet, clone it into this folder.`
    : `${ws} — your own git worktree of ${meta.repo}, made by Noop for this task (detached at the remote's default branch: fetch and create your branch here). The owner has their own checkout of it: never switch its branch, write files in it, or create worktrees or folders inside it or next to it (no \`../<repo>-x\`).`;
  return `${repoLine}   Scratch space (more checkouts, worktrees, logs, build targets): ~/.noop/work only — never the owner's source folders, never inside the hub folder ${root}, which syncs to the cloud. Name anything you add there after the task (e.g. ~/.noop/work/<repo>-${meta.id}, ~/.noop/work/${meta.id}-logs); if you need a second worktree, \`git worktree add ~/.noop/work/<repo>-${meta.id}-2\`. Remove extra worktrees (\`git worktree remove\`) once their branch is pushed and you return done; Noop removes the task's own workspace after the task closes.`
    + (usesTaskTmp(platform) ? ` Temporary files go in $TMPDIR (this task's own folder, removed after the task closes; \`mktemp\` uses it), never in /tmp: it is a small memory disk shared by every agent here, and once it is full their commands lose all output. Tell subagents the same.` : "");
}

/** Running agent processes by task id (so the owner can cancel one). */
export const agentProcs = new Map<string, { kill: (sig?: number | NodeJS.Signals) => void }>();

/** One line saying what a tool call does ("gh pr checks 814 -R longbridge/nsh", "读 src/cli.ts"), for "最近在做". */
/** A TodoWrite call's list as the run's plan; null when it carries none. Long items are cut so the heartbeat stays small. */
export function planOf(input: any): PlanItem[] | null {
  const todos = Array.isArray(input?.todos) ? input.todos : null;
  if (!todos?.length) return null;
  return todos.slice(0, 20).flatMap((t: any) => {
    const text = String(t?.status === "in_progress" && t?.activeForm ? t.activeForm : t?.content ?? "").trim();
    if (!text) return [];
    const state = t.status === "completed" ? "done" : t.status === "in_progress" ? "active" : "todo";
    return [{ text: text.length > 120 ? text.slice(0, 119) + "…" : text, state } as PlanItem];
  });
}

function toolStep(name: string, input: any): string {
  const i = input ?? {};
  const v = i.description || i.command || i.CommandLine || i.file_path || i.path || i.Path || i.TargetFile || i.pattern || i.Pattern || i.url || i.Url || i.query || i.Query || i.prompt || i.Prompt || "";
  return `${name}${v ? ` · ${String(v).split("\n")[0].slice(0, 120)}` : ""}`;
}

/** One stream-json line as it goes into the run log: base64 images (a Read of a screenshot carries each one twice,
 * in `source.data` and `tool_use_result.file.base64`) become a short placeholder. Any other line is returned as is. */
export function stripImages(line: string): string {
  if (!line.includes('"base64"')) return line;
  let e: any;
  try { e = JSON.parse(line); } catch { return line; }
  let hit = false;
  const note = (b64: string, type: unknown) => { hit = true; return `[${type ?? "image"}, ${Math.floor(b64.length * 3 / 4)} bytes omitted]`; };
  const walk = (o: any) => {
    if (!o || typeof o !== "object") return;
    if (o.type === "base64" && typeof o.data === "string") o.data = note(o.data, o.media_type);
    if (typeof o.base64 === "string") o.base64 = note(o.base64, o.type);
    for (const v of Object.values(o)) walk(v);
  };
  walk(e);
  return hit ? JSON.stringify(e) : line;
}

const CLAUDE_PROMPT_BLOCKED = "Claude’s prompt hook blocked the request before it reached the model";

/** A run that died before reaching the provider — no tokens spent, no tool ran, so it is safe to spawn again. */
const UNREACHABLE = /Can't reach the API server|workspace routing discovery (?:failed|timed out)|connection_failed|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|getaddrinfo/i;

/** Marker for a quiet process that should use the bounded stall-retry path. */
export const STALLED = "\n[stalled]";
/** Marker for a process stopped at its work deadline so the caller can run checkpoint recovery. */
export const RUN_LIMIT = "\n[run-limit]";
/** Marks a run ended by SIGKILL, which never comes from us: the machine ran out of memory (backend/src/scope.ts). */
export const KILLED = "\n[killed]";

/** The MCP flags and environment of one run. Keys (shared ones from the team, or this machine's own variables) never
 *  go on the command line: Claude reads a private 0600 file that is removed when the run ends, Codex gets them in its
 *  environment through its env indirections. */
export async function mcpLaunch(cli: string, cfg: Cfg, secrets?: Record<string, string>): Promise<{ args: string[]; env: Record<string, string>; file?: string }> {
  if (Array.isArray(cfg.clis?.[cli]?.command)) return { args: [], env: {} };
  const env = { ...process.env, ...(secrets ?? await sharedSecrets(cfg)) };
  const list = sharedMcp(cfg, env);
  if (!list.length) return { args: [], env: {} };
  if (cli === "codex") return codexMcpLaunch(list, env);
  const dir = join(HOME_DIR, "run");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // a file left by a daemon that died mid-run: older than any run can last
  for (const f of readdirSync(dir)) try { const p = join(dir, f); if (Date.now() - statSync(p).mtimeMs > 86_400_000) rmSync(p, { force: true }); } catch {}
  const file = join(dir, `mcp-${crypto.randomUUID()}.json`);
  writeFileSync(file, claudeMcpConfig(list, env), { mode: 0o600 });
  return { args: ["--mcp-config", file], env: {}, file };
}

/** `retryEmpty` is internal: an empty completion gets exactly one rerun (see the end of the function). */
export async function runAgent(cli: string, prompt: string, cwd: string, cfg: Cfg, logFile: string, gateOverride = false,
  extraEnv: Record<string, string> = {}, retryEmpty = true): Promise<string> {
  const mcp = await mcpLaunch(cli, cfg).catch(() => ({ args: [] as string[], env: {} as Record<string, string>, file: undefined }));
  const cmd = cliCommand(cli, cfg, gateOverride, [...mcp.args, ...(cli === "claude" ? claudeAuthArgs(extraEnv) : [])]);
  const timeoutMs = (cfg.clis?.timeout_minutes ?? 60) * 60_000;
  const stallMs = (cfg.clis?.stall_minutes ?? 20) * 60_000;
  const dir = cwd.replace(/^~/, homedir());
  // before the spawn: a throw after it would leave the agent running with no timeout, stall watch or drained pipes
  mkdirSync(P("logs", "runs"), { recursive: true });
  // a measurement holds this host (backend/src/bench.ts): a new agent would run unpaused through it, so start after it
  while (leaseHeld()) await Bun.sleep(2000);
  const input = promptStdin(prompt);
  const proc = Bun.spawn(scoped(prioritized(unshim(cmd), cfg), `${logFile.split("/").pop()!.replace(/\.log$/, "")}-${Date.now()}`), {
    cwd: existsSync(dir) ? dir : ROOT, stdin: input.stdin, stdout: "pipe", stderr: "pipe",
    // Claude -p stops background subagents 10 min after the last turn; our own run limit bounds the run instead
    // NOOP_MODEL: the run's model, for signatures the agent's commands add (`noop slack reply`)
    env: { ...process.env, CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: "0", NOOP_MODEL: startModel(cli, cmd, extraEnv.CODEX_HOME) ?? "", ...mcp.env, ...extraEnv, HUB_DATA: ROOT },
  });
  input.done();
  if (mcp.file) void proc.exited.finally(() => { try { rmSync(mcp.file!, { force: true }); } catch {} });
  const tid = logFile.split("/").pop()!.match(/^([A-Z]-[\w]*?\d{4})-\d{10,}/)?.[1];
  if (tid) { agentProcs.set(tid, proc); try { registerAgent(tid, proc.pid); } catch {} }
  void proc.exited.then(() => {
    if (tid && agentProcs.get(tid) === proc) agentProcs.delete(tid);
    if (tid) try { unregisterAgent(tid, proc.pid); } catch {}
  });

  // what the agent is doing: every chunk of output is a sign of life; Claude streams also name each step
  const codexJson = cli === "codex" && cmd.includes("--json");
  const json = cmd.includes("stream-json") || codexJson;
  const act = { at: Date.now(), step: undefined as string | undefined, steps: 0, model: startModel(cli, cmd, extraEnv.CODEX_HOME), plan: undefined as PlanItem[] | undefined };
  const inFlight = new Map<string, string>(); // tool_use id → tool name, until its result comes back
  let resultText: string | undefined, assistantText = "", turnErrors = "", seenTurnError = "";
  let promptBlocked = false;
  const touch = () => {
    act.at = Date.now();
    if (tid) agentActivity.set(tid, { at: new Date(act.at).toISOString(), step: act.step, steps: act.steps, model: act.model, plan: act.plan });
  };
  touch();
  const onLine = (line: string) => {
    let e: any;
    try { e = JSON.parse(line); } catch { return line; }
    if (cli === "claude") {
      const field = e.type === "result" && e.num_turns === 0 ? "result"
        : e.type === "system" && e.subtype === "informational" && e.level === "warning" ? "content" : undefined;
      if (field && typeof e[field] === "string" && e[field].startsWith("UserPromptSubmit operation blocked by hook:")) {
        // Claude can include the submitted prompt in both events. Keep it out of result parsing and the log.
        e[field] = CLAUDE_PROMPT_BLOCKED;
        line = JSON.stringify(e);
        if (field === "result") {
          promptBlocked = true;
          return line;
        }
      }
    }
    if (codexJson) {
      const text = codexMessage(e);
      if (text !== undefined) assistantText += text + "\n\n";
      // quota/auth walls arrive here, not as assistant text. Keep them out of assistantText so an
      // empty run can still be retried, but put them in the text classify reads.
      const failure = codexTurnError(e);
      if (failure && failure !== seenTurnError) { seenTurnError = failure; turnErrors += `ERROR: ${failure}\n`; }
      return line;
    }
    if (e.type === "system" && e.subtype === "init" && e.model) act.model = String(e.model);
    if (e.type === "assistant") {
      if (e.message?.model && !e.parent_tool_use_id) act.model = String(e.message.model);
      for (const c of e.message?.content ?? []) {
        if (c.type === "tool_use") {
          inFlight.set(c.id, c.name); act.step = toolStep(c.name, c.input); act.steps++;
          if (c.name === "TodoWrite" && !e.parent_tool_use_id) act.plan = planOf(c.input) ?? act.plan;
        }
        else if (c.type === "text" && !e.parent_tool_use_id) assistantText += c.text;
      }
    } else if (e.type === "user") {
      for (const c of e.message?.content ?? []) if (c.type === "tool_result") inFlight.delete(c.tool_use_id);
    } else if (e.type === "result") {
      // a background task finishing starts another turn with its own result, so keep every turn's text: the real report
      // may be followed by "that notification changes nothing"
      const text = typeof e.result === "string" ? e.result : "";
      resultText = resultText === undefined ? text : `${resultText}\n\n${text}`;
    }
    return line;
  };
  // the log exists from the start and grows with stdout, so a long or killed run still leaves its transcript;
  // a failed write only loses that early copy, the full log is written again at exit
  const logPart = (s: string, append = true) => {
    try { (append ? appendFileSync : writeFileSync)(logFile, s); } catch {}
  };
  logPart(`$ ${cmd.join(" ")}\n\n`, false);
  const read = async (stream: ReadableStream<Uint8Array>, lines: boolean, log = false) => {
    const dec = new TextDecoder();
    let all = "", buf = "";
    for await (const chunk of stream) {
      const t = dec.decode(chunk, { stream: true });
      if (lines) {
        buf += t;
        const parts = buf.split("\n");
        buf = parts.pop()!;
        if (parts.length) {
          const records = parts.map((line) => stripImages(onLine(line))).join("\n") + "\n";
          all += records;
          if (log) logPart(records);
        }
      } else {
        all += t;
        if (log) logPart(t);
      }
      touch();
    }
    if (lines && buf) all += stripImages(onLine(buf));
    return all;
  };

  let stalled = false, timedOut = false;
  // A work deadline is a checkpoint signal, not a quiet-process stall: the caller gets the reserved recovery window.
  // time spent paused by a measurement, or asleep with the host, is not the agent's: the deadline moves out by it
  const startedAt = Date.now();
  let pausedMs = 0, timer: ReturnType<typeof setTimeout>;
  const expire = () => {
    discountSleep(); // on wake this timer can fire before the watch below notices the sleep
    const left = startedAt + timeoutMs + pausedMs - Date.now(), held = leaseHeld()?.paused.includes(proc.pid);
    if (held || left > 1000) { timer = setTimeout(expire, held ? Math.max(left, 30_000) : left); return; }
    timedOut = true; proc.kill();
  };
  timer = setTimeout(expire, timeoutMs);
  // a run that has gone quiet: no output at all, and nothing slow in flight (a sub-agent may work quietly for long)
  const sleepState = { lastActivity: act.at, lastTick: Date.now() };
  const discountSleep = () => {
    const slept = suspendedMs(sleepState.lastTick, Date.now(), 30_000);
    if (!slept) return;
    pausedMs += slept + 30_000; // the tick it went to sleep in counts as slept: a deadline must not fall right on the wake
    // output since the last tick counts too, or a run that printed just before the sleep looks quiet for longer than it was
    sleepState.lastActivity = Math.min(Date.now(), Math.max(sleepState.lastActivity, act.at) + slept);
    sleepState.lastTick = Date.now();
  };
  const watch = setInterval(() => {
    discountSleep();
    const slow = [...inFlight.values()].some((n) => /^(Task|Agent)$/.test(n));
    if (act.at > sleepState.lastActivity) sleepState.lastActivity = act.at;
    const lease = leaseHeld();
    if (lease) sleepState.lastActivity = Date.now(); // a measurement holds the host (backend/src/bench.ts): quiet is expected
    if (lease?.paused.includes(proc.pid)) pausedMs += 30_000; // only time this agent was actually stopped moves its deadline
    const quiet = stallCheck(sleepState, Date.now(), 30_000, stallMs);
    act.at = sleepState.lastActivity;
    if (!slow && quiet) { stalled = true; proc.kill(); }
  }, 30_000);
  const [raw, err] = await Promise.all([read(proc.stdout, json, true), read(proc.stderr, false)]);
  const code = await proc.exited;
  clearTimeout(timer);
  clearInterval(watch);
  if (tid) agentActivity.delete(tid);
  writeFileSync(logFile, `$ ${cmd.join(" ")}\n(exit ${code})\n\n${raw}\n\n[stderr]\n${err}`);
  const response = resultText ?? assistantText;
  const blockedResult: Result = { status: "failed", summary: CLAUDE_PROMPT_BLOCKED };
  const text = promptBlocked && !response.trim()
    ? `\`\`\`json\n${JSON.stringify(blockedResult)}\n\`\`\``
    : response;
  const out = json ? text + turnErrors : raw;
  if (timedOut) return `${out}${RUN_LIMIT} hit the ${Math.round(timeoutMs / 60_000)}-minute work limit${act.step ? `; last step: ${act.step}` : ""}`;
  if (stalled) return `${out}${STALLED} no output for ${Math.round(stallMs / 60_000)} minutes${act.step ? `; last step: ${act.step}` : ""}`;
  // A provider occasionally answers with an empty completion (no text, no tool call, exit 0) and Claude Code's own
  // "no visible output" retry gets nothing either. That is a flake of the tool chain, not the task failing: rerun the
  // same prompt once, and never hand the empty run back to the caller as the task's result.
  // Do not retry when the run already used a tool or printed visible assistant text: an empty final result can still
  // sit on top of side effects (a posted comment, a commit), and replaying the prompt would repeat them. `out` is only
  // the final/assistant text, so also require act.steps === 0 and no accumulated assistantText.
  // The same holds for a run that never reached the provider: a DNS or connection failure kills every task running at
  // that moment, and the CLI exits non-zero having burnt no tokens and touched nothing, so replaying is free of side
  // effects. The second spawn re-resolves DNS and walks the CLI's own connect retries again.
  const nothingRan = !act.steps && !assistantText.trim();
  const unreachable = nothingRan && !!code && UNREACHABLE.test(`${out}\n${err}`);
  if (retryEmpty && nothingRan && (unreachable || (!out.trim() && !code))) {
    const first = readFileSync(logFile, "utf8");
    const again = await runAgent(cli, prompt, cwd, cfg, logFile, gateOverride, extraEnv, false);
    const why = unreachable ? "an unreachable API" : "an empty response";
    writeFileSync(logFile, `${first}\n\n[retried after ${why}]\n${readFileSync(logFile, "utf8")}`); // keep both attempts
    return again;
  }
  return out + (code === 137 ? KILLED : "") + (code ? `\n[exit ${code}] ${err.slice(-2000)}` : "");
}

export function parseResult(out: string): Result {
  const blocks = [...out.matchAll(/```json\s*(\{[\s\S]*?\})\s*```/g)].map((m) => m[1]).reverse();
  for (const b of blocks) {
    for (const text of [b, repairJson(b)]) {
      const r = parsed(text);
      if (r) return r;
    }
  }
  // codex (and others) sometimes end the reply with a bare JSON object instead of a fenced block
  const bare = out.match(/\{[\s\S]*\}/);
  if (bare) {
    const r = parsed(bare[0]) ?? parsed(repairJson(bare[0]));
    if (r) return r;
  }
  return { status: "failed", summary: `agent returned no result block. tail: ${out.slice(-300)}` };
}

const RESULT_STATUSES = new Set<string>(["done", "needs_decision", "failed", "delegated", "waiting"]);

function parsed(text: string): Result | null {
  try {
    const r = JSON.parse(text);
    // Reject non-result JSON payloads (e.g. stderr `AGY_ERROR: {"status":"RESOURCE_EXHAUSTED",...}`) so
    // callers see status="failed" and run classify() for quota cooldown and account failover.
    if (typeof r?.status !== "string" || !RESULT_STATUSES.has(r.status)) return null;
    // a model may omit the summary (e.g. a menu run that only dispatches followups); never show "undefined" to the owner
    if (typeof r.summary !== "string" || !r.summary.trim()) {
      const titles = Array.isArray(r.followups) ? r.followups.map((f: { title?: string }) => f?.title).filter(Boolean) : [];
      r.summary = titles.length ? `Dispatched ${titles.length}: ${titles.join("; ")}` : `(${r.status}, no summary)`;
    }
    return r;
  } catch { return null; }
}

/** Models occasionally put a literal line break, a bare `"` or a lone backslash inside a JSON string, or a stray word between members. Keep the text, make the block parseable.
 * A `"` inside a string is a stray quote unless the next non-space character can follow a value (`:`, `,`, `}`, `]`, end). */
function repairJson(json: string): string {
  let out = "", inString = false, escaped = false;
  for (let i = 0; i < json.length; i++) {
    const c = json[i];
    if (escaped) { out += c; escaped = false; continue; }
    if (c === "\\") {
      // a lone backslash, e.g. a Windows path like `D:\`, is not a JSON escape: keep it as a literal backslash
      if (inString && !/["\\/bfnrtu]/.test(json[i + 1] ?? "")) { out += "\\\\"; continue; }
      out += c; escaped = true; continue;
    }
    if (c === '"') {
      if (!inString) { inString = true; out += c; continue; }
      let j = i + 1;
      while (j < json.length && /\s/.test(json[j])) j++;
      const next = json[j] ?? "";
      if (next === "" || next === "," || next === ":" || next === "}" || next === "]") { inString = false; out += c; }
      else out += '\\"';
      continue;
    }
    if (!inString && /[A-Za-z_]/.test(c)) {
      // a stray bare word between members (codex wrote `"…",\n tml "channels"` in T-2208) is noise: drop it,
      // keeping the JSON literals and a number's exponent
      const word = /^[A-Za-z_]+/.exec(json.slice(i))![0];
      if (/^(true|false|null)$/.test(word) || /[\d.]$/.test(out)) out += word;
      i += word.length - 1;
      continue;
    }
    if (inString && c === "\n") out += "\\n";
    else if (inString && c === "\r") out += "\\r";
    else if (inString && c === "\t") out += "\\t";
    else out += c;
  }
  return out;
}

/** The models that route each owner message, fastest first: a choice made within seconds, not a judgement.
 * `[router] cli/model` in config.toml puts one first; the others are fallbacks when its CLI is missing or fails. */
const ROUTERS = [{ cli: "claude", model: "claude-haiku-5-5" }, { cli: "codex", model: "gpt-6-luna" }];

/** One quick structured call for routing (the fastest model available); null when none answered.
 * Uses `onAccounts` so shared keys (Settings → Claude) and account failover apply here just as in chat and judge.
 * `onFail` sees each failed attempt's output: the planner runs every tick, often while no task can start, so a network
 *  the model API refuses has to be reported from here too or a whole outage passes without a word (2026-12-27: 30 hours). */
export async function quickAsk(prompt: string, cfg: Cfg, logFile: string, onFail?: (output: string) => void): Promise<any> {
  const own = cfg.router?.cli === "claude" || cfg.router?.cli === "codex" ? [{ cli: String(cfg.router.cli), model: String(cfg.router.model ?? "") }] : [];
  let log = "";
  let result: any = null;
  for (const r of [...own, ...ROUTERS.filter((x) => x.cli !== own[0]?.cli)]) {
    if (!Bun.which(r.cli)) continue;
    const model = r.model || (r.cli === "claude" ? "claude-haiku-5-5" : "gpt-6-luna");
    result = await onAccounts(cfg, r.cli, async (a) => {
      const env = accountEnv(a);
      const cmd = r.cli === "claude"
        ? ["claude", "-p", "--output-format", "text", "--tools", "", "--strict-mcp-config", ...(model ? ["--model", model] : []), ...claudeAuthArgs(env)]
        : ["codex", "exec", "--skip-git-repo-check", "--sandbox", "read-only", ...(model ? ["-m", model] : []), "-c", 'model_reasoning_effort="low"', "-"];
      const input = promptStdin(prompt);
      const proc = Bun.spawn(unshim(cmd), { cwd: ROOT, stdin: input.stdin, stdout: "pipe", stderr: "pipe", env: { ...process.env, ...env } });
      input.done();
      const timer = setTimeout(() => proc.kill("SIGKILL"), (cfg.router?.timeout_seconds ?? 45) * 1000);
      const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
      await proc.exited;
      clearTimeout(timer);
      log += `${r.cli}/${a.name} ${model}\n${out}${err ? `\n[stderr] ${err.slice(-1000)}` : ""}\n`;
      const m = [...out.matchAll(/```json\s*(\{[\s\S]*?\})\s*```/g)].pop() ?? out.match(/(\{[\s\S]*\})/);
      try { return { result: JSON.parse(m![1]), output: out }; } catch { onFail?.(`${out}\n${err}`); return { result: null, output: `${out}\n${err}` }; }
    }, { tryParked: false }); // The inbox retries every tick. Leave parked accounts alone until they recover.
    if (result) break;
  }
  if (!log) return null;
  mkdirSync(P("logs", "runs"), { recursive: true });
  writeFileSync(logFile, log);
  return result;
}

/** One-shot structured call (used by the judge). It runs on the CLI's usable accounts in order, like a task: the bare
 * default login stayed on a cooldown that tasks failed over from (claude/default → claude/api), so every judge call
 * returned nothing and each card reached the owner as a judge "error" (D-J0079 onward, 2026-11-27). When every account
 * of the configured CLI fails or hits quota, it falls back to another installed CLI rather than dropping the ruling. */
export async function ask(prompt: string, cfg: Cfg, logFile: string): Promise<any> {
  const primary = cfg.judge?.cli === "codex" ? "codex" : "claude";
  const fallbacks = ["claude", "codex"].filter((c) => c !== primary && Bun.which(c));
  const clis = Bun.which(primary) || !fallbacks.length ? [primary, ...fallbacks] : fallbacks;
  let log = "";
  let result: any = null;
  for (const cli of clis) {
    result = await onAccounts(cfg, cli, async (a) => {
      const env = accountEnv(a);
      const model = cli === primary && cfg.judge?.model ? cfg.judge.model : DEFAULT_CLAUDE_MODEL;
      const cmd = cli === "claude"
        ? ["claude", "-p", "--output-format", "text", "--model", model, "--tools", "", ...claudeAuthArgs(env)]
        : ["codex", "exec", "--skip-git-repo-check", "-"];
      const input = promptStdin(prompt);
      const proc = Bun.spawn(unshim(cmd), { cwd: ROOT, stdin: input.stdin, stdout: "pipe", stderr: "pipe", env: { ...process.env, ...env } });
      input.done();
      const timer = setTimeout(() => proc.kill("SIGKILL"), (cfg.judge?.timeout_minutes ?? 10) * 60_000); // runs inside locked()
      const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
      await proc.exited;
      clearTimeout(timer);
      log += `${cli}/${a.name}\n${out}${err ? `\n[stderr] ${err.slice(-1000)}` : ""}\n`;
      const m = [...out.matchAll(/```json\s*(\{[\s\S]*?\})\s*```/g)].pop() ?? out.match(/(\{[\s\S]*\})/);
      try { return { result: JSON.parse(m![1]), output: out }; } catch { return { result: null, output: `${out}\n${err}` }; }
    });
    if (result) break;
  }
  mkdirSync(P("logs", "runs"), { recursive: true });
  writeFileSync(logFile, log);
  return result;
}
