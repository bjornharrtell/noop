// Optional Slack watch, modelled on openvigil (github.com/genkin-he/openvigil), built into Noop: nothing to install.
//
// No AI runs while Slack is quiet. The primary holds one Socket Mode websocket to Slack (official, push, no public URL)
// and writes the messages that concern the owner to a local spool; only then does it hand them to the one standing
// Slack task. The agent never talks to Slack itself: it reads threads with `noop slack thread` and asks `noop slack reply`,
// and the rules in `checkReply` decide in code whether that reply may go out.
//
// Everything is set up from the app (Settings → Slack): the owner creates a Slack app from the manifest the app opens
// (SLACK_MANIFEST), and pastes two tokens that are stored as the team's sealed shared keys (backend/src/secrets.ts), never in
// the synced data: SLACK_APP_TOKEN (xapp-, connections:write) and SLACK_USER_TOKEN (xoxp-, reads and posts as the
// owner). The rules live in settings.json (`slack`): enabled, channels, daily_limit, signature, contacts. The primary picks up
// changes by itself within a minute, and reports its connection in the settings view (`effective.slack`).
// Posts never go through a Slack connector of Claude/Codex (the official Slack MCP appends its own footer to every
// message); `noop slack reply` sends the text as given, with the signature under it as muted text.
//
// noop.toml / config.toml [slack] and NOOP_SLACK_APP_TOKEN / NOOP_SLACK_USER_TOKEN still work for headless setups.

import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { type Cfg, HOME_DIR, isPrimary, journal, loadConfig, modelLabel, newTask, now, P, readDoc, writeDoc } from "./core";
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
  /** cards whose approved reply went out: one card sends one reply */
  cards?: string[];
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

const LOCK_STALE_MS = 5_000, LOCK_DENIED_MS = 2_000;
/** One read-change-write of the state at a time. The listener (daemon) and `noop slack reply|send` (an agent's process)
 *  both write it, and Slack echoes a reply to the listener at the very moment the reply is recorded: without the lock one
 *  overwrote the other, and Noop forgot it had replied. `fn` gets the state as it is now and must not wait on anything. */
export function updateState<T>(fn: (s: SlackState) => T): T {
  mkdirSync(slackDir(), { recursive: true });
  const lock = join(slackDir(), "state.lock");
  let denied = 0;
  for (;;) {
    try { closeSync(openSync(lock, "wx")); break; } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      // Windows answers EPERM, not EEXIST, while the last holder's delete is finishing; one that lasts is a real refusal
      if (code === "EPERM" && process.platform === "win32") {
        denied ||= Date.now();
        if (Date.now() - denied > LOCK_DENIED_MS) throw e;
        Bun.sleepSync(5);
        continue;
      }
      if (code !== "EEXIST") throw e;
      denied = 0;
      // held for milliseconds; an old one was left by a process that died
      try { if (Math.abs(Date.now() - statSync(lock).mtimeMs) > LOCK_STALE_MS) rmSync(lock, { force: true }); } catch {}
      Bun.sleepSync(5);
    }
  }
  try { const s = readState(), out = fn(s); writeState(s); return out; } finally { rmSync(lock, { force: true }); }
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
    if (all.length) { updateState((now) => { now.acked = total; }); journal(host, `💬 Slack: ${all.length} message(s) skipped, the owner already answered`); }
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
      writeDoc(f, { ...meta, title: title(n), cli: "auto" }, `${body}\n\n## More Slack messages ${now()}\n${rows(events).join("\n")}\n`);
    } else {
      // done, failed or waiting: back to the queue under the same id, with only the new messages as its request
      writeDoc(P("tasks", "inbox", `${id}.md`), { ...meta, title: title(events.length), cli: "auto", claimed_by: undefined, status: undefined, finished: undefined, wake_at: undefined, decision: undefined, attempt: undefined, killed_runs: undefined, resumed: "yes" },
        `${batchBody(events, cfg)}\n\nThis is the standing Slack task: its earlier runs handled earlier messages. Handle only the messages above.\n`);
      unlinkSync(f);
    }
  }
  updateState((now) => {
    for (const e of events) now.threads[key(e)] = { ...now.threads[key(e)], task: id };
    now.acked = total; now.task = id;
  });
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
  updateState((s) => { s.people = { ...s.people, ...people }; s.rooms = { ...s.rooms, ...rooms }; });
}

export function batchBody(events: SlackEvent[], cfg: Cfg): string {
  return `New Slack messages that concern the owner (the listener already filtered out the owner's and Noop's own messages):

${rows(events).join("\n")}

In your summary name people and channels as listed above (the name, or the channel's #name), never by bare Slack IDs; keep the IDs only in commands.

Read each thread with \`noop slack thread --channel <channel> --thread <thread>\` (read-only). Never post to Slack any other way (no Slack connector or MCP — it appends its own footer —, no slackctl, no API calls): every reply goes through \`noop slack reply\`, which checks it in code and refuses what is not allowed.

For each thread decide:
- Nothing to do (FYI, chatter, already answered by the owner) → skip it.
- Answerable from facts you checked (state of a PR, issue, release, task, CI run; where a document is) or covered by an owner precedent in decisions/closed or memory, with no commitment on the owner's behalf → \`noop slack reply --channel <c> --thread <t> --kind fact|precedent --evidence "<link or D-/T- id you checked>" --text "<reply in the thread's language>"\`.
- Only the owner can act and you have no reply worth sending for them (your recommendation would be "do not reply") → no card: a card whose best option is to do nothing is only noise. Say it in one line of the summary that starts with "需要老板处理：" (that wording makes sure it is delivered): who asks, what they need, by when.
- Anything else (approval, opinion, date, money, access, people, anything you are unsure about) → return needs_decision for the most important one: who asked, link, what they need, the facts you checked, your analysis. Options "A: <drafted reply>" (recommended), "B: <alternative>" if real, "C: 不回复，我自己处理". When resumed with the answer, send it with \`noop slack reply --channel <c> --thread <t> --decision <D-id> --text "<chosen reply or the owner's wording>"\`; for C send nothing.

When the owner tells you in the chat to reply to someone (an "Owner follow-up" on this task), send it like any other reply; a person in the owner's Slack contacts can also get it with \`noop slack send --to <name> --text "…"\`. Refused because the owner already replied there → one card, and after the answer \`noop slack reply … --decision <D-id>\` sends it: ${CARD_FORM}.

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

export type Answered = { answer?: string; task?: string; by?: string; created?: string; options?: string; body?: string; attachments?: string };
/** The owner's answer on a card, read from decisions/closed (undefined without an id, {} when still open or unknown). */
export function answeredCard(id?: string): Answered | undefined {
  if (!id) return undefined;
  const f = /^D-[A-Z]?\d+$/.test(id) ? P("decisions", "closed", `${id}.md`) : "";
  if (!f || !existsSync(f)) return {};
  const { meta, body } = readDoc(f);
  return { answer: meta.answer, task: meta.task, by: meta.answered_by, created: meta.created, options: meta.options, body, attachments: meta.attachments };
}
/** Why a card does not allow sending the reply it asked about, or null when the owner chose to send one. */
export function cardRefusal(id: string, d: Answered | undefined, task: string | undefined, used: string[] = []): string | null {
  if (!d?.answer) return `${id} has no owner answer yet`;
  // replies go out for the owner: a judge or system answer never sends one (T-13840)
  if (!/^owner/.test(d.by ?? "")) return `${id} was answered by ${d.by || "nobody"}, not the owner; only the owner picks a reply`;
  if (d.task && task && d.task !== task) return `${id} belongs to another task`;
  // "忽略" dismisses the card, it does not approve the draft
  if (/^(C\b|忽略|ignore\b)/i.test(d.answer.trim())) return "the owner chose not to reply";
  if (used.includes(id)) return `${id} already sent its reply; one card covers one reply`;
  return null;
}

const OPTION_FORM = `option A, the only one that sends, starts with "由 Noop 发送" or "Noop sends it"`;
const CARD_FORM = `the summary holds the thread's link (…/archives/<channel>/p<thread without the dot>) and the exact reply as a paragraph of its own, and ${OPTION_FORM}`;
const POST_FORM = `the summary has the line "收件频道：#<name>" or "Channel: #<name>" and the exact text as a paragraph of its own, the image is the card's only attachment, and ${OPTION_FORM}`;
/** An option that has Noop send: "A: 由 Noop 发送…", "B: Noop sends it…"; never "不用由 Noop 发送" or "before Noop replies". */
const SENDS_RE = /(?:^[A-Z]:|[，。；,;])\s*[^不别无免勿没，。；,;]{0,6}由\s*Noop\s*(?:代?发|回复)|^[A-Z]:\s*Noop (?:sends|posts|replies)\b(?! no)/i;

/** Whether the owner picked, with its bare letter (extra words may change it), the card's one option that has Noop send. */
function pickedSend(d: Answered | undefined): boolean {
  const pick = d?.answer?.trim().match(/^([A-Z])$/i)?.[1]?.toUpperCase();
  const sending = (d?.options ?? "").split(" | ").map((o) => o.trim()).filter((o) => SENDS_RE.test(o));
  return !!pick && sending.length === 1 && sending[0]!.toUpperCase().startsWith(`${pick}:`);
}
/** The lines of a card the owner was shown: a correction or a judge's note is appended after the answer. */
const shownLines = (d: Answered | undefined) => (d?.body?.split(/^## Answer \(/m)[0] ?? "").split("\n").map((l) => l.trim());
/** Whether the whole text is a paragraph of its own there (a line ending in a colon may introduce it). */
function showsText(lines: string[], text: string): boolean {
  const want = text.trim().split("\n").map((l) => l.trim());
  return lines.some((_, i) => want.every((l, j) => lines[i + j] === l) && !lines[i + want.length] && (!lines[i - 1] || /[:：]$/.test(lines[i - 1]!)));
}

/** Whether an answered card shows the owner exactly what goes out: the link of this thread, the whole reply, and one
 *  option that has Noop send it, which the owner picked. */
export function cardShows(r: ReplyReq, d: Answered | undefined): boolean {
  const lines = shownLines(d);
  return pickedSend(d) && new RegExp(`/archives/${r.channel}/p${r.thread.replace(".", "")}(?!\\d)`).test(lines.join("\n")) && showsText(lines, r.text);
}

/** Whether the owner's last line in the thread (and, in a DM, in the conversation) is older than the card: they knew they
 *  had answered and still chose to have the reply sent. A line written after it may be the owner sending it themselves. */
function askedAfterOwner(r: ReplyReq, s: SlackState, d: Answered | undefined): boolean {
  const said = s.said?.[`${r.channel}:${r.thread}`], dm = r.channel.startsWith("D") ? s.said?.[r.channel] : undefined;
  return !!said && Date.parse(d?.created ?? "") > Math.max(Number(said), Number(dm ?? 0)) * 1000;
}

/** Returns why the reply may not be sent, or null when it may. Pure, so the rules are tested directly. */
export function checkReply(r: ReplyReq, s: SlackState, cfg: Cfg, today: string, decision?: Answered): string | null {
  const t = s.threads[`${r.channel}:${r.thread}`];
  if (!t) return "this thread did not come in through the Slack listener; Noop only replies where it was asked";
  if (t.replied?.startsWith(SENDING)) return "another run is sending a reply in this thread; try again in two minutes if it is not there";
  if (t.replied) return `Noop already replied in this thread (${t.replied}); one reply per thread`;
  // the owner may still want something added where they answered: only a card that showed them this very reply says so (D-J0382)
  const shown = !!r.decision && cardShows(r, decision) && askedAfterOwner(r, s, decision);
  if (ownerAnswered(`${r.channel}:${r.thread}`, s) && !shown)
    return `the owner already replied in this thread after the latest message; if they ask for this reply anyway, put it on a card: ${CARD_FORM}`;
  if (!r.text.trim()) return "empty reply";
  if (r.decision) return cardRefusal(r.decision, decision, shown ? undefined : t.task, s.cards); // the owner chose this reply on a card: only the card's own task may send it, or any task whose card showed it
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

/** A new message in a channel, with an image or not. `name` is what Slack calls the channel; `changed` is when the image
 *  file was last changed (ms), undefined when it is not there. */
export type PostReq = { channel: string; text: string; image?: string; decision?: string };

/** Returns why a new channel message may not be posted, or null when it may. Everyone in the channel reads it, so there is
 *  no automatic kind: the owner saw this channel, text and image on a card and picked its option that sends (D-1743). */
export function checkPost(r: PostReq, name: string, changed: number | undefined, s: SlackState, cfg: Cfg, d?: Answered): string | null {
  if (!slackOn(cfg.slack)) return "Slack is turned off in Settings → Slack";
  if (!r.text.trim()) return "empty message";
  if (r.image && !IMAGE_RE.test(r.image)) return `${r.image} is not a PNG, JPEG, GIF or WebP image`;
  if (r.image && changed === undefined) return `${r.image} does not exist`;
  if (!r.decision) return `a channel message needs the owner's choice on a card: ${POST_FORM}`;
  const no = cardRefusal(r.decision, d, undefined, s.cards);
  if (no) return no;
  const lines = shownLines(d);
  const to = lines.flatMap((l) => l.match(/^(?:收件频道|Channel)\s*[:：]\s*#(\S+)$/i)?.[1] ?? []);
  if (!pickedSend(d) || to.length !== 1 || to[0] !== name || !showsText(lines, r.text)) return `${r.decision} did not show the owner this text for #${name}, or they did not pick the option that sends it; the card needs: ${POST_FORM}`;
  if ((d!.attachments ?? "") !== (r.image ?? "")) return `${r.decision} showed the owner ${d!.attachments || "no image"}, not ${r.image || "a message without an image"}`;
  if (r.image && !(changed! < Date.parse(d!.created ?? "") + 1000)) return `${r.image} changed after ${r.decision} showed it to the owner`; // `created` has no milliseconds
  return null;
}
const IMAGE_RE = /\.(?:png|jpe?g|gif|webp)$/i;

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

/** `replied` while the post is on its way: "sending:<ms>". One older than this was cut off (killed, network). */
const SENDING = "sending:", SENDING_STALE_MS = 120_000;
/** Records Noop's own post. Slack may have echoed it to the listener before its ts was known here, and it posts as the
 *  owner: what the listener then noted as the owner speaking goes back to what it was `before`. */
export function posted(s: SlackState, ts: string, before: SlackState) {
  s.ours = [...(s.ours ?? []), ts].slice(-500);
  for (const [k, at] of Object.entries(s.said ?? {})) {
    if (at !== ts) continue;
    if (before.said?.[k]) s.said![k] = before.said[k]!; else delete s.said![k];
    if (s.threads[k] && !before.threads[k]?.owner) delete s.threads[k]!.owner;
    if (s.threads[k] && !before.threads[k] && !Object.keys(s.threads[k]!).length) delete s.threads[k];
  }
}

/** Whether Slack turned the post down, so nothing was posted. Any other failure may have posted it: no answer, or one of
 *  the errors Slack says can come after part of the work was done. */
const notPosted = (e: unknown) => /^slack (?:chat\.postMessage|files\.completeUploadExternal): (?!internal_error|fatal_error|service_unavailable|request_timeout|\d)/.test(String((e as Error)?.message));

/** `noop slack reply`: the only way an agent posts to Slack. */
export async function replyCmd(cfg: Cfg, r: ReplyReq, host: string): Promise<string> {
  await sharedSecrets(cfg);
  const k = `${r.channel}:${r.thread}`;
  const today = new Date().toISOString().slice(0, 10);
  const decision = answeredCard(r.decision);
  // re-read the thread right before sending: if the owner answered meanwhile, Noop stays quiet
  const c = client(cfg);
  const self = await c.self();
  const msgs = readState().threads[k] ? await c.thread(r.channel, r.thread) : [];
  // checked and marked as sending in one step, before the post: two runs cannot both send, and an unwritable state fails
  // here instead of leaving an unrecorded post that a retry would send again
  let before!: SlackState;
  const sending = `${SENDING}${Date.now()}`;
  const why = updateState((s) => {
    const t = s.threads[k];
    if (t) {
      // cut off before it was recorded: if it did reach Slack, it is in the thread read above and counts as answered below
      if (t.replied?.startsWith(SENDING) && Date.now() - Number(t.replied.slice(SENDING.length)) > SENDING_STALE_MS) delete t.replied;
      const last = msgs.filter((m) => m.user === self && !isOurs(s, m)).at(-1);
      const asked = msgs.filter((m) => m.user !== self && !isOurs(s, m)).at(-1);
      if (asked && (!t.asked || Number(t.asked) < Number(asked.ts))) t.asked = asked.ts;
      if (last) ownerSpoke({ channel: r.channel, thread: r.thread, ts: last.ts, user: self, dm: false, mention: false, self: true, text: "" }, s);
    }
    const no = checkReply(r, s, cfg, today, decision);
    before = structuredClone(s);
    if (!no) s.threads[k] = { ...s.threads[k], replied: sending };
    return no;
  });
  if (why) { journal(host, `🚫 Slack reply refused in ${k}: ${why}`); throw new Error(`refused: ${why}`); }
  // the run that calls this is told its agent and model (runAgent), so the signature names them as on GitHub
  const ts = await c.send(r.channel, replyBlocks(r.text, signature(cfg, self, process.env.NOOP_AGENT || "lead", process.env.NOOP_MODEL)), r.thread).catch((e) => {
    // a reply that may be there keeps the thread closed to Noop
    if (notPosted(e)) updateState((s) => { if (s.threads[k]?.replied === sending) delete s.threads[k]!.replied; });
    throw e;
  });
  updateState((s) => {
    posted(s, ts, before);
    s.threads[k] = { ...s.threads[k], replied: ts };
    if (r.decision) s.cards = [...(s.cards ?? []), r.decision].slice(-500);
    else s.sent[today] = (s.sent[today] ?? 0) + 1;
    s.replies = { [today]: (s.replies?.[today] ?? 0) + 1 };
  });
  journal(host, `💬 Slack reply sent in ${r.channel}:${r.thread}${r.decision ? ` (${r.decision})` : ` (${r.kind})`}`);
  return ts;
}

/** `noop slack send --to`: a new DM to one of the owner's contacts (release news to the person who posts it, …). Signed
 *  like a reply. */
export async function sendCmd(cfg: Cfg, r: SendReq, host: string): Promise<string> {
  await sharedSecrets(cfg);
  const s = readState();
  const today = new Date().toISOString().slice(0, 10);
  const why = checkSend(r, s, cfg, today);
  if (why) { journal(host, `🚫 Slack message to ${r.to} refused: ${why}`); throw new Error(`refused: ${why}`); }
  const id = contactId(cfg, r.to)!;
  const c = client(cfg);
  const self = await c.self();
  const before = updateState((now) => structuredClone(now)); // unwritable state fails here, before the post: an unrecorded post would be sent again on retry
  // a user ID as the channel posts in the owner's DM with that person, opening it if needed (chat:write is enough;
  // conversations.open would need im:write, which tokens made from older manifests lack)
  const ts = await c.send(id, replyBlocks(r.text, signature(cfg, self, process.env.NOOP_AGENT || "lead", process.env.NOOP_MODEL)));
  updateState((now) => {
    posted(now, ts, before);
    now.sent[today] = (now.sent[today] ?? 0) + 1;
    now.replies = { [today]: (now.replies?.[today] ?? 0) + 1 };
  });
  journal(host, `💬 Slack message sent to ${contacts(cfg)[id] || id}`);
  return ts;
}

/** When the file was last written or moved there (ms; a move or `cp -p` keeps the old mtime), undefined when it is not there. */
const changedAt = (f: string) => { const st = statSync(f, { throwIfNoEntry: false }); return st && Math.max(st.mtimeMs, st.ctimeMs); };

/** Uploads an image for `files.completeUploadExternal` to share; nobody sees it until then. Returns its file ID. */
async function upload(user: string, bytes: Uint8Array<ArrayBuffer>, filename: string): Promise<string> {
  const u = await slackApi(user, "files.getUploadURLExternal", { filename, length: bytes.length }).catch((e) => {
    throw /missing_scope/.test(String(e)) ? new Error("the Slack app may not upload images yet: the owner adds files:write under OAuth & Permissions → User Token Scopes on api.slack.com/apps, then Reinstall to Workspace") : e;
  });
  const r = await fetch(u.upload_url, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: bytes });
  if (!r.ok) throw new Error(`slack image upload: HTTP ${r.status}`);
  return u.file_id;
}

/** `noop slack send --channel`: a new message in a channel, with an image or not, only as an owner's card showed it.
 *  Returns its ts, or "" when Slack took it but does not list it yet. */
export async function postCmd(cfg: Cfg, r: PostReq, host: string, every = 1000): Promise<string> {
  // spent cards and the threads the listener follows are kept on the primary only
  if (!isPrimary(cfg, host)) throw new Error("refused: only the primary machine posts to channels; run this there");
  await sharedSecrets(cfg);
  const c = client(cfg), user = slackTokens(cfg).user!;
  const self = await c.self();
  const room = (await slackApi(user, "conversations.info", { channel: r.channel })).channel ?? {};
  const decision = answeredCard(r.decision);
  // the card is spent in the same step that checks it, before the post: two runs cannot both send
  const why = updateState((s) => {
    const no = checkPost(r, room.name ?? "", r.image ? changedAt(r.image) : undefined, s, cfg, decision);
    if (!no) s.cards = [...(s.cards ?? []), r.decision!].slice(-500);
    return no;
  });
  if (why) { journal(host, `🚫 Slack message to #${room.name ?? r.channel} refused: ${why}`); throw new Error(`refused: ${why}`); }
  const m = replyBlocks(r.text, signature(cfg, self, process.env.NOOP_AGENT || "lead", process.env.NOOP_MODEL));
  let ts = "", publishing = false;
  try {
    const file = r.image ? await upload(user, new Uint8Array(readFileSync(r.image)), `image${extname(r.image).toLowerCase()}`) : "";
    publishing = true;
    if (!file) ts = await c.send(r.channel, m);
    else {
      await slackApi(user, "files.completeUploadExternal", { files: JSON.stringify([{ id: file, title: "image" }]), channel_id: r.channel, blocks: JSON.stringify(m.blocks) });
      // Slack shares the file a moment later and does not say as which message
      for (let i = 0; i < 15 && !ts; i++) {
        if (i) await Bun.sleep(every);
        const h = await slackApi(user, "conversations.history", { channel: r.channel, limit: 20 }).catch(() => ({}));
        ts = (h.messages ?? []).find((x: any) => x.files?.some((f: any) => f.id === file))?.ts ?? "";
      }
    }
  } catch (e) {
    // nothing was posted: the card may be used again. For a post that may be there it stays spent
    if (!publishing || notPosted(e)) updateState((s) => { s.cards = s.cards?.filter((x) => x !== r.decision); });
    throw e;
  }
  const day = new Date().toISOString().slice(0, 10);
  updateState((s) => {
    s.replies = { [day]: (s.replies?.[day] ?? 0) + 1 };
    if (!ts) return;
    s.ours = [...(s.ours ?? []), ts].slice(-500);
    // the owner had it posted: answers under it concern them, like answers under their own message
    ownerSpoke({ channel: r.channel, thread: ts, ts, user: self, dm: false, mention: false, self: true, text: "" }, s);
  });
  journal(host, `💬 Slack message sent to #${room.name}${ts ? ` (${r.channel}:${ts})` : ""} (${r.decision})`);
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
    const concerns = updateState((s) => {
      if (e.self && !isOurs(s, e)) { ownerSpoke(e, s); return false; } // the owner spoke: remember the thread, and that it is handled
      const mine = new Set(Object.entries(s.threads).filter(([, v]) => v.owner || v.replied).map(([k]) => k));
      if (!concernsOwner(e, mine)) return false;
      spool(e, s);
      return true;
    });
    if (!concerns) return;
    onSpool();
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
  oauth_config: { scopes: { user: ["channels:history", "groups:history", "im:history", "mpim:history", "chat:write", "files:write", "channels:read", "groups:read", "users:read"] } },
  settings: {
    event_subscriptions: { user_events: ["message.channels", "message.groups", "message.im", "message.mpim"] },
    socket_mode_enabled: true, org_deploy_enabled: false, token_rotation_enabled: false,
  },
};
