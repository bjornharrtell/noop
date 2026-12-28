// Measurement lease: a benchmark task holds the host only while it measures, not for its whole run (T-15718).
//
// Until 2026-12-17 a task that required `bench` was exclusive for its whole run: 90 minutes of reading code and
// building at ~9% CPU on a 24-core host, while every other Linux, Windows-VM and bench task queued behind it
// (14 tasks queued, 1 running). Now a bench task runs beside ordinary tasks (still one bench task per host, so
// measurements stay serial, T-13698), and wraps each measurement in `noop bench -- <cmd>`: for that command the other
// agents' process trees on this host are paused (SIGSTOP) and the daemon starts nothing new; they resume (SIGCONT)
// when it ends, at the lease deadline at the latest, or — if the measuring process dies — on the daemon's next tick.
import { existsSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { HOME_DIR } from "./core";

const RUN = () => join(HOME_DIR, "run");
export const AGENTS_FILE = () => join(RUN(), "agents.json");
export const LEASE_FILE = () => join(RUN(), "bench.lock");
/** Upper bound for one lease: run/ files older than a day are swept (runner.ts mcpLaunch), and nobody measures 2 h. */
export const MAX_LEASE_MIN = 120;

/** `until`: the lease is void after this time even if its holder pid is alive (a reused pid must not hold the host). */
export type Lease = { pid: number; since: string; until: string; paused: number[]; cmd: string };
/** An agent as registered: pid plus its start time, so a reused pid is never mistaken for the agent. */
type Agent = { pid: number; start: string };

const writeJson = (file: string, v: unknown) => {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(v));
  renameSync(tmp, file);
};
const readJson = <T>(file: string, fallback: T): T => {
  try { return JSON.parse(readFileSync(file, "utf8")) as T; } catch { return fallback; }
};

/** Start time of a process as `ps` prints it ("" when it is gone or ps is unavailable). */
export function startTime(pid: number): string {
  if (process.platform === "win32") return "";
  try { return Bun.spawnSync(["ps", "-o", "lstart=", "-p", String(pid)]).stdout.toString().trim(); } catch { return ""; }
}

/** Agent processes the daemon runs (task id → pid + start time), so a lease in another process can find them. */
export const runningAgents = (): Record<string, Agent> => readJson(AGENTS_FILE(), {});
export function registerAgent(tid: string, pid: number) {
  writeJson(AGENTS_FILE(), { ...runningAgents(), [tid]: { pid, start: startTime(pid) } });
}
export function unregisterAgent(tid: string, pid: number) {
  const all = runningAgents();
  if (all[tid]?.pid !== pid) return;
  delete all[tid];
  writeJson(AGENTS_FILE(), all);
}
/** At daemon start: the previous daemon's agents are gone, and their pids may belong to anything now. */
export const resetAgents = () => rmSync(AGENTS_FILE(), { force: true });

export const alive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch (e: any) { return e?.code === "EPERM"; }
};

export const readLease = (): Lease | null => (existsSync(LEASE_FILE()) ? readJson<Lease | null>(LEASE_FILE(), null) : null);
/** Grace past `--max`: the holder's own timer resumes everyone first, so a waiter never takes over mid-resume. */
const GRACE_MS = 15_000;
const live = (l: Lease | null, now = Date.now()): boolean =>
  !!l && alive(l.pid) && !(Date.parse(l.until) <= now);
/** A lease file that does not parse is someone's, unless it is older than any lease can be. */
const unreadableButFresh = (): boolean => {
  try { return Date.now() - statSync(LEASE_FILE()).mtimeMs < (MAX_LEASE_MIN + 1) * 60_000; } catch { return false; }
};
const same = (a: Lease | null, b: Lease | null) => !!a && !!b && a.pid === b.pid && a.since === b.since;

/** A live lease: while it is held the daemon starts nothing, agents wait to spawn and quiet watchdogs wait. */
export function leaseHeld(): Lease | null {
  const l = readLease();
  return live(l) ? (l as Lease) : null;
}

/** Every tick and before taking a lease: one left by a dead holder or past its deadline resumes what it paused.
 *  The file is first renamed to a name only this caller knows, so two reapers never act on (or delete) a newer lease. */
export function recoverLease(): number[] {
  if (!existsSync(LEASE_FILE())) return [];
  const l = readLease();
  if (live(l) || (!l && unreadableButFresh())) return [];
  const mine = `${LEASE_FILE()}.${process.pid}.${Date.now()}.reap`;
  try { renameSync(LEASE_FILE(), mine); } catch { return []; } // another reaper got it
  const got = readJson<Lease | null>(mine, null);
  if (got && (live(got) || !same(got, l))) { // a new lease was taken between the read and the rename: put it back
    try { linkSync(mine, LEASE_FILE()); } catch {}
    rmSync(mine, { force: true });
    return [];
  }
  rmSync(mine, { force: true });
  signalAll(got?.paused ?? [], "SIGCONT");
  return got?.paused ?? [];
}

/** pid → parent pid for every process, from one `ps` call. */
export function processTable(): Map<number, number> {
  const out = Bun.spawnSync(["ps", "-A", "-o", "pid=,ppid="]).stdout.toString();
  const t = new Map<number, number>();
  for (const line of out.split("\n")) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number);
    if (pid && !Number.isNaN(ppid)) t.set(pid, ppid);
  }
  return t;
}

/** Pids to pause: each other agent's whole tree, never this process or its ancestors (the measuring agent). Pure. */
export function pauseTargets(agents: number[], table: Map<number, number>, self: number): number[] {
  const ancestors = new Set<number>();
  for (let p: number | undefined = self; p && !ancestors.has(p); p = table.get(p)) ancestors.add(p);
  const children = new Map<number, number[]>();
  for (const [pid, ppid] of table) children.set(ppid, [...(children.get(ppid) ?? []), pid]);
  const out: number[] = [];
  const seen = new Set<number>();
  const walk = (pid: number) => {
    if (seen.has(pid) || ancestors.has(pid)) return;
    seen.add(pid);
    out.push(pid);
    for (const c of children.get(pid) ?? []) walk(c);
  };
  for (const a of agents) if (table.has(a)) walk(a);
  return out;
}

/** Signals each pid; returns how many were refused (EPERM: a sandboxed caller may only signal its own processes). */
function signalAll(pids: number[], sig: NodeJS.Signals): number {
  let refused = 0;
  for (const p of pids) { try { process.kill(p, sig); } catch (e: any) { if (e?.code === "EPERM") refused++; } }
  return refused;
}

/** Take the lease atomically: the full file is written aside and hard-linked into place (fails if one exists), so no
 *  reader ever sees a half-written lease and two measurements never both believe they hold the host. */
function tryAcquire(lease: Lease): boolean {
  mkdirSync(RUN(), { recursive: true });
  const tmp = `${LEASE_FILE()}.${process.pid}.new`;
  writeFileSync(tmp, JSON.stringify(lease));
  try { linkSync(tmp, LEASE_FILE()); return true; } catch (e: any) {
    if (e?.code === "EEXIST") return false;
    throw e;
  } finally { rmSync(tmp, { force: true }); }
}

/** `noop bench [--max <minutes>] -- <cmd…>`: run one measurement with the rest of this host paused. */
export async function benchCmd(args: string[]): Promise<number> {
  const sep = args.indexOf("--");
  const opts = sep >= 0 ? args.slice(0, sep) : [];
  const cmd = sep >= 0 ? args.slice(sep + 1) : args;
  if (!cmd.length) { console.error("usage: noop bench [--max <minutes>] -- <command…>"); return 2; }
  const mi = opts.indexOf("--max");
  const maxMin = mi >= 0 ? Number(opts[mi + 1]) : 20;
  if (!(maxMin > 0 && maxMin <= MAX_LEASE_MIN)) { console.error(`noop bench: --max takes 1-${MAX_LEASE_MIN} minutes`); return 2; }
  if (process.platform === "win32") { console.error("noop bench: pausing other agents is not supported on Windows"); return 2; }

  const since = new Date();
  const paused: number[] = [];
  const lease = (): Lease => ({ pid: process.pid, since: since.toISOString(), until: new Date(since.getTime() + maxMin * 60_000 + GRACE_MS).toISOString(), paused, cmd: cmd.join(" ") });
  // one measurement at a time on a host; a second caller (another agent, or a parallel call of the same one) waits
  for (let waited = 0; ; waited++) {
    recoverLease();
    since.setTime(Date.now());
    if (tryAcquire(lease())) break;
    if (waited === 0) console.error(`noop bench: another measurement (pid ${readLease()?.pid}) holds this host, waiting…`);
    await Bun.sleep(2000);
  }
  let resumed = false, child: ReturnType<typeof Bun.spawn> | null = null;
  const ours = lease();
  const resume = () => {
    if (resumed) return;
    resumed = true;
    signalAll(paused, "SIGCONT");
    if (same(readLease(), ours)) rmSync(LEASE_FILE(), { force: true }); // never another measurement's lease
  };
  // the cap starts with the lease (not after the pause passes), so it always fires before `until` + grace
  const cap = setTimeout(() => {
    console.error(`noop bench: ${maxMin} min passed, resuming the other agents; the rest of this measurement is not isolated`);
    resume();
  }, maxMin * 60_000);
  const onSignal = (sig: NodeJS.Signals) => { child?.kill(sig); resume(); process.exit(sig === "SIGINT" ? 130 : 143); };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  let refused = 0, agents = 0;
  try {
    // two passes, re-reading the registry each time: a process forked (or an agent registered) between the snapshot
    // and the stop is caught by the second; runAgent also waits to spawn while the lease is held
    for (let pass = 0; pass < 2; pass++) {
      const table = processTable();
      const reg = Object.values(runningAgents()).filter((a) => a.start && startTime(a.pid) === a.start);
      agents = reg.length;
      const fresh = pauseTargets(reg.map((a) => a.pid), table, process.pid).filter((p) => !paused.includes(p));
      refused += signalAll(fresh, "SIGSTOP");
      paused.push(...fresh);
      writeJson(LEASE_FILE(), lease());
    }
  } catch (e) { clearTimeout(cap); resume(); throw e; }
  console.error(refused
    ? `noop bench: WARNING ${refused} process(es) could not be paused (sandboxed agent?); this measurement is NOT isolated`
    : `noop bench: paused ${paused.length} process(es) of ${agents} registered agent(s) (never this one) for at most ${maxMin} min`);
  try {
    child = Bun.spawn(cmd, { stdin: "inherit", stdout: "inherit", stderr: "inherit" });
    return await child.exited;
  } finally {
    clearTimeout(cap);
    resume();
  }
}
