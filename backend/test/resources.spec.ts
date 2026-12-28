import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { alertStatePath, allowedParallel, busyShare, canRunHeavy, cleanupLine, diskAlertDue, pressureOf, readAlertState, staleDerivedData, writeAlertState } from "../src/resources";

test("busyShare measures the busy fraction of a CPU tick delta", () => {
  expect(busyShare(null, { idle: 100, total: 200 })).toBeNull(); // no baseline
  expect(busyShare({ idle: 100, total: 200 }, { idle: 100, total: 200 })).toBeNull(); // no time passed
  expect(busyShare({ idle: 100, total: 200 }, { idle: 150, total: 300 })).toBe(0.5);
  expect(busyShare({ idle: 100, total: 200 }, { idle: 200, total: 300 })).toBe(0);
  expect(busyShare({ idle: 100, total: 200 }, { idle: 100, total: 300 })).toBe(1);
  expect(busyShare({ idle: 100, total: 200 }, { idle: 50, total: 100 })).toBeNull(); // counters went backwards
});

test("pressureOf prefers measured CPU utilisation and falls back to load/cores", () => {
  const mac = { cores: 8, load1: 12.4, loadRatio: 1.55, memFreePct: 29, diskFreeGB: 179, diskFreePct: 36 };
  expect(pressureOf({ ...mac, cpuBusyPct: 33 })).toBe(0.33);
  expect(pressureOf({ ...mac, cpuBusyPct: null })).toBe(1.55);
  expect(pressureOf(mac)).toBe(1.55); // absent = unknown
});

// The regression the owner reported: this Mac is two thirds idle but loadavg counts every GUI thread, so
// loadRatio ~1.5-4 pinned the fleet to one agent while host.max_parallel was 4.
test("allowedParallel honours max_parallel when the CPU is idle even if loadavg says otherwise", () => {
  const idleMac = { cores: 8, load1: 12.4, loadRatio: 1.55, cpuBusyPct: 33, memFreePct: 29, diskFreeGB: 179, diskFreePct: 36 };
  const cfg = { host: { max_parallel: 4 } } as any;
  expect(allowedParallel(idleMac, cfg, 0)).toBe(4);
  expect(allowedParallel(idleMac, cfg, 3)).toBe(4);
  // the throttle must still bite when the CPU is genuinely saturated
  expect(allowedParallel({ ...idleMac, cpuBusyPct: 95 }, cfg, 0)).toBe(1);
  expect(allowedParallel({ ...idleMac, cpuBusyPct: 95 }, cfg, 3)).toBe(3);
  expect(allowedParallel({ ...idleMac, cpuBusyPct: 80 }, cfg, 0)).toBe(2);
});

test("allowedParallel still stops on low memory/disk and falls back to cores/3", () => {
  const s = { cores: 8, load1: 1, loadRatio: 0.12, cpuBusyPct: 20, memFreePct: 29, diskFreeGB: 179, diskFreePct: 36 };
  expect(allowedParallel({ ...s, memFreePct: 8 }, { host: { max_parallel: 4 } } as any, 0)).toBe(0);
  expect(allowedParallel({ ...s, diskFreeGB: 3 }, { host: { max_parallel: 4 } } as any, 2)).toBe(1);
  expect(allowedParallel(s, {} as any, 0)).toBe(2); // max(2, floor(8/3))
});

// huacnlee-omarchy-lb, 2026-12-23: 24 cores and 33 GB started 8 and more agents; systemd-oomd killed the daemon 7 times.
test("allowedParallel fits the default number of agents to the machine's memory", () => {
  const s = { cores: 24, load1: 2, loadRatio: 0.08, cpuBusyPct: 10, memFreePct: 60, diskFreeGB: 1400, diskFreePct: 70 };
  expect(allowedParallel(s, {} as any, 0)).toBe(8); // memory unknown: cores/3
  expect(allowedParallel({ ...s, memTotalGB: 33 }, {} as any, 0)).toBe(5);
  expect(allowedParallel({ ...s, memTotalGB: 128 }, {} as any, 0)).toBe(8);
  expect(allowedParallel({ ...s, memTotalGB: 8 }, {} as any, 0)).toBe(2);
  expect(allowedParallel({ ...s, memTotalGB: 33 }, { host: { max_parallel: 9 } } as any, 0)).toBe(9); // the owner's number wins
  expect(allowedParallel({ ...s, memTotalGB: 33 }, { resources: { mem_per_agent_gb: 11 } } as any, 0)).toBe(3);
});

test("allowedParallel adds no agent while memory is low, and keeps those running", () => {
  const s = { cores: 24, load1: 2, loadRatio: 0.08, cpuBusyPct: 10, memFreePct: 18, diskFreeGB: 1400, diskFreePct: 70, memTotalGB: 33 };
  expect(allowedParallel(s, {} as any, 3)).toBe(3);
  expect(allowedParallel(s, {} as any, 0)).toBe(1);
  expect(allowedParallel({ ...s, memFreePct: 20 }, {} as any, 3)).toBe(5);
  expect(allowedParallel(s, { host: { max_parallel: 0 } } as any, 0)).toBe(0);
});

test("allowedParallel honours max_parallel = 0 even under high CPU pressure", () => {
  const s = { cores: 2, load1: 0.2, loadRatio: 0.1, cpuBusyPct: 10, memFreePct: 70, diskFreeGB: 20, diskFreePct: 50 };
  const cfg = { host: { max_parallel: 0 } } as any;
  expect(allowedParallel(s, cfg, 0)).toBe(0);
  expect(allowedParallel({ ...s, cpuBusyPct: 80 }, cfg, 0)).toBe(0);
  expect(allowedParallel({ ...s, cpuBusyPct: 95 }, cfg, 0)).toBe(0);
  expect(allowedParallel({ ...s, cpuBusyPct: 95 }, { host: { max_parallel: -1 } } as any, 0)).toBe(0);
});

test("canRunHeavy reads the same pressure signal", () => {
  const s = { cores: 8, load1: 12, loadRatio: 1.5, cpuBusyPct: 33, memFreePct: 40, diskFreeGB: 100, diskFreePct: 30 };
  const cfg = { resources: { heavy_max_load: 0.5 } } as any;
  expect(canRunHeavy(s, cfg, 0)).toBe(true);
  expect(canRunHeavy({ ...s, cpuBusyPct: 70 }, cfg, 0)).toBe(false);
});

const plist = (date: string) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>LastAccessedDate</key><date>${date}</date>
<key>WorkspacePath</key><string>/x/App.xcworkspace</string></dict></plist>`;

test.skipIf(process.platform !== "darwin")("staleDerivedData picks idle and orphaned project folders only", async () => {
  const root = mkdtempSync(join(tmpdir(), "dd-"));
  const now = Date.parse("2026-11-06T00:00:00Z");
  const mk = (name: string, date?: string) => {
    mkdirSync(join(root, name));
    if (date) writeFileSync(join(root, name, "info.plist"), plist(date));
  };
  mk("App-active", "2026-11-05T00:00:00Z");
  mk("App-idle", "2026-10-20T00:00:00Z");
  mk("App-orphan");
  utimesSync(join(root, "App-orphan"), new Date(now - 3 * 86400e3), new Date(now - 3 * 86400e3));
  for (const shared of ["ModuleCache.noindex", "SDKExplicitPrecompiledModules", "Files-abc"]) mk(shared);
  try {
    const got = (await staleDerivedData(root, 7, now)).map((p) => p.slice(root.length + 1)).sort();
    expect(got).toEqual(["App-idle", "App-orphan"]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("diskAlertDue alerts once, then only after 6h or another 5GB drop", () => {
  const at = 1_800_000_000_000;
  expect(diskAlertDue({ at: 0, freeGB: Infinity }, at, 51)).toBe(true); // never alerted
  expect(diskAlertDue({ at, freeGB: 51 }, at + 30 * 60_000, 51)).toBe(false); // the 30-min re-alert loop
  expect(diskAlertDue({ at, freeGB: 51 }, at + 5.9 * 3600_000, 50)).toBe(false);
  expect(diskAlertDue({ at, freeGB: 51 }, at + 30 * 60_000, 46)).toBe(true); // worse by 5GB
  expect(diskAlertDue({ at, freeGB: 51 }, at + 6 * 3600_000, 51)).toBe(true); // reminder after 6h
});

test("the disk alert debounce survives a daemon restart", () => {
  const dir = mkdtempSync(join(tmpdir(), "noop-disk-alert-"));
  const p = join(dir, "disk-alert.json");
  try {
    expect(readAlertState(p).at).toBe(0); // no file yet: never alerted
    const alerted = { at: 1_800_000_000_000, freeGB: 21 };
    writeAlertState(alerted, p);
    expect(readAlertState(p)).toEqual(alerted);
    // a fresh daemon (self-update restart) must not page again until 6h have passed
    expect(diskAlertDue(readAlertState(p), alerted.at + 30 * 60_000, 21)).toBe(false);
    expect(diskAlertDue(readAlertState(p), alerted.at + 6.1 * 3600_000, 21)).toBe(true); // the 6h reminder still fires
    writeFileSync(p, "not json");
    expect(readAlertState(p).at).toBe(0); // a corrupt file degrades to "never alerted"
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// The bug a reviewer caught on the first version of this fix: the state path was hardcoded to ~/.noop, which may
// not exist on a $NOOP_HOME or legacy ~/.agent-hub install (and two NOOP_HOMEs would share one file), so the write
// failed silently and every restart alerted again — the very bug the fix targets.
test("the disk alert state follows the machine-local home, not a hardcoded ~/.noop", () => {
  const prev = process.env.NOOP_HOME;
  const home = mkdtempSync(join(tmpdir(), "noop-home-"));
  try {
    process.env.NOOP_HOME = home;
    expect(alertStatePath()).toBe(join(home, "disk-alert.json"));
    const alerted = { at: 1_800_000_000_000, freeGB: 20 };
    writeAlertState(alerted); // no explicit path: must land under the machine-local home
    expect(existsSync(join(home, "disk-alert.json"))).toBe(true);
    expect(readAlertState()).toEqual(alerted);
  } finally {
    if (prev === undefined) delete process.env.NOOP_HOME; else process.env.NOOP_HOME = prev;
    rmSync(home, { recursive: true, force: true });
  }
});

// The grandchild of the alert bug above: a pass that frees nothing used to journal "nothing big" anyway, 26 times in
// 8h while free space fell 23GB → 10GB, so the one line that mattered was buried.
test("cleanupLine stays silent when a pass freed nothing", () => {
  expect(cleanupLine(0, [], 10)).toBeNull();
  expect(cleanupLine(80e6, [], 10)).toBeNull(); // noise floor
  expect(cleanupLine(2.5e9, ["rust incremental caches: 2.5GB"], 43)).toBe("🧹 disk cleanup freed 2.5GB → 43GB free (rust incremental caches: 2.5GB)");
});

test("taskIdsInName finds the task a scratch dir was made for", () => {
  const { taskIdsInName } = require("../src/resources");
  expect(taskIdsInName("t10829-prof")).toEqual(["T-10829"]);
  expect(taskIdsInName("gf-10648")).toEqual(["T-10648"]);
  expect(taskIdsInName("nsh-T-H0057")).toEqual(["T-H0057"]);
  expect(taskIdsInName("allsum-nsh-T10105")).toEqual(["T-10105"]);
  expect(taskIdsInName("noop")).toEqual([]);
  expect(taskIdsInName("gf178")).toEqual([]); // a PR number, not a task id
});

test("judgeScratch keeps open-task, busy, recent and unpushed dirs and removes the rest", async () => {
  const { judgeScratch } = require("../src/resources");
  const base = { open: new Set(["T-10866"]), busy: new Set<string>(), minIdleDays: 7, closedIdleDays: 1, hasWork: async () => false };
  expect(await judgeScratch("/w/noop-T-10866", { ...base, idleDays: 30 })).toBe("keep-open-task");
  expect(await judgeScratch("/w/nsh", { ...base, busy: new Set(["/w/nsh/sub"]), idleDays: 30 })).toBe("keep-busy");
  expect(await judgeScratch("/w/t10500-x", { ...base, idleDays: 0.5 })).toBe("keep-recent");
  expect(await judgeScratch("/w/t10500-x", { ...base, idleDays: 2 })).toBe("remove");
  expect(await judgeScratch("/w/nsh", { ...base, idleDays: 2 })).toBe("keep-recent"); // shared checkout idles longer
  expect(await judgeScratch("/w/nsh", { ...base, idleDays: 8 })).toBe("remove");
  expect(await judgeScratch("/w/t10500-x", { ...base, idleDays: 9, hasWork: async () => true })).toBe("keep-work");
  // loose files / uncommitted edits of a closed task go once stale; unpushed commits and unnamed dirs stay
  const files = async () => "files" as const, commits = async () => "commits" as const;
  const stale = { treeIdleDays: () => 30 };
  expect(await judgeScratch("/w/T-10500-logs", { ...base, idleDays: 2, hasWork: files })).toBe("keep-work");
  expect(await judgeScratch("/w/T-10500-logs", { ...base, idleDays: 4, hasWork: files, ...stale })).toBe("remove");
  expect(await judgeScratch("/w/T-10500-logs", { ...base, idleDays: 5, staleDays: 3, hasWork: files, ...stale })).toBe("remove");
  expect(await judgeScratch("/w/T-10500-logs", { ...base, idleDays: 9, hasWork: files, treeIdleDays: () => 0.5 })).toBe("keep-work"); // written deep inside
  expect(await judgeScratch("/w/nsh-T-10500", { ...base, idleDays: 90, hasWork: commits })).toBe("keep-work");
  expect(await judgeScratch("/w/scratch", { ...base, idleDays: 90, hasWork: files })).toBe("keep-work");
});

test("reapScratch keeps fresh plain dirs and loose files, drops stale ones, and never drops unpushed commits", async () => {
  const { reapScratch } = require("../src/resources");
  const { execSync } = require("node:child_process");
  const root = mkdtempSync(join(tmpdir(), "noop-scratch-"));
  const git = (cwd: string, cmd: string) => execSync(`git -c user.email=t@t -c user.name=t ${cmd}`, { cwd, stdio: "ignore" });
  const old = new Date(Date.now() - 30 * 86400e3);
  const age = (...ps: string[]) => ps.forEach((p) => utimesSync(p, old, old));
  try {
    git(root, "init -q --bare origin.git");
    git(root, "clone -q origin.git t10500-clone");
    git(join(root, "t10500-clone"), "commit -q --no-gpg-sign --allow-empty -m x");
    git(join(root, "t10500-clone"), "push -q origin HEAD");
    const clone = join(root, "t10500-clone");
    age(join(clone, ".git", "index"), join(clone, ".git", "HEAD"), join(clone, ".git"), clone);
    mkdirSync(join(root, "t10501-notes"));
    writeFileSync(join(root, "t10501-notes", "credentials.json"), "{}");
    age(join(root, "t10501-notes", "credentials.json"), join(root, "t10501-notes"));
    mkdirSync(join(root, "t10502-wrap"));
    git(join(root, "t10502-wrap"), "clone -q ../origin.git repo");
    writeFileSync(join(root, "t10502-wrap", "repo", "edit.txt"), "uncommitted");
    age(join(root, "t10502-wrap", "repo", "edit.txt"), join(root, "t10502-wrap", "repo"), join(root, "t10502-wrap"));
    writeFileSync(join(root, "notes.txt"), "x");
    age(join(root, "notes.txt"), join(root, "origin.git"));
    mkdirSync(join(root, "t10503-wrap"));
    git(join(root, "t10503-wrap"), "clone -q ../origin.git repo");
    git(join(root, "t10503-wrap", "repo"), "commit -q --no-gpg-sign --allow-empty -m local");
    age(join(root, "t10503-wrap"), join(root, "t10503-wrap", "repo"));
    mkdirSync(join(root, "t10504-deep", "apps"), { recursive: true });
    git(join(root, "t10504-deep", "apps"), "clone -q ../../origin.git repo");
    git(join(root, "t10504-deep", "apps", "repo"), "commit -q --no-gpg-sign --allow-empty -m local");
    for (const p of [join(root, "t10504-deep", "apps", "repo"), join(root, "t10504-deep", "apps"), join(root, "t10504-deep")]) age(p);
    // 30 days idle is under a 60-day stale threshold: plain dirs and dirty checkouts stay
    const res = await reapScratch({ resources: { scratch_dirs: [root], scratch_stale_days: 60 } }, new Set(), true);
    expect(res.removed).toBe(1);
    expect(existsSync(clone)).toBe(false); // pushed and clean: safe to reclaim
    expect(existsSync(join(root, "t10501-notes", "credentials.json"))).toBe(true);
    expect(existsSync(join(root, "t10502-wrap", "repo", "edit.txt"))).toBe(true);
    expect(existsSync(join(root, "notes.txt"))).toBe(true);
    // past the default 3 days they go, except the wrapper holding a commit no remote has
    const res2 = await reapScratch({ resources: { scratch_dirs: [root] } }, new Set(), true);
    expect(res2.removed).toBe(3);
    expect(existsSync(join(root, "notes.txt"))).toBe(false); // loose files at the root go after the stale days too
    expect(existsSync(join(root, "t10501-notes"))).toBe(false);
    expect(existsSync(join(root, "t10502-wrap"))).toBe(false);
    expect(existsSync(join(root, "t10503-wrap", "repo"))).toBe(true);
    expect(existsSync(join(root, "t10504-deep", "apps", "repo"))).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 180_000); // dozens of git processes; a timed-out body also keeps running and shares the next test's reap pass

test("reapScratch spreads a pass over ticks by its time budget and reports the totals once", async () => {
  const { reapScratch } = require("../src/resources");
  const root = mkdtempSync(join(tmpdir(), "noop-reap-budget-"));
  const old = new Date(Date.now() - 30 * 86400e3);
  try {
    for (const n of ["a.log", "b.log", "c.log"]) { writeFileSync(join(root, n), "x"); utimesSync(join(root, n), old, old); }
    const cfg = { resources: { scratch_dirs: [root] } };
    // a zero budget still judges one entry per tick, so the pass always ends
    expect(await reapScratch(cfg, new Set(), false, 0, 0)).toEqual({ removed: 0, bytes: 0, kept: 0 });
    expect(await reapScratch(cfg, new Set(), false, 6 * 3600_000, 0)).toEqual({ removed: 0, bytes: 0, kept: 0 }); // continues within the interval
    expect(await reapScratch(cfg, new Set(), false, 6 * 3600_000, 0)).toEqual({ removed: 3, bytes: 3, kept: 0 });
    expect(await reapScratch(cfg, new Set(), false, 6 * 3600_000, 0)).toEqual({ removed: 0, bytes: 0, kept: 0 }); // next pass waits
    for (const n of ["d.log", "e.log"]) { writeFileSync(join(root, n), "x"); utimesSync(join(root, n), old, old); }
    expect(await reapScratch(cfg, new Set(), false, 0, 0)).toEqual({ removed: 0, bytes: 0, kept: 0 });
    expect(await reapScratch(cfg, new Set(), true, 0, 0)).toEqual({ removed: 2, bytes: 2, kept: 0 }); // force finishes, keeping the totals
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("gitWork reaps checkouts that only ever moved HEAD, such as reviews of a pull or merge request head", async () => {
  const { gitWork } = require("../src/resources");
  const { $ } = require("bun");
  const root = mkdtempSync(join(tmpdir(), "noop-review-"));
  try {
    const remote = join(root, "remote.git"), author = join(root, "author");
    const g = (dir: string, ...a: string[]) => $`git -C ${dir} -c user.name=t -c user.email=t@t -c commit.gpgSign=false ${a}`.quiet();
    await $`git init -q --bare --initial-branch=main ${remote}`.quiet(); // runners differ on the default branch; clones must check main out
    await $`git clone -q ${remote} ${author}`.quiet();
    await g(author, "commit", "-q", "--allow-empty", "-m", "base");
    await g(author, "push", "-q", "origin", "HEAD:main");
    await g(author, "commit", "-q", "--allow-empty", "-m", "pr");
    await g(author, "push", "-q", "origin", "HEAD:refs/merge-requests/7/head"); // server-side only, no branch has it
    const review = async (name: string) => {
      const d = join(root, name);
      await $`git clone -q ${remote} ${d}`.quiet();
      await g(d, "fetch", "-q", "origin", "refs/merge-requests/7/head");
      return d;
    };
    const none = async () => [];

    const detached = await review("detached");
    await g(detached, "checkout", "-q", "FETCH_HEAD");
    expect(await gitWork(detached, none)).toBe(false); // was "commits" forever: no remote-tracking branch has the head
    await g(detached, "checkout", "-q", "main");
    await g(detached, "checkout", "-q", "--detach", "FETCH_HEAD");
    expect(await gitWork(detached, none)).toBe(false); // moving around is still only moving

    const branch = await review("branch");
    await g(branch, "checkout", "-q", "-b", "review-7", "FETCH_HEAD");
    expect(await gitWork(branch, none)).toBe(false);
    await g(branch, "commit", "-q", "--allow-empty", "-m", "fixup");
    expect(await gitWork(branch, none)).toBe("commits"); // a commit on top exists nowhere else
    await g(branch, "checkout", "-q", "--detach", "FETCH_HEAD");
    expect(await gitWork(branch, none)).toBe("commits"); // ...even after HEAD moves off it

    const stashed = await review("stashed");
    await g(stashed, "checkout", "-q", "FETCH_HEAD");
    writeFileSync(join(stashed, "edit.txt"), "x");
    await g(stashed, "add", "edit.txt");
    await g(stashed, "stash", "-q");
    expect(await gitWork(stashed, none)).toBe("commits"); // a stash is work too

    const fetched = await review("fetched");
    await g(fetched, "fetch", "-q", "origin", "refs/merge-requests/7/head:mr-7");
    expect(await gitWork(fetched, none)).toBe("commits"); // HEAD never stood on it: no proof either way

    const expired = await review("expired");
    await g(expired, "checkout", "-q", "FETCH_HEAD");
    const log = join(expired, ".git", "logs", "HEAD");
    writeFileSync(log, readFileSync(log, "utf8").split("\n").slice(1).join("\n")); // gc expired the first entries
    expect(await gitWork(expired, none)).toBe("commits");

    // moving HEAD onto a commit proves nothing about where it was made: these were made here, so they stay
    const stashReset = await review("stash-reset");
    writeFileSync(join(stashReset, "wip.txt"), "x");
    await g(stashReset, "add", "wip.txt");
    await g(stashReset, "stash", "-q");
    await g(stashReset, "reset", "-q", "--hard", "stash@{0}");
    await g(stashReset, "stash", "drop", "-q");
    expect(await gitWork(stashReset, none)).toBe("commits");

    const plumbed = await review("plumbed");
    const tree = (await g(plumbed, "rev-parse", "HEAD^{tree}")).stdout.toString().trim();
    const made = (await g(plumbed, "commit-tree", tree, "-p", "HEAD", "-m", "made here")).stdout.toString().trim();
    await g(plumbed, "reset", "-q", "--hard", made);
    expect(await gitWork(plumbed, none)).toBe("commits");

    const ff = await review("ff");
    const gone = join(root, "gone");
    await g(ff, "worktree", "add", "-q", "-b", "feat", gone);
    await g(gone, "commit", "-q", "--allow-empty", "-m", "real work");
    await g(ff, "worktree", "remove", gone);
    await g(ff, "merge", "-q", "--ff-only", "feat");
    expect(await gitWork(ff, none)).toBe("commits"); // made in a worktree that is gone now

    const local = await review("local");
    const ltree = (await g(local, "rev-parse", "HEAD^{tree}")).stdout.toString().trim();
    const lmade = (await g(local, "commit-tree", ltree, "-p", "HEAD", "-m", "made here")).stdout.toString().trim();
    await g(local, "fetch", "-q", ".", lmade); // FETCH_HEAD lists it, but "of ." is no remote
    await g(local, "checkout", "-q", "FETCH_HEAD");
    expect(await gitWork(local, none)).toBe("commits");

    const bySha = await review("by-sha");
    const stree = (await g(bySha, "rev-parse", "HEAD^{tree}")).stdout.toString().trim();
    const smade = (await g(bySha, "commit-tree", stree, "-p", "HEAD", "-m", "made here")).stdout.toString().trim();
    await g(bySha, "fetch", "-q", "origin", smade); // already here: nothing transferred, FETCH_HEAD still lists it
    await g(bySha, "checkout", "-q", "FETCH_HEAD");
    expect(await gitWork(bySha, none)).toBe("commits");

    const selfRemote = await review("self-remote");
    const rtree = (await g(selfRemote, "rev-parse", "HEAD^{tree}")).stdout.toString().trim();
    const rmade = (await g(selfRemote, "commit-tree", rtree, "-p", "HEAD", "-m", "made here")).stdout.toString().trim();
    await g(selfRemote, "update-ref", "refs/heads/side", rmade);
    await g(selfRemote, "remote", "add", "self", ".");
    await g(selfRemote, "fetch", "-q", "--refmap=", "self", "refs/heads/side"); // no refs/remotes/self/side, which would count as pushed
    await g(selfRemote, "checkout", "-q", "FETCH_HEAD");
    expect(await gitWork(selfRemote, none)).toBe("commits"); // "fetched" from itself

    const main = await review("main");
    const wt = join(root, "wt");
    await g(main, "worktree", "add", "-q", "--detach", wt, "FETCH_HEAD");
    expect(await gitWork(wt, none)).toBe(false); // removing a linked worktree keeps the shared objects
    await g(main, "checkout", "-q", "FETCH_HEAD");
    expect(await gitWork(main, none)).toBe("commits"); // another worktree may have made commits in these objects
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 180_000); // dozens of git spawns: ~5 s idle, but over 60 s on this suite's self-update runs at load 20-40/8 cores with swap full

test("gitWork only trusts heads FETCH_HEAD lists as fetched from a configured remote", async () => {
  const { gitWork, fetchUrl } = require("../src/resources");
  // as git writes them into FETCH_HEAD (seen with git 2.50)
  expect(fetchUrl("git@github.com:longbridge/nsh.git")).toBe("github.com:longbridge/nsh");
  expect(fetchUrl("https://oauth2:tok@gitlab.example.com/whale/app.git/")).toBe("https://gitlab.example.com/whale/app");
  expect(fetchUrl("ssh://git@host:22/a/b.git")).toBe("ssh://host:22/a/b");
  expect(fetchUrl("/srv/repos/a.git")).toBe("/srv/repos/a");
  const { $ } = require("bun");
  const root = mkdtempSync(join(tmpdir(), "noop-fetched-"));
  try {
    const remote = join(root, "remote.git"), author = join(root, "author"), other = join(root, "other.git");
    const g = (dir: string, ...a: string[]) => $`git -C ${dir} -c user.name=t -c user.email=t@t -c commit.gpgSign=false ${a}`.quiet();
    await $`git init -q --bare --initial-branch=main ${remote}`.quiet(); // runners differ on the default branch; clones must check main out
    await $`git init -q --bare ${other}`.quiet();
    await $`git clone -q ${remote} ${author}`.quiet();
    await g(author, "commit", "-q", "--allow-empty", "-m", "base");
    await g(author, "push", "-q", "origin", "HEAD:main");
    await g(author, "commit", "-q", "--allow-empty", "-m", "pr");
    await g(author, "push", "-q", other, "HEAD:refs/heads/pr"); // only on a repo that is not this checkout's remote
    const d = join(root, "d");
    await $`git clone -q ${remote} ${d}`.quiet();
    await g(d, "fetch", "-q", other, "pr");
    await g(d, "checkout", "-q", "FETCH_HEAD");
    expect(await gitWork(d, async () => [])).toBe("commits");
    await g(d, "remote", "add", "fork", `file://${other}/`); // FETCH_HEAD wrote the path, the remote is a file:// URL
    expect(await gitWork(d, async () => [])).toBe("commits");
    await g(d, "remote", "set-url", "fork", other);
    expect(await gitWork(d, async () => [])).toBe(false); // ".git" and trailing slashes compare like FETCH_HEAD writes them
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("gitWork treats broken worktrees as files and merged or closed PR branches as pushed", async () => {
  const { gitWork, brokenWorktree } = require("../src/resources");
  const { $ } = require("bun");
  const root = mkdtempSync(join(tmpdir(), "noop-gitwork-"));
  try {
    const remote = join(root, "remote.git"), clone = join(root, "clone");
    await $`git init -q --bare --initial-branch=main ${remote}`.quiet(); // runners differ on the default branch; clones must check main out
    await $`git clone -q ${remote} ${clone}`.quiet();
    const git = (...a: string[]) => $`git -C ${clone} -c user.name=t -c user.email=t@t -c commit.gpgSign=false ${a}`.quiet();
    await git("commit", "-q", "--allow-empty", "-m", "base");
    await git("push", "-q", "origin", "HEAD:main");
    await git("fetch", "-q");
    expect(await gitWork(clone, async () => [])).toBe(false);
    await git("checkout", "-q", "-b", "agent/T-1-x");
    await git("commit", "-q", "--allow-empty", "-m", "work");
    const tip = (await git("rev-parse", "HEAD")).stdout.toString().trim();
    expect(await gitWork(clone, async () => [])).toBe("commits"); // no PR
    expect(await gitWork(clone, async (_d: string, b: string) => b === "agent/T-1-x" ? [["MERGED", tip]] : [])).toBe(false);
    expect(await gitWork(clone, async () => [["CLOSED", tip]])).toBe(false);
    expect(await gitWork(clone, async () => [["MERGED", "f".repeat(40)]])).toBe("commits"); // another PR's head
    await git("commit", "-q", "--allow-empty", "-m", "after merge");
    expect(await gitWork(clone, async () => [["MERGED", tip]])).toBe("commits"); // commits made after the PR closed
    await git("reset", "-q", "--hard", tip);
    writeFileSync(join(clone, "edit.txt"), "x");
    expect(await gitWork(clone, async () => [["MERGED", tip]])).toBe("files"); // uncommitted edits still count
    await git("checkout", "-q", "--detach");
    rmSync(join(clone, "edit.txt"));
    expect(await gitWork(clone, async () => [["MERGED", tip]])).toBe("commits"); // detached HEAD has no PR to ask about

    const orphan = join(root, "orphan");
    mkdirSync(orphan);
    writeFileSync(join(orphan, ".git"), `gitdir: ${join(root, "gone", ".git", "worktrees", "orphan")}\n`);
    expect(brokenWorktree(orphan)).toBe(true);
    expect(brokenWorktree(clone)).toBe(false);
    expect(await gitWork(orphan, async () => [])).toBe("files");
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 180_000); // dozens of git spawns: ~5 s idle, but over 60 s on this suite's self-update runs at load 20-40/8 cores with swap full
