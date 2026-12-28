// Optional Discord community watch, built like the Slack watch (backend/src/slack.ts): nothing to install, no AI while quiet.
//
// The primary holds one Gateway websocket as the owner's Discord bot (intents GUILDS, GUILD_MESSAGES, MESSAGE_CONTENT)
// and writes the messages posted in the watched channels of the owner's servers (and in threads and forum posts under
// them) to a local spool. Only new spool content wakes the one standing Discord task, which answers technical questions
// with a cited source; a daily routine (`discord-digest`) turns the spool into a digest for the owner: topics, feedback,
// unanswered questions, likely bugs. The agent never talks to Discord itself: it reads with `noop discord digest` /
// `noop discord thread` and asks `noop discord reply`, and `checkReply` decides in code whether that reply may go out.
//
// Set up from the app (Settings → Discord): the owner creates a bot, invites it with the minimum permissions
// (DISCORD_PERMISSIONS) and pastes its token, stored as the team's sealed shared key DISCORD_BOT_TOKEN (backend/src/secrets.ts),
// never in synced data. The rules live in settings.json (`discord`): enabled, guilds[{id,name,channels}], daily_limit,
// signature, keywords (only messages whose text contains one of these are kept, case-insensitive, with mentions
// rendered as @name; default "@NSH" and "@huacnlee"; empty keeps every message). The connection state goes to the settings view as `effective.discord`.
//
// Owner notifications through a Discord bot (backend/src/notify.ts, [notify] discord_*) are separate and unchanged.

import { appendFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Cfg, HOME_DIR, journal, loadConfig, modelLabel, newTask, now, P, readDoc, writeDoc, watchClis } from "./core";
import { cachedSecrets, sharedSecrets } from "./secrets";
import { answeredCard, type Answered, cardRefusal, COMMIT_RE } from "./slack";

export type DiscordEvent = {
  guild: string; channel: string; /** the watched channel the message counts under (the thread's parent, or itself) */ parent: string;
  id: string; author: string; name: string; bot: boolean; text: string; at: string; /** message it replies to */ ref?: string;
};
export type DiscordGuild = { id: string; name?: string; channels: string[] };
export type DiscordRules = { enabled: boolean; guilds: DiscordGuild[]; daily_limit: number; signature: string; cli?: string[];
  /** only messages whose text contains one of these (case-insensitive; mentions read as @name) reach the spool; empty = all */
  keywords: string[] };
/** Owner rule (T-16643): only messages with a configured keyword get a follow-up; everything else is dropped in code. */
export const DEFAULT_KEYWORDS = ["@NSH", "@huacnlee"];

export const TOKEN_KEY = "DISCORD_BOT_TOKEN";
const API = "https://discord.com/api/v10";
/** Discord message flag: no link previews under the message. */
export const SUPPRESS_EMBEDS = 1 << 2;
/** GUILDS (1<<0) | GUILD_MESSAGES (1<<9) | MESSAGE_CONTENT (1<<15) */
export const INTENTS = (1 << 0) | (1 << 9) | (1 << 15);
/** View Channels (1<<10) | Send Messages (1<<11) | Read Message History (1<<16) | Send Messages in Threads (1<<38) */
export const DISCORD_PERMISSIONS = ((1n << 10n) | (1n << 11n) | (1n << 16n) | (1n << 38n)).toString();
export const inviteUrl = (appId: string) => `https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(appId)}&scope=bot&permissions=${DISCORD_PERMISSIONS}`;

/** The settings.json rules, cleaned: what the app may set and what the code reads. `full` fills in defaults. */
export function discordRules(v: any, full = false): Partial<DiscordRules> {
  const o: Partial<DiscordRules> = {};
  if (typeof v?.enabled === "boolean") o.enabled = v.enabled; else if (full) o.enabled = false;
  if (Array.isArray(v?.guilds)) o.guilds = v.guilds.filter((g: any) => /^\d{5,25}$/.test(String(g?.id ?? ""))).slice(0, 20).map((g: any) => ({
    id: String(g.id), ...(typeof g.name === "string" ? { name: g.name.slice(0, 100) } : {}),
    channels: [...new Set((Array.isArray(g.channels) ? g.channels : []).map(String).filter((c: string) => /^\d{5,25}$/.test(c)))].slice(0, 100) as string[],
  }));
  else if (full) o.guilds = [];
  if (v?.daily_limit !== undefined && Number.isFinite(Number(v.daily_limit))) o.daily_limit = Math.max(0, Math.min(100, Math.round(Number(v.daily_limit))));
  else if (full) o.daily_limit = 20;
  if (typeof v?.signature === "string") o.signature = v.signature.slice(0, 120); else if (full) o.signature = "";
  if (v?.cli !== undefined || full) o.cli = watchClis(v?.cli);
  if (Array.isArray(v?.keywords)) o.keywords = [...new Set(v.keywords.map((x: any) => String(x).trim().slice(0, 60)).filter(Boolean))].slice(0, 30) as string[];
  else if (full) o.keywords = DEFAULT_KEYWORDS;
  return o;
}
export const discordOn = (cfg: Cfg) => cfg.discord?.enabled === true;
/** Watched channel IDs → guild ID. */
export function watched(cfg: Cfg): Map<string, string> {
  const m = new Map<string, string>();
  for (const g of discordRules(cfg.discord ?? {}, true).guilds!) for (const c of g.channels) m.set(c, g.id);
  return m;
}

/** The line under every reply. A custom one replaces the default, but there is always one: community members must see
 *  the answer comes from an AI. */
export function signature(cfg: Cfg, model?: string): string {
  const own = String(cfg.discord?.signature ?? "").trim();
  return own || `🤖 Noop · ${modelLabel(model)} acting for the maintainers`;
}

// ------------------------------------------------------------------ local state (never synced: it holds message text)
export const discordDir = () => join(HOME_DIR, "discord");
const SPOOL = () => join(discordDir(), "spool.jsonl");
const STATE = () => join(discordDir(), "state.json");

export type DiscordState = {
  /** spool lines handed to the standing task / covered by a digest */
  acked: number; digested: number;
  task?: string;
  /** messages that reached the spool (for reply checks): id → channel, and the id Noop answered it with */
  seen: Record<string, { channel: string; parent: string; author: string; bot?: boolean; replied?: string }>;
  /** automatic replies per day */
  sent: Record<string, number>;
  /** cards whose approved reply went out: one card sends one reply */
  cards?: string[];
  received?: Record<string, number>;
  /** thread → parent channel, learned from the Gateway */
  threads?: Record<string, string>;
  /** the bot's own user id */
  self?: string;
  /** role id → role name, learned from the Gateway (so a role mention reads as @NSH) */
  roles?: Record<string, string>;
};

export function readState(): DiscordState {
  try { return { acked: 0, digested: 0, seen: {}, sent: {}, ...JSON.parse(readFileSync(STATE(), "utf8")) }; }
  catch { return { acked: 0, digested: 0, seen: {}, sent: {} }; }
}
export function writeState(s: DiscordState) {
  mkdirSync(discordDir(), { recursive: true });
  const ks = Object.keys(s.seen);
  for (const k of ks.slice(0, Math.max(0, ks.length - 5000))) delete s.seen[k];
  const ts = Object.keys(s.threads ?? {});
  for (const k of ts.slice(0, Math.max(0, ts.length - 5000))) delete s.threads![k];
  const days = Object.keys(s.sent).sort();
  for (const d of days.slice(0, Math.max(0, days.length - 7))) delete s.sent[d];
  writeFileSync(STATE(), JSON.stringify(s, null, 2));
}

/** Which watched channel a Gateway message counts under, or null when it is not watched (or is the bot's own). */
export function classify(m: any, cfg: Cfg, s: DiscordState): DiscordEvent | null {
  if (!m?.id || !m.channel_id || !m.guild_id || !m.author?.id) return null;
  if (m.type !== undefined && m.type !== 0 && m.type !== 19) return null; // default and reply; not joins, pins, …
  const w = watched(cfg);
  const parent = w.has(m.channel_id) ? m.channel_id : s.threads?.[m.channel_id];
  if (!parent || w.get(parent) !== m.guild_id) return null;
  if (m.author.id === s.self) return null;
  if (!hasKeyword(m, cfg, s)) return null; // never spooled: no task, no digest, no AI reads it
  return {
    guild: m.guild_id, channel: m.channel_id, parent, id: m.id, author: m.author.id, name: m.author.global_name || m.author.username || m.author.id,
    bot: !!m.author.bot, text: String(m.content ?? ""), at: m.timestamp ?? new Date().toISOString(), ...(m.message_reference?.message_id ? { ref: m.message_reference.message_id } : {}),
  };
}

/** The message text with `<@id>` / `<@&role>` mentions rendered as `@name`, as people see it in Discord. */
export function readableText(m: any, s: DiscordState): string {
  const users = new Map<string, string>();
  for (const u of Array.isArray(m.mentions) ? m.mentions : []) if (u?.id) users.set(u.id, u.member?.nick || u.global_name || u.username || u.id);
  return String(m.content ?? "")
    .replace(/<@&(\d+)>/g, (x, id) => (s.roles?.[id] ? `@${s.roles[id]}` : x))
    .replace(/<@!?(\d+)>/g, (x, id) => {
      const u = (Array.isArray(m.mentions) ? m.mentions : []).find((v: any) => v?.id === id);
      // every name the user goes by, so "@huacnlee" matches whether Discord shows the nickname or the user name
      return u ? [u.member?.nick, u.global_name, u.username].filter(Boolean).map((n: string) => `@${n}`).join(" ") : users.get(id) ? `@${users.get(id)}` : x;
    });
}

/** Whether the message contains one of `discord.keywords` (case-insensitive). A mention of the bot always counts;
 *  an empty list keeps every message. */
export function hasKeyword(m: any, cfg: Cfg, s: DiscordState): boolean {
  const keys = discordRules(cfg.discord ?? {}, true).keywords!.map((k) => k.toLowerCase());
  if (!keys.length) return true;
  if (s.self && (Array.isArray(m.mentions) ? m.mentions : []).some((u: any) => u?.id === s.self)) return true;
  const text = readableText(m, s).toLowerCase();
  return keys.some((k) => text.includes(k));
}

/** Writes the event to disk before anything else, so a restart never loses a message. Bots' messages are kept for the
 *  digest's context but never wake the task. */
export function spool(e: DiscordEvent, s: DiscordState) {
  mkdirSync(discordDir(), { recursive: true });
  appendFileSync(SPOOL(), JSON.stringify(e) + "\n");
  s.seen[e.id] = { channel: e.channel, parent: e.parent, author: e.author, ...(e.bot ? { bot: true } : {}) };
  const day = new Date().toISOString().slice(0, 10);
  s.received = { [day]: (s.received?.[day] ?? 0) + 1 };
}

export function spoolLines(): DiscordEvent[] {
  if (!existsSync(SPOOL())) return [];
  return readFileSync(SPOOL(), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
}
export const pending = (s: DiscordState) => spoolLines().slice(s.acked).filter((e) => !e.bot);

const DIRS = ["inbox", "proposed", "active", "waiting", "blocked", "done", "failed"];
const taskDir = (id?: string) => (id ? DIRS.find((d) => existsSync(P("tasks", d, `${id}.md`))) : undefined);
export const DISCORD_SOURCE = "routine:discord-watch";
const title = (n: number) => `Discord：${n} 条社区消息`;

const rows = (events: DiscordEvent[]) =>
  events.map((e) => `- channel=${e.channel}${e.channel !== e.parent ? ` (thread in ${e.parent})` : ""} id=${e.id} from=${e.name}${e.ref ? ` reply-to=${e.ref}` : ""}: ${e.text.replace(/\s+/g, " ").slice(0, 400)}`);

export function batchBody(events: DiscordEvent[]): string {
  return `New messages in the watched channels of the owner's Discord servers (NSH / GPUI Kit communities):

${rows(events).join("\n")}

Read the context with \`noop discord thread <channel>\` (read-only). Never post to Discord any other way: every reply goes through \`noop discord reply <channel> <message-id> --evidence <source> --text "<reply>"\`, which checks it in code, signs it, and refuses what is not allowed.

The owner's own rules come first: before deciding, read every line about Discord in memory/work-style.md and memory/principles.md (\`grep -i discord\`). Where they differ from the defaults below (which messages to handle, asking before answering, tone), follow them. If they say to ask first, return needs_decision, one topic per card: the message and its id, options "A: <drafted reply>", "C: 不回复". When resumed, send the chosen reply with \`noop discord reply <channel> <message-id> --decision <D-id> --text "<chosen reply or the owner's wording>"\` (for C or an ignored card send nothing), then ask about the next open topic if there is one.

Defaults, for each message:
- A technical question you can answer from a source you checked (nsh.dev / docs in the repo, an issue or PR, the code at a path) → reply in the asker's language, short and concrete, with the source link in the text and in --evidence.
- A bug report or feature request → look for a matching GitHub issue; if there is one, you may reply with its link. Do not open issues or promise anything.
- Anything about the roadmap, plans, release dates, promises, business, pricing, people, or moderation, or anything you are unsure about → do not reply; it goes to the owner in the daily digest.
- Chatter, thanks, already answered → skip.

If \`noop discord reply\` refuses, do not work around it. Return done with one line, e.g. "Discord: 5 messages, 2 answered (links), 3 skipped".`;
}

/** Hands spooled messages to the one standing Discord task (like the Slack watch's `flush`): appended while it waits,
 *  held while it runs, reopened under the same id when it finished. */
export function flush(host: string): string | null {
  const s = readState();
  const dir = taskDir(s.task);
  if (dir === "active") return null;
  const lines = spoolLines();
  const events = lines.slice(s.acked).filter((e) => !e.bot);
  if (!events.length) { if (s.acked !== lines.length) { s.acked = lines.length; writeState(s); } return null; }
  let id: string;
  if (!dir) id = newTask(title(events.length), batchBody(events), { agent: "lead", source: DISCORD_SOURCE, priority: "normal", host }) // the spool is local to this (primary) machine;
  else {
    id = s.task!;
    const f = P("tasks", dir, `${id}.md`);
    const { meta, body } = readDoc(f);
    if (dir === "inbox" || dir === "proposed" || dir === "blocked") {
      const n = Number(meta.title?.match(/(\d+) 条/)?.[1] ?? 0) + events.length;
      writeDoc(f, { ...meta, title: title(n), cli: "auto" }, `${body}\n\n## More Discord messages ${now()}\n${rows(events).join("\n")}\n`);
    } else {
      writeDoc(P("tasks", "inbox", `${id}.md`), { ...meta, title: title(events.length), cli: "auto", claimed_by: undefined, status: undefined, finished: undefined, wake_at: undefined, decision: undefined, attempt: undefined, killed_runs: undefined, resumed: "yes" },
        `${batchBody(events)}\n\nThis is the standing Discord task: its earlier runs handled earlier messages. Handle only the messages above.\n`);
      unlinkSync(f);
    }
  }
  s.acked = lines.length; s.task = id;
  writeState(s);
  journal(host, `💬 Discord: ${events.length} new message(s) → ${id}`);
  return id;
}

// ------------------------------------------------------------------ digest
/** Spool lines since the last digest, as text for the digest routine; `mark` moves the pointer (only the routine run
 *  does, so a manual look never swallows a day). */
export function digest(mark: boolean): string {
  const s = readState();
  const lines = spoolLines();
  const fresh = lines.slice(s.digested);
  if (mark) { s.digested = lines.length; writeState(s); }
  if (!fresh.length) return "No new Discord messages since the last digest.";
  const by = new Map<string, DiscordEvent[]>();
  for (const e of fresh) (by.get(e.parent) ?? by.set(e.parent, []).get(e.parent)!).push(e);
  const answered = new Set(Object.entries(s.seen).filter(([, v]) => v.replied).map(([k]) => k));
  return [...by].map(([ch, es]) => `## channel ${ch} (${es.length})\n${es.map((e) => `- ${e.at.slice(0, 16)} ${e.channel !== ch ? `[thread ${e.channel}] ` : ""}${e.name}${e.bot ? " (bot)" : ""} id=${e.id}${answered.has(e.id) ? " (Noop answered)" : ""}: ${e.text.replace(/\s+/g, " ").slice(0, 500)}`).join("\n")}`).join("\n\n");
}

// ------------------------------------------------------------------ the code gate for replies
const ROADMAP_RE = /roadmap|\beta\b|release date|when will|路线图|路线图规划|发布计划|什么时候发布|发布时间|价格|收费|pricing/i;
export type ReplyReq = { channel: string; message: string; text: string; evidence?: string; decision?: string };

/** Why a reply may not be sent, or null when it may. Pure, so the rules are tested directly. */
export function checkReply(r: ReplyReq, s: DiscordState, cfg: Cfg, today: string, decision?: Answered): string | null {
  if (!discordOn(cfg)) return "Discord is turned off in Settings → Discord";
  const m = s.seen[r.message];
  if (!m) return "this message did not come in through the Discord watch; Noop only replies to messages in watched channels";
  if (m.channel !== r.channel) return `message ${r.message} is in channel ${m.channel}, not ${r.channel}`;
  if (!watched(cfg).has(m.parent)) return `channel ${m.parent} is no longer watched`;
  if (m.author === s.self || m.bot) return "never reply to Noop's own or another bot's message";
  if (m.replied) return `Noop already answered this message (${m.replied})`;
  if (!r.text.trim()) return "empty reply";
  if (r.decision) return cardRefusal(r.decision, decision, s.task, s.cards); // the owner approved this reply on a card: no automatic-reply limits
  if (!/https?:\/\/|#\d+/.test(r.evidence ?? "")) return "--evidence must cite the source you checked (a docs/issue/code link or #number)";
  const c = r.text.match(COMMIT_RE);
  if (c) return `the reply promises or commits ("${c[0]}"); leave it for the owner's digest`;
  const rm = r.text.match(ROADMAP_RE);
  if (rm) return `roadmap, dates and business are for the owner ("${rm[0]}"); leave it for the digest`;
  const limit = Number(discordRules(cfg.discord ?? {}, true).daily_limit);
  if ((s.sent[today] ?? 0) >= limit) return `daily limit of ${limit} automatic replies reached`;
  return null;
}

/** The text that goes out: the reply, then the signature on the next line (no blank line, owner 2026-12-23); Discord caps a message at 2000 characters. */
export function replyContent(text: string, sig: string): string {
  const tail = `\n-# ${sig}`; // -# = Discord's small muted text
  const body = text.trim();
  return (body.length + tail.length > 2000 ? body.slice(0, 1997 - tail.length) + "…" : body) + tail;
}

// ------------------------------------------------------------------ talking to Discord
export const botToken = (cfg: Cfg, keys: Record<string, string> = cachedSecrets()) => process.env.NOOP_DISCORD_BOT_TOKEN || keys[TOKEN_KEY] || "";

export async function discordApi(token: string, method: string, path: string, body?: unknown, fetcher: typeof fetch = fetch): Promise<any> {
  const r = await fetcher(`${API}${path}`, {
    method, headers: { Authorization: `Bot ${token}`, "Content-Type": "application/json", "User-Agent": "DiscordBot (https://huacnlee.github.io/noop, 1)" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(15_000),
  });
  const j = await r.json().catch(() => ({})) as any;
  if (!r.ok) throw new Error(`discord ${method} ${path}: ${r.status} ${j.message ?? ""}`.trim());
  return j;
}

/** `noop discord thread <channel>`: the latest messages of a channel or thread, oldest first (read-only). */
export async function threadCmd(cfg: Cfg, channel: string, fetcher: typeof fetch = fetch): Promise<string> {
  await sharedSecrets(cfg);
  const t = botToken(cfg);
  if (!t) throw new Error("Discord is not connected: add the bot token in Settings → Discord");
  if (!watched(cfg).has(channel) && !watched(cfg).has(readState().threads?.[channel] ?? "")) throw new Error(`channel ${channel} is not watched`);
  const msgs = (await discordApi(t, "GET", `/channels/${channel}/messages?limit=50`, undefined, fetcher)) as any[];
  return msgs.reverse().map((m) => `${m.id} ${m.timestamp?.slice(0, 16) ?? ""} ${m.author?.global_name || m.author?.username}${m.author?.bot ? " (bot)" : ""}: ${m.content}`).join("\n");
}

/** `noop discord reply`: the only way an agent posts to Discord. */
export async function replyCmd(cfg: Cfg, r: ReplyReq, host: string, fetcher: typeof fetch = fetch): Promise<string> {
  await sharedSecrets(cfg);
  const s = readState();
  const today = new Date().toISOString().slice(0, 10);
  const decision = answeredCard(r.decision);
  const why = checkReply(r, s, cfg, today, decision);
  if (why) { journal(host, `🚫 Discord reply refused in ${r.channel}/${r.message}: ${why}`); throw new Error(`refused: ${why}`); }
  const t = botToken(cfg);
  if (!t) throw new Error("Discord is not connected: add the bot token in Settings → Discord");
  // reserve the message and the day's slot before posting, so two runs (or a retry) never both pass the gate
  const res = readState();
  const again = checkReply(r, res, cfg, today, decision);
  if (again) throw new Error(`refused: ${again}`);
  res.seen[r.message] = { ...res.seen[r.message]!, replied: "sending" };
  if (r.decision) res.cards = [...(res.cards ?? []), r.decision].slice(-500);
  else res.sent[today] = (res.sent[today] ?? 0) + 1;
  writeState(res);
  const undo = () => { const u = readState(); if (u.seen[r.message]?.replied === "sending") delete u.seen[r.message]!.replied; if (r.decision) u.cards = (u.cards ?? []).filter((d) => d !== r.decision); else u.sent[today] = Math.max(0, (u.sent[today] ?? 1) - 1); writeState(u); };
  const sent = await discordApi(t, "POST", `/channels/${r.channel}/messages`, {
    content: replyContent(r.text, signature(cfg, process.env.NOOP_MODEL)),
    message_reference: { message_id: r.message, fail_if_not_exists: false },
    allowed_mentions: { parse: [], replied_user: true }, // never ping @everyone or roles
    flags: SUPPRESS_EMBEDS, // links stay plain: link previews make a short reply noisy (owner, T-16637)
  }, fetcher).catch((e) => { undo(); throw e; });
  const s2 = readState();
  s2.seen[r.message] = { ...s2.seen[r.message]!, replied: String(sent.id) };
  writeState(s2);
  journal(host, `💬 Discord reply sent in ${r.channel} to ${r.message}`);
  return String(sent.id);
}

// ------------------------------------------------------------------ the Gateway listener
export type DiscordStatus = {
  state: "off" | "setup" | "connecting" | "connected" | "error";
  bot?: string; app?: string; error?: string;
  /** servers the bot is in, with their text/forum channels, for the channel picker */
  guilds?: { id: string; name: string; channels: { id: string; name: string; forum?: boolean }[] }[];
  received: number; replied: number; waiting: number;
};
let live: Omit<DiscordStatus, "received" | "replied" | "waiting"> = { state: "off" };
const guilds = new Map<string, { id: string; name: string; channels: { id: string; name: string; forum?: boolean }[] }>();

export function discordStatus(): DiscordStatus {
  const s = readState();
  const day = new Date().toISOString().slice(0, 10);
  return { ...live, ...(guilds.size ? { guilds: [...guilds.values()] } : {}), received: s.received?.[day] ?? 0, replied: s.sent[day] ?? 0, waiting: live.state === "off" ? 0 : pending(s).length };
}

/** Feeds one Gateway dispatch into the state; returns the event to spool, if any. Pure apart from the guild list. */
export function onDispatch(t: string, d: any, cfg: Cfg, s: DiscordState): DiscordEvent | null {
  if (t === "READY") { s.self = d.user?.id; live = { ...live, bot: d.user?.username, app: d.application?.id }; return null; }
  if (t === "GUILD_CREATE") {
    guilds.set(d.id, { id: d.id, name: d.name, channels: (d.channels ?? []).filter((c: any) => c.type === 0 || c.type === 5 || c.type === 15).map((c: any) => ({ id: c.id, name: c.name, ...(c.type === 15 ? { forum: true } : {}) })) });
    for (const th of d.threads ?? []) if (th.parent_id) (s.threads ??= {})[th.id] = th.parent_id;
    for (const r of d.roles ?? []) if (r?.id && r.name) (s.roles ??= {})[r.id] = r.name;
    return null;
  }
  if (t === "GUILD_ROLE_CREATE" || t === "GUILD_ROLE_UPDATE") { if (d.role?.id) (s.roles ??= {})[d.role.id] = d.role.name; return null; }
  if (t === "THREAD_CREATE" || t === "THREAD_UPDATE") { if (d.parent_id) (s.threads ??= {})[d.id] = d.parent_id; return null; }
  if (t === "THREAD_LIST_SYNC") { for (const th of d.threads ?? []) if (th.parent_id) (s.threads ??= {})[th.id] = th.parent_id; return null; }
  if (t === "MESSAGE_CREATE") return classify(d, cfg, s);
  return null;
}

/** One Gateway session with resume, reconnecting with backoff until stopped. */
function connectLoop(host: string, token: string, onSpool: () => void, WS: typeof WebSocket = WebSocket): () => void {
  let stopped = false, ws: WebSocket | undefined;
  let session: { id: string; url: string } | undefined, seq: number | null = null;
  (async () => {
    let backoff = 2000;
    while (!stopped) {
      const started = Date.now();
      let fatal = false;
      const why = await (async () => {
        live = { ...live, state: live.state === "connected" ? "connected" : "connecting" };
        const base = session?.url ?? (await discordApi(token, "GET", "/gateway/bot")).url;
        return await new Promise<string>((resolve) => {
          let beat: ReturnType<typeof setInterval> | undefined, acked = true;
          ws = new WS(`${base}/?v=10&encoding=json`);
          const send = (o: unknown) => { try { ws!.send(JSON.stringify(o)); } catch {} };
          ws.onmessage = (m) => {
            let p: any; try { p = JSON.parse(String(m.data)); } catch { return; }
            if (p.s != null) seq = p.s;
            if (p.op === 10) { // Hello
              const every = p.d.heartbeat_interval;
              beat = setInterval(() => { if (!acked) return ws!.close(4000, "zombie"); acked = false; send({ op: 1, d: seq }); }, every);
              if (session) send({ op: 6, d: { token, session_id: session.id, seq } });
              else send({ op: 2, d: { token, intents: INTENTS, properties: { os: process.platform, browser: "noop", device: "noop" } } });
            } else if (p.op === 11) acked = true;
            else if (p.op === 1) send({ op: 1, d: seq });
            else if (p.op === 7) ws!.close(4000, "reconnect");
            else if (p.op === 9) { if (!p.d) { session = undefined; seq = null; } ws!.close(4000, "invalid session"); }
            else if (p.op === 0) {
              if (p.t === "READY") { session = { id: p.d.session_id, url: p.d.resume_gateway_url }; live = { ...live, state: "connected", error: undefined }; }
              if (p.t === "RESUMED") live = { ...live, state: "connected", error: undefined };
              const cfg = loadConfig(), s = readState();
              const e = onDispatch(p.t, p.d, cfg, s);
              if (e) spool(e, s);
              if (e || p.t === "READY" || p.t.startsWith("THREAD") || p.t === "GUILD_CREATE") writeState(s);
              if (e && !e.bot) onSpool();
            }
          };
          ws.onerror = () => ws?.close();
          ws.onclose = (e) => { clearInterval(beat); resolve(`closed ${e.code}${e.reason ? ` ${e.reason}` : ""}`); };
        });
      })().catch((e) => String((e as Error)?.message ?? e));
      // 4004 bad token, 4013/4014 intents not allowed (enable Message Content Intent in the Developer Portal)
      const code = Number(why.match(/closed (\d+)/)?.[1] ?? 0);
      if (code === 4004 || /: 401\b/.test(why)) { fatal = true; live = { state: "error", error: "token_rejected" }; }
      else if ([4010, 4011, 4012, 4013, 4014].includes(code)) { fatal = true; live = { state: "error", error: "intents" }; }
      else if (!why.startsWith("closed")) live = { state: "error", error: why.slice(0, 200) };
      if ([4007, 4009].includes(code)) { session = undefined; seq = null; }
      if (stopped) break;
      if (Date.now() - started > 60_000) backoff = 2000;
      const wait = fatal ? 600_000 : backoff;
      journal(host, `⚠️ Discord connection ${why}; reconnecting in ${wait / 1000}s`);
      for (let t = 0; t < wait && !stopped; t += 1000) await Bun.sleep(1000);
      backoff = Math.min(backoff * 2, 60_000);
    }
  })();
  return () => { stopped = true; ws?.close(1000); };
}

/** Runs on the primary: every minute re-reads the settings, (re)connects or disconnects, and hands new messages to
 *  the standing task (a few seconds after a burst). */
export function superviseDiscord(host: string, hub: (fn: () => string | null) => Promise<unknown>, every = 60_000): () => void {
  let running: { sig: string; stop: () => void } | undefined, handing = false, soon: ReturnType<typeof setTimeout> | undefined;
  const handOver = async () => {
    if (handing) return;
    const s = readState();
    if (!pending(s).length || taskDir(s.task) === "active") return;
    handing = true;
    try { await hub(() => flush(host)); } catch (e) { journal(host, `⚠️ Discord batch: ${e}`); } finally { handing = false; }
  };
  const kick = () => { clearTimeout(soon); soon = setTimeout(() => void handOver(), 5_000); };
  const tick = async () => {
    const cfg = loadConfig();
    const on = discordOn(cfg);
    if (on && live.state !== "connected") await sharedSecrets(cfg).catch(() => {});
    const token = on ? botToken(cfg) : "";
    if (running && running.sig !== token) { running.stop(); running = undefined; live = { state: "off" }; guilds.clear(); }
    if (!on) { live = { state: "off" }; return; }
    if (!token) { live = { state: "setup" }; return; }
    if (!running) running = { sig: token, stop: connectLoop(host, token, kick) };
    await handOver();
  };
  void tick();
  const timer = setInterval(() => void tick(), every);
  const fast = setInterval(() => void handOver(), 10_000);
  return () => { clearInterval(timer); clearInterval(fast); clearTimeout(soon); running?.stop(); };
}

export const _setLive = (v: typeof live) => { live = v; };
export const _connectLoop = connectLoop;
