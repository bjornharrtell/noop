// The Briefing: an ordered list of the conclusions worth the owner's reading, apart from the chat stream.
// Results the owner asked for and cards waiting on them enter it automatically; an agent may flag something
// itself, but only twice a day (routines only for blockers), and the owner's "not important" lowers that agent's
// allowance for the next day, so flags stay rare enough to mean something.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { P } from "./core";

export type AttentionReason = "risk" | "milestone" | "blocker";
export type Attention = { reason: AttentionReason; why: string };
/** On an event: why it is in the Briefing. `asked`: a task the owner started; `decide`: a card waiting on the owner;
 * `flag`: the agent flagged it (`reason`/`why`). `agent`: whose flag the owner's feedback counts against. */
export type Brief = { tag: "asked" | "decide" | "flag"; reason?: AttentionReason; why?: string; agent?: string };

export const FLAGS_PER_DAY = 2;
const DAY = 24 * 3600_000;
const REASONS = new Set<AttentionReason>(["risk", "milestone", "blocker"]);

/** fleet/attention.json (synced): each agent's recent flags, and the owner's "not important" marks against it. */
type State = { flags: Record<string, string[]>; noise: Record<string, { n: number; until: string }> };
const FILE = () => P("fleet", "attention.json");
function load(): State {
  try { const s = JSON.parse(readFileSync(FILE(), "utf8")); return { flags: s.flags ?? {}, noise: s.noise ?? {} }; }
  catch { return { flags: {}, noise: {} }; }
}
function save(s: State) {
  mkdirSync(dirname(FILE()), { recursive: true });
  writeFileSync(FILE(), JSON.stringify(s, null, 1) + "\n");
}

export function validAttention(a: unknown): Attention | null {
  if (!a || typeof a !== "object") return null;
  const { reason, why } = a as Record<string, unknown>;
  if (typeof reason !== "string" || !REASONS.has(reason as AttentionReason) || typeof why !== "string" || !why.trim()) return null;
  return { reason: reason as AttentionReason, why: why.trim().slice(0, 200) };
}

/** Flags this agent may still raise in the last 24 hours. */
export function flagsLeft(agent: string, now = Date.now(), s = load()): number {
  const noise = s.noise[agent];
  const cut = noise && Date.parse(noise.until) > now ? noise.n : 0;
  const used = (s.flags[agent] ?? []).filter((t) => now - Date.parse(t) < DAY).length;
  return Math.max(0, FLAGS_PER_DAY - cut - used);
}

type Meta = Record<string, string | undefined>;
/** The owner started it: a chat request, or work resumed by the owner's answer, and not an internal sub-step. */
export const ownerAsked = (meta: Meta) => !meta.parent && (meta.source === "owner@chat" || meta.origin === "owner" || /^owner/.test(meta.source ?? ""));

/** Whether a finished task's report goes into the Briefing. `note`: a journal line when a flag was dropped. */
export function briefFor(meta: Meta, res: { status: string; attention?: unknown }, agent: string, now = Date.now()): { brief?: Brief; note?: string } {
  if (res.status === "needs_decision") return {}; // the card itself enters as "decide" when it reaches the owner
  if (ownerAsked(meta) && (res.status === "done" || res.status === "failed")) return { brief: { tag: "asked" } };
  if (res.status !== "done" && res.status !== "failed") return {};
  const a = validAttention(res.attention);
  if (!a) return {};
  if (/^(approved:)?routine:/.test(meta.source ?? "") && a.reason !== "blocker")
    return { note: `🔕 ${meta.id} ${agent}: routine flag "${a.reason}" dropped (routines may only flag blockers)` };
  const s = load();
  if (flagsLeft(agent, now, s) <= 0) return { note: `🔕 ${meta.id} ${agent}: flag over the daily allowance, sent as a normal message` };
  s.flags[agent] = [...(s.flags[agent] ?? []).filter((t) => now - Date.parse(t) < DAY), new Date(now).toISOString()];
  save(s);
  return { brief: { tag: "flag", reason: a.reason, why: a.why, agent } };
}

/** The owner's verdict on an agent's flag: "not important" takes one flag off its allowance until the end of the
 * next day; "useful" gives one back. */
export function briefFeedback(agent: string, useful: boolean, now = Date.now()) {
  if (!/^[\w-]{1,40}$/.test(agent)) return;
  const s = load();
  const cur = s.noise[agent] && Date.parse(s.noise[agent].until) > now ? s.noise[agent].n : 0;
  const n = Math.max(0, Math.min(FLAGS_PER_DAY, cur + (useful ? -1 : 1)));
  const end = new Date(now); end.setHours(24, 0, 0, 0); // tonight; the cut lasts through tomorrow
  if (n) s.noise[agent] = { n, until: new Date(end.getTime() + DAY).toISOString() }; else delete s.noise[agent];
  save(s);
}
