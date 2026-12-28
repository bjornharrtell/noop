import "./test-isolation";
// Data sync: ~/.noop/data is a local working mirror of the fleet files stored in the owner's own
// Cloudflare Worker (backend/cloud/src/files.ts). Agents and code keep reading/writing plain files; this module
//   pull()        applies remote changes since the last seen rev (remote wins for paths changed on both sides,
//                 except pure appends on both sides, which are merged so journals/memory don't lose lines),
//   commitPush()  sends local changes (vs. the recorded hashes) through the compare-and-swap commit API;
//                 a 409 means someone else changed one of our base versions → pull, and return false if we lost,
//   revertLocal() / resetToUpstream() discard local edits.
// Machine-local state next to DATA: noop.toml (cloud url + machine token), sync.json (rev + per-path version/hash),
// sync-base/ (content of each path as last synced; used to revert and to merge appends), sync.lock (cross-process).
// Modes: remote (noop.toml has [cloud] url + [server] token) · HUB_SYNC=local (no remote; commits are no-ops) ·
//        HUB_SYNC_FAKE=<sqlite file> (offline tests: the real Worker module over bun:sqlite, in-process).
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { hostname } from "node:os";
import { machineName } from "./machine";
import { LAZY_PUSH_MS, PULL_MIN_MS, latestOnly } from "../cloud/src/budget";
import { isDamaged, nulCount, writeFileDurable } from "./integrity";

export const MAX_FILE = 1_500_000;

// ------------------------------------------------------------------ locations (resolved lazily so tests can repoint DATA)
let dataDir = "", homeDir = "";
/** home defaults to the folder containing the mirror. */
export function setSyncData(dir: string, home = dirname(dir)) { dataDir = dir; homeDir = home; transport = undefined; }
const D = () => dataDir;
const HOME = () => homeDir;
export const hubTomlPath = () => process.env.HUB_CONF || join(HOME(), "noop.toml");
const STATE = () => join(HOME(), "sync.json");
const BASE = () => join(HOME(), "sync-base");
const LOCK = () => join(HOME(), "sync.lock");
/** Machine-local folders next to the mirror (integrity.ts recovers from the first, snapshots into the second). */
export const syncBaseDir = () => BASE();
export const snapshotDir = () => join(HOME(), "memory-snapshots");

// ------------------------------------------------------------------ machine-local bootstrap config (noop.toml)
export function readHubToml(): Record<string, any> {
  try { return existsSync(hubTomlPath()) ? Bun.TOML.parse(readFileSync(hubTomlPath(), "utf8")) as any : {}; } catch { return {}; }
}
/** Merge sections into noop.toml (string values only). */
export function writeHubToml(patch: Record<string, Record<string, string>>) {
  const cur = readHubToml();
  for (const [s, kv] of Object.entries(patch)) cur[s] = { ...(cur[s] ?? {}), ...kv };
  const q = (v: unknown) => JSON.stringify(String(v));
  const text = "# machine-local Noop bootstrap (never synced): your Worker URL + this machine's token\n" +
    Object.entries(cur).map(([s, kv]) => `[${s}]\n${Object.entries(kv as object).map(([k, v]) => `${k} = ${q(v)}`).join("\n")}\n`).join("\n");
  mkdirSync(dirname(hubTomlPath()), { recursive: true });
  writeFileSync(hubTomlPath(), text);
  try { chmodSync(hubTomlPath(), 0o600); } catch {}
}

// ------------------------------------------------------------------ transport
export type Reply = { status: number; json: any } | null; // null = network failure
export type Transport = ((path: string, init?: { method?: string; body?: unknown }) => Promise<Reply>) & { meter?: { requests: number; rowsWritten: number } };
let transport: Transport | null | undefined;
export function setTransport(t: Transport | null) { transport = t; }

/** How far the server's clock is ahead of this machine's (ms), from the Date header of the last reply; 0 until one
 *  arrives. A machine whose clock is hours off (a dual-boot PC whose Windows reads the hardware clock as local time)
 *  stamped heartbeats hours in the past, so every other machine counted it offline while it ran fine (T-12561). */
let skewMs = 0;
export const clockSkewMs = () => skewMs;
/** Record the server's clock from a reply. The header has 1s resolution and the round trip adds its own delay,
 *  so small differences are noise and stay 0. */
export function noteServerDate(date: string | null | undefined, sentAt: number, receivedAt: number) {
  const server = date ? Date.parse(date) : NaN;
  if (!Number.isFinite(server)) return;
  const d = server - (sentAt + receivedAt) / 2;
  skewMs = Math.abs(d) < 60_000 ? 0 : d;
}

function httpTransport(url: string, token: string): Transport {
  const base = url.replace(/\/$/, "");
  return async (path, init = {}) => {
    try {
      const sentAt = Date.now();
      const r = await fetch(base + path, {
        method: init.method ?? "GET", body: init.body === undefined ? undefined : JSON.stringify(init.body),
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "X-Noop-Host": process.env.HUB_HOST || machineName() }, signal: AbortSignal.timeout(60_000),
      });
      noteServerDate(r.headers.get("date"), sentAt, Date.now());
      return { status: r.status, json: await r.json().catch(() => ({})) };
    } catch { return null; }
  };
}

/** In-process fake: the real Worker module over a bun:sqlite file (shared by all processes using the same file). */
export async function fakeTransport(file: string, actor = hostname()): Promise<Transport> {
  const { Database } = await import("bun:sqlite");
  const { initFilesSchema, handleFiles } = await import("../cloud/src/files");
  const db = new Database(file, { create: true });
  db.exec("PRAGMA busy_timeout = 10000; PRAGMA journal_mode = WAL;");
  const conv = (v: unknown) => (v instanceof ArrayBuffer ? new Uint8Array(v) : v);
  const sql = {
    exec(q: string, ...b: any[]) {
      if (!b.length && q.trim().replace(/;\s*$/, "").includes(";")) { db.exec(q); return { toArray: () => [] }; }
      const rows = db.query(q).all(...b.map(conv) as any[]);
      return { toArray: () => rows as any[] };
    },
  };
  initFilesSchema(sql);
  const meter = { requests: 0, rowsWritten: 0 }; // what the free plan would bill (rows changed; Cloudflare also counts index rows)
  const changes = () => Number((db.query("SELECT total_changes() AS n").get() as { n: number }).n);
  const t: Transport = async (path, init = {}) => {
    meter.requests++;
    const c0 = changes();
    const req = new Request(`http://fake${path}`, { method: init.method ?? "GET", body: init.body === undefined ? undefined : JSON.stringify(init.body) });
    // a real DO runs one request at a time; BEGIN IMMEDIATE gives the same isolation across processes
    db.exec("BEGIN IMMEDIATE");
    try {
      const r = await handleFiles(sql, req, new URL(req.url), process.env.HUB_HOST || actor);
      db.exec("COMMIT");
      meter.rowsWritten += changes() - c0;
      return r ? { status: r.status, json: await r.json() } : { status: 404, json: {} };
    } catch (e) { db.exec("ROLLBACK"); throw e; }
  };
  t.meter = meter;
  return t;
}

async function getTransport(): Promise<Transport | null> {
  if (transport !== undefined) return transport;
  if (process.env.HUB_SYNC_FAKE) return (transport = await fakeTransport(process.env.HUB_SYNC_FAKE));
  if (process.env.HUB_SYNC === "local") return (transport = null);
  const h = readHubToml();
  const url = h.cloud?.url, token = h.server?.token;
  return (transport = url && token ? httpTransport(String(url), String(token)) : null);
}
/** The shared config names a different Worker (the hub moved, e.g. to another account): switch this machine to it. */
export function adoptCloudUrl(url: unknown): boolean {
  const next = String(url ?? "").replace(/\/$/, "");
  if (!/^https:\/\//.test(next) || process.env.HUB_SYNC_FAKE || process.env.HUB_SYNC === "local") return false;
  const cur = String(readHubToml().cloud?.url ?? "").replace(/\/$/, "");
  if (!cur || cur === next) return false;
  writeHubToml({ cloud: { url: next } });
  transport = undefined;
  console.error(`sync: the hub moved, now syncing with ${next}`);
  return true;
}
export async function syncMode(): Promise<"remote" | "local"> { return (await getTransport()) ? "remote" : "local"; }

// ------------------------------------------------------------------ pacing (Cloudflare free plan: backend/cloud/src/budget.ts)
/** Clock and intervals, replaceable in tests. pullMinMs: a pull this soon after the last one is skipped (commits still
 *  detect races through compare-and-swap). lazyPushMs: journals/heartbeats go up at most this often (see pushable). */
export const syncTiming = { now: () => Date.now(), pullMinMs: PULL_MIN_MS, lazyPushMs: LAZY_PUSH_MS };
const lastPull = new Map<string, number>(), lastPush = new Map<string, number>(); // per mirror (tests switch between hosts)
// when journals/heartbeats last went up, and when a commit with them was last tried (a 429 counts), per mirror
const lastPeriodic = new Map<string, number>(), lastPeriodicTry = new Map<string, number>();

// ------------------------------------------------------------------ state
type Entry = { v: number; h: string; m: number; s: number };
type State = { rev: number; files: Record<string, Entry> };
function loadState(): State {
  try { return JSON.parse(readFileSync(STATE(), "utf8")); } catch { return { rev: 0, files: {} }; }
}
function saveState(s: State) {
  mkdirSync(HOME(), { recursive: true });
  const tmp = `${STATE()}.tmp-${process.pid}`;
  writeFileDurable(tmp, JSON.stringify(s)); // a zero-filled sync.json would make every file look new on the next start
  renameSync(tmp, STATE());
}

const hash = (b: Uint8Array) => new Bun.CryptoHasher("sha256").update(b).digest("hex");
const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
const unb64 = (s: string) => new Uint8Array(Buffer.from(s, "base64"));

/** Paths never synced: machine-local config, logs, locks, git leftovers, editor/tmp files. */
export function ignored(rel: string): boolean {
  const parts = rel.split("/");
  const first = parts[0], name = parts[parts.length - 1];
  // locks/: agents' per-machine mkdir locks (e.g. locks/cargo); syncing them leaks one machine's lock to the others
  if (first === ".git" || first.startsWith(".git.bak") || first === "logs" || first === "locks" || rel === "config.local.toml") return true;
  return /^\.sync-tmp-|\.tmp$|~$|\.sw[po]$|^\.DS_Store$|^#.*#$/.test(name) || parts.includes(".git");
}

function walk(dir = D(), rel = "", out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (ignored(r)) continue;
    if (e.isDirectory()) walk(join(dir, e.name), r, out);
    else if (e.isFile()) out.push(r);
  }
  return out;
}

function readLocal(rel: string): Uint8Array | null {
  try { return new Uint8Array(readFileSync(join(D(), rel))); } catch { return null; }
}
function writeAtomic(abs: string, data: Uint8Array) {
  mkdirSync(dirname(abs), { recursive: true });
  const tmp = join(dirname(abs), `.sync-tmp-${process.pid}-${Math.random().toString(36).slice(2)}`);
  writeFileDurable(tmp, data); // flush before the rename: otherwise a power loss can leave the new name on zero-filled data
  // x/y was deleted and x is now a file: the empty directory x is left behind; a non-empty one still throws
  if (existsSync(abs) && statSync(abs).isDirectory()) rmdirSync(abs);
  renameSync(tmp, abs);
}
/** Delete a synced file; skips a path that is now a directory or sits under what is now a file (x ↔ x/y flips). */
function rmFile(abs: string) {
  if (existsSync(abs) && !statSync(abs).isDirectory()) rmSync(abs);
}

// ------------------------------------------------------------------ damaged files (zero-filled by a crash mid-write)
// A damaged local file is never pushed and never copied into sync-base (that copy is what recovery restores from), and a
// damaged remote version never replaces a good local file. Each new case is reported once through takeDamageAlerts().
export type DamageAlert = { path: string; bytes: number; nul: number; side: "local" | "remote" };
const damageSeen = new Map<string, string>(), damageNew: DamageAlert[] = [];
const seenKey = (rel: string) => `${HOME()}|${rel}`; // per mirror (tests switch between hosts)
function noteDamaged(rel: string, data: Uint8Array, side: DamageAlert["side"]) {
  const sig = `${side}:${data.length}:${hash(data)}`;
  if (damageSeen.get(seenKey(rel)) === sig) return;
  damageSeen.set(seenKey(rel), sig);
  const a = { path: rel, bytes: data.length, nul: nulCount(data), side };
  damageNew.push(a);
  console.error(`sync: ${rel} (${side}) is damaged: ${a.nul} of ${a.bytes} bytes are NUL; not syncing it`);
}
/** Damage found since the last call (each distinct case once). */
export function takeDamageAlerts(): DamageAlert[] { return damageNew.splice(0); }
function setBase(rel: string, data: Uint8Array | null) {
  const f = join(BASE(), rel);
  if (data) writeAtomic(f, data); else rmFile(f);
}
const getBase = (rel: string): Uint8Array | null => { try { return new Uint8Array(readFileSync(join(BASE(), rel))); } catch { return null; } };
/** Stamp of a local file for the sync state. A file written within the last 2 s gets m = -1 so the next scan
 *  rehashes it: a same-size rewrite inside the filesystem's timestamp tick would otherwise keep the stamp and
 *  never be pushed, even after an intermediate no-op scan refreshed it. */
function stamp(rel: string): { m: number; s: number } {
  try { const st = statSync(join(D(), rel)); return { m: Date.now() - st.mtimeMs < 2000 ? -1 : st.mtimeMs, s: st.size }; } catch { return { m: -1, s: -1 }; }
}

/** An oversized file is reported once per (mirror, path, size): the scan runs every tick, and the same file used to
 *  print the same line on each one of them. */
const skipSeen = new Map<string, number>();
function noteSkipped(rel: string, bytes: number) {
  const k = `${HOME()}|${rel}`;
  if (skipSeen.get(k) === bytes) return;
  skipSeen.set(k, bytes);
  console.error(`sync: skipping ${rel} (${bytes} bytes > ${MAX_FILE}); keep large files outside the data folder`);
}

export type Change = { path: string; base_version: number; content?: string; deleted?: true; _bytes?: Uint8Array; _hash?: string };

/** Local changes vs. the recorded state. Updates mtime/size stamps of unchanged files in `st`. */
export function scan(st: State): Change[] {
  const changes: Change[] = [];
  const seen = new Set<string>();
  for (const rel of walk()) {
    seen.add(rel);
    const e = st.files[rel];
    const { m, s } = stamp(rel);
    if (e && e.m >= 0 && e.m === m && e.s === s) continue;
    // Decide from the stat size before reading: an oversized file is never synced, and reading it whole on every
    // scan only to learn it is still over the limit re-read megabytes each tick.
    if (s > MAX_FILE) { noteSkipped(rel, s); continue; }
    const data = readLocal(rel);
    if (!data) continue;
    if (data.length > MAX_FILE) { noteSkipped(rel, data.length); continue; }
    const h = hash(data);
    if (e && e.h === h) { e.m = m; e.s = s; continue; }
    if (isDamaged(rel, data)) { noteDamaged(rel, data, "local"); continue; } // zero-filled by a crash: keep the good copy upstream and in sync-base
    damageSeen.delete(seenKey(rel));
    changes.push({ path: rel, base_version: e?.v ?? 0, content: b64(data), _bytes: data, _hash: h });
  }
  // deletions first: the Worker assigns revs in this order, so x/y is gone everywhere before x is written as a file
  const gone: Change[] = [];
  for (const [rel, e] of Object.entries(st.files)) if (!seen.has(rel) && !ignored(rel)) gone.push({ path: rel, base_version: e.v, deleted: true });
  return [...gone, ...changes];
}

// ------------------------------------------------------------------ cross-process lock (CLI commands vs. the daemon)
async function withLock<T>(fn: () => Promise<T>): Promise<T> {
  mkdirSync(HOME(), { recursive: true });
  const deadline = Date.now() + 60_000;
  for (;;) {
    try { mkdirSync(LOCK()); break; } catch {
      try { if (Date.now() - statSync(LOCK()).mtimeMs > 120_000) { rmSync(LOCK(), { recursive: true, force: true }); continue; } } catch { continue; }
      if (Date.now() > deadline) throw new Error(`sync: lock ${LOCK()} held for over a minute`);
      await Bun.sleep(50);
    }
  }
  try { return await fn(); } finally { rmSync(LOCK(), { recursive: true, force: true }); }
}

// ------------------------------------------------------------------ pull
const dec = new TextDecoder("utf-8", { fatal: true });
const text = (b: Uint8Array | null) => { if (!b) return null; try { return dec.decode(b); } catch { return null; } };

/** Both sides only appended to the common base → remote + our appended tail. Journals of the same day start
 *  with the same header even without a base. Append-only paths that diverged otherwise merge by line union;
 *  anything else: null (remote wins, local edit reported lost). Never emits conflict markers. */
/** Append-only paths: lines are only ever added, so any two versions merge by union (never conflict markers). */
export const appendOnly = (rel: string) =>
  rel.startsWith("journal/") || rel.startsWith("logs/") || rel === "memory/lessons.md" || rel === "memory/judge-feedback.md";

const MARKER = /^(<{7}|={7}|>{7})( |$)/;
export const hasConflictMarkers = (s: string) => s.split("\n").some((l) => MARKER.test(l));

/** Line union: remote in order, then local lines remote lacks (multiset-aware, so repeated lines survive). */
export function unionLines(local: string, remote: string): string {
  const have = new Map<string, number>();
  const rl = remote.split("\n").filter((l) => !MARKER.test(l));
  if (rl[rl.length - 1] === "") rl.pop();
  for (const l of rl) have.set(l, (have.get(l) ?? 0) + 1);
  const out = [...rl];
  for (const l of local.split("\n").filter((l) => !MARKER.test(l))) {
    const n = have.get(l) ?? 0;
    if (n > 0) have.set(l, n - 1); else if (l !== "") out.push(l);
  }
  return out.join("\n") + "\n";
}

export function mergeAppend(rel: string, base: Uint8Array | null, local: Uint8Array, remote: Uint8Array): Uint8Array | null {
  const l = text(local), r = text(remote);
  if (l == null || r == null) return null;
  const fast = mergeTail(rel, base, l, r);
  if (fast != null) return new TextEncoder().encode(fast);
  return appendOnly(rel) ? new TextEncoder().encode(unionLines(l, r)) : null;
}

function mergeTail(rel: string, base: Uint8Array | null, l: string, r: string): string | null {
  let b = text(base);
  if (b == null) {
    if (!rel.startsWith("journal/")) return null;
    const head = l.split("\n")[0];
    if (head !== r.split("\n")[0]) return null;
    b = head + "\n";
    while (l.startsWith(b + "\n") && r.startsWith(b + "\n")) b += "\n";
  }
  if (!b || !l.startsWith(b) || !r.startsWith(b)) return null;
  const tail = l.slice(b.length);
  return r + (r.endsWith("\n") || !r ? "" : "\n") + tail;
}

type Remote = { path: string; version: number; hash: string | null; deleted: boolean; content: string | null };

/** Apply one remote row. Returns "lost" when a local edit was overwritten. */
function applyRemote(st: State, f: Remote): "ok" | "merged" | "lost" {
  if (ignored(f.path) || f.path.includes("..")) return "ok";
  const abs = join(D(), f.path);
  const e = st.files[f.path];
  if (e && e.v >= f.version) return "ok"; // our own commit echoing back (local may have moved on since)
  const local = readLocal(f.path);
  const lh = local ? hash(local) : null;
  const remote = f.deleted || f.content == null ? null : unb64(f.content);
  // A zero-filled version in the Worker (pushed by a machine without this guard) never goes into sync-base. A good local file
  // stays, recorded as an edit of the remote version, so the next commit pushes it over the damaged one.
  const badRemote = !!remote && isDamaged(f.path, remote);
  if (badRemote) {
    noteDamaged(f.path, remote!, "remote");
    if (local && !isDamaged(f.path, local)) { st.files[f.path] = { v: f.version, h: f.hash ?? hash(remote!), m: -1, s: -1 }; return "ok"; }
  }
  const modified = lh !== (e?.h ?? null);
  let outcome: "ok" | "merged" | "lost" = "ok";
  let write: Uint8Array | null = remote;
  if (modified && lh !== f.hash) {
    const merged = local && remote ? mergeAppend(f.path, getBase(f.path), local, remote) : null;
    if (merged) { write = merged; outcome = "merged"; } else if (local || remote) outcome = "lost";
    if (outcome === "lost") console.error(`sync: ${f.path} changed remotely and locally — keeping the remote version`);
  }
  if (write) { if (!local || hash(write) !== lh) writeAtomic(abs, write); } else rmFile(abs);
  if (!badRemote) setBase(f.path, remote); // else keep the last good copy: integrity.recoverMemory restores from it
  if (remote) st.files[f.path] = { v: f.version, h: f.hash ?? hash(remote), ...(outcome === "merged" || badRemote ? { m: -1, s: -1 } : stamp(f.path)) }; // badRemote: local is damaged too and gets restored in place, maybe within the same mtime tick and size
  else delete st.files[f.path];
  return outcome;
}

/** Progress after each page of a pull: files and (decoded) bytes received so far. */
export type PullProgress = (files: number, bytes: number) => void;

async function _pull(st: State, t: Transport, progress?: PullProgress): Promise<{ ok: boolean; lost: Set<string>; seen: Set<string> }> {
  const lost = new Set<string>(), seen = new Set<string>();
  let files = 0, bytes = 0;
  for (let page = 0; page < 10_000; page++) {
    const r = await t(`/api/files/changes?since=${st.rev}`);
    if (!r || r.status !== 200) { if (r) console.error(`sync: pull failed ${r.status} ${JSON.stringify(r.json).slice(0, 200)}`); return { ok: false, lost, seen }; }
    if (!Array.isArray(r.json?.files) || typeof r.json.rev !== "number") { console.error(`sync: pull got a malformed reply ${JSON.stringify(r.json).slice(0, 200)}`); return { ok: false, lost, seen }; }
    for (const f of r.json.files as Remote[]) { seen.add(f.path); if (applyRemote(st, f) === "lost") lost.add(f.path); }
    st.rev = r.json.rev;
    saveState(st);
    if (progress) {
      files += r.json.files.length;
      for (const f of r.json.files as Remote[]) bytes += Math.floor((f.content?.length ?? 0) * 3 / 4);
      progress(files, bytes);
    }
    if (!r.json.more) break;
  }
  return { ok: true, lost, seen };
}

export async function pull(opts: { force?: boolean; progress?: PullProgress } = {}): Promise<boolean> {
  const t = await getTransport();
  if (!t) return true;
  if (!opts.force && syncTiming.now() - (lastPull.get(HOME()) ?? -Infinity) < syncTiming.pullMinMs) return true;
  return withLock(async () => {
    const ok = (await _pull(loadState(), t, opts.progress)).ok;
    if (ok) lastPull.set(HOME(), syncTiming.now());
    return ok;
  });
}

// ------------------------------------------------------------------ replaced Worker
// A Worker moved to another account or restored from a copy has lower revs than ours: `changes?since=` returns
// nothing forever and every commit conflicts. Detected in commitPush; rebase() re-learns it.
/** Re-learn every path from the replaced Worker. Our files are at least as new as its copy, so where they differ ours
 *  win (append-only files merge) and the next commit pushes them; paths only it has are written here. */
async function rebase(st: State, t: Transport): Promise<boolean> {
  console.error(`sync: the Worker was replaced (its history is behind ours at rev ${st.rev}); re-syncing every path, local versions win`);
  const next: State = { rev: 0, files: {} };
  for (let page = 0; page < 10_000; page++) {
    const r = await t(`/api/files/changes?since=${next.rev}`);
    if (!r || r.status !== 200) return false;
    for (const f of r.json.files as Remote[]) {
      if (ignored(f.path) || f.path.includes("..") || f.deleted || f.content == null) continue;
      const remote = unb64(f.content), local = readLocal(f.path);
      setBase(f.path, remote);
      if (!local) {
        if (st.files[f.path]) { next.files[f.path] = { v: f.version, h: f.hash ?? hash(remote), m: -1, s: -1 }; continue; } // we deleted it since
        writeAtomic(join(D(), f.path), remote);
        next.files[f.path] = { v: f.version, h: f.hash ?? hash(remote), ...stamp(f.path) };
        continue;
      }
      if (hash(local) === (f.hash ?? hash(remote))) { next.files[f.path] = { v: f.version, h: hash(local), ...stamp(f.path) }; continue; }
      const merged = appendOnly(f.path) ? mergeAppend(f.path, null, local, remote) : null;
      if (merged) writeAtomic(join(D(), f.path), merged);
      next.files[f.path] = { v: f.version, h: f.hash ?? hash(remote), m: -1, s: -1 }; // differs → the next scan pushes ours
    }
    next.rev = r.json.rev;
    if (!r.json.more) break;
  }
  st.rev = next.rev; st.files = next.files;
  saveState(st);
  return true;
}

// ------------------------------------------------------------------ commit
function recordCommitted(st: State, changes: Change[], files: { path: string; version: number; hash: string | null; deleted: boolean }[]) {
  const byPath = new Map(changes.map((c) => [c.path, c]));
  for (const f of files) {
    const c = byPath.get(f.path);
    if (f.deleted) { delete st.files[f.path]; setBase(f.path, null); continue; }
    st.files[f.path] = { v: f.version, h: f.hash ?? c?._hash ?? "", ...stamp(f.path) };
    if (c?._bytes) setBase(f.path, c._bytes);
    // edited again while the request was in flight → force a rehash next scan
    if (c?._hash && f.hash !== c._hash) st.files[f.path].m = -1;
    // a same-size rewrite inside the filesystem's timestamp tick would keep this stamp and never be pushed
    else if (Date.now() - st.files[f.path].m < 2000) st.files[f.path].m = -1;
  }
}

/** Journals and heartbeats: rewritten every tick, only their latest state matters. */
const periodic = (p: string) => p.startsWith("journal/") || p.startsWith("fleet/hosts/");

/** What a commit sends now. Journals and heartbeats go up at most once per lazyPushMs, each time as their latest
 *  state; until then they stay local even when a task change is sent, which used to carry every pending heartbeat
 *  and journal along with it (each one a file row plus its index rows on the Durable Object). Other latest-only files
 *  (fleet/update.json, memory/lessons.md, …) still ride along with real changes and wait lazyPushMs when alone.
 *  force sends everything. */
function pushable(changes: Change[], force?: boolean): Change[] {
  if (force) return changes;
  const now = syncTiming.now(), quiet = (at?: number) => now - (at ?? -Infinity) < syncTiming.lazyPushMs;
  // Due ones ride with a real change; alone they go once per interval. A Worker shedding load refuses latest-only
  // commits (429), so after a refused try they wait for the next real change instead of another refused request.
  const real = changes.some((c) => !latestOnly(c.path));
  const due = !quiet(lastPeriodic.get(HOME())) && (real || !quiet(lastPeriodicTry.get(HOME())));
  const send = due ? changes : changes.filter((c) => !periodic(c.path));
  return send.every((c) => latestOnly(c.path)) && !send.some((c) => periodic(c.path)) && quiet(lastPush.get(HOME())) ? [] : send;
}

const wire = (c: Change[]) => c.map(({ _bytes, _hash, ...w }) => w);

/** Commit all local changes. true = pushed (or nothing to do / local mode / only changes that wait, see pushable:
 *  journals and heartbeats go up once per LAZY_PUSH_MS); false = lost a race or offline. force: push those too. */
export async function commitPush(msg: string, opts: { force?: boolean } = {}): Promise<boolean> {
  const t = await getTransport();
  if (!t) return true;
  return withLock(async () => {
    const st = loadState();
    for (let attempt = 0; attempt < 4; attempt++) {
      const changes = scan(st);
      if (!changes.length) { saveState(st); return true; }
      const send = pushable(changes, opts.force);
      if (!send.length) { saveState(st); return true; } // the rest waits locally, see pushable
      const r = await t("/api/files/commit", { method: "POST", body: { msg, changes: wire(send) } });
      if (!r) { saveState(st); return false; } // offline: changes stay pending locally
      const pushed = (ok: boolean) => {
        const at = syncTiming.now();
        lastPush.set(HOME(), at);
        if (send.some((c) => periodic(c.path))) { lastPeriodicTry.set(HOME(), at); if (ok) lastPeriodic.set(HOME(), at); }
      };
      if (r.status === 429) { pushed(false); saveState(st); return false; } // over the Worker's budget: later
      if (r.status === 200) { recordCommitted(st, send, r.json.files); pushed(true); saveState(st); return true; }
      if (r.status !== 409) { console.error(`sync: commit rejected ${r.status}: ${JSON.stringify(r.json).slice(0, 300)}`); saveState(st); return false; }
      const conflicts: string[] = r.json.conflicts ?? [];
      const { ok, lost, seen } = await _pull(st, t);
      if (!ok) return false;
      // a real race leaves the winner's row after our rev, so the pull brings it; none at all → the Worker was replaced
      if (conflicts.length && !conflicts.some((p) => seen.has(p))) { if (!(await rebase(st, t))) return false; continue; }
      if (conflicts.some((p) => lost.has(p))) return false; // someone else won (e.g. claimed the task)
    }
    return false;
  });
}

/** Restore paths (relative to DATA) to their last-synced content (delete if they did not exist). */
export function revertLocal(paths: string[]) {
  for (const rel of paths) {
    const b = getBase(rel);
    if (b) writeAtomic(join(D(), rel), b); else rmSync(join(D(), rel), { force: true });
  }
}

/** Discard every local edit and re-pull. */
export async function resetToUpstream(): Promise<boolean> {
  const t = await getTransport();
  if (!t) return true;
  return withLock(async () => {
    const st = loadState();
    // scan() leaves out zero-filled files (they are not edits to push), but a reset must discard them too
    const damaged = walk().filter((rel) => { const d = readLocal(rel); return !!d && isDamaged(rel, d); });
    revertLocal([...scan(st).map((c) => c.path), ...damaged]);
    for (const e of Object.values(st.files)) e.m = -1;
    return (await _pull(st, t)).ok;
  });
}

/** One-line status for diagnostics. */
export async function syncStatus(): Promise<string> {
  const mode = await syncMode();
  const st = loadState();
  const pending = mode === "remote" ? scan(structuredClone(st)).length : 0;
  return `${mode}${mode === "remote" ? ` → ${readHubToml().cloud?.url ?? process.env.HUB_SYNC_FAKE}` : ""} · rev ${st.rev} · ${Object.keys(st.files).length} files · ${pending} pending`;
}

/** Drop machine sync state (tests / re-init). */
export function resetSyncState() { rmSync(STATE(), { force: true }); rmSync(BASE(), { recursive: true, force: true }); }
export const _test = { loadState };
