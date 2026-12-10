// Insights: only what the owner can act on. Unchecked deliveries grouped by the machine that can check them (each group
// one "verify" dispatch away), and experiments whose keep-or-kill call is due. Team-internal trends (rework rate, time to
// decide, review rounds) stay in the hub's tools/fleet-metrics.py weekly report. Read-only; the primary computes it and
// pushes it to the cloud with the status.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { DATA, list, readDoc, writeDoc } from "./core";

export type VerifyKey = "macos" | "ios" | "android" | "windows" | "screenshot";
export type VerifyTask = { id: string; title: string; days: number };
/** `tasks` every task, newest first (the app shows the first 3, then "show all"); `ids` the same tasks' ids, for the
 *  dispatch message; `oldest` the 3 longest-waiting tasks, kept for apps older than `tasks`. */
export type VerifyGroup = { key: VerifyKey; ids: string[]; oldestDays: number; oldest: VerifyTask[]; tasks: VerifyTask[] };
/** `current` is the ledger's "now: …" segment, or "" when nobody has measured it yet. */
export type Experiment = { name: string; link: string; metric: string; kill: string; checker: string; state: string; current: string; daysLeft: number | null };
export type Insights = { generated: string; verify: VerifyGroup[]; experiments: Experiment[] };

const DAY = 86400e3;
const WINDOW = 14; // days of unchecked deliveries
const DUE = 7; // an experiment is shown from this many days before its kill date
const UNVERIFIED = /没验证|未验证|还没验证|待验收|没在真|not verified|unverified/i;
// What the check needs, most specific first: a phone check that also mentions macOS (Catalyst, the simulator host) is a
// phone check. Linux real-window checks are screenshots (tools/headless-verify.sh). Anything else — a release nobody
// installed, a "真机" without a platform — has no machine to send it to and is not shown.
const GROUPS: [VerifyKey, RegExp][] = [
  ["ios", /\biOS\b|iPhone|iPad|Catalyst/], // case-sensitive: "scenarios", "two windows" are not machines
  ["android", /Android|安卓/i],
  ["windows", /Windows/],
  ["macos", /macOS|MacBook|Mac mini|macmini|Mac 上|Mac 真/i],
  ["screenshot", /截图|截屏|screenshot|录屏|真实窗口|真窗口|Linux|Wayland|sway/i],
];

const t = (s?: string) => { const v = Date.parse(s ?? ""); return Number.isFinite(v) ? v : null; };

/** What the last run says it left unchecked: the task's `verification_gap`, else the last run's result (all its lines). */
export function lastResult(meta: Record<string, string>, body: string): string {
  if (meta.verification_gap) return `未验证：${meta.verification_gap}`;
  const runs = body.split(/\n## Run /);
  if (runs.length < 2) return "";
  const last = runs.at(-1)!, at = last.indexOf("**done**");
  return at < 0 ? "" : last.slice(at, at + 3000);
}

/** The machine an unchecked result needs, or null when it does not say. */
export function verifyKey(result: string): VerifyKey | null {
  if (!UNVERIFIED.test(result)) return null;
  return GROUPS.find(([, re]) => re.test(result))?.[0] ?? null;
}

/** The experiments ledger: "- name · link · metric · kill date · checker · state[ · now: value]", one per line. */
export function parseExperiments(text: string, now = Date.now()): Experiment[] {
  return text.split("\n").filter((l) => /^- /.test(l) && l.includes(" · ")).map((l) => {
    const [name = "", link = "", metric = "", kill = "", checker = "", ...rest] = l.slice(2).split(" · ").map((s) => s.trim());
    const at = rest.findIndex((s) => /^(now|当前)[:：]/i.test(s));
    const current = at < 0 ? "" : rest.splice(at, 1)[0].replace(/^(now|当前)[:：]\s*/i, "");
    const state = rest.join(" · ") || "running";
    const k = t(`${kill}T00:00:00Z`), today = Date.parse(`${new Date(now).toISOString().slice(0, 10)}T00:00:00Z`);
    return { name, link, metric, kill, checker, state, current, daysLeft: k === null || !/^running/.test(state) ? null : Math.round((k - today) / DAY) };
  });
}

export function computeInsights(root = DATA, now = Date.now()): Insights {
  const since = now - WINDOW * DAY;
  const groups = new Map<VerifyKey, { id: string; title: string; finished: number }[]>();
  for (const p of list(join(root, "tasks", "done"))) {
    // a task untouched since before the window cannot have finished in it; skipping it keeps 5000+ files cheap
    try { if (statSync(p).mtimeMs < since) continue; } catch { continue; }
    const { meta, body } = readDoc(p);
    const finished = t(meta.finished);
    if (finished === null || finished < since || String(meta.source ?? "").startsWith("routine:")) continue;
    if (ignored(meta)) continue; // the owner said this delivery is finished: no check needed
    const key = verifyKey(lastResult(meta, body));
    if (!key) continue;
    const g = groups.get(key) ?? [];
    g.push({ id: meta.id ?? "", title: meta.title ?? "", finished });
    groups.set(key, g);
  }
  const days = (at: number) => Math.floor((now - at) / DAY);
  const verify = [...groups].map(([key, xs]) => {
    xs.sort((a, b) => b.finished - a.finished); // newest first: what just landed is what the owner remembers
    const tasks = xs.map((x) => ({ id: x.id, title: x.title, days: days(x.finished) }));
    const oldest = days(xs[xs.length - 1].finished);
    return { key, ids: xs.map((x) => x.id), oldestDays: oldest, oldest: tasks.slice(-3).reverse(), tasks };
  }).sort((a, b) => b.ids.length - a.ids.length || b.oldestDays - a.oldestDays);

  const expPath = join(root, "memory", "experiments.md");
  const experiments = (existsSync(expPath) ? parseExperiments(readFileSync(expPath, "utf8"), now) : [])
    .filter((e) => e.daysLeft !== null && e.daysLeft <= DUE)
    .sort((a, b) => a.daysLeft! - b.daysLeft!);

  return { generated: new Date(now).toISOString(), verify, experiments };
}

/** A dismissal covers only the delivery it was made for: reopening the task and finishing again gives a new
 *  `finished`, so the new delivery is counted again until the owner ignores it too. */
export function ignored(meta: Record<string, unknown>): boolean {
  const v = String(meta.verified ?? "");
  return !!v && !!meta.finished && v.endsWith(` for ${meta.finished}`);
}

/** The owner marks delivered tasks as finished without a check: `verified: owner <date>` in each task's front matter,
 *  so Insights, the verify dispatch and fleet metrics stop counting them. Returns the ids it changed. */
export function dismissVerify(ids: string[], root = DATA, now = Date.now()): string[] {
  const changed: string[] = [];
  for (const id of new Set(ids)) {
    if (!/^T-[\w]*\d{4}$/.test(id)) continue;
    const p = join(root, "tasks", "done", `${id}.md`);
    if (!existsSync(p)) continue;
    const { meta, body } = readDoc(p);
    if (ignored(meta)) continue;
    writeDoc(p, { ...meta, verified: `owner ${new Date(now).toISOString().slice(0, 10)} for ${meta.finished}` }, body);
    changed.push(id);
  }
  if (changed.length) cache = null;
  return changed;
}

let cache: { at: number; value: Insights } | null = null;
/** Cached for 10 minutes: it walks two weeks of tasks. */
export function insights(): Insights {
  if (!cache || Date.now() - cache.at > 10 * 60_000) cache = { at: Date.now(), value: computeInsights() };
  return cache.value;
}
