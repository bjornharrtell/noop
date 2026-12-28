#!/usr/bin/env bun
// hub — CLI + daemon for the agent fleet.
import { plannerPins, relaxablePins } from "./pins";
import { usageHeartbeat } from "./telemetry";
import { guestCmd } from "./guest";
import { $ } from "bun";
import { existsSync, readFileSync, unlinkSync, writeFileSync, mkdirSync } from "node:fs";
import { parseArgs } from "node:util";
import {
  type Cfg, type HostBeat, P, ROOT, _commitPush, _pull, agentName, asText, chooseCli, claim, commitPush, guardMemory, heartbeat, hostCaps, hostName, journal,
  atFollowupLimit, list, loadConfig, locked, lastSeen, matches, newTask, now, onlineHosts, onlineWorkers, optText, pickTask, exclusiveRunning, benchRunning, isBench, pull, readDoc, remember, workerDisabled, writeDoc,
} from "./core";
import { amendDecision, closeDecision, commitWithdrawal, IGNORE, ignoreDecision, openDecision, overrideJudge, ownerPickedMenu, recentJudgeIds, routeDecision, isWithdrawn, tellWithdrawn, withdrawDecision } from "./decisions";
import { notify, openDecisionIds, pollReplies } from "./notify";
import { type Brief, briefFor } from "./briefing";
import { startScopes } from "./scope";
import { reapTaskTmp, taskTmpEnv } from "./tasktmp";
import { KILLED, RUN_LIMIT, STALLED, type Result, agentProcs, ask, buildPrompt, parseResult, quickAsk, runAgent, runLimits, startModel } from "./runner";
import { loadedRules, maybeCompactMemory, writeRules } from "./rules";
import { answersFollowUp, backoffMinutes, CHECKED_FALLBACK_MIN, CHECKPOINT_NOTE, isNoChangeRoutine, MAX_WAKES, sameWaitAgain, tooManyWakes, VERIFY_CAP, waitMeta } from "./waits";
import { benchCmd, leaseHeld, recoverLease, resetAgents } from "./bench";
import { allowedParallel, budget, canRunHeavy, ensureDisk, openTaskIds, pressureOf, sample } from "./resources";
import { homedir } from "node:os";
import { basename, resolve } from "node:path";
import { init, install, selfUpdate, serviceState, startService, stopService } from "./setup";
import { bridgeRestart, stayAwake } from "./awake";
import { WakeWatch } from "./stall";
import { computeMetrics, evolutionMetrics } from "./metrics";
import { writeUsageReport } from "./usage-report";
import { checkUnrunnable, supervise, type Withdrawn } from "./supervisor";
import { collect, LEARN_PROMPT } from "./sessions";
import { medic } from "./medic";
import { githubStarved } from "./github";
import { prMergeCmd, pushCmd } from "./merge";
import { sharedSecrets } from "./secrets";
import { doctor, visual } from "./visual";
import { ackInbound, answerFromChat, appendEvent, cancelTask, feed, forwardEvent, handleOwnerMessage, mediaDays, wordsToAnsweredCard, pendingInbound, pruneMedia, recentChat, setApplyOp, setCancelTask, setUpdateFleet, onSettingsSaved, startServer, status as hubStatus } from "./server";
import { addFollowUp, isAck, reopenTask, routeWithoutModel, type BrainOut, ClaudeModel, FallbackModel, systemPrompt, dataActs, localStore, githubItem, logBrain, think } from "./brain";
import { isWrite, runTool } from "../cloud/src/tools";
import { cloudDeploy, startCloudBridge } from "./cloud";
import { adoptCloudUrl, clockSkewMs, readHubToml } from "./sync";
import { judgeAccuracy, level, needsApproval, newerParkedCopy, newestParkedCopies, noteStuckRoutine, proposeBatch, resolveProposals, retireParkedCopy, retireUnrunnableCopy, retireUnrunnableProposed, routineParkedOnDecision, routineQueued, routinesAwaitingApproval, supersedeProposed } from "./autonomy";
import { CODE, DEFAULT_CLAUDE_MODEL, L, UPDATE_REQUEST, type UpdateState, setUpdateState, updateState, allowedClis, cliPolicy, failoverAllowed, cliHintPatch, fleetClis, idTagFor, isPrimary, isCloudDeployHost, knownHostCaps, knownWorkers, pausedTags, unrunnableReason, whyUnservable, runningRev, setApprovalGate, setIdTag, normalizeRequires, TAG_GLOSSARY } from "./core";
import { accountEnv, accountsStatus, classify, failoverAccount, networkBlocked, pendingLoginIds, pickAccount, reportFailure, reportNetworkBlock, retryLogins, submitLoginCode, taskAccount } from "./accounts";
import { channelPrompt, channels, resolveChannels, taskChannels, updateChannel } from "./channels";
import { shellBash } from "./shell";
import { watchSimulator } from "./simulator";
import { checkSlack, postCmd, replyCmd, sendCmd, superviseSlack, threadCmd } from "./slack";
import * as discord from "./discord";
import { strayWorkspaces, taskWorkspace, workspaceRoot } from "./workspaces";

// ------------------------------------------------------------------ routines (scheduled task generators)
const STATE = P("logs", "routine-state.json");
/** A clock this far off the server's is a misconfigured machine, not network delay. */
const CLOCK_WARN_MS = 5 * 60_000;
const skewText = (ms: number) => { const m = Math.round(Math.abs(ms) / 60_000); return `${ms > 0 ? "behind" : "ahead"} by ${m >= 90 ? `${(m / 60).toFixed(1)}h` : `${m}min`}`; };
let skewWarned = 0;

/** Interval schedules in minutes: "15m", "2h", "1d", "hourly"; undefined for clock schedules. */
function intervalMinutes(every: string): number | undefined {
  const s = every.trim();
  if (s === "hourly") return 60;
  const m = s.match(/^(\d+)(m|h|d)$/);
  return m ? parseInt(m[1]) * { m: 1, h: 60, d: 1440 }[m[2] as "m" | "h" | "d"] : undefined;
}

/** True when `due` understands the schedule. An unknown one (say "1hr") is never due, so the routine would stop
 *  silently; the scheduler reports it instead. "1h" and "1d" were set from settings on 2026-11-10 and were read
 *  as clock times, which stopped issue-triage, triage-inbound and focus-check for over two weeks. */
export function validEvery(every: string | undefined): boolean {
  if (!every) return false;
  if (intervalMinutes(every) !== undefined) return true;
  const parts = every.trim().split(/\s+/);
  const clock = /^([01]?\d|2[0-3]):[0-5]\d$/.test(parts.at(-1)!);
  if (parts.length === 2) return clock && (parts[0] === "daily" || parts[0] === "weekdays");
  if (parts.length === 3) return clock && parts[0] === "weekly" && /^(SUN|MON|TUE|WED|THU|FRI|SAT)/i.test(parts[1]);
  return false;
}

/** every: "15m" | "2h" | "1d" | "hourly" | "daily HH:MM" | "weekdays HH:MM" | "weekly MON HH:MM" */
export function due(every: string, last: string | undefined, t = new Date()): boolean {
  const parts = every.trim().split(/\s+/);
  const lastT = last ? new Date(last) : null;
  const mins = intervalMinutes(every);
  if (mins !== undefined) return !lastT || +t - +lastT >= mins * 60_000;
  if (!validEvery(every)) return false;
  const [h, m] = parts.at(-1)!.split(":").map(Number);
  // Most recent slot at or before t, stepping back over days the schedule excludes.
  // A machine asleep at 19:00 used to skip that day's routine entirely: `target` was
  // allowed to move forward with the clock, so the next tick (say 03:00) saw today's
  // 19:00 still in the future and returned false for the whole day. Catch up instead.
  let target = new Date(t); target.setHours(h, m, 0, 0);
  if (t < target) target = new Date(+target - 24 * 60 * 60_000);
  const onSchedule = (d: Date) => {
    if (parts[0] === "weekdays") return d.getDay() !== 0 && d.getDay() !== 6;
    if (parts[0] === "weekly") return ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"][d.getDay()] === parts[1].toUpperCase().slice(0, 3);
    return true;
  };
  for (let i = 0; i < 7 && !onSchedule(target); i++) target = new Date(+target - 24 * 60 * 60_000);
  if (!lastT) return +t - +target < 60 * 60_000; // first run ever: only fire near the scheduled time
  return lastT < target;
}

/** Cheap pre-check: run the routine's `signal` shell command; only an output change wakes an agent.
 * A failing command counts as changed (the agent then looks). */
export function signalChanged(r: { name: string; signal?: string }, state: Record<string, string>): boolean {
  const key = `${r.name}#signal`;
  // Non-login: the service already carries the user's PATH, and sourcing their profile can cost seconds (conda, etc.).
  const res = Bun.spawnSync([shellBash(), "-c", r.signal!], { cwd: existsSync(ROOT) ? ROOT : undefined, stdout: "pipe", stderr: "pipe", timeout: 60_000 });
  if (res.exitCode !== 0) return true;
  const hash = new Bun.CryptoHasher("sha1").update(res.stdout).digest("hex");
  if (state[key] === hash) return false;
  state[key] = hash;
  return true;
}

export { unrunnableReason } from "./core";

function runRoutines(cfg: Cfg, host: string, primary: boolean) {
  const state: Record<string, string> = existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : {};
  maybeProposeNext(cfg, host, state);
  for (const r of cfg.routine ?? []) {
    if (r.enabled === false) continue;
    const owner = r.scheduler ?? (r.kind === "learn" ? "each" : "primary"); // which host generates the task
    if (owner === "primary" ? !primary : owner !== "each" && owner !== host) continue;
    if (!validEvery(r.every)) { // never due; say so once per bad value instead of staying silent
      const key = `${r.name}#invalid`;
      if (state[key] !== r.every) {
        state[key] = r.every;
        journal(host, `⚠️ routine \`${r.name}\` has an unknown schedule "${r.every}" and will not run; use 15m, 2h, 1d, hourly, daily HH:MM, weekdays HH:MM or weekly MON HH:MM`);
      }
      continue;
    }
    delete state[`${r.name}#invalid`];
    if (!due(r.every, state[r.name])) continue;
    if (r.kind === "learn") { // local session history → digest → task pinned to this host
      state[r.name] = new Date().toISOString();
      const d = collect(cfg);
      if (!d.file) { journal(host, `📚 learn: no new sessions`); continue; }
      const id = newTask(`learn the CEO · ${host} · ${d.sessions} sessions`, LEARN_PROMPT(d.file),
        { agent: "apprentice", host, source: `routine:learn`, priority: "normal" });
      journal(host, `📚 learn: ${d.turns} owner turns from ${d.sessions} sessions → ${id}`);
      continue;
    }
    if (r.kind === "usage-report") { // computed by code, posted to the main chat; no task, no model cost
      state[r.name] = new Date().toISOString();
      try {
        const rep = writeUsageReport();
        appendEvent({ from: "hub", kind: "notice", text: rep.markdown });
        journal(host, `📊 usage report → ${rep.file}`);
      } catch (e) { journal(host, `📊 usage report failed: ${(e as Error).message}`); }
      continue;
    }
    // scheduler "each": every machine runs its own copy, pinned to it (e.g. the weekly security check of this computer)
    // the Discord digest reads the primary's local spool (backend/src/discord.ts): it must run there
    const pin = owner === "each" || r.only_if === "discord" ? host : undefined;
    let queued = routineQueued(r.name, pin); // a copy queued or running → this run is redundant
    // a copy whose own requirements no host meets would hold every later run back forever, config edits included
    const gone = queued && retireUnrunnableCopy(queued, (reqs) => unrunnableReason(reqs, [hostCaps(cfg), ...knownHostCaps()]));
    if (gone) { journal(host, `⏰ routine \`${r.name}\`: retired ${queued}, no known host has ${gone}`); queued = ""; }
    if (queued) {
      state[r.name] = new Date().toISOString();
      journal(host, `⏰ routine \`${r.name}\` skipped: ${queued} still queued/running`);
      noteStuckRoutine(cfg, r.name, queued, state);
      continue;
    }
    // opt-in: a copy already parked on an unanswered decision would only be repeated by every later run
    const parked = r.skip_while_decision_open ? routineParkedOnDecision(r.name, pin) : "";
    if (parked) {
      state[r.name] = new Date().toISOString();
      // once per parked copy, not once per skipped tick: a 10m routine would otherwise fill the journal with the same line
      const key = `${r.name}#parked`;
      if (state[key] !== parked) {
        state[key] = parked;
        journal(host, `⏰ routine \`${r.name}\` skipped: ${parked} waits on the owner's answer`);
      }
      continue;
    }
    // A routine no machine can run must not manufacture copies: say it once, then stay quiet until the fleet changes.
    const fit = unrunnableReason([r.requires ?? "", pin ? `host:${pin}` : ""].join(",").split(",").map((s) => s.trim()).filter(Boolean), [hostCaps(cfg), ...knownHostCaps()]);
    if (fit) {
      // copies queued for approval before #288 stay in tasks/proposed for good unless they are retired here
      const dead = retireUnrunnableProposed(r.name, (reqs) => unrunnableReason(reqs, [hostCaps(cfg), ...knownHostCaps()]));
      if (dead.length) journal(host, `⏰ routine \`${r.name}\`: retired ${dead.map((d) => d.id).join(", ")} from proposed, no known host has ${dead[0].why}`);
      state[r.name] = new Date().toISOString();
      const key = `${r.name}#unrunnable`;
      if (state[key] !== fit) {
        state[key] = fit;
        journal(host, `⏰ routine \`${r.name}\` skipped: no known host has ${fit}`);
      }
      continue;
    }
    if (r.only_if === "discord" && cfg.discord?.enabled !== true) { state[r.name] = new Date().toISOString(); continue; } // Settings → Discord off
    if (r.signal && !signalChanged(r, state)) { state[r.name] = new Date().toISOString(); continue; } // nothing new → no AI run
    const prompt = r.readonly ? `${r.prompt}\n\nRead-only routine: observe and report only. Do not change code, PRs, issues or settings; propose any change as a follow-up.` : r.prompt;
    const id = newTask(`${r.name}${pin ? ` · ${pin}` : ""} · ${new Date().toLocaleString("sv-SE").slice(0, 16)}`, prompt, {
      agent: r.agent, cli: r.cli, requires: r.requires, prefer: r.prefer, weight: r.weight, repo: r.repo, priority: r.priority, source: `routine:${r.name}`,
      ...(pin ? { host: pin } : {}),
    });
    const old = supersedeProposed(r.name, id, pin); // a newer run replaces older unapproved copies
    if (old.length) journal(host, `⏰ routine \`${r.name}\`: ${id} supersedes ${old.join(", ")}`);
    state[r.name] = new Date().toISOString();
    journal(host, `⏰ routine \`${r.name}\` → ${id} (${r.agent})`);
  }
  mkdirSync(P("logs"), { recursive: true });
  writeFileSync(STATE, JSON.stringify(state, null, 2));
}

// ------------------------------------------------------------------ task processing
const pendingRoute: string[] = [];
const cancelled = new Set<string>(); // tasks the owner cancelled while their agent ran // decisions opened by workers, routed by the next tick
async function processTask(path: string, cfg: Cfg, host: string) {
  let { meta, body } = readDoc(path);
  runStarted.set(meta.id, meta.started);
  /** What the owner added to the task since `body` was read (addFollowUp, amendDecision). Everything that puts the task back
   *  takes this in, inside its `locked` section and after its pull: writing `body` alone drops their words without a trace. */
  const ownerAdded = (): string => {
    const file = [path, P("tasks", "inbox", `${meta.id}.md`)].find(existsSync);
    const latest = file ? readDoc(file).body : body;
    const added = latest.startsWith(body) ? latest.slice(body.length) : "";
    if (CORRECTION.test(added)) delete meta.gate_override; // they changed an answer: its approval is gone, as for a queued task
    return added;
  };
  const wanted = allowedClis(meta, cfg);
  const installed = (c: string) => !!Bun.which(c);
  const crossOk = failoverAllowed(meta, cfg);
  await sharedSecrets(cfg); // shared Claude keys decide which accounts exist
  const first = taskAccount(cfg, meta, installed); // the rule the picker checked before claiming
  const agent = meta.agent || "lead";
  if (!first) { // an account parked between the pick and now → put it back, don't fail it
    await locked(async () => {
      body += ownerAdded();
      writeDoc(P("tasks", "inbox", `${meta.id}.md`), { ...meta, claimed_by: undefined }, body);
      if (existsSync(path)) unlinkSync(path);
      await _commitPush(`[${host}] requeue ${meta.id} (no AI account available)`);
    });
    return;
  }
  // the recovery note (meta.requeue_note) reaches the agent, but never becomes part of the owner's request text
  let acct: NonNullable<typeof first> = first;
  let cli = acct.cli, out = "", res!: ReturnType<typeof parseResult>, checkpointed = false;
  // a repo task works in its own worktree under ~/.noop/work, never in the owner's checkout
  const cwd = await taskWorkspace(meta, cfg, P(), (line) => journal(host, `⚠️ ${meta.id} ${line}`));
  const promptMeta: Record<string, string> = { ...meta, workspace: cwd };
  const recoveryNote = meta.requeue_note ? `\n\n> ${meta.requeue_note}\n` : "";
  const metrics = agent === "architect" ? await locked(async () => evolutionMetrics(meta.source)) : undefined;
  const metricsNote = metrics ? `\n\nFleet metrics for this run, computed at task start. Use this snapshot for the current analysis:\n\`\`\`json\n${JSON.stringify(metrics, null, 2)}\n\`\`\`` : "";
  for (let hop = 0; ; hop++) { // quota / login trouble: switch account or CLI on this host instead of waiting it out
    cli = acct.cli;
    const model = cfg.clis?.[cli]?.model ?? (cli === "claude" ? DEFAULT_CLAUDE_MODEL : "default");
    meta.cli_used = cli; meta.model = model; meta.account = acct.name;
    const started = cfg.clis?.[cli]?.command ?? (model === "default" ? [] : ["--model", model]);
    promptMeta.model = startModel(cli, started, accountEnv(acct).CODEX_HOME) ?? ""; // the signature names it
    await locked(async () => {
      body += ownerAdded(); // this run starts with it
      if (existsSync(path)) writeDoc(path, meta, body); // the app shows which model runs it
      journal(host, `▶ ${meta.id} ${agentName(agent)}/${cli}: ${meta.title}`);
      await _commitPush(`[${host}] start ${meta.id}`);
    });
    const promptBody = `${body}${recoveryNote}${metricsNote}`;

    const log = P("logs", "runs", `${meta.id}-${Date.now()}-${cli}.log`);
    const gh = await githubStarved(cfg);
    const b = budget(sample(cfg), running, meta.weight === "heavy");
    b.note += gh.note ? `\n${gh.note}` : "";
    if (isBench(meta)) b.note += "\nBenchmark task: other tasks may run on this host while you read code and build. Run every timed measurement "
      + "(benchmarks, frame/CPU/memory sampling, before/after runs) as `noop bench -- <command>`: it pauses the other agents on this host "
      + "for that command and resumes them after (at most 20 min per call, `--max <min>` to change). Build first (e.g. "
      + "`cargo bench --no-run`, `cargo build --release`), then measure: never build or edit inside it.";
    const limits = runLimits(cfg);
    const workCfg = limits.checkpointMinutes
      ? { ...cfg, clis: { ...cfg.clis, timeout_minutes: limits.workMinutes } }
      : cfg;
    // Claude reads rules.md on its own (~/.claude/CLAUDE.md); a custom command may not, so it gets the rules in the prompt.
    // Rewritten first: a hub file that changed since the last sync would not be found in it, and be sent twice again.
    const rules = () => {
      if (cli !== "claude" || Array.isArray(cfg.clis?.claude?.command)) return "";
      try { writeRules(); } catch (e) { console.error(`rules.md: ${e}`); }
      return loadedRules(accountEnv(acct).CLAUDE_CONFIG_DIR ?? process.env.CLAUDE_CONFIG_DIR);
    };
    out = await runAgent(cli, buildPrompt(promptMeta, promptBody, cfg, b.note, limits, undefined, rules()), cwd, workCfg, log, !!meta.gate_override,
      { ...b.env, ...accountEnv(acct), ...taskTmpEnv(meta.id), NOOP_AGENT: agent });
    if (cancelled.has(meta.id)) { cancelled.delete(meta.id); return; } // the owner cancelled it while it ran
    if (out.includes(RUN_LIMIT)) {
      const partial = parseResult(out.slice(0, out.indexOf(RUN_LIMIT)));
      if (partial.status !== "failed") { res = partial; break; }
      const limitHits = recordRunLimit(meta);
      if (tooManyWakes(limitHits)) {
        res = { status: "failed", summary: L(
          `The task reached its work limit ${limitHits} times; stopped after the ${MAX_WAKES}-resume safety cap`,
          `任务已 ${limitHits} 次达到工作时限；超过 ${MAX_WAKES} 次恢复的安全上限，已停止`,
        ) };
        break;
      }
      if (limits.checkpointMinutes) {
        await locked(async () => {
          ownerAdded(); // only for a revoked approval: their words bring the task back once the checkpoint is saved
          journal(host, L(`💾 ${meta.id} work window ended; saving a checkpoint`, `💾 ${meta.id} 工作窗口结束，开始保存检查点`));
          await _commitPush(`[${host}] checkpoint ${meta.id}`);
        });
        const checkpointLog = P("logs", "runs", `${meta.id}-${Date.now()}-${cli}-checkpoint.log`);
        // the work window moves out by the time the run was paused or the host slept; its checkpoint keeps the full reserve
        const hardAt = Math.max(Date.parse(limits.hardAt), Date.now() + limits.checkpointMinutes * 60_000);
        const remainingMinutes = Math.max(0.1, (hardAt - Date.now()) / 60_000);
        const resumeAt = hardAt + 5 * 60_000;
        const resumeMinutes = Math.max(5, Math.ceil((resumeAt - Date.now()) / 60_000));
        const checkpointCfg = { ...cfg, clis: { ...cfg.clis, timeout_minutes: remainingMinutes } };
        const checkpointBody = checkpointRecoveryBody(promptBody, log, resumeAt, resumeMinutes);
        const checkpointLimits = {
          totalMinutes: remainingMinutes,
          workMinutes: remainingMinutes,
          checkpointMinutes: 0,
          checkpointAt: new Date(hardAt).toISOString(),
          hardAt: new Date(hardAt).toISOString(),
        };
        const checkpointOut = await runAgent(cli, buildPrompt(promptMeta, checkpointBody, checkpointCfg, b.note, checkpointLimits, undefined, rules()),
          cwd, checkpointCfg, checkpointLog, !!meta.gate_override, { ...b.env, ...accountEnv(acct), ...taskTmpEnv(meta.id), NOOP_AGENT: agent });
        if (cancelled.has(meta.id)) { cancelled.delete(meta.id); return; }
        const checkpoint = parseResult(checkpointOut);
        if (checkpoint.status !== "failed" && (checkpoint.status !== "waiting" || checkpoint.wait_check)) {
          res = checkpoint;
          checkpointed = true;
          break;
        }
      }
      res = checkpointFallback(meta.id, log);
      checkpointed = true;
      break;
    }
    if (out.includes(STALLED)) { // went quiet and was stopped: run it again from where it got to, up to twice
      const why = out.slice(out.indexOf(STALLED) + STALLED.length).trim();
      const stalls = Number(meta.stalls ?? 0) + 1;
      if (stalls <= 2) {
        await locked(async () => {
          await _pull();
          if (!holdsClaim(meta, host)) return;
          body += ownerAdded();
          writeDoc(P("tasks", "inbox", `${meta.id}.md`), { ...meta, claimed_by: undefined, stalls: String(stalls),
            requeue_note: `Your previous run was stopped: ${why}. Continue from where it got to: first check what is already done (branch agent/${meta.id}-*, commits, PRs, comments you posted) and don't redo it. If you are waiting on something slow, return "waiting" instead of sitting idle.` },
            body);
          if (existsSync(path)) unlinkSync(path);
          journal(host, L(`🔁 ${meta.id} stalled and was aborted (${why}), resuming (attempt ${stalls})`, `🔁 ${meta.id} 没有动静被中止（${why}），接着跑（第 ${stalls} 次）`));
          await _commitPush(`[${host}] ${meta.id} stalled, rerun`);
        });
        return;
      }
      res = { status: "failed", summary: L(`${stalls} runs in a row stalled (${why}), no more retries`, `连续 ${stalls} 次运行都卡住没有动静（${why}），已停止重试`) };
      break;
    }
    res = parseResult(out);
    const failure = res.status === "failed" ? classify(out) : null;
    if (!failure) break;
    await reportFailure(acct, failure, out, cfg); // puts this account on cooldown / needs-login
    const next: typeof first | null = hop < 4 ? failoverAccount(cfg, acct, wanted, installed, crossOk) : null;
    if (next) {
      const was = `${acct.cli}/${acct.name}`;
      await locked(async () => {
        await _pull();
        journal(host, L(`🔀 ${meta.id} ${was} ${failure === "quota" ? "out of quota" : "needs login"}, rerunning here with ${next.cli}/${next.name}`, `🔀 ${meta.id} ${was} ${failure === "quota" ? "额度用完" : "需要登录"}，立即改用 ${next.cli}/${next.name} 在本机重跑`));
        await _commitPush(`[${host}] ${meta.id} switch to ${next.cli}`);
      });
      acct = next;
      continue;
    }
    await locked(async () => { // nothing usable on this host → requeue
      await _pull();
      if (!holdsClaim(meta, host)) return;
      body += ownerAdded();
      writeDoc(P("tasks", "inbox", `${meta.id}.md`), { ...meta, claimed_by: undefined, retried_after: failure }, body);
      if (existsSync(path)) unlinkSync(path);
      journal(host, `↻ ${meta.id} requeued (${cli}/${acct!.name}: ${failure})`);
      await _commitPush(`[${host}] requeue ${meta.id} (${failure})`);
    });
    return;
  }
  await locked(async () => {
  await _pull();

  if (!holdsClaim(meta, host)) return void await _commitPush(`[${host}] ${meta.id}: result dropped`);
  remember(agent, res.lessons, meta.id);
  const depth = Number(meta.depth ?? 0) + 1;
  const capped = atFollowupLimit(meta, cfg);
  const ownerWork = meta.origin === "owner" || /^owner/.test(meta.source ?? "") || ownerPickedMenu(meta);
  // the owner wrote on this task (a routine's too) and this run answers: they must see the result, whoever started the task
  const answers = answersFollowUp(body);
  const tellOwner = (ownerWork && !meta.parent) || answers;
  // the owner added to the request while it ran: run again with the additions instead of reporting a stale result
  const added = ownerAdded();
  const delegated = res.status === "delegated" && (res.followups?.length ?? 0) > 0;
  const children: string[] = [];
  // followups are real work topics, so they still get the result's picks even when the task itself takes none
  const chans = taskChannels(meta, res.channels) || undefined;
  const followChans = chans ?? (resolveChannels(res.channels).join(",") || undefined);
  // a rerun of the same task (woken from waiting, requeued) re-emits the followup it already spawned: reuse the open one
  const openKids = openFollowups(meta.id);
  const asked = followupsOf(res, Infinity);
  const spawn = asked.slice(0, capped ? 0 : 8);
  for (const f of spawn) {
    const twin = sameFollowup(openKids, { ...f, agent: f.agent ?? agent });
    if (twin) {
      writeFileSync(twin.path, readFileSync(twin.path, "utf8") + `\n\n## Re-requested by ${meta.id} (${now()})\n${f.title}\n${f.body ?? ""}\n`);
      children.push(twin.id);
      journal(host, `  ↳ ${twin.id} (already open, not duplicated): ${f.title}`);
      continue;
    }
    const id = newTask(f.title, f.body ?? "", { agent: f.agent ?? agent, priority: f.priority ?? meta.priority, repo: f.repo, requires: f.requires, host: f.host,
      source: `followup:${meta.id}`, extra: { depth: String(depth), ...((f as any).difficulty === "hard" ? { difficulty: "hard" } : {}), ...(ownerWork ? { origin: "owner" } : {}), ...(delegated ? { parent: meta.id } : {}), ...(meta.origin_channel ? { origin_channel: meta.origin_channel } : {}), ...(followChans ? { channels: resolveChannels(followChans.split(",")).join(",") } : {}) } });
    children.push(id);
    journal(host, `  ↳ ${id} → ${f.agent ?? agent}: ${f.title}`);
  }
  const done = { ...meta, channels: chans, cli_used: cli, finished: now(), status: res.status, gate_override: undefined, requeue_note: undefined, stalls: undefined, killed_runs: undefined };
  // followups asked for but not created are recorded, never dropped silently; a rerun re-emitting them is not news
  const left = asked.slice(spawn.length);
  const dropped = droppedFollowups(left, capped);
  const reported = !dropped || body.includes(dropped.trim());
  const titles = (sep: string) => left.slice(0, 5).map((f) => f.title).join(sep) + (left.length > 5 ? `${sep}…` : "");
  if (!reported) journal(host, L(`⚠ ${meta.id}: ${left.length} followups not created (${capped ? "follow-up depth limit reached" : "over 8 per result"}): ${titles("; ")}`,
    `⚠ ${meta.id} 的 ${left.length} 条 followups 未建（${capped ? "已到跟进深度上限" : "超过每次 8 条"}）：${titles("；")}`));
  const runNote = `\n\n## Run ${now()} · ${host} · ${cli}\n**${res.status}** — ${res.summary}\n${checkpointed ? `${CHECKPOINT_NOTE}\n` : ""}${reported ? "" : dropped}`;
  if (existsSync(path)) unlinkSync(path);
  if ((added.includes(FOLLOW_UP) || CORRECTION.test(added)) && !(delegated && children.length)) {
    writeDoc(P("tasks", "inbox", `${meta.id}.md`), { ...meta, claimed_by: undefined }, body + runNote + added +
      "\nThe owner added the follow-up above while you were working: handle the whole request including it.\n");
    journal(host, `↻ ${meta.id} rerun with the owner's follow-up`);
    await _commitPush(`[${host}] ${meta.id} follow-up`);
    return;
  }

  if (delegated && children.length) { // wait for children, then wake up to consolidate
    writeDoc(P("tasks", "waiting", `${meta.id}.md`), { ...done, children: children.join(",") }, body + runNote + added);
    journal(host, `🧩 ${meta.id} delegated to ${children.join(", ")}`);
  } else if (res.status === "waiting") { // parked: the slot is free until the wait is over
    const w = waitMeta(res);
    const wakes = Number(meta.wakes ?? 0);
    const waitBase = await parkedWaitBase(res.wait_check || undefined, undefined, meta.id);
    // the owner's approval covers the whole task: a wait for CI before the approved merge must not revoke it
    writeDoc(P("tasks", "waiting", `${meta.id}.md`), { ...done, gate_override: meta.gate_override, waiting_since: meta.waiting_since || now(), parked_at: now(), wake_at: w.wake_at, wait_kind: w.kind, wakes: wakes ? String(wakes) : undefined,
      waiting_on: res.waiting_on ?? "", wait_check: res.wait_check || undefined, wait_check_base: waitBase, wait_note: res.summary?.trim() || meta.wait_note },
      body + runNote + `\n**Waiting on:** ${res.waiting_on ?? "?"} (${w.kind === "human" ? "wakes on the owner's answer or an event" : `check again ${w.wake_at}`})\n`);
    // a stage finished before the wait: bring it to the main chat like a result, once per new summary (a recheck with nothing new stays quiet)
    if (waitProgressIsNew(answers ? { ...meta, wait_note: undefined } : meta, res)) {
      const text = `${res.summary!.trim()}\n${L("Waiting on", "等待")}: ${res.waiting_on ?? "?"}`;
      void notify(ownerWork && !meta.parent && meta.source === "owner@chat" ? text : `${meta.title}\n${text}`, cfg,
        tellOwner ? { kind: "notice", ref: meta.id, attachments: res.attachments, from: `${agentName(agent)}@${host}` }
          : { kind: "system", ref: meta.id, attachments: res.attachments, from: `${agentName(agent)}@${host}`, quiet: true });
    }
    if (!sameWaitAgain(meta, res.waiting_on)) journal(host, w.kind === "human" ? L(`⏳ ${meta.id} waiting on you: ${res.waiting_on ?? ""} (no timer, continues on the event)`, `⏳ ${meta.id} 等你处理：${res.waiting_on ?? ""}（不定时唤醒，事件到达再继续）`) : w.kind === "event" ? L(`⏳ ${meta.id} waiting on ${res.waiting_on ?? ""} (wakes when its check changes, at the latest ${w.wake_at})`, `⏳ ${meta.id} 等待 ${res.waiting_on ?? ""}（检查命令变化即唤醒，最迟 ${w.wake_at}）`) : L(`⏳ ${meta.id} waiting on ${res.waiting_on ?? ""}, checking again in ${w.minutes} minutes`, `⏳ ${meta.id} 等待 ${res.waiting_on ?? ""}，${w.minutes} 分钟后再看`));
  } else if (res.status === "needs_decision") {
    const did = openDecision(meta, res, host);
    writeDoc(P("tasks", "blocked", `${meta.id}.md`), { ...done, decision: did }, body + runNote);
    journal(host, `⏸ ${meta.id} → ${did}: ${res.question}`);
    pendingRoute.push(did);
  } else {
    const folder = res.status === "done" ? "done" : "failed";
    const { brief, note } = briefFor(meta, res, agent);
    if (note) journal(host, note);
    writeDoc(P("tasks", folder, `${meta.id}.md`), done, body + runNote);
    journal(host, `${res.status === "done" ? "✅" : "❌"} ${meta.id} ${res.summary}`);
    // the owner asked for this (and it is not an internal sub-step), or wrote on it → bring back the result
    if (res.status === "done" && !answers && !res.attachments?.length && !res.followups?.length && isNoChangeRoutine(meta.source, res.summary)) {} // journal only
    else if (res.status === "done" && (tellOwner || brief))
      void notify(meta.source === "owner@chat" ? res.summary : `${meta.title}\n${res.summary}`, cfg, { kind: "notice", ref: meta.id, attachments: res.attachments, from: `${agentName(agent)}@${host}`, brief });
    // every other finished task (routines, follow-ups, sub-steps) → a quiet result line in the team channel, no push
    else if (res.status === "done")
      void notify(`${meta.title}\n${res.summary}`, cfg, { kind: "system", ref: meta.id, attachments: res.attachments, from: `${agentName(agent)}@${host}`, quiet: true });
    if (res.status !== "done") void track(handleFailure(meta, body, res.summary, out, cfg, host, brief));
  }
  await _commitPush(`[${host}] ${res.status} ${meta.id}: ${meta.title}`);
  });
}

/** A parked run reports progress only when it says something new; the checkpoint fallback has nothing to report. */
export function waitProgressIsNew(meta: Record<string, string | undefined>, res: Pick<Result, "summary" | "waiting_on">): boolean {
  const s = res.summary?.trim();
  if (!s || /^checkpoint saved/.test(res.waiting_on ?? "")) return false;
  return s !== (meta.wait_note ?? "").trim();
}

export function checkpointFallback(id: string, log: string, resumeAt = Date.now() + 5 * 60_000): Result {
  return {
    status: "waiting",
    wait_kind: "ci",
    wait_minutes: 5,
    wait_check: `test "$(date +%s)" -ge ${Math.floor(resumeAt / 1000)}`,
    waiting_on: `checkpoint saved after the work limit; resume ${id} from ${log}`,
    summary: `The work window ended before a structured checkpoint was returned. The transcript is preserved at ${log}; resume by inspecting the existing branch and checkout instead of repeating completed work.`,
  };
}

export function checkpointRecoveryBody(body: string, log: string, resumeAt: number, resumeMinutes: number): string {
  return `${body}\n\n# Checkpoint-only recovery\nThe main work window ended. Do not continue broad implementation. Inspect ${log} and the current checkout, preserve all durable progress (including a commit on the existing agent branch when appropriate), and return a structured result. Prefer \`waiting\` with the real external condition's read-only \`wait_check\`. If there is no external condition, use \`wait_kind: "ci"\`, \`wait_minutes: ${resumeMinutes}\`, and \`wait_check: "test \"$(date +%s)\" -ge ${Math.floor(resumeAt / 1000)}"\` so the daemon resumes from the saved checkpoint instead of rerunning immediately.`;
}

export function recordRunLimit(meta: Record<string, string>): number {
  const hits = Number(meta.run_limits ?? 0) + 1;
  meta.run_limits = String(hits);
  return hits;
}

/** Followups of `parent` that are still open (spawned by an earlier run of the same task). */
export function openFollowups(parent: string) {
  return ["proposed", "inbox", "active", "waiting", "blocked"].flatMap((d) => list(P("tasks", d))).flatMap((path) => {
    const { meta: m, body } = readDoc(path);
    if (m.source !== `followup:${parent}`) return [];
    return [{
      id: m.id ?? basename(path, ".md"), path, agent: m.agent ?? "", requires: m.requires ?? "",
      host: m.host ?? "", title: m.title ?? "", repo: m.repo ?? "", body,
    }];
  });
}

type FollowupScope = { agent: string; title: string; requires?: string; host?: string; repo?: string; body?: string };

/** Reuse an open device check when a rerun asks the same agent to verify on the same device. */
export const sameFollowup = <T extends FollowupScope>(open: T[], requested: FollowupScope): T | undefined => {
  // Compare aliases as stored by newTask, ignoring the cli:* tags it appends for a repo.
  const norm = (requires?: string) => normalizeRequires(optText(requires)).split(",")
    .filter((cap) => cap && !cap.startsWith("cli:")).sort().join(",");
  const field = (value?: string) => (optText(value) ?? "").replace(/\n/g, " ").trim();
  const requirement = norm(requested.requires);
  const host = field(requested.host) || "any";
  if (!requirement && host === "any") return undefined;
  const caps = requirement.split(/[,|]/);
  const hostPinned = host !== "any" || caps.some((cap) => cap.startsWith("host:"));
  // A host pin can route unrelated engineering work to one machine. Device checks keep their existing identity.
  const matchScope = hostPinned && !caps.some((cap) => VERIFY_CAP.test(cap));
  const title = field(requested.title);
  const repo = field(requested.repo);
  const body = (asText(requested.body) || requested.title).trimEnd();
  return open.find((child) => {
    if (child.agent !== requested.agent || norm(child.requires) !== requirement || (field(child.host) || "any") !== host)
      return false;
    if (!matchScope) return true;
    // An open task can already have run notes or re-requests appended to its original body.
    const originalBody = (child.body ?? "").split(/\n\n## (?:Run \d{4}-\d{2}-\d{2}T|Decision D-|Re-requested by T-|Owner follow-up)/, 1)[0]!.trimEnd();
    return child.title === title && child.repo === repo && originalBody === body;
  });
};

/** The followups this run may spawn: the array the result spec asks for, minus entries with no usable title.
 *  The model writes this JSON, so an entry can be a bare string, `null`, or a body with no title at all — spawning it
 *  would write a task whose title is undefined (and used to abort the whole run inside writeDoc). */
export const followupsOf = (res: ReturnType<typeof parseResult>, limit: number): NonNullable<Result["followups"]> => {
  const raw = res.followups;
  return (Array.isArray(raw) ? raw : [])
    .map((f: any) => (typeof f === "string" ? { title: f } : f && typeof f === "object" ? f : null))
    .filter((f: any): f is NonNullable<Result["followups"]>[number] => asText(f?.title).trim() !== "")
    .slice(0, limit)
    .map((f) => ({ ...f, title: asText(f.title).trim() }));
};

/** The record of followups a result asked for that were not created, with their full text so someone can create them.
 *  It sits in the run section after the summary, one line per item and indented body lines, never a blank line. */
export const droppedFollowups = (dropped: NonNullable<Result["followups"]>, capped: boolean): string =>
  dropped.length ? `\n### Followups not created (${capped ? "follow-up depth limit reached" : "over 8 per result"})\n` +
    dropped.map((f) => `- **${f.title.replace(/\n/g, " ")}** → ${f.agent ?? "(same agent)"}${f.body ? `\n  ${String(f.body).trim().replace(/\n/g, "\n  ")}` : ""}`).join("\n") + "\n" : "";

/** A run section without that record, so a long one cannot push the summary out of what consolidation reads;
 *  notes after it (waiting on, closed by the supervisor) stay. */
export const withoutDropped = (section: string): string => section.replace(/\n### Followups not created[^\n]*(?:\n(?:- \*\*|  )[^\n]*)*\n?/, "");

const FOLLOW_UP = "## Owner follow-up";
const CORRECTION = /^## Owner correction to /m; // decisions.ts amendDecision

/** Chat answers are dropped from the on-disk queue only after the loop: a restart mid-loop hands them to the next daemon
 * (a card already answered is not answered twice), and one that throws is not replayed every tick. */
async function handleReplies(cfg: Cfg, host: string) {
  const queued = pendingInbound();
  try { await answerReplies(cfg, host, queued); } finally { ackInbound(queued.length); }
}

async function answerReplies(cfg: Cfg, host: string, queued: ReturnType<typeof pendingInbound>) {
  const open = openDecisionIds();
  const judged = recentJudgeIds();
  const replies = [...queued, ...await pollReplies(cfg, new Set([...open, ...judged, ...pendingLoginIds()]))];
  for (const r of replies) {
    if (r.id.startsWith("P-")) {
      if (resolveProposals(r.id, r.answer, `owner(${r.source})`)) {
        journal(host, `${r.id} owner approved: ${r.answer}`);
        await notify(L(`${r.id} queued as you chose`, `${r.id} 已按你的选择排队`), cfg);
      } else if (open.has(r.id)) await notify(L(`${r.id} is still open: reply with item numbers (\`${r.id} 1,3\`), all or none`, `${r.id} 还没定：请回复编号（\`${r.id} 1,3\`）、all 或 none`), cfg);
      continue;
    }
    if (r.id.startsWith("L-")) {
      if (submitLoginCode(r.id, r.answer)) journal(host, `🔑 ${r.id} login code received via ${r.source}`);
      continue;
    }
    if (r.source === "chat-amend") {
      const tid = amendDecision(r.id, r.answer, "owner(chat)");
      if (tid) {
        journal(host, `${r.id} owner correction: ${r.answer}`);
        await notify(L(`Updated ${r.id} (${tid}) with your correction, the earlier choice no longer applies`, `已按你的纠正更新 ${r.id}（${tid}），之前的选择作废`), cfg);
      } else await handleOwnerMessage(r.answer, undefined, true);
      continue;
    }
    if (open.has(r.id) && r.answer.trim() === IGNORE) {
      ignoreDecision(r.id, `owner(${r.source})`);
      journal(host, `🙈 ${r.id} owner ignored it`);
      await notify(L(`Ignored ${r.id}: the task continues, the agent decides and will not ask again`, `已忽略 ${r.id}：任务继续，由 agent 自己判断，不再追问`), cfg);
    } else if (open.has(r.id)) {
      closeDecision(r.id, r.answer, `owner(${r.source})`);
      journal(host, `✔ ${r.id} owner answered via ${r.source}: ${r.answer}`);
      await notify(L(`Got ${r.id}: ${r.answer} — task requeued`, `收到 ${r.id}：${r.answer} — 任务已重新排队`), cfg);
    } else if (wordsToAnsweredCard(r.id, r.answer) && !/^override\b/i.test(r.answer)) {
      // words to a card answered in the meantime (or from another channel): a new message about it, not a duplicate answer
      journal(host, L(`↩️ ${r.id} was already answered; the owner's words went to the chat assistant`, `↩️ ${r.id} 已经答过；这段话交给聊天助手处理`));
      await handleOwnerMessage(`${r.id} ${r.answer}`, undefined, true);
    } else if (r.id.startsWith("D-") && existsSync(P("decisions", "closed", `${r.id}.md`)) && !/^override\b/i.test(r.answer)) {
      const closed = readDoc(P("decisions", "closed", `${r.id}.md`)).meta;
      if (closed.withdrawn) { // the answer crossed the withdrawal (or an older app still offers the options): say it was not used
        journal(host, L(`↩️ ${r.id} was withdrawn before the owner's answer (${r.answer}), nothing was done with it`, `↩️ ${r.id} 在老板回答（${r.answer}）前已撤回，这个回答没有执行`));
        await notify(L(`${r.id} was withdrawn before your answer was handled, so the answer was not used. ${closed.answer}`, `${r.id} 在处理你的回答前已撤回，这个回答没有执行。原因：${closed.answer.replace(/^withdrawn: /, "")}`), cfg);
        continue;
      }
      // the same answer again (a second tap): nothing new to do
      journal(host, L(`↩️ ${r.id} was already answered, this duplicate reply is ignored`, `↩️ ${r.id} 已经答过，这次的重复回复被忽略`));
    } else if (/^override\b/i.test(r.answer) && overrideJudge(r.id, r.answer.replace(/^override[\s:：]*/i, ""), r.source, host)) {
      await notify(L(`Recorded your correction of ${r.id}, the judge will use it from now on; a redo task was created`, `已记录你对 ${r.id} 的纠正，judge 以后会参考；已创建重做任务`), cfg);
    }
  }
}

/** Another host requeued tasks whose runs are still alive here (it judged this host offline): put each claim back as it
 *  was, and drop a queued copy of a run that has already reported. Call inside `locked`, after a pull. True when it changed
 *  anything. */
function takeBack(host: string): boolean {
  let any = false;
  for (const queued of list(P("tasks", "inbox"), /^T-.*\.md$/)) {
    const { meta, body } = readDoc(queued);
    const { id, started } = meta;
    if (!(Date.parse(meta.requeued) > Date.parse(started))) continue; // not requeued during its last run
    if (runStarted.get(id) === started) {
      const active = P("tasks", "active", `${id}.md`);
      if (!existsSync(active)) writeDoc(active, { ...meta, claimed_by: host, requeued: undefined, requeue_note: undefined }, body);
      journal(host, L(`↩️ took back ${id}: it was requeued while still running here`, `↩️ 收回 ${id}：它被重新排队时仍在本机运行`));
    } else if (["waiting", "blocked", "done", "failed"].some((d) => {
      const f = P("tasks", d, `${id}.md`);
      if (!existsSync(f)) return false;
      const reported = readDoc(f);
      return reported.meta.started === started && reported.body.startsWith(body.trimEnd()); // else the owner added to the copy
    })) journal(host, L(`↩️ dropped the queued copy of ${id}: that run has already reported`, `↩️ 删除 ${id} 的排队副本：那次运行已经交了结果`));
    else continue;
    unlinkSync(queued);
    any = true;
  }
  return any;
}

/** Does this run still own its task? No once another run claimed it, even if that one has ended, or the owner closed the
 *  requeued copy: only the claim's holder may write a result. Call once, as the run ends: inside `locked`, after a pull, with the result written in the same section. */
function holdsClaim(meta: Record<string, string>, host: string): boolean {
  takeBack(host);
  runStarted.delete(meta.id); // from here a queued copy is a leftover, not a claim to restore
  const at = (d: string) => P("tasks", d, `${meta.id}.md`);
  const open = ["active", "inbox"].map(at).find(existsSync);
  if (open) {
    const { started, claimed_by = host } = readDoc(open).meta;
    if (started === meta.started && claimed_by === host) return true;
  } else if (!["waiting", "blocked", "done", "failed", "rejected"].map(at).some(existsSync)) return true; // nobody else has it
  journal(host, L(`↩️ ${meta.id}: dropped this run's result, another run owns the task now`, `↩️ ${meta.id}：本次运行的结果不采用，任务已由另一次运行接手`));
  return false;
}

/** Requeue tasks whose claiming host went silent (crash, sleep, network loss). */
export function reapStale(cfg: Cfg, host: string, ownOnly = false) {
  const alive = new Set(onlineHosts(cfg).map((h) => h.host));
  const seen = lastSeen();
  const graceMs = (cfg.fleet?.reap_after_minutes ?? 20) * 60_000;
  for (const p of list(P("tasks", "active"), /^T-.*\.md$/)) {
    const { meta, body } = readDoc(p);
    const own = meta.claimed_by === host;
    // own tasks not run by this process were orphaned by a crash/restart (we're alive, so no one else reaps them)
    if (own ? runningIds.has(meta.id) : ownOnly || alive.has(meta.claimed_by)) continue;
    // Another host is judged by its silence, not by the task's age: heartbeats go up every ~5 minutes, so one slow upload
    // makes a busy host look offline for a moment, and every task older than the grace was requeued while it still ran.
    if (Date.now() - Math.max(Date.parse(meta.started), own ? 0 : seen.get(meta.claimed_by) || 0) < graceMs) continue;
    // The task is queued again already (a failed claim or a stalled run put it back): this active copy is a stale
    // claim restored from the sync base. Drop it — requeueing would overwrite the queued copy's attempt and stall
    // counters, so the task could reset its retry budget forever (2026-11-25: 69 such lines in one day).
    if (own && existsSync(P("tasks", "inbox", `${meta.id}.md`))) {
      require("node:fs").unlinkSync(p);
      journal(host, `♻️ dropped the stale claim of ${meta.id} on ${host} (it is already queued again)`);
      continue;
    }
    writeDoc(P("tasks", "inbox", `${meta.id}.md`), { ...meta, claimed_by: undefined, requeued: now(),
      requeue_note: own
        ? `Requeued: no run of this task is alive on ${host} (crashed or restarted). Check for partial work (branch agent/${meta.id}-*).`
        : `Requeued: host ${meta.claimed_by} went offline mid-task. Check for partial work (branch agent/${meta.id}-*).` }, body);
    require("node:fs").unlinkSync(p);
    journal(host, own ? `♻️ requeued ${meta.id} (claimed by ${host}, but its run is gone)` : `♻️ requeued ${meta.id} (host ${meta.claimed_by} offline)`);
  }
}

/** How long a queued task may lack any capable machine before it is reported. A worker's heartbeat reaches the primary
 *  every ~5 minutes, so tags the owner just moved from one machine to another look missing for that long. */
const UNSERVABLE_MS = 10 * 60_000;

/** Note queued tasks with no eligible online worker. After the grace period, relax only planner-added host pins
 *  and only if a worker can meet the task's remaining requirements. A task no known machine can take, online or not, would
 *  wait forever: a lead task corrects it, once; if it is still impossible after that, the owner is told. */
export function noteUnservable(cfg: Cfg, host: string, tellOwner: (text: string) => unknown = (text) => notify(text, cfg, { kind: "notice" })) {
  const workers = onlineWorkers(cfg), known = knownWorkers();
  const impossible: Impossible[] = [];
  const graceMs = (cfg.fleet?.host_pin_wait_minutes ?? 20) * 60_000;
  for (const p of list(P("tasks", "inbox"), /^T-.*\.md$/)) {
    const { meta, body } = readDoc(p);
    const pins = relaxablePins(meta);
    const fixed = normalizeRequires(meta.requires); // a card edited by hand, or made before the spelling was known
    if (meta.requires && fixed !== meta.requires) {
      journal(host, `🏷 ${meta.id} requires ${meta.requires} → ${fixed}`);
      meta.requires = fixed;
      writeDoc(p, meta, body);
    }
    if (workers.some((h) => matches(meta, h.caps))) {
      if (meta.parked || meta.unservable_since) writeDoc(p, { ...meta, parked: undefined, unservable_since: undefined }, body);
      continue;
    }
    if (pins.length) {
      const since = Date.parse(meta.parked ?? meta.created ?? "") || Date.now();
      const requires = (meta.requires ?? "").split(",").map((r) => r.trim()).filter((r) => r && !pins.includes(r)).join(",");
      if (Date.now() - since >= graceMs && workers.some((h) => matches({ ...meta, requires }, h.caps))) {
        writeDoc(p, { ...meta, requires: requires || undefined, prefer: meta.prefer || pins.join(","), soft_pins: undefined, parked: undefined }, body);
        journal(host, L(`🔀 ${meta.id} no eligible worker at ${pins.join("+")} after ${Math.round(graceMs / 60_000)} minutes, relaxed planner pin`, `🔀 ${meta.id} 等待 ${Math.round(graceMs / 60_000)} 分钟后 ${pins.join("+")} 仍无法执行，解除规划软钉`));
        continue;
      }
    }
    const req = [meta.host !== "any" ? meta.host : "", meta.requires].filter(Boolean).join("+");
    if (req && !meta.parked) {
      // a laptop that comes and goes parks the same card again every few minutes: 193 such lines for 24 tasks in two days
      const told = meta.parked_noted === req;
      meta.parked = now();
      meta.parked_noted = req;
      writeDoc(p, meta, body);
      if (!told) journal(host, `🅿️ ${meta.id} parked until a worker can satisfy ${req}`);
    }
    const hard = (meta.requires ?? "").split(",").filter((r) => !pins.includes(r)).join(",");
    const why = whyUnservable({ ...meta, requires: hard }, known);
    if (!why || !meta.unservable_since) { // no reason: a machine that is offline or has just paused a tag can take it, a normal wait
      if (why || meta.unservable_since) writeDoc(p, { ...meta, unservable_since: why ? now() : undefined }, body);
      continue;
    }
    if (meta.unservable === req || Date.now() - Date.parse(meta.unservable_since) < UNSERVABLE_MS) continue;
    // the marker stays on the card, so the same tags are reported once even if a machine comes and goes
    writeDoc(p, { ...meta, unservable: req }, body);
    impossible.push({ id: meta.id!, title: meta.title!, why, again: !!meta.unservable });
  }
  reportUnservable(host, impossible, tellOwner);
}

type Impossible = { id: string; title: string; why: string; /** Reported before, with other tags. */ again: boolean };
function reportUnservable(host: string, tasks: Impossible[], tellOwner: (text: string) => unknown) {
  const lines = (ts: Impossible[]) => ts.map((t) => `- ${t.id} ${t.title}${L(": ", "：")}${t.why}`).join("\n");
  const first = tasks.filter((t) => !t.again), again = tasks.filter((t) => t.again);
  let fix = "";
  if (first.length) {
    const machines = knownWorkers().map((h) => `- ${h.host}: ${h.caps.join(",")}`).join("\n");
    fix = newTask(L(`Correct the machine tags of queued tasks no machine can take: ${first.map((t) => t.id).join(", ")}`, `改正没有机器能做的任务的机器标签：${first.map((t) => t.id).join("、")}`),
      `${L("These queued tasks can never start:", "这些排队的任务永远不会开始：")}
${lines(first)}

Machines that run tasks, online or not:
${machines}

For each task, edit \`requires\` in tasks/inbox/<id>.md so that one machine above has every tag.
- Read the task first. Do not drop or swap a tag when that changes what is measured or verified (a real phone is not an emulator, Windows is not the Mac) unless you write in the task body what changed and how its result must be labelled.
- If the work needs a device the fleet does not have, or a tag only the owner can give a machine in Settings → Machines, return needs_decision and name the device or tag. Never edit settings.json.
Done when each task above is running, can run on a listed machine, or waits on the owner's answer.`,
      { agent: "lead", priority: "high", source: "unservable" });
  }
  for (const t of tasks) journal(host, `🚫 ${t.id} ${L("cannot start", "无法开始")}${L(": ", "：")}${t.why}${t.again ? "" : ` → ${fix}`}`);
  if (again.length) void tellOwner(`${L("These tasks still cannot start after their machine tags were changed:", "这些任务改过机器标签后，仍然没有机器能做：")}\n${lines(again)}\n${
    L("Add the missing tag to a machine that can do them in Settings → Machines, or close them.", "请在「设置 → 机器」给能做的机器补上标签，或者关闭这些任务。")}`);
}

let running = 0;
/** Set when the daemon is asked to stop or restart: running agents finish first instead of being killed and redone. */
let draining = false;
/** A new version is being tested while tasks run: start no benchmark beside its test suite. */
let updating = false;
const RESTART_FLAG = () => P("..", "restart-requested");
/** Follow-up work a finished task still owes (retry bookkeeping etc.): drain waits for it too. */
const inflight = new Set<Promise<unknown>>();
const track = <T,>(p: Promise<T>) => { inflight.add(p); void p.finally(() => inflight.delete(p)).catch(() => {}); return p; };
const LAST_RESTART = () => P("logs", "last-restart");
/** At most one voluntary restart (self-update, `hub restart`) per hour unless forced; signals are never throttled. */
export function restartAllowed(force = false, file = LAST_RESTART(), t = Date.now(), minGapMs = 60 * 60_000): boolean {
  if (force) return true;
  try { return t - Date.parse(readFileSync(file, "utf8").trim()) >= minGapMs; } catch { return true; }
}
const LAST_UPDATE_CHECK = () => P("logs", "last-update-check");
/** Whether to look for new framework code now. An idle host looks every `everyMs`. A host that is never idle used to
 *  never look at all (huacnlee-omarchy-lb, 2026-12-23: 10 hours and 12 commits behind): after `busyMs` without a check
 *  it looks anyway, and a new version then lets the running work finish and starts nothing new until the restart.
 *  `last` survives a restart, so a daemon that keeps being restarted under load gets there too.
 *  `bench`: a benchmark task is running here. It postpones the check, but not for good: a Mac with benchmark tasks around
 *  the clock never looked, and kept losing its runs to a bug whose fix was 18 hours old (T-17474, 2026-12-27). */
export function updateDue(o: { running: number; last: number; everyMs: number; busyMs: number; bench?: boolean; now?: number }): boolean {
  const wait = o.running > 0 ? Math.max(o.busyMs, o.everyMs) : o.everyMs;
  return (o.now ?? Date.now()) - o.last > (o.bench ? 2 * wait : wait);
}
const noteUpdateCheck = () => { try { mkdirSync(P("logs"), { recursive: true }); writeFileSync(LAST_UPDATE_CHECK(), now()); } catch {} };
const lastUpdateCheck = (): number => { try { return Date.parse(readFileSync(LAST_UPDATE_CHECK(), "utf8").trim()) || 0; } catch { return 0; } };
async function drainAndExit(why: string, host: string) {
  if (draining) return;
  draining = true;
  if (running) console.log(`${why}: waiting for ${running} running task(s) to finish`);
  // `running` covers each task from claim until its agent process exited and its result was committed
  while (running > 0 || inflight.size > 0) { await Bun.sleep(3000); await Promise.allSettled([...inflight]); }
  try {
    mkdirSync(P("logs"), { recursive: true });
    writeFileSync(LAST_RESTART(), new Date().toISOString());
    const u = updateState();
    if (u?.state === "waiting") setUpdateState({ at: u.at, state: "restarting", from: u.from });
    await locked(async () => {
      await _pull();
      if (u?.state === "waiting") heartbeat(loadConfig(), running, sample(loadConfig()));
      journal(host, `🔄 daemon ${why}: all running work finished, exiting`);
      await _commitPush(`[${host}] ${why}`, { force: true });
    });
  } catch {}
  // cover the gap until the service manager has started the next daemon and it holds its own block
  bridgeRestart();
  process.exit(0);
}

const UPDATE_DONE = () => P("..", "update-handled");
/** The owner's "update every machine": once per request, now (not at the hourly check), running work finishing
 *  first. The cloud deployment host redeploys the Worker and the web app even when its code was already current. */
async function ownerUpdate(c: Cfg, host: string) {
  let at = "";
  try { at = JSON.parse(readFileSync(UPDATE_REQUEST(), "utf8")).at ?? ""; } catch { return; }
  let done = "";
  try { done = readFileSync(UPDATE_DONE(), "utf8").trim(); } catch {}
  if (!at || at <= done) return;
  writeFileSync(UPDATE_DONE(), at);
  const from = runningRev().rev;
  const before = from?.slice(0, 7) ?? "?";
  // each step goes out in the heartbeat at once, so the owner watches it in Settings › 版本
  const report = async (state: UpdateState["state"], detail?: string) => {
    setUpdateState({ at, state, detail, from });
    await locked(async () => { await _pull(); heartbeat(c, running, sample(c)); await _commitPush(`[${host}] update: ${state}`, { force: true }); }).catch(() => {});
  };
  await report("updating", L("Pulling and testing the new code", "拉取并测试新代码"));
  const updated = await selfUpdate({ force: true, deploy: true }).catch(() => false);
  if (updated) {
    journal(host, `⬆️ updated on the owner's request (was ${before}); restarting${running ? ` after ${running} running task(s)` : ""}`);
    await report(running ? "waiting" : "restarting", running ? L(`Restarting after ${running} running task(s) finish`, `等 ${running} 个任务跑完后重启`) : undefined);
    void drainAndExit("self-update", host);
    return;
  }
  const now7 = (Bun.spawnSync(["git", "-C", CODE, "rev-parse", "--short", "HEAD"], { stdout: "pipe" }).stdout.toString().trim()) || before;
  const stale = now7 !== before; // the code moved but this process could not take it (failing tests, git error)
  if (isCloudDeployHost(c, host) && c.cloud?.url) {
    await report("deploying", L("Redeploying", "重新发布线上"));
    const cloud = await import("./cloud");
    const err = await cloud.cloudDeploy(c).then((u) => (u ? "" : cloud.lastDeployError || "unknown"), (e) => String(e));
    journal(host, `⬆️ already at ${now7}; ${err ? `redeploying the Worker failed: ${err.replace(/\s+/g, " ").slice(-300)}` : "redeployed the Worker and the web app"}`);
    await report(err ? "failed" : "current", err ? L(`Code is current, redeploy failed: ${err.replace(/\s+/g, " ").slice(0, 120)}`, `代码已是最新，重新发布线上失败：${err.replace(/\s+/g, " ").slice(0, 120)}`) : L("Redeployed", "已重新发布线上"));
  } else {
    journal(host, stale ? `⬆️ not updated (still running ${before}; failing tests or a git error)` : `⬆️ already at ${now7}`);
    await report(stale ? "failed" : "current", stale ? L("Local changes or failing tests, still running the old code", "有本地改动或测试没通过，仍在运行旧代码") : undefined);
  }
}

/** What a failed run blames. No keyword matching for the task itself: when the agent could not even report a
 *  result, the medic (AI) decides whether the tooling broke. A network the model API refuses is the exception —
 *  no medic run can repair the owner's VPN, and every medic run sent to look at it dies of the same 403. */
export function failureKind(summary: string, out: string): "network" | "gateway" | "killed" | "tooling" | "task" {
  if (networkBlocked(out)) return "network";
  if (!/agent returned no result block/.test(summary)) return "task";
  if (out.includes(`${KILLED}\n[exit 137]`)) return "killed";
  // The model API or its gateway answered 5xx ("a server-side issue, usually temporary", "No available accounts"):
  // nothing on this machine is broken, and a medic sent to look at it hits the same outage. Just retry.
  // The same goes for a connection to the API that dropped mid-run ("Connection dropped (ECONNRESET)").
  const tail = out.slice(-4000);
  if (/API Error: (?:5\d\d\b|Connection dropped\b)/.test(tail) && classify(tail) === null) return "gateway";
  return "tooling";
}

/** A good report doesn't forward raw errors. Retry, call the medic for tooling problems, and only after that
 *  tell the owner — in one plain sentence, and only for work the owner actually cares about. */
async function handleFailure(meta: Record<string, string>, body: string, summary: string, out: string, cfg: Cfg, host: string, brief?: Brief) {
  const attempt = Number(meta.attempt ?? 1);
  const kind = failureKind(summary, out);
  const blocked = kind === "network";
  const tooling = kind === "tooling";
  if (blocked) void reportNetworkBlock(cfg, host);
  if (tooling) void medic(`Agent run for ${meta.id} on ${host} ended without a result. Decide whether the tooling (CLI, auth, environment) is at fault and fix it; ignore it if the task itself failed:\n${out.slice(-2500)}`,
    cfg, { auto: true, kind: `tool-${meta.cli_used ?? "agent"}` });
  // Being killed for memory says nothing about the task: up to three such runs do not use up its attempts
  const kills = Number(meta.killed_runs ?? 0) + (kind === "killed" ? 1 : 0);
  const free = kind === "killed" && kills <= 3;
  if (free || attempt < (cfg.fleet?.max_attempts ?? 2)) {
    await locked(async () => {
      await _pull();
      const f = P("tasks", "failed", `${meta.id}.md`);
      if (!existsSync(f)) return; // the owner reopened or closed it meanwhile: writing the retry would drop what they said
      // a message pushed from another host just before the result: sync kept that copy of the claim beside the failed one
      const claim = P("tasks", "active", `${meta.id}.md`);
      const kept = existsSync(claim) ? readDoc(claim) : null;
      if (kept && kept.meta.started !== meta.started) return; // another run has it
      if (kept) unlinkSync(claim);
      unlinkSync(f);
      writeDoc(P("tasks", "inbox", `${meta.id}.md`), { ...meta, gate_override: (kept?.meta ?? meta).gate_override, claimed_by: undefined, status: undefined,
        ...(free
          ? { killed_runs: String(kills), requeue_note: `The last run on ${host} was killed, most likely because the machine ran out of memory. Check for partial work, and build and test with fewer parallel jobs.` }
          : { attempt: String(attempt + 1) }) },
        free ? (kept?.body ?? body) : `${kept?.body ?? body}\n\n> Attempt ${attempt} failed: ${summary.slice(0, 300)}. Try a different approach.\n`);
      if (free) journal(host, `↻ ${meta.id} queued again: its run was killed, most likely for memory (${kills} of 3)`);
      else journal(host, `↻ ${meta.id} retry ${attempt + 1} (${blocked ? "network refused by the model API" : kind === "gateway" ? "model API outage" : tooling ? "tooling issue → medic" : kind === "killed" ? "killed again" : "task failure"})`);
      await _commitPush(`[${host}] retry ${meta.id}`);
    });
    return;
  }
  const ownerCares = meta.origin === "owner" || /^owner/.test(meta.source ?? "") || meta.priority === "urgent" || answersFollowUp(body);
  if ((!ownerCares && !brief) || cfg.notify?.on_failure === false) return; // routine/internal work: journal only; architect reviews failures
  const reason = summary.split("\n")[0].replace(/\s+/g, " ").slice(0, 140);
  await notify(L(`Could not finish "${meta.title}": ${reason}. Tell me if you want a different approach.`, `没能完成「${meta.title}」：${reason}。我会在日报里跟进；需要换个做法可以直接告诉我。`), cfg,
    { kind: "notice", ref: meta.id, from: `${agentName(meta.agent || "lead")}@${host}`, brief });
}
const GH_HEAVY = new Set(["dispatcher", "reviewer", "ops-watcher", "oss-triage", "release-manager"]);

/** Parent tasks waiting on delegated children: when every child is finished, requeue the parent to consolidate. */
export function wakeParents(host: string, ready = new Set<string>()) {
  let newest: ReturnType<typeof newestParkedCopies> | undefined;
  for (const p of list(P("tasks", "waiting"), /^T-.*\.md$/)) {
    const { meta, body } = readDoc(p);
    if (meta.wait_kind === "human" && !meta.wake_at) { // waits on a person: only an event wakes it, never the clock
      if (!ready.has(meta.id)) continue;
    }
    if (meta.wake_at || meta.wait_kind) { // parked on something slow: back to the queue once the time is up, or as soon as its check changes
      if (meta.wake_at && Date.parse(meta.wake_at) > Date.now() && !ready.has(meta.id)) continue;
      // A CI wait with a wait_check is watched by the daemon for free; waking an agent only to see "still pending" burns a
      // slot and a wake. Until its check changes, the timer is just a fallback (CHECKED_FALLBACK_MIN after parking).
      if (!ready.has(meta.id) && meta.wait_check && meta.wait_kind !== "human") {
        const fallback = (Date.parse(meta.parked_at || meta.waiting_since || "") || 0) + CHECKED_FALLBACK_MIN * 60_000;
        if (fallback > Date.now()) { writeDoc(p, { ...meta, wake_at: new Date(fallback).toISOString() }, body); continue; }
      }
      // copies of one routine parked on the same thing would all repeat the same pass: only the newest wakes
      const newer = newerParkedCopy(meta, newest ??= newestParkedCopies());
      if (newer) {
        // the older copy may be the one whose check just changed: the newer one inherits that, or a human wait never wakes
        if (ready.has(meta.id)) { ready.add(newer); markWaitsReady(new Set([newer])); }
        retireParkedCopy(p, newer);
        journal(host, L(`⏰ ${meta.id} retired: ${newer} waits on the same ${meta.waiting_on}`, `⏰ ${meta.id} 已退役：${newer} 在等同一件事 ${meta.waiting_on}`));
        continue;
      }
      // Only wakes in a row without progress count toward parking it as blocked; a changed wait_check is progress and starts over.
      const wakes = ready.has(meta.id) ? 0 : Number(meta.wakes ?? 0) + 1;
      if (tooManyWakes(wakes)) { // cycling without progress: stop waking it, tell the owner once what blocks it
        writeDoc(P("tasks", "blocked", `${meta.id}.md`), { ...meta, wake_at: undefined, wakes: String(wakes), status: "blocked", stuck_notified: "yes" },
          `${body}\nBlocked after ${wakes} wake-ups, still waiting on: ${meta.waiting_on ?? "?"}\n`);
        unlinkSync(p);
        journal(host, L(`🧱 ${meta.id} still not ready after ${wakes} wakes, now blocked: ${meta.waiting_on ?? "?"}`, `🧱 ${meta.id} 唤醒 ${wakes} 次仍未就绪，转为 blocked：${meta.waiting_on ?? "?"}`));
        if (!meta.stuck_notified) void notify(L(`${meta.id} is stuck: ${meta.waiting_on ?? "?"} (woken ${wakes} times, no more automatic retries)`, `${meta.id} 卡住了：${meta.waiting_on ?? "?"}（已唤醒 ${wakes} 次，不再自动重试）`), loadConfig(), { kind: "notice", ref: meta.id });
        continue;
      }
      writeDoc(P("tasks", "inbox", `${meta.id}.md`), { ...meta, wake_at: undefined, wait_kind: undefined, wait_ready: undefined, status: undefined, claimed_by: undefined, resumed: "yes", wakes: String(wakes) },
        `${body}\nResumed after waiting on: ${meta.waiting_on ?? "?"}. Check it now; if still not ready, return "waiting" again.\n`);
      unlinkSync(p);
      journal(host, L(`⏰ ${meta.id} wait over, requeued to check`, `⏰ ${meta.id} 等待结束，重新排队检查`));
      continue;
    }
    const kids = (meta.children ?? "").split(",").filter(Boolean);
    const where = (id: string) => ["done", "failed", "rejected"].find((f) => existsSync(P("tasks", f, `${id}.md`)));
    // parents parked as `held` before the #545 experiment was removed still report after 12 hours if a device check never runs
    const overdue = meta.held === "yes" && Date.now() - (Date.parse(meta.finished ?? "") || Date.now()) > 12 * 3600_000;
    if (!kids.every(where) && !overdue) continue;
    const results = kids.map((id) => {
      const f = where(id);
      if (!f) return `### ${id} — ${L("not run yet: report this check as still open", "仍未运行：按尚未验证报告")}`;
      const k = readDoc(P("tasks", f, `${id}.md`));
      const last = withoutDropped(k.body.split("## Run ").pop() ?? "");
      return `### ${id} [${k.meta.agent}] ${k.meta.title} — ${f}\n${last.slice(-1500)}`;
    }).join("\n\n");
    writeDoc(P("tasks", "inbox", `${meta.id}.md`), { ...meta, children: undefined, held: undefined, status: undefined, claimed_by: undefined, consolidating: "yes", priority: "high" },
      `${body}\n\n## Results from delegated subtasks\n${results}\n\nConsolidate these into the final outcome for the owner: return "done" with a crisp result summary (+attachments), or "needs_decision" with options if the owner must choose. Do not delegate again unless something essential is missing.\n`);
    unlinkSync(p);
    journal(host, `🧩 ${meta.id} subtasks finished → consolidating`);
  }
}
const runningIds = new Set<string>();
/** The claim time of each run alive here: tells its claim from another host's claim of the same task. */
const runStarted = new Map<string, string>();

/** Waits with a wait_check: the daemon runs it itself (no agent) with backoff 5 → 10 → 20 → 40 minutes; once its exit
 * code differs from the first run, the wait is over. Human waits are checked too: that is how an event (PR merged) wakes them. */
const waitChecks = new Map<string, { cmd: string; next: number; n: number }>();
/** The host that parked a wait (it ran there), from the host_caps it recorded. */
export const waitHost = (meta: Record<string, string | undefined>) => (meta.host_caps ?? "").split(",").find((c) => c.startsWith("host:"))?.slice(5);
/** Which host runs a wait's check: the host that parked it always does (its local paths, Xcode, files only exist there);
 * the primary runs every other check it can run itself. A non-primary host marks its finished waits wait_ready for the primary. */
export function runsCheckHere(meta: Record<string, string | undefined>, host?: string, primary = true, primaryOs = process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux"): boolean {
  const owner = waitHost(meta);
  if (host && owner === host) return true;
  return primary && !checkUnrunnable(meta.wait_check, primaryOs);
}
/** Non-primary hosts hand a finished wait to the primary through the synced task file. */
function markWaitsReady(ids: Set<string>) {
  for (const id of ids) {
    const p = P("tasks", "waiting", `${id}.md`);
    if (!existsSync(p)) continue;
    const { meta, body } = readDoc(p);
    if (meta.wait_ready !== "yes") writeDoc(p, { ...meta, wait_ready: "yes" }, body);
  }
}
/** Run a wait_check once: its exit code, or undefined when it timed out. */
export async function runWaitCheck(cmd: string, timeoutMs = 60_000, id?: string): Promise<number | undefined> {
  // Non-login: the service already carries the user's PATH, and sourcing their profile can cost seconds (conda, etc.).
  const proc = Bun.spawn([shellBash(), "-c", cmd], { stdout: "ignore", stderr: "ignore", cwd: homedir(),
    env: { ...process.env, ...(id ? taskTmpEnv(id) : {}) } }); // `$TMPDIR` means what it meant to the agent that wrote the check
  const timer = setTimeout(() => proc.kill(), timeoutMs);
  const code = await proc.exited;
  clearTimeout(timer);
  return proc.signalCode ? undefined : code;
}
/** The baseline a parked wait is compared against, taken when it parks: the agent has just seen the condition unmet.
 * Taking it at the daemon's first check instead lost a wait whose condition came true in between: T-11872 parked at
 * 16:10:47 on `test -f …/done/T-11867.md`, T-11867 finished at 16:11:25, the first check recorded 0 as the baseline,
 * and the check never "changed" again (T-J0186, 2026-11-29). Undefined (timed out) leaves it to the first check. */
export async function parkedWaitBase(cmd: string | undefined, timeoutMs = 20_000, id?: string): Promise<string | undefined> {
  if (!cmd) return undefined;
  const code = await runWaitCheck(cmd, timeoutMs, id);
  return code === undefined ? undefined : `${code} ${cmd}`;
}
export async function checkWaits(now = Date.now(), everyMs?: number, host?: string, primary = true): Promise<Set<string>> {
  const ready = new Set<string>();
  const due: [string, string, string][] = [];
  const waiting = new Set<string>();
  for (const p of list(P("tasks", "waiting"), /^T-.*\.md$/)) {
    const { meta } = readDoc(p);
    if (meta.wait_ready === "yes") { ready.add(meta.id); continue; } // another host saw its check change
    if (!(meta.wake_at || meta.wait_kind) || !meta.wait_check) continue;
    if (host !== undefined && !runsCheckHere(meta, host, primary)) continue;
    waiting.add(meta.id);
    const c = waitChecks.get(meta.id);
    if (c && c.cmd === meta.wait_check && c.next > now) continue;
    due.push([meta.id, meta.wait_check, p]);
  }
  await Promise.all(due.map(async ([id, cmd, path]) => {
    const code = await runWaitCheck(cmd, undefined, id);
    if (code === undefined) return; // timed out: no answer this round
    const prev = waitChecks.get(id);
    const same = prev && prev.cmd === cmd;
    const n = same ? prev.n + 1 : 0;
    // The baseline lives in the task file only: parking writes it (parkedWaitBase), so neither a daemon restart nor an
    // in-memory baseline left from an earlier park of the same check can stand in for it.
    const doc = existsSync(path) ? readDoc(path) : undefined;
    const saved = doc?.meta.wait_check_base?.match(/^(-?\d+) ([\s\S]*)$/);
    const base = saved && saved[2] === cmd ? Number(saved[1]) : undefined;
    if (base === undefined && doc) writeDoc(path, { ...doc.meta, wait_check_base: `${code} ${cmd}` }, doc.body);
    waitChecks.set(id, { cmd, next: now + (everyMs ?? backoffMinutes(n) * 60_000), n });
    // 127 on a host that did not park the wait: it lacks the command, which says nothing about the wait
    if (base !== undefined && code !== base && !(code === 127 && waitHost(doc!.meta) !== host)) {
      ready.add(id); waitChecks.delete(id);
    }
  }));
  for (const id of waitChecks.keys()) if (!waiting.has(id)) waitChecks.delete(id);
  return ready;
}

// ------------------------------------------------------------------ idle → ask owner with a concrete menu
const inQuietHours = (cfg: Cfg) => {
  const q = cfg.idle?.quiet_hours as string | undefined; // "23:00-08:30"
  if (!q) return false;
  const [a, b] = q.split("-");
  const cur = new Date().toTimeString().slice(0, 5);
  return a < b ? cur >= a && cur < b : cur >= a || cur < b;
};

/** Did this task end in a decision card (open or already answered)? Decision cards carry the id of the task that raised them. */
const raisedDecision = (taskId: string) =>
  ["open", "closed"].some((dir) => list(P("decisions", dir)).some((p) => readDoc(p).meta.task === taskId));

/** Work the owner asked for (chat, CLI, follow-ups of a menu they picked from): proof they are around again. */
const ownerAsked = (m: Record<string, string>) => m.origin === "owner" || /^owner/.test(m.source ?? "");

export function maybeProposeNext(cfg: Cfg, host: string, state: Record<string, string>) {
  if (cfg.idle?.enabled === false || inQuietHours(cfg)) return;
  const queued = ["inbox", "active"].flatMap((f) => list(P("tasks", f), /^T-.*\.md$/))
    .map((p) => readDoc(p).meta).filter((m) => !m.parked);
  if (queued.length || running > 0) {
    delete state.idle_since;
    // The owner is back (sent work, or picked items from a card): the next menu needs no extra back-off.
    if (queued.some(ownerAsked)) delete state.idle_empty;
    return;
  }
  state.idle_since ??= new Date().toISOString();
  const idleMin = (Date.now() - Date.parse(state.idle_since)) / 60_000;
  if (idleMin < (cfg.idle?.after_minutes ?? 20)) return;
  // A channel nobody reads stays quiet: with this many cards already unanswered, one more menu is one more unread line.
  // Off by default (0); a fleet turns it on with [idle] max_open_cards = N. 2026-11-23: four open cards, none answered
  // in seven days, and the idle menu kept adding one every few hours.
  const maxOpen = cfg.idle?.max_open_cards ?? 0;
  if (maxOpen > 0 && list(P("decisions", "open"), /^[DP]-.*\.md$/).length >= maxOpen) return;
  // Re-offer after the latest unanswered menu's cooldown, regardless of filename order.
  const pendingMenu = list(P("decisions", "open")).map((p) => readDoc(p).meta)
    .filter((m) => m.kind === "menu")
    .sort((a, b) => Date.parse(b.created) - Date.parse(a.created))[0];
  const cooldown = (cfg.idle?.cooldown_minutes ?? 180) * 60_000;
  if (pendingMenu && Date.now() - Date.parse(pendingMenu.created) < cooldown) return;
  const sinceLast = state.last_menu ? Date.now() - Date.parse(state.last_menu) : Infinity;
  if (sinceLast < 15 * 60_000) return;
  // The cooldown above only covers a menu card that is still open. A run that found nothing worth asking raises no card,
  // so without this the next run fires every 15 minutes, each one a full model run that again answers "nothing new".
  // Each further empty run in a row doubles the wait (cooldown, 2x, 4x, then at most daily) until the owner is back:
  // over a quiet weekend a fixed cooldown still meant ~5 full model runs a day that all answered "nothing new".
  const empty = !!state.last_idle_task && !raisedDecision(state.last_idle_task);
  const streak = Number(state.idle_empty ?? 0) || 0;
  const day = 24 * 60 * 60_000;
  if (empty && sinceLast < Math.min(cooldown * 2 ** streak, Math.max(cooldown, day))) return;
  if (cfg.idle?.mode === "explore") {
    // Owner 2026-11-25 (T-11170): an idle fleet finds its own work. The planner picks the next items from the team OKR
    // (memory/okr.md) and dispatches them as followups instead of asking the owner to choose from a menu.
    const agent = (cfg.idle?.agent as string | undefined) ?? "planner";
    const id = newTask("Plan and dispatch self-driven work (fleet idle)", `The fleet has been idle for ${Math.round(idleMin)} minutes.
Follow your profile: read memory/okr.md, memory/focus.md and the open work of each channel, pick the 1-4 highest-value items
that need no owner decision, and return them as followups (each with goal, acceptance criteria and evidence to bring back).
Do not send a menu. If nothing qualifies, return done with one line saying why.`,
      { agent, priority: "normal", source: "idle", extra: { kind: "explore" } });
    state.last_menu = new Date().toISOString();
    state.last_idle_task = id;
    // An explore run hands out followups rather than raising a card, so "no card" is not "nothing found": keep its old
    // fixed cooldown instead of growing the back-off.
    state.idle_empty = "0";
    journal(host, `💤 fleet idle ${Math.round(idleMin)}m → ${id} ${agent} planning self-driven work`);
    return;
  }
  const id = newTask("Propose next actions (fleet idle)", `The fleet has been idle for ${Math.round(idleMin)} minutes.
Build the owner's next-action menu per your profile. Return needs_decision only for candidates with new evidence or a prepared result that changes the owner's decision. If none qualify, return done with a brief no-change summary and no question, options, or followups; leave pending decisions unanswered.${pendingMenu ? `\nAn earlier menu ${pendingMenu.id} is still unanswered — assess what changed before offering a refresh.` : ""}`,
    { agent: "chief-of-staff", priority: "high", source: "idle", extra: { kind: "menu" } });
  state.last_menu = new Date().toISOString();
  state.last_idle_task = id;
  state.idle_empty = String(empty ? streak + 1 : 0);
  journal(host, `💤 fleet idle ${Math.round(idleMin)}m → ${id} chief-of-staff drafting a next-steps menu`);
}

/** This machine's copies of images (served media, downloaded attachments) go after `media_days`, checked hourly. */
let mediaPruned = 0;
function pruneMediaHourly(cfg: Cfg) {
  if (Date.now() - mediaPruned < 3_600_000) return;
  mediaPruned = Date.now();
  try {
    const n = pruneMedia(mediaDays(cfg));
    if (n) console.log(`media: removed ${n} older than ${mediaDays(cfg)} days`);
  } catch (e) { console.error(`media prune: ${e}`); }
}

/** Stall supervisor (T-0728): every [supervisor] every_minutes (30) chase waiting/blocked tasks like a team lead. */
let lastSupervise = 0;
/** Cards the last pass withdrew, told to the chat after the commit: another host's answer can still win it. */
const withdrawnCards: Withdrawn[] = [];
function maybeSupervise(cfg: Cfg, host: string) {
  if (cfg.supervisor?.enabled === false) return;
  const every = (cfg.supervisor?.every_minutes ?? 30) * 60_000;
  if (Date.now() - lastSupervise < every) return;
  lastSupervise = Date.now();
  try { supervise(cfg, host, undefined, undefined, undefined, withdrawnCards); } catch (e) { journal(host, `💥 supervisor: ${e}`); }
}

export async function tick(cfg: Cfg, background = false) {
  const host = hostName(cfg);
  // first thing: a measurement whose process died (or overran) must not leave the other agents paused (backend/src/bench.ts)
  const resumed = recoverLease();
  if (resumed.length) journal(host, L(`▶ resumed ${resumed.length} process(es) a dead benchmark left paused`, `▶ 已恢复已退出的基准测量暂停的 ${resumed.length} 个进程`));
  const primary = isPrimary(cfg, host);
  // Every host runs the checks of waits it parked (local files, Xcode); the primary also runs the rest.
  const ready = await checkWaits(Date.now(), undefined, host, primary).catch(() => new Set<string>());
  await locked(async () => {
    const synced = await _pull();
    try { writeRules(); } catch (e) { console.error(`rules.md: ${e}`); }
    heartbeat(cfg, running, sample(cfg));
    warnClockSkew(host);
    const back = takeBack(host);
    if (primary) {
      runRoutines(cfg, host, primary);
      try { const id = maybeCompactMemory(host); if (id) journal(host, `🗜 memory over budget → ${id} compaction`); } catch (e) { journal(host, `💥 memory compaction: ${e}`); }
      reapStale(cfg, host, !synced); // without a sync every other host looks silent: judge only our own
      wakeParents(host, ready);
      maybeSupervise(cfg, host);
      await proposeBatch(cfg, host);
      noteUnservable(cfg, host);
    } else {
      reapStale(cfg, host, true);
      markWaitsReady(ready); // the primary wakes them on its next tick
    }
    await _commitPush(`[${host}] tick`, { force: back }); // with the heartbeat, or the primary requeues them again
  });
  for (const { id, reason } of withdrawnCards.splice(0)) if (isWithdrawn(id)) void track(tellWithdrawn(id, reason, cfg));
  pruneMediaHourly(cfg);
  await retryLogins(cfg);
  if (primary || pendingLoginIds().size) await handleReplies(cfg, host);
  if (primary) await planInbox(cfg, host);
  if (primary) {
    const toRoute = [...pendingRoute.splice(0), ...list(P("decisions", "open")).map((p) => readDoc(p).meta)
      .filter((m) => !m.held && m.kind !== "proposals").map((m) => m.id)];
    for (const id of new Set(toRoute)) {
      if (!require("node:fs").existsSync(P("decisions", "open", `${id}.md`))) continue;
      await locked(async () => { await _pull(); await routeDecision(id, cfg, host); await _commitPush(`[${host}] route ${id}`); });
    }
  }
  // resource governor: disk first, then adaptive parallelism
  const busyRepos = new Set(list(P("tasks", "active"), /^T-.*\.md$/).map((p) => readDoc(p).meta)
    .filter((m) => m.claimed_by === host && m.repo).map((m) => resolve(m.repo.replace(/^~/, homedir()))));
  await ensureDisk(cfg, host, busyRepos, (t) => notify(t, cfg));
  const open = openTaskIds();
  void reapTaskTmp((id) => open.has(id) || runningIds.has(id)); // a run being parked is in no folder for a moment
  // shared Claude keys decide which accounts the picker sees; a 15-minute-old set is fine for picking (processTask
  // refreshes it before running), so an idle tick costs no extra request
  const queuedNow = list(P("tasks", "inbox"), /^T-.*\.md$/).length;
  if (queuedNow) await sharedSecrets(cfg, fetch, 15 * 60_000).catch(() => {});
  const jobs: Promise<void>[] = [];
  const tried = new Set<string>(); // ids whose claim failed this tick: the next pick skips them
  let failedClaims = 0;
  const queued = queuedNow;
  const coordinatorOnly = workerDisabled(cfg);
  let stall = ""; // why this tick started nothing, for the journal below
  for (;;) {
    if (draining || coordinatorOnly) break; // stopping or coordinator-only host: start nothing new
    const s = sample(cfg);
    const max = allowedParallel(s, cfg, running);
    if (running >= max) { stall = `${L("resources", "资源")}: ${running} running, ${max} allowed (mem free ${s.memFreePct}%, disk ${s.diskFreeGB}GB, load ${s.load1}/${s.cores})`; break; }
    if (!pickAccount(cfg, ["claude", "codex"].filter((c) => Bun.which(c)))) { stall = L("no usable AI account", "没有可用的 AI 账户"); break; }
    if ((await githubStarved(cfg)).starved && list(P("tasks", "inbox"), /^T-.*\.md$/).every((p) => GH_HEAVY.has(readDoc(p).meta.agent))) { stall = L("GitHub quota too low for these agents", "GitHub 配额过低，跑不了这些 agent"); break; }
    const excl = running > 0 ? exclusiveRunning(host, runningIds) : null;
    if (excl) { stall = L(`exclusive task ${excl} running`, `独占任务 ${excl} 运行中`); break; }
    const lease = leaseHeld();
    if (lease) { stall = L(`a benchmark is measuring (pid ${lease.pid})`, `基准测量进行中（pid ${lease.pid}）`); break; }
    // the account check depends only on the task's CLIs and member policy: ask once per kind, not per queued task
    // (on macOS a parked subscription's check starts a `security` process)
    const startable = new Map<string, boolean>();
    const canStart = (m: Record<string, string>) => {
      const k = JSON.stringify([allowedClis(m, cfg), cliPolicy(m, cfg)]);
      if (!startable.has(k)) startable.set(k, !!taskAccount(cfg, m));
      return startable.get(k)!;
    };
    const benchBusy = updating || (running > 0 && !!benchRunning(host, runningIds));
    // a task still running here can be queued again by a host that thinks this one is offline: never start it twice
    // An excluded exclusive task waits until the tasks started after it finish; its claim just failed anyway.
    const untried = (m: Record<string, string>) => !tried.has(m.id);
    const t = pickTask(cfg, pressureOf(s), canRunHeavy(s, cfg, running), running, (m) => !runningIds.has(m.id) && untried(m) && (wake?.mayStart(m) ?? true) && canStart(m), benchBusy);
    if (!t && tried.size) break; // keep the "could not claim" stall below
    if (!t && wake?.justWoke()) { stall = L("this machine has just woken from sleep; it starts queued tasks once it stays awake", "本机刚从睡眠中醒来，保持清醒后才启动排队的任务"); break; }
    if (!t && running === 0 && pickTask(cfg, pressureOf(s), canRunHeavy(s, cfg, running), running)) { stall = L("no usable AI account for the queued tasks' CLIs", "排队任务允许的 CLI 在本机都没有可用账户"); break; }
    if (!t) { stall = running > 0 ? L("no queued task this host can run now (an exclusive task may be waiting for this host to drain)", "队列里没有本机现在能跑的任务（可能有独占任务在等本机空闲）") : L("no queued task this host can run now", "队列里没有本机现在能跑的任务"); break; }
    const active = await claim(t, host);
    if (!active) {
      // One task that cannot be claimed must not hold up the rest of the queue. When the Hub itself is failing every
      // claim fails, so stop after two to keep the request count of such a tick where it was.
      tried.add(basename(t, ".md"));
      stall = L(`could not claim ${[...tried].join(", ")}`, `无法领取 ${[...tried].join("、")}`);
      if (++failedClaims >= 2) break; // counted apart from tried: a file named apart from its id is picked again
      continue;
    }
    running++;
    const tid = basename(active, ".md");
    runningIds.add(tid);
    const job = processTask(active, cfg, host)
      .catch((e) => { console.error(e); journal(host, `💥 worker crashed on ${active}: ${e}`); })
      .finally(() => { running--; runningIds.delete(tid); runStarted.delete(tid); cancelled.delete(tid); });
    jobs.push(job);
  }
  // A fleet that holds work and starts none must leave a trace: on 2026-11-24 four tasks waited 10 h while every tick
  // started nothing and the journal recorded only routine skips, so the blocking gate took a manual dig to identify.
  if (!jobs.length && !draining && (running === 0 || /\b0 allowed\b|\b0 个名额\b/.test(stall))) noteStall(host, stall, queued);
  if (!background) await Promise.all(jobs);
}

/** The gate a stall belongs to, with live figures blanked. The resource line embeds mem/disk/load, which change every
 *  tick, so comparing the full text throttled nothing: on 2026-12-02/03 a disk below the hard floor wrote 630 of 832
 *  journal lines as the same "none started" line. Pure, so it is testable. */
export function stallKey(stall: string): string {
  return stall.replace(/[-+]?\d+(?:\.\d+)?/g, "#");
}

/** Sleep of this host, for what a machine that has just woken should not start (backend/src/stall.ts). Only the daemon keeps it. */
let wake: WakeWatch | undefined;

/** Journal a tick that started nothing while tasks wait, at most once an hour per reason (T-2406). */
let lastStall = "", lastStallAt = 0;
function noteStall(host: string, stall: string, queued: number) {
  if (!stall || !queued) return;
  const now = Date.now();
  const key = stallKey(stall);
  if (key === lastStall && now - lastStallAt < 3_600_000) return;
  lastStall = key; lastStallAt = now;
  journal(host, L(`⏸ ${queued} task(s) queued, none started: ${stall}`, `⏸ ${queued} 个任务在排队，一个都没启动：${stall}`));
}

/** AI placement for new tasks: which host capabilities a task needs (e.g. os:macos for iOS screenshots), which CLI
 *  fits it (Claude for hard engineering, Codex for routine work), and how hard it is. One call for the whole batch. */
let planning: Promise<void> | null = null;
/** One planner run at a time (a chat task plans at once, the tick plans the rest): a second caller waits for the first. */
function planInbox(cfg: Cfg, host: string): Promise<void> {
  planning ??= planNow(cfg, host).finally(() => { planning = null; });
  return planning;
}

/** The daemon's sleep between ticks; `wakeDaemon` ends it early (a chat task just planned: claim it now, not next minute). */
let wakeUp: (() => void) | null = null;
const wakeDaemon = () => wakeUp?.();
const nap = (ms: number) => Promise.race([Bun.sleep(ms), new Promise<void>((r) => { wakeUp = r; })]).finally(() => { wakeUp = null; });

async function planNow(cfg: Cfg, host: string) {
  const todo = list(P("tasks", "inbox"), /^T-.*\.md$/).map((p) => ({ p, ...readDoc(p) })).filter((t) => !t.meta.planned).slice(0, 12);
  if (!todo.length) return;
  const workers = onlineWorkers(cfg);
  const hosts = workers.map((h) => `- ${h.host}: ${h.caps.join(",")}`).join("\n");
  const clis = fleetClis([...workers.map((h) => h.caps), ...(!workerDisabled(cfg) ? [hostCaps(cfg)] : [])]);
  // the owner's CLI order per task (Settings → Members, Slack, Discord): the planner suggests, it may not override it
  const fixed = new Map<string, string[]>();
  for (const t of todo) {
    const own = cliPolicy(t.meta, cfg);
    if (own) fixed.set(t.meta.id, own);
  }
  const r = await quickAsk(`You place tasks for an AI agent fleet running on several machines.
For each task decide:
- channels: zero to three slugs from the channel goals below, or {"name":"...","goal":"..."} for a new work topic.
- requires: host capabilities it truly needs, comma-separated, from the hosts' caps below (e.g. "os:macos" for macOS builds
  or screenshots; "ios" for iOS simulators; "android" for an Android emulator; "os:windows|windows-vm" for Windows; "a|b" = either;
  "" when any host will do). Only require what the work cannot be done without, and only words some host below has;
  one single host must have all of them, including those the task already requires.
  Tags: ${Object.entries(TAG_GLOSSARY).map(([k, d]) => `${k} = ${d}`).join("; ")}.
- cli: "claude" for engineering, debugging, design, UI or judgement; "codex" for routine triage, monitoring, reports, first-pass reviews.
  A suggestion only — never pick against a task's fixed CLI below. Installed in this fleet: ${clis.join(", ") || "(unknown)"}; never suggest another.
- difficulty: "hard" or "normal".
${fixed.size ? `\nAgent CLI (the owner's setting — not yours to change):\n${[...fixed].map(([a, c]) => `- ${a}: fixed to ${c.join(" → ")} (leave cli out)`).join("\n")}\n` : ""}

${channelPrompt()}

Online hosts that can run tasks:
${hosts || "(none reported)"}

Tasks:
${todo.map((t) => `- ${t.meta.id} [agent ${t.meta.agent}${t.meta.requires ? `, already requires ${t.meta.requires}` : ""}]: ${t.meta.title} — ${t.body.slice(0, 500).replace(/\s+/g, " ")}`).join("\n")}

Reply with exactly one fenced json block: {"<task id>": {"requires": "", "cli": "claude" or omitted, "difficulty": "normal", "channels": []}, ...}`,
    cfg, P("logs", "runs", `plan-${Date.now()}.log`), (out) => { if (networkBlocked(out)) void reportNetworkBlock(cfg, host); });
  if (!r || typeof r !== "object") return; // planner unavailable: tasks run unplanned after plan_wait_minutes
  await locked(async () => {
    await _pull();
    const currentWorkers = onlineWorkers(cfg);
    for (const t of todo) {
      const v = r[t.meta.id];
      if (!v || !existsSync(t.p)) continue;
      const { meta, body } = readDoc(t.p);
      if (meta.planned) continue;
      let req = normalizeRequires([meta.requires ?? "", String(v.requires ?? "")].join(","));
      let soft = plannerPins(meta.requires, req);
      // A physical host named by the planner must be able to claim the whole task.
      if (soft.length && !currentWorkers.some((h) => matches({ ...meta, requires: req }, h.caps))) {
        req = req.split(",").filter((r) => !soft.includes(r)).join(",");
        soft = [];
      }
      const per = cliPolicy(meta, cfg);
      const hint = v.cli === "codex" || v.cli === "claude" ? v.cli : "";
      const channelSlugs = taskChannels(meta, v.channels);
      writeDoc(t.p, { ...meta, channels: channelSlugs, requires: req, ...(soft.length ? { soft_pins: soft.join(",") } : {}),
        ...cliHintPatch(meta, per, v.cli, clis),
        ...(v.difficulty === "hard" ? { difficulty: "hard" } : {}), planned: now() }, body);
      // what will actually run — plus the planner's raw answer when the owner's policy overruled it, so it stays traceable
      const run = allowedClis(readDoc(t.p).meta, cfg);
      journal(host, `🧭 ${t.meta.id} planned: ${req || "any host"} · ${run.join(" → ")}${hint && hint !== run[0] ? ` (planner said ${hint})` : ""}`);
    }
    await _commitPush(`[${host}] plan ${todo.length} tasks`);
  });
}

/** `noop start --foreground`, and what the service manager runs. A person starting a second copy by hand next to the
 *  running service would make two daemons claim the same host's work, so that is refused (the service itself has no TTY). */
async function foreground(cfg: Cfg) {
  if (process.stdin.isTTY) {
    const svc = await serviceState();
    // Only a known pid tells another copy apart from this one: a Windows Scheduled Task has a console (so a TTY) and
    // schtasks reports no pid, so the task would otherwise see itself as "already running" and exit 1 at every start.
    if (svc.running && svc.pid && svc.pid !== process.pid && svc.pid !== process.ppid) {
      process.exitCode = 1;
      return void console.log(`✗ noop is already running as a service${svc.pid ? ` (pid ${svc.pid})` : ""}. Stop it first (noop stop), or watch it with noop status.`);
    }
  }
  return daemon(cfg);
}

/** The owner cancelled a task or marked it done: stop its run here, close it with its sub-tasks and open cards. */
export const closeTask = (host: string, tid: string, done = false) => locked(async () => {
  await _pull();
  const where = ["inbox", "waiting", "blocked", "proposed", "active"].find((d) => existsSync(P("tasks", d, `${tid}.md`)));
  if (!where) return "not found";
  const f = P("tasks", where, `${tid}.md`);
  const { meta, body } = readDoc(f);
  if (where === "active" && meta.claimed_by && meta.claimed_by !== host) return `running on ${meta.claimed_by}`;
  if (runningIds.has(tid)) cancelled.add(tid); // with no run alive the mark would drop the next one after a reopen
  agentProcs.get(tid)?.kill("SIGTERM");
  if (done) writeDoc(P("tasks", "done", `${tid}.md`), { ...meta, claimed_by: undefined, finished: now(), wake_at: undefined },
    `${body}\n\n## Done ${now()}\nThe owner marked this task done (finished it himself).\n`);
  else writeDoc(P("tasks", "rejected", `${tid}.md`), { ...meta, claimed_by: undefined, cancelled: now(), wake_at: undefined },
    `${body}\n\n## Cancelled ${now()}\nThe owner cancelled this task.\n`);
  unlinkSync(f);
  for (const kid of (meta.children ?? "").split(",").filter(Boolean)) { // its sub-tasks go with it
    const k = ["inbox", "waiting", "blocked", "proposed"].find((d) => existsSync(P("tasks", d, `${kid}.md`)));
    if (!k) continue;
    const kd = readDoc(P("tasks", k, `${kid}.md`));
    if (done) writeDoc(P("tasks", "done", `${kid}.md`), { ...kd.meta, finished: now() }, `${kd.body}\n\n## Done ${now()}\nParent ${tid} was marked done by the owner.\n`);
    else writeDoc(P("tasks", "rejected", `${kid}.md`), { ...kd.meta, cancelled: now() }, `${kd.body}\n\n## Cancelled ${now()}\nParent ${tid} was cancelled.\n`);
    unlinkSync(P("tasks", k, `${kid}.md`));
  }
  for (const d of list(P("decisions", "open"))) { // its open cards go too: nothing is left to answer
    const dd = readDoc(d);
    if (dd.meta.task !== tid) continue;
    writeDoc(P("decisions", "closed", basename(d)), { ...dd.meta, answer: done ? L("Done", "已完成") : L("Cancelled", "已取消"), answered_by: "owner(app)", answered: now() },
      `${dd.body}\n## Closed (owner)\nTask ${tid} was ${done ? "marked done" : "cancelled"} by the owner.\n`);
    unlinkSync(d);
  }
  journal(host, done ? L(`✅ ${tid} marked done by you`, `✅ ${tid} 你已标记为完成`) : L(`🛑 ${tid} cancelled as you asked`, `🛑 ${tid} 已按你的要求取消`));
  await _commitPush(`[${host}] ${done ? "finish" : "cancel"} ${tid}`);
  return done ? "done" : "cancelled";
});

async function daemon(cfg: Cfg) {
  const host = hostName(cfg);
  const every = (cfg.host?.tick_seconds ?? 60) * 1000;
  try { resetAgents(); } catch {} // the previous daemon's agents are gone; their pids may be anything now
  console.log(`hub daemon on ${host} caps=${hostCaps(cfg).join(",")} tick=${every / 1000}s parallel≤${cfg.host?.max_parallel ?? "cores/3"}`);
  onSettingsSaved((summary) => locked(async () => {
    await _pull();
    journal(host, `⚙️ owner changed settings: ${summary}`);
    await _commitPush(`[${host}] settings: ${summary.slice(0, 60)}`);
  }));
  if (isPrimary(cfg, host)) startCloudBridge(cfg);
  // optional Slack watch (Settings → Slack): one Socket Mode connection, no AI until a message concerns the owner (backend/src/slack.ts)
  if (isPrimary(cfg, host)) superviseSlack(host, (fn) => locked(async () => { await _pull(); if (fn() !== null) await _commitPush(`[${host}] slack batch`); }));
  // optional Discord community watch (Settings → Discord): one Gateway connection, no AI until a watched channel speaks (backend/src/discord.ts)
  if (isPrimary(cfg, host)) discord.superviseDiscord(host, (fn) => locked(async () => { await _pull(); if (fn() !== null) await _commitPush(`[${host}] discord batch`); }));
  const appendFollowUp = (tid: string, text: string) => locked(async () => {
    await _pull();
    for (const dir of ["inbox", "active", "waiting", "blocked", "done", "failed"]) {
      const f = P("tasks", dir, `${tid}.md`);
      if (!existsSync(f)) continue;
      const { meta } = readDoc(f);
      // waiting on the owner's card: what they write on the task is their answer to it
      if (dir === "blocked" && meta.decision && existsSync(P("decisions", "open", `${meta.decision}.md`))) {
        answerFromChat(String(meta.decision), text, false);
        return String(meta.title ?? tid);
      }
      if (dir === "blocked" || dir === "done" || dir === "failed") { // a task is a conversation: talking to a finished one continues it, under the same id
        reopenTask(f, text);
        journal(host, `💬 ${tid} reopened by owner: ${text.slice(0, 80)}`);
        await _commitPush(`[${host}] reopen ${tid}`);
        queueMicrotask(() => void planInbox(cfg, host).then(wakeDaemon).catch(() => {}));
        return String(meta.title ?? tid);
      }
      addFollowUp(f, text, dir === "waiting"); // a waiting one is acted on now, not when its wait ends
      journal(host, `💬 ${tid} owner added${dir === "waiting" ? " (woken from waiting)" : ""}: ${text.slice(0, 80)}`);
      await _commitPush(`[${host}] chat follow-up ${tid}`);
      return String(meta.title ?? tid);
    }
    return "";
  });
  setUpdateFleet(() => locked(async () => {
    await _pull();
    mkdirSync(P("fleet"), { recursive: true });
    writeFileSync(UPDATE_REQUEST(), JSON.stringify({ at: now(), by: "owner" }, null, 2));
    journal(host, "⬆️ owner asked every machine to update");
    await _commitPush(`[${host}] update requested`);
    return onlineHosts(cfg).length;
  }));
  setCancelTask((tid, done) => closeTask(host, tid, done));
  // A new task from the owner's chat (created by the chat brain, or by create_task over MCP). It carries the channel's
  // recent conversation and the task it continues, so terse follow-ups ("不行，…", "这个细节记下来") keep their meaning.
  let chatNow: { text: string; chat: string[]; reply?: string; thread?: boolean; channel?: string } | null = null; // the owner message the brain is handling
  const createOwnerTask = (op: { title: string; details?: string; repo?: string; agent?: string; follows?: string; channels?: unknown[] }) => locked(async () => {
    await _pull();
    const m = chatNow;
    const prev = op.follows ?? (m?.reply && !["inbox", "active", "waiting"].some((d) => existsSync(P("tasks", d, `${m.reply}.md`))) ? m.reply : undefined);
    const prevFile = prev ? ["done", "failed", "rejected", "blocked", "inbox", "active", "waiting"].map((d) => P("tasks", d, `${prev}.md`)).find(existsSync) : undefined;
    const asked = m ? `The owner (CEO) said in chat:\n\n> ${m.text.replace(/\n/g, "\n> ")}\n` : "The owner asked for this through Noop's MCP connector.\n";
    const context = m && (m.chat.length || m.reply)
      ? (m.reply ? `\nThe owner wrote this as a reply to the team's message about ${m.reply}.\n` : "") +
        `\n## The channel just before this message\nThe owner writes tersely: words like ${L(`"this", "no", "that detail", "always do this"`, `"this", "不行", "这个细节", "以后都这样"`)} refer to what was just said here.\n\n${m.chat.map((l) => `- ${l}`).join("\n")}\n`
      : "";
    const cont = prevFile && prev ? `\nThis continues ${prev} (${prevFile.split("/").slice(-2, -1)[0]}): read tasks/${prevFile.split("/").slice(-2).join("/")} for what was done and how. If the owner is correcting that result, fix it; if they say to remember something (${L(`"note this", "always do this"`, `"记录下来", "以后都这样"`)}), write it as a durable rule/memory for the agent and kind of work it concerns, not just in this task.\n` : "";
    // said inside a channel: the task belongs to it and its results go back there
    const assignedChannels = [...new Set([...(m?.channel ? [m.channel] : []), ...resolveChannels(op.channels)])].join(",");
    const id = newTask(op.title.slice(0, 80), `${asked}${op.details ? `\n## What the chat understood\n${op.details}\n` : ""}${op.repo ? `\nRepo: ${op.repo}\n` : ""}${context}${cont}\nHandle it like a capable chief of staff (see your profile: "Owner requests").`,
      { agent: op.agent ?? "lead", source: m ? "owner@chat" : "owner@mcp", priority: "high", extra: { origin: "owner", ...(m?.channel ? { origin_channel: m.channel } : {}), ...(assignedChannels ? { channels: assignedChannels } : {}), ...(op.repo ? { repo: op.repo } : {}), ...(prevFile && prev ? { follows: prev } : {}) } });
    journal(host, `💬 ${id} from owner ${m ? "chat" : "MCP"}${prevFile ? ` (follows ${prev})` : ""}: ${op.title.slice(0, 80)}`);
    await _commitPush(`[${host}] chat ${id}`);
    // plan it now and wake the loop, so an idle machine starts it within seconds instead of after the next tick or two
    queueMicrotask(() => void planInbox(cfg, host).then(wakeDaemon).catch(() => {}));
    return { ok: true, id, ...(prevFile ? { follows: prev } : {}) };
  });
  const store = localStore({
    status: hubStatus, feed: () => feed("", 2000), github: githubItem,
    acts: {
      ...dataActs(host),
      // said on a task's page: it stays in that conversation, however the model read it
      create_task: async (op) => {
        const m = chatNow;
        const title = m?.thread && m.reply ? await appendFollowUp(m.reply, m.text) : "";
        return title ? { ok: true, id: m!.reply, title } : createOwnerTask(op);
      },
      amend_task: async (op) => { const title = await appendFollowUp(op.id, op.text); return title ? { ok: true, id: op.id, title } : { ok: false, error: `${op.id} cannot be continued` }; },
      cancel_task: async (op) => { const r = await cancelTask(op.id); return { ok: r === "cancelled", id: op.id, result: r }; },
      answer_decision: async (op) => {
        const open = existsSync(P("decisions", "open", `${op.id}.md`));
        answerFromChat(op.id, op.answer, !open);
        return { ok: true, id: op.id, ...(open ? {} : { amended: true }) };
      },
      send_message: async (op) => { await handleOwnerMessage(op.text, op.reply_to); return { ok: true }; },
    },
  });
  setApplyOp((op) => runTool(store, op?.tool, op));
  // the chat model, then fallbacks (router.fallback: model names, default Sonnet): a stuck or out-of-quota model no longer
  // turns the owner's message into a "chat assistant unavailable" note while another model would have answered
  const routerCli = String(cfg.router?.cli ?? "claude"), routerTimeout = (cfg.router?.timeout_seconds ?? 45) * 1000;
  const primaryModel = new ClaudeModel(String(cfg.router?.model ?? "claude-haiku-5-5"), routerCli, routerTimeout);
  const fallbackNames: string[] = Array.isArray(cfg.router?.fallback) ? cfg.router.fallback.map(String) : ["claude-sonnet-5-5"];
  const model = new FallbackModel([primaryModel, ...fallbackNames.map((n) => new ClaudeModel(n, routerCli, routerTimeout))],
    (from, err) => console.error(`chat brain: model ${from === 0 ? String(cfg.router?.model ?? "claude-haiku-5-5") : fallbackNames[from - 1]} failed (${err}); trying the next one`));
  if (isPrimary(cfg, host) && Bun.which(routerCli)) primaryModel.warm(systemPrompt());
  if (isPrimary(cfg, host)) startServer(cfg, async (text, { reply, answered, sentAt, thread, channel }) => {
    const got = Date.now();
    const room = channel ? channels().find((c) => c.slug === channel) : undefined;
    const m = { text, replyTo: reply, answered, chat: recentChat(text, { channel }), sentAt, ...(room ? { channel: { slug: room.slug, name: room.name, goal: room.goal } } : {}) };
    chatNow = { text, chat: m.chat, reply, thread, channel: room?.slug };
    const post = (r: string, ref?: string) => appendEvent({ from: "hub", kind: "system", text: r.slice(0, 2000), ...(ref ? { ref } : {}), ...(thread ? { thread } : {}), ...(room ? { channel: room.slug } : {}) });
    let out: BrainOut;
    try {
      out = await think(m, store, model, post);
      // out of rounds with no reply and nothing done (only lookups): the message would vanish, so it becomes work
      // or no reply, nothing done and more than an acknowledgement ("ok", "好的"): silence would lose the request
      if (!out.reply && !out.calls.some((c) => isWrite(c.tool) && c.ok) && (out.rounds >= 4 || !isAck(text))) throw new Error("no answer");
    } catch (err) {
      // no model (CLI missing, logged out, quota, timeout): the message still becomes work, never lost, never guessed onto some
      // other task. The owner is told where it went; the reason goes to the journal and brain.jsonl (stderr is not visible)
      console.error(`chat brain: ${err}`);
      const routed = await routeWithoutModel(store, { text, reply, why: err });
      post(routed.note, routed.id);
      await locked(async () => {
        await _pull();
        journal(host, L(`⚠️ chat assistant unavailable (${routed.why}); the owner's message went to ${routed.id ?? "no task"}`, `⚠️ 聊天助手不可用（${routed.why}）；owner 的消息已交给 ${routed.id ?? "无任务"}`));
        await _commitPush(`[${host}] chat assistant unavailable`);
      });
      out = { reply: routed.note, calls: [{ tool: "fallback", args: {}, ok: routed.ok, error: routed.why, result: { id: routed.id, amended: routed.amended } }], rounds: 0, ms: { model: [], total: Date.now() - got }, fallback: true };
    } finally { chatNow = null; }
    logBrain(m, out, got);
  });
  startScopes(); // before the recovery below: it ends agents a killed daemon left running
  await locked(async () => { // recover tasks this host was running when it died/restarted
    await _pull();
    guardMemory(host, { full: true }); // a crash may have zero-filled a memory file: restore it before anything reads it
    for (const p of list(P("tasks", "active"), /^T-.*\.md$/)) {
      const { meta, body } = readDoc(p);
      if (meta.claimed_by !== host) continue;
      // the note goes in meta (shown to the agent, not to the owner as part of the request)
      writeDoc(P("tasks", "inbox", `${meta.id}.md`), { ...meta, claimed_by: undefined, requeued: now(),
        requeue_note: `Requeued after daemon restart on ${host}; check for partial work.` }, body);
      require("node:fs").unlinkSync(p);
      journal(host, `♻️ requeued ${meta.id} after restart`);
    }
    await _commitPush(`[${host}] recover`);
  });
  // a worker host must not sleep while the daemon runs; the result is in the start line so every host's state is visible
  wake = new WakeWatch();
  wake.start();
  let awake = await stayAwake();
  const awakeNote = "how" in awake ? `awake: ${awake.how}` : L(`⚠️ cannot keep this host awake: ${awake.error}`, `⚠️ 无法阻止本机睡眠：${awake.error}`);
  await locked(async () => { await _pull(); journal(host, `🟢 daemon started (${hostCaps(cfg).join(", ")}; ${awakeNote})`); await _commitPush(`[${host}] up`); });
  for (const sig of ["SIGTERM", "SIGINT"] as const) process.on(sig, () => void drainAndExit("stop", host));
  // a stray rejection (a voided notify/medic) used to kill the process → systemd restart → running work requeued
  process.on("unhandledRejection", (e) => console.error("unhandled rejection", e));
  process.on("uncaughtException", (e) => console.error("uncaught exception", e));
  // the first check comes as soon as the host is idle, whatever the file says; the file only times the busy one
  if (!lastUpdateCheck()) noteUpdateCheck();
  let lastUpdate = 0, failures = 0;
  for (;;) {
    const c = loadConfig();
    // restore the sleep block if its helper was killed; report only a change, never every tick
    const was = awake;
    awake = await stayAwake();
    if ("error" in awake && !("error" in was)) journal(host, L(`⚠️ lost the sleep block: ${awake.error}`, `⚠️ 阻止睡眠失效：${awake.error}`));
    if ("how" in awake && "error" in was) journal(host, `☕ awake again: ${awake.how}`);
    if (adoptCloudUrl(c.cloud?.url)) journal(host, `☁️ hub moved: now syncing with ${c.cloud.url}`);
    if (!updating && existsSync(RESTART_FLAG())) { // `hub restart` (throttled) / `hub restart --force`
      const force = readFileSync(RESTART_FLAG(), "utf8").includes("force");
      if (restartAllowed(force)) { unlinkSync(RESTART_FLAG()); void drainAndExit("restart", host); }
    }
    if (!draining && !updating) await ownerUpdate(c, host);
    await locked(() => guardMemory(host)); // damage sync reported since the last tick; the daily memory snapshot
    if (!draining) void usageHeartbeat(c).catch(() => null);
    void watchSimulator(hostCaps(c).includes("ios"), (fault) => journal(host, fault ? `📵 ios paused on this machine: ${fault}` : "📱 ios is back: simctl answers again")).catch((e) => console.error("simulator probe", e));
    try { await tick(c, true); failures = 0; } catch (e) {
      console.error("tick failed", e);
      if (++failures >= 3) void medic(`noop daemon: ${failures} consecutive tick failures on ${host}.\n${(e as Error)?.stack ?? e}`, c, { auto: true, kind: "daemon" });
    }
    // self-update when idle, or when this host has been busy for hours; never within an hour of the last restart, just after a wake from sleep, or during a measurement; a benchmark task postpones it
    if (!draining && !updating && restartAllowed() && !wake?.justWoke() && !leaseHeld() && updateDue({ running, bench: running > 0 && !!benchRunning(host), last: running ? lastUpdateCheck() : lastUpdate,
      everyMs: (c.update?.check_minutes ?? 30) * 60_000, busyMs: (c.update?.busy_hours ?? 6) * 3600_000 })) {
      lastUpdate = Date.now();
      noteUpdateCheck();
      updating = true;
      const update = track(selfUpdate().catch(() => false).then((updated) => { // tracked: a stop waits, so untested code never stays
        updating = false;
        if (!updated || draining) return;
        journal(host, `⬆️ framework self-updated; restarting ${running ? `after ${running} running task(s)` : "now"}`);
        void drainAndExit("self-update", host); // service manager restarts us on the new code
      }));
      // Testing the new code can take half an hour. With tasks running the loop goes on, or the missing heartbeat makes
      // this host look offline and its tasks start again on another one; an idle host waits, so nothing starts mid-swap.
      if (!running) await update;
    }
    await nap(every);
  }
}

/** Terminal colors for `noop status`/`noop tasks`: off when piped or with NO_COLOR (https://no-color.org). */
const colorOn = () => !!process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code: string) => (s: string | number) => (colorOn() ? `\x1b[${code}m${s}\x1b[0m` : String(s));
export const C = { bold: paint("1"), dim: paint("2"), red: paint("31"), green: paint("32"), yellow: paint("33"), cyan: paint("36") };

/** "12s ago", "5m ago", "3h ago", "2d ago" */
export function ago(iso: string | undefined, nowMs = Date.now()): string {
  const t = Date.parse(iso ?? "");
  if (Number.isNaN(t)) return "never";
  const s = Math.max(0, Math.round((nowMs - t) / 1000));
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : s < 86400 ? `${Math.round(s / 3600)}h ago` : `${Math.round(s / 86400)}d ago`;
}

/** `noop status`: is Noop itself healthy on this machine (service, sync, server, resources). Work lives in `noop tasks`. */
async function status(cfg: Cfg, brief = false) {
  if (brief) { // what a person wants to see right after installing
    const url = readHubToml().cloud?.url ?? cfg.cloud?.url;
    if (!url) return void console.log(`  ✗ ${hostName(cfg)} is not connected to your Noop yet. Run: noop init <noop-url>`);
    const hosts = onlineHosts(cfg).map((h) => h.host);
    console.log(`  ✓ ${hostName(cfg)} is part of your team${hosts.length > 1 ? ` (${hosts.length} machines online)` : ""}`);
    if (url) console.log(`\n  Open ${url}\n  and sign in with the code sent to your email.`);
    return;
  }
  const host = hostName(cfg);
  const row = (label: string, value: string) => console.log(`  ${C.dim(label.padEnd(11))}${value}`);
  const ok = (s: string) => `${C.green("●")} ${C.green(s)}`, bad = (s: string) => `${C.red("●")} ${C.red(s)}`, warn = (s: string) => `${C.yellow("●")} ${C.yellow(s)}`;
  console.log(`${C.bold("noop")} · ${C.bold(host)} ${C.dim(isPrimary(cfg, host) ? "(primary)" : "(worker)")}\n`);

  // the service: is the daemon up under the OS service manager?
  const svc = await serviceState();
  const how = [svc.manager, svc.pid && `pid ${svc.pid}`, svc.since && `since ${svc.since}`].filter(Boolean).join(" · ");
  if (!svc.manager) row("service", warn("no service manager") + C.dim("  run in a terminal: noop start --foreground"));
  else if (!svc.installed) row("service", bad("not installed") + C.dim("  run: noop start"));
  else if (svc.running) row("service", `${ok("running")}  ${C.dim(how)}`);
  else row("service", `${bad("stopped")}  ${C.dim([svc.manager, svc.lastExit && svc.lastExit !== "0" && `last exit ${svc.lastExit}`].filter(Boolean).join(" · "))}${C.dim("  run: noop start")}`);
  if (svc.logs) row("logs", C.dim(svc.logs));
  if (svc.installed && !svc.running) process.exitCode = 1;

  // the daemon's own pulse: its heartbeat, written every tick
  let beat: HostBeat | undefined;
  try { beat = JSON.parse(readFileSync(P("fleet", "hosts", `${host}.json`), "utf8")); } catch {}
  const stale = !beat || Date.now() - Date.parse(beat.seen) > 5 * 60_000;
  row("heartbeat", beat ? `${(stale ? C.yellow : C.green)(ago(beat.seen))}${beat.busy ? `  ${C.dim("·")} ${C.cyan(`${beat.busy} task${beat.busy === 1 ? "" : "s"} running`)}` : C.dim("  · idle")}` : C.yellow("none yet"));
  const rev = runningRev().rev;
  row("version", rev ? `${rev.slice(0, 7)}${beat?.rev && beat.rev !== rev ? C.yellow(`  (the running service reports ${beat.rev.slice(0, 7)})`) : ""}` : C.dim("unknown"));
  const u = updateState();
  if (u?.state && u.state !== "done") row("update", C.yellow(String(u.state)));

  // the server this machine actually syncs with is noop.toml's; the shared config only proposes one (adopted next tick)
  const hub = String(readHubToml().cloud?.url ?? "").replace(/\/$/, ""), shared = String(cfg.cloud?.url ?? "").replace(/\/$/, "");
  if (!hub) row("server", warn("local only") + C.dim("  not connected to a hub: noop init <url>"));
  else {
    // one request per `noop status`, run by a person: today's Cloudflare usage against the free plan (backend/cloud/src/budget.ts)
    const r = await fetch(`${hub}/api/usage`, { headers: { Authorization: `Bearer ${cfg.server?.token}` }, signal: AbortSignal.timeout(5000) }).catch((e) => e as Error);
    const u = r instanceof Error || !r.ok ? null : await r.json().catch(() => null) as any;
    row("server", `${r instanceof Error ? bad("unreachable") : r.ok ? ok("connected") : warn(`HTTP ${r.status}`)}  ${hub}`);
    if (!(r instanceof Error)) {
      const skew = Date.parse(r.headers.get("date") ?? "") - Date.now();
      if (Math.abs(skew) >= CLOCK_WARN_MS) row("clock", warn(`${skewText(skew)} off the server`) + C.dim("  sync this machine's time, or other machines see it offline"));
    }
    if (shared && shared !== hub) row("", C.yellow(`shared config says ${shared}: switching on the next tick`));
    if (u?.free) {
      const pct = (k: string) => { const n = Math.round((100 * u[k]) / u.free[k]); return (n >= 80 ? C.red : n >= 50 ? C.yellow : C.green)(`${n}%`); };
      row("cloudflare", `${u.requests} requests ${pct("requests")} · ${u.rowsRead} rows read ${pct("rowsRead")} · ${u.rowsWritten} rows written ${pct("rowsWritten")} · db ${(u.dbBytes / 1e6).toFixed(0)} MB · ${u.level === "ok" ? C.green(u.level) : C.yellow(u.level)}`);
      const customBudget = u.dailyWriteBudget && u.dailyWriteBudget !== u.free.rowsWritten;
      row("", C.dim("of the free plan, today (UTC)" + (customBudget ? ` · deployment write budget: ${u.dailyWriteBudget} rows/day` : "")));
    }
  }

  // the fleet and this machine's headroom
  const online = onlineHosts(cfg);
  row("machines", `${C.bold(online.length)} online${online.length ? C.dim(": ") + online.map((h) => `${h.host === host ? C.cyan(h.host) : h.host}${C.dim(`(busy ${h.busy}, load ${h.stats?.loadRatio}, disk ${h.stats?.diskFreeGB}GB)`)}`).join(", ") : ""}`);
  const s = sample(cfg);
  const mem = (s.memFreePct < 10 ? C.red : s.memFreePct < 25 ? C.yellow : C.green)(`${s.memFreePct}%`);
  const disk = (s.diskFreeGB < 5 ? C.red : s.diskFreeGB < 20 ? C.yellow : C.green)(`${s.diskFreeGB}GB`);
  row("this host", `load ${s.load1}/${s.cores} · mem free ${mem} · disk free ${disk} → parallel ${allowedParallel(s, cfg, 0)}`);
  row("caps", C.dim(hostCaps(cfg).join(", ")));
  for (const [tag, why] of Object.entries(pausedTags() ?? {})) row("", C.yellow(`${tag} paused: ${why}`));
  row("autonomy", `${level(cfg)}  ${C.dim(`shadow judge ${JSON.stringify(judgeAccuracy())}`)}`);
  const accts = accountsStatus(cfg);
  row("accounts", accts.length ? "" : C.dim("none"));
  for (const a of accts) console.log(`    ${/✗|fail|exhaust|limit|expired/i.test(a) ? C.yellow(a) : a}`);
  console.log(C.dim("\n  Tasks and decisions: noop tasks"));
}

/** `noop tasks`: the work queue, routines waiting for approval and the decisions waiting on the owner. */
function tasks(cfg: Cfg) {
  const tint: Record<string, (s: string | number) => string> = { active: C.cyan, failed: C.red, blocked: C.yellow, done: C.green };
  for (const f of ["proposed", "inbox", "active", "blocked", "failed", "done"]) {
    const items = list(P("tasks", f), /^T-.*\.md$/);
    console.log(`${f === "proposed" ? "" : "\n"}${C.bold(f.padEnd(8))} ${(tint[f] ?? ((x) => String(x)))(items.length)}`);
    if (f !== "done") for (const p of items.slice(-12)) {
      const m = readDoc(p).meta;
      console.log(`  ${C.dim(m.id)} ${C.dim(`[${m.agent}]`)} ${m.title}${m.claimed_by ? C.cyan(` @${m.claimed_by}`) : ""}${m.requires ? C.dim(` (needs ${m.requires})`) : ""}`);
    }
  }
  const starved = routinesAwaitingApproval(cfg);
  if (starved.length) {
    console.log(`\n${C.bold("routines waiting for your approval")}`);
    for (const r of starved) console.log(`  ${C.yellow(r.name)}: ${r.copies.join(", ")} waiting since ${r.since.slice(0, 16).replace("T", " ")} — it fires on schedule but cannot start until you answer; set readonly = true or answer the batch`);
  }
  console.log(`\n${C.bold("open decisions")}`);
  for (const p of list(P("decisions", "open"))) {
    const m = readDoc(p).meta;
    const age = cardAge(m);
    // A proposals batch has no task/agent/recommendation: "(undefined, undefined) … rec=undefined" told the owner
    // nothing and hid the one word that clears it. Name the item count and the command instead.
    if (m.kind === "proposals") {
      const n = (m.items ?? "").split(",").filter(Boolean).length;
      console.log(`  ${C.yellow(m.id)} proposals: ${n} item${n === 1 ? "" : "s"}${age}  ${m.question}  → noop decide ${m.id} "<1,3|all|none>"`);
      continue;
    }
    console.log(`  ${C.yellow(m.id)} ${C.dim(`(${m.task}, ${m.agent})`)} ${m.question}  rec=${m.recommendation}${m.held ? C.yellow(`  [waiting on you${age}]`) : age}`);
  }
}

/** How long a card has waited, as `noop tasks` shows it: "" under a day, " · 12d" after. Unparseable dates count as fresh. */
export function cardAge(meta: Record<string, string>, nowMs = Date.now()): string {
  const d = Date.parse(meta.created ?? meta.notified ?? "");
  if (Number.isNaN(d)) return "";
  const days = Math.floor((nowMs - d) / 86_400_000);
  return days >= 1 ? ` · ${days}d` : "";
}

const HELP = `Noop — your own AI team

  noop init [<hub-url>] [--token <machine-token>]   join your hub (owner email login, or a machine token); asks for the URL if not given
  noop init --primary         the first machine, once: deploy your own Cloudflare Worker (holds the fleet data), seed ~/.noop/data
  noop install                (re)write the service definition (systemd / launchd / Task Scheduler) and start it
  noop start                  start noop in the background (installs the service the first time)
  noop start --foreground     run in this terminal instead (Ctrl-C stops once running tasks finish)
  noop stop                   stop the background service (running tasks finish first)
  noop restart [--force]      restart once running tasks finish (picks up new code)
  noop status                 is noop healthy here: service, heartbeat, server, Cloudflare usage, machines, accounts
  noop update                 self-update framework now (also automatic while running)
  noop fix ["what is wrong"]  AI medic: diagnose & repair this install (auto-runs on install/update/runtime failures)
  noop doctor                 check dependencies (agents, gh, headless GUI tools)
  noop visual …               headless display for GUI testing: start/run/shot/record/input/stop

  noop tasks                  the work queue, routines waiting for approval and open decisions
  noop tick                   one cycle: pull → routines → replies → judge → run tasks → push
  noop add "title" [-b body] [-a agent] [-r os:linux (hard)] [--prefer os:macos (soft)] [-w heavy|exclusive] [--host name] [--repo ~/work/x] [-p high] [--cli claude|codex]
  (-w exclusive: starts only on an idle host and nothing else starts there while it runs; -r bench: one per host, beside other tasks)
  noop bench [--max 20] -- <cmd>  run one measurement with the other agents on this host paused (resumed after)
  noop decide D-0001 "A"      answer a decision from the terminal (the owner only)
  noop withdraw D-0001 "why"  take back an open card nobody needs to answer any more; approves nothing, wakes the task that asked
  noop learn [--full] [--dry]  learn the CEO from local Claude/Codex sessions (digest stays local; principles go to memory)
  noop metrics [days]         per-agent success, judge vs owner decisions (feeds self-evolution)
  noop usage                  weekly usage report (also posted every Monday by the built-in routine)
  noop agents                 list fleet members
  noop workspaces             where task worktrees live (~/.noop/work) and any left outside it, e.g. next to your repos (lists only)
  noop pr merge <PR url> [--dry-run]  merge a green PR in a repo listed in [gates] agent_merge (gh pr merge stays denied to agents)
  noop push [--dry-run]               push this checkout's HEAD to the default branch of a repo listed in [gates] direct_push
  noop notify "text"          test Slack/Discord
  noop security [--json]      check this Noop deployment (2FA, sessions, OAuth clients, allow-lists) and this machine's Noop setup
  noop 2fa setup              bind (or re-bind) the authenticator app every sign-in requires; noop 2fa confirm <code> · noop 2fa status
  noop guest join <url> <code> · run · install · uninstall   low-trust guest worker for shared machines (no memory, no machine key)
  noop guest invite <label> · list · assign <G-id> <T-id> · results [--ack] · revoke <G-id>   (primary side)
  noop revoke-sessions        security valve: sign out every phone, browser and MCP connector at once (machines keep working)
`;

async function main() {
  const [cmd, ...rest] = Bun.argv.slice(2);
  if (cmd === "guest") return guestCmd(rest, loadConfig); // a guest machine has no hub config at all
  const cfg = loadConfig();
  setApprovalGate((src) => needsApproval(loadConfig(), src));
  setIdTag(idTagFor(cfg, hostName(cfg))); // every id minted on a non-primary host carries its tag (T-M0001)
  const host = hostName(cfg);
  switch (cmd) {
    case "init": {
      // a bare `--worker` (older install lines) means the default: join an existing noop
      const args = rest.flatMap((a, i) => (a === "--worker" && (!rest[i + 1] || rest[i + 1].startsWith("-")) ? [] : [a]));
      const { values, positionals } = parseArgs({ args, allowPositionals: true,
        options: { worker: { type: "string" }, token: { type: "string" }, primary: { type: "boolean" } } });
      return init({ ...values, worker: values.worker ?? positionals[0] });
    }
    case "install": return install();
    case "visual": return visual(rest);
    case "doctor": return doctor();
    case "fix": {
      const what = rest.join(" ") || "Run a health check (hub doctor, hub status, service logs, bun test) and fix whatever is broken.";
      const r = await medic(what, cfg, { kind: "manual" });
      if (!r?.fixed) process.exitCode = 1;
      return;
    }
    case "restart": { // restart once running tasks finish (the service manager starts the new code)
      const force = rest.includes("--force");
      writeFileSync(P("..", "restart-requested"), `${new Date().toISOString()}${force ? " force" : ""}`);
      return void console.log(force ? "noop restarts as soon as its running tasks finish"
        : "noop restarts once its running tasks finish (at most once per hour; --force to skip the limit)");
    }
    case "update": return void console.log((await selfUpdate({ force: true })) ? "updated" : "up to date"); // asked by a person: retry even a release this host rejected
    case "start": {
      if (!rest.includes("--foreground") && !rest.includes("-f")) { if (!(await startService())) process.exitCode = 1; return; }
      return foreground(cfg);
    }
    case "daemon": return foreground(cfg); // older service definitions still run `noop daemon`
    case "stop": if (!(await stopService())) process.exitCode = 1; return;
    case "tasks": return tasks(cfg);
    case "tick": return tick(cfg);
    case "bench": { process.exitCode = await benchCmd(rest); return; } // noop bench [--max <min>] -- <cmd…>: one isolated measurement
    case "add": {
      const { values, positionals } = parseArgs({
        args: rest, allowPositionals: true, options: {
          body: { type: "string", short: "b" }, agent: { type: "string", short: "a" }, requires: { type: "string", short: "r" }, prefer: { type: "string" }, weight: { type: "string", short: "w" },
          host: { type: "string" }, repo: { type: "string" }, priority: { type: "string", short: "p" }, cli: { type: "string" },
        },
      });
      await pull();
      const id = newTask(positionals.join(" "), values.body ?? "", { ...values, source: `owner@${host}` });
      journal(host, `＋ ${id} by owner: ${positionals.join(" ")}`);
      await commitPush(`[${host}] add ${id}`);
      return console.log(id);
    }
    case "decide": {
      const [id, ...ans] = rest;
      // an answer from here counts as the owner's and opens the merge gate, so a running agent may not give one
      if (process.env.NOOP_AGENT) { console.error('only the owner answers a card; if nobody needs to answer it any more: noop withdraw D-0001 "<reason>"'); process.exitCode = 1; return; }
      // the apps mark a card answered from the owner's messages (src/state/hub.ts answeredIds): post the answer as a tap would
      const echo = async () => {
        const ev = { from: "owner", kind: "owner", text: `${id} ${ans.join(" ")}` } as const;
        if (!(await forwardEvent(ev, cfg))) appendEvent(ev); // no hub URL: the primary's own feed is the timeline
      };
      await pull();
      if (id.startsWith("P-")) { if (!resolveProposals(id, ans.join(" "), `owner(cli@${host})`)) process.exit(1); journal(host, `${id} owner approved via cli: ${ans.join(" ")}`); await commitPush(`[${host}] approve ${id}`); return void (await echo()); }
      if (!closeDecision(id, ans.join(" "), `owner(cli@${host})`)) {
        if (!overrideJudge(id, ans.join(" "), `cli@${host}`, host)) { console.error("no such open decision"); process.exit(1); }
      } else journal(host, `✔ ${id} owner answered via cli: ${ans.join(" ")}`);
      await commitPush(`[${host}] decide ${id}`);
      return void (await echo());
    }
    case "withdraw": { // an agent takes back a card nobody needs to answer any more; it can never answer one
      const [id = "", ...words] = rest;
      const reason = words.join(" ").replace(/\s+/g, " ").trim(), by = process.env.NOOP_AGENT || `owner(cli@${host})`;
      const fail = (why: string) => { console.error(`not withdrawn: ${why}`); process.exitCode = 1; };
      if (!id || !reason) { console.error('usage: noop withdraw D-0001 "<one-line reason>"'); process.exitCode = 2; return; }
      if (!(await pull())) return fail("could not sync with the hub, so the owner may have answered already; try again");
      const no = withdrawDecision(id, reason, by);
      if (no) return fail(no);
      const lost = await commitWithdrawal(id, reason, by, () => commitPush(`[${host}] withdraw ${id}`));
      if (lost) return fail(lost);
      journal(host, L(`↩️ ${id} withdrawn by ${by}: ${reason}`, `↩️ ${id} 已由 ${by} 撤回：${reason}`));
      await tellWithdrawn(id, reason, cfg);
      return void console.log(`withdrew ${id}; the task that asked wakes up with the reason`);
    }
    case "status": return void (await status(cfg, rest.includes("--brief")));
    case "learn": {
      const d = collect(cfg, { full: rest.includes("--full") });
      if (!d.file) return void console.log(`no new sessions (${d.sessions})`);
      console.log(`${d.turns} owner turns from ${d.sessions} sessions → ${d.file}`);
      if (rest.includes("--dry")) return;
      await pull();
      const id = newTask(`learn the CEO · ${host} · ${d.sessions} sessions`, LEARN_PROMPT(d.file), { agent: "apprentice", host, source: `owner@${host}`, priority: "high" });
      journal(host, `📚 ${id} learn from ${d.sessions} local sessions (owner-triggered)`);
      await commitPush(`[${host}] learn ${id}`);
      return console.log(id);
    }
    case "usage": return void console.log(writeUsageReport().markdown);
    case "metrics": return void console.log(JSON.stringify(computeMetrics(Number(rest[0] ?? 7)), null, 2));
    case "agents":
      for (const p of list(P("agents"), /.*/)) {
        const prof = P("agents", p.split("/").pop()!, "profile.md");
        if (existsSync(prof)) console.log(`${p.split("/").pop()!.padEnd(16)} ${readFileSync(prof, "utf8").split("\n")[0].replace(/^# /, "")}`);
      }
      return;
    case "login": { // show the pending sign-in code (used when email isn't configured)
      const url = String(cfg.cloud?.url ?? "").replace(/\/$/, "");
      const r = url ? await fetch(`${url}/api/host/login-code`, { headers: { Authorization: `Bearer ${cfg.server?.token}` } }).catch(() => null) : null;
      if (!r?.ok) return void console.log(L("No pending code: enter your email in the app, press Send code, then run noop login", "没有待使用的验证码：先在 app 里输入邮箱，点「发送验证码」，再运行 noop login"));
      const c = (await r.json()) as { email: string; code: string; expires: number };
      return void console.log(L(`\n  Code for ${c.email}: ${c.code}  (valid for ${Math.max(1, Math.round((c.expires - Date.now()) / 60000))} minutes)\n`, `\n  ${c.email} 的验证码：${c.code}  （${Math.max(1, Math.round((c.expires - Date.now()) / 60000))} 分钟内有效）\n`));
    }
    case "security": {
      const { securityReport, formatReport } = await import("./security");
      const items = await securityReport(cfg, host, isPrimary(cfg, host));
      console.log(rest.includes("--json") ? JSON.stringify({ host, items }, null, 2) : formatReport(host, items));
      if (items.some((i) => i.level === "bad")) process.exitCode = 1;
      return;
    }
    case "2fa": { // the mandatory second factor; bound from a machine only (the machine key is the root of trust)
      const url = String(cfg.cloud?.url ?? "").replace(/\/$/, "");
      if (!url) return void console.log(L("[cloud] url is not configured", "没有配置 [cloud] url"));
      const call = (path: string, body?: unknown) => fetch(`${url}${path}`, { method: body === undefined ? "GET" : "POST",
        headers: { Authorization: `Bearer ${cfg.server?.token}`, "x-noop-host": host, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      if (rest[0] === "status" || !rest[0]) {
        const r = await call("/api/host/2fa");
        if (!r.ok) { process.exitCode = 1; const body = await r.text(); return void console.log(L(`Query failed: HTTP ${r.status} ${body}`, `查询失败：HTTP ${r.status} ${body}`)); }
        const d = (await r.json()) as { bound: boolean; since: number | null };
        return void console.log(d.bound ? L(`✓ 2FA is bound (${new Date(d.since ?? 0).toLocaleString()})`, `✓ 两步验证已绑定（${new Date(d.since ?? 0).toLocaleString()}）`) : L("✗ 2FA is not bound: nobody can log in. Run noop 2fa setup", "✗ 还没有绑定两步验证：任何人都无法登录。运行 noop 2fa setup"));
      }
      if (rest[0] === "confirm") { // the second half of setup when it can't prompt (no terminal)
        const c = await call("/api/host/2fa/confirm", { totp: String(rest[1] ?? "").trim() });
        const d = (await c.json().catch(() => ({}))) as { error?: string; replaced?: boolean };
        if (!c.ok) { process.exitCode = 1; return void console.log(`✗ ${d.error ?? `HTTP ${c.status}`}`); }
        return void console.log(d.replaced ? L("✓ Re-bound, the old authenticator no longer works.", "✓ 已换绑，旧的验证器已失效。") : L("✓ 2FA is on: logging in now needs the email code and the authenticator number.", "✓ 两步验证已开启：以后登录需要邮箱验证码 + 验证器上的数字。"));
      }
      if (rest[0] !== "setup") return void console.log(L("usage: noop 2fa setup | noop 2fa confirm <6 digits> | noop 2fa status", "usage: noop 2fa setup | noop 2fa confirm <6 位数字> | noop 2fa status"));
      const st = (await (await call("/api/host/2fa")).json().catch(() => ({}))) as { bound?: boolean };
      if (st.bound) console.log(L("⚠ Already bound: confirming makes the old authenticator stop working at once.", "⚠ 已经绑定过：确认后旧的验证器立即失效。"));
      const r = await call("/api/host/2fa/setup", {});
      if (!r.ok) { process.exitCode = 1; const body = await r.text(); return void console.log(L(`Failed: HTTP ${r.status} ${body}`, `失败：HTTP ${r.status} ${body}`)); }
      const { secret, uri } = (await r.json()) as { secret: string; uri: string };
      console.log(L("\nScan the QR code with an authenticator app (Google Authenticator / 1Password / Authy …):\n", "\n用验证器 App（Google Authenticator / 1Password / Authy …）扫描二维码：\n"));
      const qr = Bun.which("qrencode") ? await $`qrencode -t ansiutf8 -m 2 ${uri}`.quiet().nothrow() : null;
      if (qr?.exitCode === 0) console.log(qr.stdout.toString());
      else console.log(L("(install qrencode to show the QR code here)", "（装了 qrencode 就能在这里显示二维码）"));
      console.log(L(`Or enter the key by hand: ${secret.match(/.{1,4}/g)!.join(" ")}\n`, `扫不了就手动输入密钥：${secret.match(/.{1,4}/g)!.join(" ")}\n`));
      if (!process.stdin.isTTY) return void console.log(L("Within 10 minutes of scanning, run: noop 2fa confirm <6 digits from the authenticator>", "扫码后 10 分钟内运行：noop 2fa confirm <验证器上的 6 位数字>"));
      for (let i = 0; i < 3; i++) {
        const code = (prompt(L("Enter the 6 digits from the authenticator app to confirm:", "输入验证器 App 上的 6 位数字确认：")) ?? "").trim();
        if (!code) break;
        const c = await call("/api/host/2fa/confirm", { totp: code });
        const d = (await c.json().catch(() => ({}))) as { ok?: boolean; error?: string; replaced?: boolean };
        if (c.ok) return void console.log(d.replaced ? L("✓ Re-bound, the old authenticator no longer works.", "✓ 已换绑，旧的验证器已失效。") : L("✓ 2FA is on: logging in now needs the email code and the authenticator number.", "✓ 两步验证已开启：以后登录需要邮箱验证码 + 验证器上的数字。"));
        console.log(`✗ ${d.error ?? `HTTP ${c.status}`}`);
      }
      process.exitCode = 1;
      return void console.log(L("Not confirmed, the binding did not take effect.", "没有确认，绑定未生效。"));
    }
    case "revoke-sessions": { // a sign-in alert you didn't expect: everyone but the machines is out
      const url = String(cfg.cloud?.url ?? "").replace(/\/$/, "");
      if (!url) return void console.log(L("[cloud] url is not configured", "没有配置 [cloud] url"));
      const r = await fetch(`${url}/api/host/revoke-sessions`, { method: "POST", headers: { Authorization: `Bearer ${cfg.server?.token}`, "x-noop-host": host } }).catch((e) => e as Error);
      if (r instanceof Error || !r.ok) { process.exitCode = 1; const why = r instanceof Error ? r.message : `HTTP ${r.status} ${await r.text()}`; return void console.log(L(`Revoke failed: ${why}`, `撤销失败：${why}`)); }
      const { revoked } = (await r.json()) as { revoked: number };
      return void console.log(L(`✓ Revoked ${revoked} login(s) (phones, browsers, MCP connectors). Log in again with an email code.\n  If you suspect the mailbox is compromised, change its password first, then consider rotating the machine key.`, `✓ 已撤销 ${revoked} 个登录（手机、浏览器、MCP 连接器）。需要重新用邮箱验证码登录。\n  如果怀疑邮箱被盗，先改邮箱密码，再考虑轮换机器密钥。`));
    }
    case "cloud": {
      if (rest[0] !== "deploy") return void console.log("usage: hub cloud deploy");
      return void (await cloudDeploy(cfg));
    }
    case "slack": { // noop slack thread --channel C --thread T | noop slack reply --channel C --thread T --text … (--kind fact|precedent --evidence … | --decision D-…)
      const { values: v, positionals: words } = parseArgs({ args: rest.slice(1), allowPositionals: true, options: { channel: { type: "string" }, thread: { type: "string" }, text: { type: "string" }, kind: { type: "string" }, evidence: { type: "string" }, decision: { type: "string" }, to: { type: "string" }, image: { type: "string" } } });
      const text = rest[0] === "send" && !v.text ? words.join(" ") : v.text;
      // words outside --text only make up a send's message; anywhere else they are a quoting mistake, not text to drop
      if (words.length && (rest[0] !== "send" || v.text)) { console.error(`unexpected words: ${words.join(" ")} (quote the message as one --text)`); process.exitCode = 2; return; }
      if (rest[0] === "check") { // the permission check of Settings → Slack, one "<item> <status>" per line
        const { items } = await checkSlack(cfg);
        for (const i of items) console.log(`${i.id} ${i.status}${i.code ? ` ${i.code}` : ""}`);
        if (items.some((i) => i.status !== "ok")) process.exitCode = 1;
        return;
      }
      if (rest[0] === "send" && v.channel && !v.to && text) { // a new message in a channel, as an owner's card showed it
        try { console.log((await postCmd(cfg, { channel: v.channel, text, image: v.image, decision: v.decision }, hostName(cfg))) || "sent, but Slack does not list it yet: look in the channel; answers under it may not reach Noop"); } catch (e) { console.error(String((e as Error).message ?? e)); process.exitCode = 1; }
        return;
      }
      if (rest[0] === "send" && v.to && text && !v.channel && !v.image) { // noop slack send --to <contact> --text …: only to [slack] contacts
        try { console.log(await sendCmd(cfg, { to: v.to, text }, hostName(cfg))); } catch (e) { console.error(String((e as Error).message ?? e)); process.exitCode = 1; }
        return;
      }
      if (rest[0] === "thread" && v.channel && v.thread) {
        try { console.log(await threadCmd(cfg, v.channel, v.thread)); } catch (e) { console.error(String((e as Error).message ?? e)); process.exitCode = 1; }
        return;
      }
      if (rest[0] !== "reply" || !v.channel || !v.thread || !v.text) { console.error("usage: noop slack thread --channel <c> --thread <ts>\n       noop slack reply --channel <c> --thread <ts> --text <reply> (--kind fact|precedent --evidence <link> | --decision <D-id>)\n       noop slack send --to <contact name or user ID> --text <message>\n       noop slack send --channel <c> --text <message> [--image <path>] --decision <D-id>\n       noop slack check"); process.exitCode = 2; return; }
      try { console.log(await replyCmd(cfg, v as any, hostName(cfg))); } catch (e) { console.error(String((e as Error).message ?? e)); process.exitCode = 1; }
      return;
    }
    case "discord": { // noop discord digest [--mark] | size | thread <channel> | reply <channel> <message-id> (--evidence <src> | --decision D-…) --text …
      const { values: v, positionals: words } = parseArgs({ args: rest.slice(1), allowPositionals: true, options: { text: { type: "string" }, evidence: { type: "string" }, decision: { type: "string" }, mark: { type: "boolean" } } });
      const usage = "usage: noop discord digest [--mark]\n       noop discord thread <channel>\n       noop discord reply <channel> <message-id> (--evidence <link> | --decision <D-id>) --text <reply>";
      try {
        if (rest[0] === "size") return void console.log(cfg.discord?.enabled === true ? String(discord.spoolLines().length) : "off");
        if (rest[0] === "digest") return void console.log(discord.digest(!!v.mark));
        if (rest[0] === "thread" && words[0]) return void console.log(await discord.threadCmd(cfg, words[0]));
        if (rest[0] === "reply" && words.length === 2 && v.text) return void console.log(await discord.replyCmd(cfg, { channel: words[0]!, message: words[1]!, text: v.text, evidence: v.evidence, decision: v.decision }, hostName(cfg)));
      } catch (e) { console.error(String((e as Error).message ?? e)); process.exitCode = 1; return; }
      console.error(usage); process.exitCode = 2; return;
    }
    case "pr": { // noop pr merge <url | owner/repo#N | N -R owner/repo> [--method squash|merge|rebase] [--dry-run]
      const { values: v, positionals } = parseArgs({ args: rest.slice(1), allowPositionals: true, options: { repo: { type: "string", short: "R" }, method: { type: "string" }, "dry-run": { type: "boolean" } } });
      if (rest[0] !== "merge" || !positionals[0]) { console.error("usage: noop pr merge <PR url | owner/repo#N | N -R owner/repo> [--method squash|merge|rebase] [--dry-run]"); process.exitCode = 2; return; }
      try { console.log(await prMergeCmd(cfg, positionals[0], { repo: v.repo, method: v.method, dryRun: v["dry-run"] })); } catch (e) { console.error(String((e as Error).message ?? e)); process.exitCode = 1; }
      return;
    }
    case "push": { // noop push [--dry-run]: HEAD → default branch, [gates] direct_push repos only
      const { values: v } = parseArgs({ args: rest, options: { "dry-run": { type: "boolean" } } });
      try { console.log(await pushCmd(cfg, process.cwd(), { dryRun: v["dry-run"] })); } catch (e) { console.error(String((e as Error).message ?? e)); process.exitCode = 1; }
      return;
    }
    case "notify": return void console.log(await notify(rest.join(" "), cfg));
    case "workspaces": {
      const stray = await strayWorkspaces(cfg);
      console.log(`Noop workspaces: ${workspaceRoot(cfg)}`);
      if (!stray.length) return void console.log("Nothing left outside it.");
      console.log(`Left outside it (${stray.length}; nothing was removed):`);
      for (const s of stray) console.log(`  ${s.kind.padEnd(15)} ${s.path}${s.repo ? `  (of ${s.repo})` : ""}`);
      return;
    }
    default: console.log(HELP);
  }
}

/** Run the command line this process was started with. */
export async function run() {
  try { await main(); } catch (e) {
    const cmd = Bun.argv[2] ?? "";
    console.error(e);
    if (["init", "install", "update", "tick", "learn"].includes(cmd) && !process.env.HUB_NO_MEDIC) {
      await medic(`\`hub ${Bun.argv.slice(2).join(" ")}\` failed:\n${(e as Error)?.stack ?? e}`, loadConfig(), { auto: true, kind: `cmd-${cmd}` });
    }
    process.exit(1);
  }
}
if (import.meta.main) await run();

/** Tell the owner once per daemon (and again if it gets worse) that this machine's clock is wrong: heartbeats are already
 *  stamped in server time, but task and journal times from this machine stay off until the clock is fixed (T-12561). */
function warnClockSkew(host: string) {
  const skew = clockSkewMs();
  if (Math.abs(skew) < CLOCK_WARN_MS || Math.abs(skew) < 2 * Math.abs(skewWarned)) return;
  skewWarned = skew;
  journal(host, L(`⏰ this machine's clock is ${skewText(skew)} compared with the server: sync its system time`, `⏰ 本机时钟比服务器${skew > 0 ? "慢" : "快"}了 ${skewText(skew).replace(/^\w+ by /, "")}，请同步系统时间`));
}
