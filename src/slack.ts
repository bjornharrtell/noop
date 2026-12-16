// Optional Slack watch, modelled on openvigil (github.com/genkin-he/openvigil), built into Noop: nothing to install.
//
// No AI runs while Slack is quiet. The primary holds one Socket Mode websocket to Slack (official, push, no public URL)
// and writes the messages that concern the owner to a local spool; only then does it hand them to the one standing
// Slack task. The agent never talks to Slack itself: it reads threads with `noop slack thread` and asks `noop slack reply`,
// and the rules in `checkReply` decide in code whether that reply may go out.
//
// Everything is set up from the app (Settings → Slack): the owner creates a Slack app from the manifest the app opens
// (SLACK_MANIFEST), and pastes two tokens that are stored as the team's sealed shared keys (src/secrets.ts), never in
// the synced data: SLACK_APP_TOKEN (xapp-, connections:write) and SLACK_USER_TOKEN (xoxp-, reads and posts as the
// owner). The rules live in settings.json (`slack`): enabled, channels, daily_limit, signature, contacts. The primary picks up
// changes by itself within a minute, and reports its connection in the settings view (`effective.slack`).
// Posts never go through a Slack connector of Claude/Codex (the official Slack MCP appends its own footer to every
// message); `noop slack reply` sends the text as given, with the signature under it as muted text.
//
// noop.toml / config.toml [slack] and NOOP_SLACK_APP_TOKEN / NOOP_SLACK_USER_TOKEN still work for headless setups.

import { appendFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Cfg, HOME_DIR, journal, loadConfig, newTask, now, P, readDoc, writeDoc } from "./core";
import { cachedSecrets, sharedSecrets } from "./secrets";

export type SlackEvent = { channel: string; ts: string; thread: string; user: string; dm: boolean; mention: boolean; self: boolean; text: string };

/** The link in every default signature, which tells Noop's replies apart from the owner's own messages. */
export const MARK = "<https://huacnlee.github.io/noop|Noop>";
/** The default signature of earlier versions: still recognised in old threads, and read as "use the default". */
export const OLD_MARK = "— sent by Noop for the owner";
const marked = (text: string) => text.includes(MARK) || text.includes(OLD_MARK);

/** The signature under Noop's replies, the line Noop signs its GitHub comments with: "🤖 Noop (lead) · Opus 5.5 acting
 *  for @owner", the owner as a Slack mention. A signature set in Settings → Slack replaces it. */
export function signature(cfg: Cfg, self: string, agent = "lead", model?: string): string {
  const own = cfg.slack?.signature?.trim();
  if (own === "none") return ""; // Settings → Slack "none": the reply is the text alone
  if (own && own !== OLD_MARK) return own;
  return `🤖 ${MARK} (${agent}) · ${modelLabel(model)} acting for ${self ? `<@${self}>` : "the owner"}`;
}

/** "claude-opus-5-5" → "Opus 5.5"; other models by their id; none known → "AI agent". */
export function modelLabel(model?: string): string {
  const m = model?.trim().match(/^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/);
  if (m) return `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ""}`;
  return model?.trim() || "AI agent";
}

/** A reply as Slack blocks: the text, then the signature as muted text (a context block). `text` is the plain
 *  fallback, which notifications show and events carry back, so it holds the signature too. */
export function replyBlocks(text: string, sig: string): { text: string; blocks: unknown[] } {
  const body = text.trim();
  const blocks: unknown[] = (body.match(/[\s\S]{1,3000}/g) ?? []).map((t) => ({ type: "section", text: { type: "mrkdwn", text: t } }));
  if (sig) blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: sig }] });
  return { text: sig ? `${body}\n\n${sig}` : body, blocks };
}

/** Whether a message is one Noop posted: it posts as the owner, so its own ts list (and the default mark) tell. */
export const isOurs = (s: SlackState, m: { ts: string; text: string }) => (s.ours ?? []).includes(m.ts) || marked(m.text);

/** What reaches the owner: DMs, @mentions, and new messages in threads the owner already spoke in. Never the owner's
 *  own messages, never Noop's. */
export function concernsOwner(e: SlackEvent, ownerThreads: Set<string>): boolean {
  if (e.self || marked(e.text)) return false; // Noop's replies are the owner's messages too (self)
  return e.dm || e.mention || ownerThreads.has(key(e));
}

export const key = (e: { channel: string; thread: string }) => `${e.channel}:${e.thread}`;

// ------------------------------------------------------------------ local state (never synced: it holds message text)
export const slackDir = () => join(HOME_DIR, "slack");
const SPOOL = () => join(slackDir(), "spool.jsonl");
const STATE = () => join(slackDir(), "state.json");

export type SlackState = {
  /** lines of the spool already handed to a task */
  acked: number;
  /** threads seen per key: the task that took them, and whether Noop already replied */
  threads: Record<string, { task?: string; replied?: string; owner?: boolean; asked?: string }>;
  /** automatic replies per day, "YYYY-MM-DD" → count */
  sent: Record<string, number>;
  task?: string;
  /** messages that reached the spool, and replies Noop sent (automatic or chosen on a card), per day */
  received?: Record<string, number>;
  replies?: Record<string, number>;
  /** ts of the messages Noop posted (as the owner), so they are never taken for the owner's own replies */
  ours?: string[];
  /** latest ts the owner spoke, per thread key and per DM channel: messages before it are already handled */
  said?: Record<string, string>;
  /** display names learned from Slack, by user ID and by channel ID, so tasks and reports name people, not IDs */
  people?: Record<string, string>;
  rooms?: Record<string, string>;
};

/** Whether the owner spoke in this thread (or, in a DM, in this conversation) after the message: then the owner
 *  handled it, and handing it to the agent would only repeat the owner (owner, T-12874). */
export function answered(e: SlackEvent, s: SlackState): boolean {
  const at = [s.said?.[key(e)], e.dm ? s.said?.[e.channel] : undefined].filter(Boolean).map(Number);
  return at.some((t) => t > Number(e.ts));
}

/** Remembers that the owner spoke: the thread is the owner's, and everything before this message is handled. */
export function ownerSpoke(e: SlackEvent, s: SlackState) {
  s.threads[key(e)] = { ...s.threads[key(e)], owner: true };
  const said = (s.said ??= {});
  for (const k of e.dm ? [key(e), e.channel] : [key(e)]) if (!said[k] || Number(said[k]) < Number(e.ts)) said[k] = e.ts;
  const ks = Object.keys(said);
  for (const k of ks.slice(0, Math.max(0, ks.length - 2000))) delete said[k];
}

export function readState(): SlackState {
  try { return { acked: 0, threads: {}, sent: {}, ...JSON.parse(readFileSync(STATE(), "utf8")) }; }
  catch { return { acked: 0, threads: {}, sent: {} }; }
}
export function writeState(s: SlackState) {
  mkdirSync(slackDir(), { recursive: true });
  const keys = Object.keys(s.threads);
  for (const k of keys.slice(0, Math.max(0, keys.length - 2000))) delete s.threads[k];
  writeFileSync(STATE(), JSON.stringify(s, null, 2));
}

/** Writes the event to disk before anything else happens to it, so a crash or restart never loses a message. */
export function spool(e: SlackEvent, s: SlackState) {
  mkdirSync(slackDir(), { recursive: true });
  appendFileSync(SPOOL(), JSON.stringify(e) + "\n");
  const t = (s.threads[key(e)] ??= {});
  if (!t.asked || Number(t.asked) < Number(e.ts)) t.asked = e.ts;
  const day = new Date().toISOString().slice(0, 10);
  s.received = { [day]: (s.received?.[day] ?? 0) + 1 };
}

function pending(s: SlackState): { events: SlackEvent[]; total: number } {
  if (!existsSync(SPOOL())) return { events: [], total: 0 };
  const lines = readFileSync(SPOOL(), "utf8").split("\n").filter(Boolean);
  return { events: lines.slice(s.acked).map((l) => JSON.parse(l)), total: lines.length };
}

const DIRS = ["inbox", "proposed", "active", "waiting", "blocked", "done", "failed"];
const taskDir = (id?: string) => (id ? DIRS.find((d) => existsSync(P("tasks", d, `${id}.md`))) : undefined);
const DEBOUNCE_MS = 3_000, RECHECK_MS = 5_000;
const title = (n: number) => `Slack：${n} 条消息待看`;

/** Hands the spooled events to the one standing Slack task, so the task list never fills up with a task per message
 *  (owner, T-12667). Not started yet or waiting on a card: the messages are added to it. Running: they wait for the
 *  run to end. Finished: the same task is reopened with them, its earlier runs as context. Only when there is no such
 *  task yet, or the owner cancelled it, is a new one made. Acknowledges the lines only after the task file is written. */
export function flush(cfg: Cfg, host: string): string | null {
  const s = readState();
  const dir = taskDir(s.task);
  if (dir === "active") return null;
  const { events: all, total } = pending(s);
  // the owner answered these after they arrived: drop them instead of asking the agent to look again
  const events = all.filter((e) => !answered(e, s));
  if (!events.length) {
    if (all.length) { s.acked = total; writeState(s); journal(host, `💬 Slack: ${all.length} message(s) skipped, the owner already answered`); }
    return null;
  }
  let id: string;
  if (!dir) {
    id = newTask(title(events.length), batchBody(events, cfg), { agent: "lead", source: "routine:slack-watch", priority: "normal", extra: { origin: "owner" } });
  } else {
    id = s.task!;
    const f = P("tasks", dir, `${id}.md`);
    const { meta, body } = readDoc(f);
    if (dir === "inbox" || dir === "proposed" || dir === "blocked") {
      // a blocked one keeps its card: the owner's answer resumes it with these messages too
      const n = Number(meta.title?.match(/(\d+) 条/)?.[1] ?? 0) + events.length;
      writeDoc(f, { ...meta, title: title(n) }, `${body}\n\n## More Slack messages ${now()}\n${rows(events).join("\n")}\n`);
    } else {
      // done, failed or waiting: back to the queue under the same id, with only the new messages as its request
      writeDoc(P("tasks", "inbox", `${id}.md`), { ...meta, title: title(events.length), claimed_by: undefined, status: undefined, finished: undefined, wake_at: undefined, decision: undefined, attempt: undefined, resumed: "yes" },
        `${batchBody(events, cfg)}\n\nThis is the standing Slack task: its earlier runs handled earlier messages. Handle only the messages above.\n`);
      unlinkSync(f);
    }
  }
  for (const e of events) s.threads[key(e)] = { ...s.threads[key(e)], task: id };
  s.acked = total; s.task = id;
  writeState(s);
  journal(host, `💬 Slack: ${events.length} new message(s) → ${id}`);
  return id;
}

/** `Name (U…)` when the name is known, else the bare ID. */
export const who = (id: string, s: Pick<SlackState, "people">) => s.people?.[id] ? `${s.people[id]} (${id})` : id;
/** `<@U…>` mentions in a message, with names where known. */
export const named = (text: string, s: Pick<SlackState, "people">) => text.replace(/<@([UW][A-Z0-9]+)>/g, (m, id) => s.people?.[id] ? `@${s.people[id]}` : m);

const rows = (events: SlackEvent[], s: Pick<SlackState, "people" | "rooms"> = readState()) =>
  events.map((e) => `- ${e.channel}${!e.dm && s.rooms?.[e.channel] ? ` (#${s.rooms[e.channel]})` : ""} thread=${e.thread} ts=${e.ts} from=${who(e.user, s)}${e.dm ? " (DM)" : ""}${e.mention ? " (@owner)" : ""}: ${named(e.text, s).slice(0, 300)}`);

let peopleBlockedAt = -Infinity; // users.info needs `users:read`; an app installed before it was added gets missing_scope
/** Learns the names of the users (sender and mentions) and the channel of a message not named yet, into the state.
 *  One users.info / conversations.info per new ID, ever; a failure only leaves the ID in place. */
export async function learnNames(user: string, e: Pick<SlackEvent, "channel" | "user" | "dm" | "text">, at = Date.now()): Promise<void> {
  const known = readState();
  const ids = [...new Set([e.user, ...[...e.text.matchAll(/<@([UW][A-Z0-9]+)>/g)].map((m) => m[1]!)])].filter((id) => id && !known.people?.[id]);
  const people: Record<string, string> = {}, rooms: Record<string, string> = {};
  if (at - peopleBlockedAt > 3_600_000) for (const id of ids) {
    try {
      const u = (await slackApi(user, "users.info", { user: id })).user ?? {};
      const n = u.profile?.display_name || u.real_name || u.profile?.real_name || u.name;
      if (n) people[id] = n;
    } catch (err) { if (/missing_scope|not_allowed_token_type/.test(String(err))) { peopleBlockedAt = at; break; } }
  }
  if (!e.dm && !known.rooms?.[e.channel]) {
    try { const n = (await slackApi(user, "conversations.info", { channel: e.channel })).channel?.name; if (n) rooms[e.channel] = n; } catch {}
  }
  if (!Object.keys(people).length && !Object.keys(rooms).length) return;
  const s = readState(); // re-read: the listener may have written meanwhile
  s.people = { ...s.people, ...people }; s.rooms = { ...s.rooms, ...rooms };
  writeState(s);
}

export function batchBody(events: SlackEvent[], cfg: Cfg): string {
  return `New Slack messages that concern the owner (the listener already filtered out the owner's and Noop's own messages):

${rows(events).join("\n")}

In your summary name people and channels as listed above (the name, or the channel's #name), never by bare Slack IDs; keep the IDs only in commands.

Read each thread with \`noop slack thread --channel <channel> --thread <thread>\` (read-only). Never post to Slack any other way (no Slack connector or MCP — it appends its own footer —, no slackctl, no API calls): every reply goes through \`noop slack reply\`, which checks it in code and refuses what is not allowed.

For each thread decide:
- Nothing to do (FYI, chatter, already answered by the owner) → skip it.
- Answerable from facts you checked (state of a PR, issue, release, task, CI run; where a document is) or covered by an owner precedent in decisions/closed or memory, with no commitment on the owner's behalf → \`noop slack reply --channel <c> --thread <t> --kind fact|precedent --evidence "<link or D-/T- id you checked>" --text "<reply in the thread's language>"\`.
- Anything else (approval, opinion, date, money, access, people, anything you are unsure about) → return needs_decision for the most important one: who asked, link, what they need, the facts you checked, your analysis. Options "A: <drafted reply>" (recommended), "B: <alternative>" if real, "C: 不回复，我自己处理". When resumed with the answer, send it with \`noop slack reply --channel <c> --thread <t> --decision <D-id> --text "<chosen reply or the owner's wording>"\`; for C send nothing.

If \`noop slack reply\` refuses, do not work around it: put the thread on a card instead. Return done with one line, e.g. "Slack: 4 messages, 1 answered, 3 skipped".`;
}

// ------------------------------------------------------------------ the code gate for replies
export const COMMIT_RE = new RegExp([
  // agreeing, promising or deciding for the owner
  "同意", "答应", "批准", "没问题", "可以的", "我会", "保证", "承诺", "我来", "安排", "定了",
  "\\bI(?:'ll| will)\\b", "\\bwe(?:'ll| will)\\b", "\\bapprov", "\\bagree", "\\bpromise", "\\bcommit to\\b", "\\bsounds good\\b", "\\bdeal\\b",
  // dates and deadlines
  "明天", "后天", "下周", "周[一二三四五六日天]前?", "\\d+\\s*月\\s*\\d+\\s*[日号]", "\\btomorrow\\b", "\\bnext (?:week|month)\\b", "\\bby (?:mon|tues|wednes|thurs|fri|satur|sun)day\\b", "\\bdeadline\\b",
  // money
  "[$¥￥€]\\s*\\d", "\\d+\\s*(?:元|块|万|美元|USD|RMB|CNY)",
].join("|"), "i");

export type ReplyReq = { channel: string; thread: string; text: string; kind?: string; evidence?: string; decision?: string };

/** Whether the owner spoke in the thread after its latest inbound message. An old owner reply above a newer question
 *  does not count (T-12986); without a known inbound ts any owner reply still blocks. */
export function ownerAnswered(k: string, s: SlackState): boolean {
  const t = s.threads[k];
  if (!t?.owner) return false;
  const said = s.said?.[k];
  return !said || !t.asked || Number(said) > Number(t.asked);
}

/** Returns why the reply may not be sent, or null when it may. Pure, so the rules are tested directly. */
export function checkReply(r: ReplyReq, s: SlackState, cfg: Cfg, today: string, decision?: { answer?: string; task?: string; by?: string }): string | null {
  const t = s.threads[`${r.channel}:${r.thread}`];
  if (!t) return "this thread did not come in through the Slack listener; Noop only replies where it was asked";
  if (t.replied) return `Noop already replied in this thread (${t.replied}); one reply per thread`;
  if (ownerAnswered(`${r.channel}:${r.thread}`, s)) return "the owner already replied in this thread after the latest message";
  if (!r.text.trim()) return "empty reply";
  if (r.decision) {
    // the owner chose this reply on a card: only the card's own task may send it
    if (!decision?.answer) return `${r.decision} has no owner answer yet`;
    // replies post under the owner's name: a judge or system answer never sends one (T-13840)
    if (!/^owner/.test(decision.by ?? "")) return `${r.decision} was answered by ${decision.by || "nobody"}, not the owner; only the owner picks a Slack reply`;
    if (decision.task && t.task && decision.task !== t.task) return `${r.decision} belongs to another task`;
    if (/^C\b/i.test(decision.answer.trim())) return "the owner chose not to reply";
    return null;
  }
  if (r.kind !== "fact" && r.kind !== "precedent") return "only facts and decided precedents are answered automatically; put this on a card";
  if (!/https?:\/\/|\b[DT]-[A-Z]?\d+\b|#\d+/.test(r.evidence ?? "")) return "--evidence must name what you checked (a link, a D-/T- id or #number)";
  const allowed: string[] = cfg.slack?.channels ?? [];
  if (!r.channel.startsWith("D") && !allowed.includes(r.channel)) return `channel ${r.channel} is not in [slack] channels; automatic replies go to DMs and listed channels only`;
  const m = r.text.match(COMMIT_RE);
  if (m) return `the reply commits the owner ("${m[0]}"); put it on a card`;
  const limit = Number(cfg.slack?.daily_limit ?? 10);
  if ((s.sent[today] ?? 0) >= limit) return `daily limit of ${limit} automatic replies reached`;
  return null;
}

export type SendReq = { to: string; text: string };

/** The people Noop may message first, from `[slack] contacts` (settings.json or config.toml): Slack user ID → a name
 *  the owner knows them by. The owner adds someone here; an agent cannot widen it from a task. */
export function contacts(cfg: Cfg): Record<string, string> {
  const c = cfg.slack?.contacts;
  if (!c || typeof c !== "object" || Array.isArray(c)) return {};
  return Object.fromEntries(Object.entries(c).filter(([id]) => /^[UW][A-Z0-9]{6,15}$/.test(id)).map(([id, n]) => [id, String(n ?? "")]));
}

/** `--to` as given (a user ID, or a contact's name, case-insensitive) → the contact's user ID, or null when the person
 *  is not on the list. */
export function contactId(cfg: Cfg, to: string): string | null {
  const list = contacts(cfg), want = to.trim().replace(/^@/, "").toLowerCase();
  if (!want) return null;
  for (const [id, name] of Object.entries(list)) if (id.toLowerCase() === want || name.trim().toLowerCase() === want) return id;
  return null;
}

/** Returns why a first message to a contact may not be sent, or null when it may. Pure, so the rules are tested
 *  directly. The same rules as an automatic reply: no commitment for the owner, and the daily limit. */
export function checkSend(r: SendReq, s: SlackState, cfg: Cfg, today: string): string | null {
  if (!slackOn(cfg.slack)) return "Slack is turned off in Settings → Slack";
  if (!contactId(cfg, r.to)) return `${r.to} is not in [slack] contacts; Noop only messages the people the owner listed there`;
  if (!r.text.trim()) return "empty message";
  const m = r.text.match(COMMIT_RE);
  if (m) return `the message commits the owner ("${m[0]}"); put it on a card`;
  const limit = Number(cfg.slack?.daily_limit ?? 10);
  if ((s.sent[today] ?? 0) >= limit) return `daily limit of ${limit} automatic messages reached`;
  return null;
}

type Msg = { ts: string; user: string; text: string };

// ------------------------------------------------------------------ talking to Slack
const API = "https://slack.com/api";

/** The team's shared keys the app stores the two tokens under. */
export const APP_KEY = "SLACK_APP_TOKEN", USER_KEY = "SLACK_USER_TOKEN";

export function slackTokens(cfg: Cfg, keys: Record<string, string> = cachedSecrets()): { app?: string; user?: string } {
  return { app: process.env.NOOP_SLACK_APP_TOKEN || keys[APP_KEY] || cfg.slack?.app_token, user: process.env.NOOP_SLACK_USER_TOKEN || keys[USER_KEY] || cfg.slack?.user_token };
}

/** One Web API call, form-encoded (every method accepts that; read methods do not take JSON). */
export async function slackApi(token: string, method: string, params: Record<string, string | number | undefined> = {}): Promise<any> {
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined) body.set(k, String(v));
  const r = await fetch(`${API}/${method}`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body });
  const j = await r.json() as any;
  if (!j.ok) throw new Error(`slack ${method}: ${j.error ?? r.status}`);
  return j;
}

/** Who the owner is, a thread's messages, and posting in a thread, with the owner's user token. */
function client(cfg: Cfg) {
  const user = slackTokens(cfg).user;
  if (!user) throw new Error("Slack is not connected: add the user token in Settings → Slack");
  return {
    self: async () => (await slackApi(user, "auth.test")).user_id as string,
    thread: async (channel: string, ts: string): Promise<Msg[]> =>
      ((await slackApi(user, "conversations.replies", { channel, ts, limit: 200 })).messages ?? []).map((m: any) => ({ ts: m.ts, user: m.user ?? m.bot_id ?? "", text: m.text ?? "" })),
    send: async (channel: string, m: { text: string; blocks: unknown[] }, thread?: string) =>
      (await slackApi(user, "chat.postMessage", { channel, text: m.text, blocks: JSON.stringify(m.blocks), thread_ts: thread })).ts as string,
  };
}

/** `noop slack thread`: read-only, for the agent deciding what to do. */
export async function threadCmd(cfg: Cfg, channel: string, thread: string): Promise<string> {
  await sharedSecrets(cfg);
  const msgs = await client(cfg).thread(channel, thread);
  const user = slackTokens(cfg).user!;
  for (const m of msgs) await learnNames(user, { channel, user: m.user, dm: channel.startsWith("D"), text: m.text });
  const s = readState();
  return msgs.map((m) => `${m.ts} ${who(m.user, s)}: ${named(m.text, s)}`).join("\n");
}

/** `noop slack reply`: the only way an agent posts to Slack. */
export async function replyCmd(cfg: Cfg, r: ReplyReq, host: string): Promise<string> {
  await sharedSecrets(cfg);
  const s = readState();
  const today = new Date().toISOString().slice(0, 10);
  let decision: { answer?: string; task?: string; by?: string } | undefined;
  if (r.decision) {
    const f = P("decisions", "closed", `${r.decision}.md`);
    decision = existsSync(f) ? (({ meta }) => ({ answer: meta.answer, task: meta.task, by: meta.answered_by }))(readDoc(f)) : {};
  }
  const t = s.threads[`${r.channel}:${r.thread}`];
  // re-read the thread right before sending: if the owner answered meanwhile, Noop stays quiet
  const c = client(cfg);
  const self = await c.self();
  if (t) {
    const msgs = await c.thread(r.channel, r.thread);
    const last = msgs.filter((m) => m.user === self && !isOurs(s, m)).at(-1);
    const asked = msgs.filter((m) => m.user !== self && !isOurs(s, m)).at(-1);
    if (asked && (!t.asked || Number(t.asked) < Number(asked.ts))) t.asked = asked.ts;
    if (last) { ownerSpoke({ channel: r.channel, thread: r.thread, ts: last.ts, user: self, dm: false, mention: false, self: true, text: "" }, s); writeState(s); }
  }
  const why = checkReply(r, s, cfg, today, decision);
  if (why) { journal(host, `🚫 Slack reply refused in ${r.channel}:${r.thread}: ${why}`); throw new Error(`refused: ${why}`); }
  // the run that calls this is told its agent and model (runAgent), so the signature names them as on GitHub
  const ts = await c.send(r.channel, replyBlocks(r.text, signature(cfg, self, process.env.NOOP_AGENT || "lead", process.env.NOOP_MODEL)), r.thread);
  s.ours = [...(s.ours ?? []), ts].slice(-500);
  s.threads[`${r.channel}:${r.thread}`] = { ...s.threads[`${r.channel}:${r.thread}`], replied: ts };
  if (!r.decision) s.sent[today] = (s.sent[today] ?? 0) + 1;
  s.replies = { [today]: (s.replies?.[today] ?? 0) + 1 };
  writeState(s);
  journal(host, `💬 Slack reply sent in ${r.channel}:${r.thread}${r.decision ? ` (${r.decision})` : ` (${r.kind})`}`);
  return ts;
}

/** `noop slack send`: a new DM to one of the owner's contacts (release news to the person who posts it, …), the only
 *  way an agent starts a Slack conversation. Signed like a reply. */
export async function sendCmd(cfg: Cfg, r: SendReq, host: string): Promise<string> {
  await sharedSecrets(cfg);
  const s = readState();
  const today = new Date().toISOString().slice(0, 10);
  const why = checkSend(r, s, cfg, today);
  if (why) { journal(host, `🚫 Slack message to ${r.to} refused: ${why}`); throw new Error(`refused: ${why}`); }
  const id = contactId(cfg, r.to)!;
  const c = client(cfg);
  const self = await c.self();
  // a user ID as the channel posts in the owner's DM with that person, opening it if needed (chat:write is enough;
  // conversations.open would need im:write, which tokens made from older manifests lack)
  const ts = await c.send(id, replyBlocks(r.text, signature(cfg, self, process.env.NOOP_AGENT || "lead", process.env.NOOP_MODEL)));
  s.ours = [...(s.ours ?? []), ts].slice(-500);
  s.sent[today] = (s.sent[today] ?? 0) + 1;
  s.replies = { [today]: (s.replies?.[today] ?? 0) + 1 };
  writeState(s);
  journal(host, `💬 Slack message sent to ${contacts(cfg)[id] || id}`);
  return ts;
}

// ------------------------------------------------------------------ the listener
/** A Socket Mode `message` event as the watch sees it; edits, deletions, joins and bot messages are not messages. */
export function fromSocket(ev: any, self: string): SlackEvent | null {
  if (ev?.type !== "message" || !ev.user || !ev.channel || !ev.ts) return null;
  if (ev.subtype && ev.subtype !== "thread_broadcast" && ev.subtype !== "file_share") return null;
  const text = String(ev.text ?? "");
  return { channel: ev.channel, ts: ev.ts, thread: ev.thread_ts ?? ev.ts, user: ev.user, dm: ev.channel_type === "im", mention: text.includes(`<@${self}>`), self: ev.user === self, text };
}

/** One Socket Mode connection, until Slack or `stop` closes it. Every envelope is acknowledged only after `onEvent`
 *  returned, i.e. after the message is on disk; an unacknowledged one is redelivered by Slack. */
export function socketOnce(url: string, self: string, onEvent: (e: SlackEvent) => void): { done: Promise<string>; stop: () => void } {
  const ws = new WebSocket(url);
  const done = new Promise<string>((resolve) => {
    ws.onmessage = (m) => {
      let d: any;
      try { d = JSON.parse(String(m.data)); } catch { return; }
      if (d.type === "disconnect") return ws.close();
      if (!d.envelope_id) return;
      if (d.type === "events_api") { const e = fromSocket(d.payload?.event, self); if (e) onEvent(e); }
      ws.send(JSON.stringify({ envelope_id: d.envelope_id }));
    };
    ws.onerror = () => ws.close();
    ws.onclose = (e) => resolve(`closed ${e.code}${e.reason ? ` ${e.reason}` : ""}`);
  });
  return { done, stop: () => ws.close() };
}

/** Turned on in the app, or set up by hand in config.toml (a token there) and not turned off. */
export const slackOn = (v: any): boolean => v?.enabled === true || (!!v?.app_token && v?.enabled !== false);

/** What the settings page shows about Slack (machine-local; the primary puts it in `effective.slack`). */
export type SlackStatus = {
  state: "off" | "setup" | "connecting" | "connected" | "error";
  /** workspace and the owner's Slack name, once signed in */
  team?: string; user?: string;
  error?: string;
  /** names of the allowed channels, by ID, as far as Slack told them (needs `channels:read`/`groups:read`) */
  names?: Record<string, string>;
  /** the last Check from Settings (`checkSlack`), kept until the next one */
  check?: SlackCheck;
  /** today's messages that reached Noop, replies sent, and messages waiting for the next batch */
  received: number; replied: number; waiting: number;
};
let live: Omit<SlackStatus, "received" | "replied" | "waiting" | "names" | "check"> = { state: "off" };
let lastCheck: SlackCheck | undefined;
/** Channel ID → name, looked up once per ID; IDs Slack would not name are retried after an hour. */
const names: Record<string, string> = {};
const unnamed = new Map<string, number>();
let allowedNow: string[] = []; // the allowed channels as of the supervisor's last tick

/** Looks up the names of the allowed channels not named yet (one conversations.info per new ID, so a few calls when a
 *  channel is added and none after). An app created before `channels:read` was in the manifest gets `missing_scope`;
 *  the settings page then shows the ID alone. */
export async function nameChannels(user: string, ids: string[], at = Date.now()): Promise<void> {
  allowedNow = ids;
  for (const id of ids) {
    if (names[id] || at - (unnamed.get(id) ?? -Infinity) < 3_600_000) continue;
    try { const r = await slackApi(user, "conversations.info", { channel: id }); if (r.channel?.name) names[id] = r.channel.name; else unnamed.set(id, at); }
    catch { unnamed.set(id, at); }
  }
}

/** The connection's state plus today's counters (read from the local state file). */
export function slackStatus(): SlackStatus {
  const s = readState();
  const day = new Date().toISOString().slice(0, 10);
  const known = Object.fromEntries(allowedNow.filter((c) => names[c]).map((c) => [c, names[c]!]));
  return { ...live, ...(Object.keys(known).length ? { names: known } : {}), ...(lastCheck ? { check: lastCheck } : {}), received: s.received?.[day] ?? 0, replied: s.replies?.[day] ?? 0, waiting: live.state === "off" ? 0 : pending(s).events.length };
}

/** One line of a Check: `id` is "app_token", "user_token", "scope:<scope>" or "channel:<ID>"; `detail` is data for
 *  the app to word (the account, a Slack error code, a channel's name). */
export type SlackCheckItem = { id: string; status: "ok" | "warn" | "fail"; detail?: string; code?: string };
export type SlackCheck = { at: string; items: SlackCheckItem[] };

/** Settings → Slack → Check: asks Slack, with the stored tokens, whether each token works, whether the user token has
 *  every scope of the manifest (Slack lists them in auth.test's `x-oauth-scopes` header), and whether each allowed
 *  channel can be read and has the owner in it. A few Web API calls to Slack, only when the owner presses Check. */
export async function checkSlack(cfg: Cfg, at = new Date().toISOString()): Promise<SlackCheck> {
  await sharedSecrets(cfg).catch(() => {});
  const tok = slackTokens(cfg);
  const items: SlackCheckItem[] = [];
  const fail = (id: string, e: unknown) => items.push({ id, status: "fail", code: explain(e) });
  if (!tok.app) items.push({ id: "app_token", status: "fail", code: "missing" });
  else await slackApi(tok.app, "apps.connections.open").then(() => items.push({ id: "app_token", status: "ok" }), (e) => fail("app_token", e));
  let scopes: string[] | undefined;
  if (!tok.user) items.push({ id: "user_token", status: "fail", code: "missing" });
  else {
    try {
      const r = await fetch(`${API}/auth.test`, { method: "POST", headers: { Authorization: `Bearer ${tok.user}` } });
      const j = await r.json() as any;
      if (!j.ok) throw new Error(`slack auth.test: ${j.error ?? r.status}`);
      items.push({ id: "user_token", status: "ok", detail: `@${j.user} · ${j.team}` });
      scopes = (r.headers.get("x-oauth-scopes") ?? "").split(",").map((x) => x.trim()).filter(Boolean);
    } catch (e) { fail("user_token", e); }
  }
  if (scopes) for (const sc of SLACK_MANIFEST.oauth_config.scopes.user) items.push({ id: `scope:${sc}`, status: scopes.includes(sc) ? "ok" : "fail", ...(scopes.includes(sc) ? {} : { code: "missing" }) });
  if (tok.user && scopes) for (const id of cfg.slack?.channels ?? []) {
    try {
      const c = (await slackApi(tok.user, "conversations.info", { channel: id })).channel ?? {};
      if (c.name) names[id] = c.name;
      items.push({ id: `channel:${id}`, status: c.is_member === false ? "warn" : "ok", detail: c.name, ...(c.is_member === false ? { code: "not_in_channel" } : {}) });
    } catch (e) { const m = String((e as Error)?.message ?? e); items.push({ id: `channel:${id}`, status: "fail", code: /channel_not_found/.test(m) ? "channel_not_found" : explain(e) }); }
  }
  return lastCheck = { at, items };
}

/** Turns a Slack API error into a sentence the owner can act on. */
export function explain(e: unknown): string {
  const m = String((e as Error)?.message ?? e);
  if (/invalid_auth|not_authed|token_revoked|account_inactive/.test(m)) return "token_rejected";
  if (/not_allowed_token_type/.test(m)) return "token_type";
  if (/missing_scope/.test(m)) return "missing_scope";
  return m.slice(0, 200);
}

/** One connection attempt cycle with the given tokens, reconnecting with backoff until stopped. */
function connectLoop(cfg: Cfg, host: string, tok: { app: string; user: string }, onSpool: () => void = () => {}): () => void {
  let stopped = false, stopConn: (() => void) | undefined;
  const seen = new Set<string>(); // Slack redelivers an envelope it did not see acknowledged in time
  const onEvent = (e: SlackEvent) => {
    const id = `${e.channel}:${e.ts}`;
    if (seen.has(id)) return;
    seen.add(id); if (seen.size > 5000) seen.delete(seen.values().next().value!);
    const s = readState();
    if (e.self && !isOurs(s, e)) { // the owner spoke: remember the thread, and that it is handled
      ownerSpoke(e, s); writeState(s); return;
    }
    const mine = new Set(Object.entries(s.threads).filter(([, v]) => v.owner || v.replied).map(([k]) => k));
    if (!concernsOwner(e, mine)) return;
    spool(e, s); writeState(s); onSpool();
    void learnNames(tok.user, e).catch(() => {}); // before the next minute's batch names the sender
  };
  (async () => {
    let backoff = 1000;
    while (!stopped) {
      const started = Date.now();
      let bad = false;
      const why = await (async () => {
        live = { ...live, state: live.state === "connected" ? "connected" : "connecting" };
        const me = await slackApi(tok.user, "auth.test");
        const { url } = await slackApi(tok.app, "apps.connections.open");
        const c = socketOnce(url, me.user_id, onEvent);
        stopConn = c.stop;
        live = { state: "connected", team: me.team, user: me.user };
        return c.done;
      })().catch((e) => { const x = explain(e); bad = x === "token_rejected" || x === "token_type" || x === "missing_scope"; live = { state: "error", error: x }; return x; });
      if (stopped) break;
      if (Date.now() - started > 60_000) backoff = 1000;
      // a rejected token does not heal in seconds: retry every 10 minutes (or as soon as the owner pastes a new one)
      const wait = bad ? 600_000 : backoff;
      journal(host, `⚠️ Slack connection ${why}; reconnecting in ${wait / 1000}s`);
      for (let t = 0; t < wait && !stopped; t += 1000) await Bun.sleep(1000);
      backoff = Math.min(backoff * 2, 60_000);
    }
  })();
  return () => { stopped = true; stopConn?.(); };
}

/** Runs on the primary for the daemon's lifetime. Every minute (a local file check, no AI and no Slack call) it reads
 *  the settings again, (re)connects when Slack was turned on or the tokens changed, disconnects when turned off, and
 *  hands waiting messages to the Slack task. Shared keys are fetched only while Slack is on and not connected, so
 *  tokens pasted in Settings are picked up within a minute or two (the shared-key cache lasts a minute). */
export function superviseSlack(host: string, hub: (fn: () => void) => Promise<unknown>, every = 60_000): () => void {
  let running: { sig: string; stop: () => void } | undefined;
  // Messages are pushed by Slack in real time; hand them over within seconds instead of waiting for the minute tick
  // (owner, T-12884). A short debounce groups a burst ("你好" then the question) into one run. While the Slack task is
  // running, a local file check every few seconds hands the next batch over as soon as that run ends.
  let handing = false, soon: ReturnType<typeof setTimeout> | undefined;
  const handOver = async () => {
    if (handing) return;
    const s = readState();
    if (!pending(s).events.length || taskDir(s.task) === "active") return;
    handing = true;
    try { await hub(() => flush(loadConfig(), host)); } catch (e) { journal(host, `⚠️ Slack batch: ${e}`); } finally { handing = false; }
  };
  const kick = () => { clearTimeout(soon); soon = setTimeout(() => void handOver(), DEBOUNCE_MS); };
  const tick = async () => {
    const cfg = loadConfig();
    const on = slackOn(cfg.slack);
    if (on && live.state !== "connected") await sharedSecrets(cfg).catch(() => {});
    const tok = slackTokens(cfg);
    const sig = on && tok.app && tok.user ? `${tok.app}\n${tok.user}` : "";
    if (running && running.sig !== sig) { running.stop(); running = undefined; live = { state: "off" }; }
    if (!on) { live = { state: "off" }; return; }
    if (!sig) { live = { state: "setup" }; return; }
    if (!running) running = { sig, stop: connectLoop(cfg, host, { app: tok.app!, user: tok.user! }, kick) };
    if (live.state === "connected") await nameChannels(tok.user!, cfg.slack?.channels ?? []);
    await handOver();
  };
  void tick();
  const timer = setInterval(() => void tick(), every);
  const fast = setInterval(() => void handOver(), Math.min(every, RECHECK_MS));
  return () => { clearInterval(timer); clearInterval(fast); clearTimeout(soon); running?.stop(); };
}

/** Opens the "create app" page on api.slack.com with this manifest filled in: socket mode, the owner's own scopes and
 *  message events, and no bot user. */
export const SLACK_MANIFEST = {
  display_information: { name: "Noop", description: "Brings Slack messages that need you to your Noop team" },
  oauth_config: { scopes: { user: ["channels:history", "groups:history", "im:history", "mpim:history", "chat:write", "channels:read", "groups:read", "users:read"] } },
  settings: {
    event_subscriptions: { user_events: ["message.channels", "message.groups", "message.im", "message.mpim"] },
    socket_mode_enabled: true, org_deploy_enabled: false, token_rotation_enabled: false,
  },
};
