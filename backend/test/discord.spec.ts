// Discord community watch: the reply rules and the spool (unit), then end to end against a local fake Discord —
// the REST API through a stubbed fetch and the Gateway through a real local websocket that speaks the Gateway
// protocol (Hello, Identify, READY, GUILD_CREATE, MESSAGE_CREATE, heartbeats). Covers spool → standing task →
// digest → a gated reply.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { P } from "../src/core";
import { BUILTIN_ROUTINES } from "../src/builtin-routines";
import {
  checkReply, classify, digest, discordRules, discordStatus, DISCORD_PERMISSIONS, INTENTS, inviteUrl, readState, replyCmd,
  replyContent, signature, superviseDiscord, type DiscordState,
} from "../src/discord";

const G = "100000000000000001", CH = "200000000000000001", FORUM = "200000000000000002", OTHER = "200000000000000009", BOT = "900000000000000001";
const cfg = { discord: { enabled: true, guilds: [{ id: G, name: "NSH", channels: [CH, FORUM] }], daily_limit: 2 } };
const today = "2026-12-16";
const st = (o: Partial<DiscordState> = {}): DiscordState => ({ acked: 0, digested: 0, seen: {}, sent: {}, self: BOT, ...o });
const seen = (o: Record<string, unknown> = {}) => ({ m1: { channel: CH, parent: CH, author: "u1", ...o } });
const ok = { channel: CH, message: "m1", text: "Use `Window.setTitle`, see https://nsh.dev/docs/window", evidence: "https://nsh.dev/docs/window" };

test("the bot asks for the minimum: Guilds, Guild Messages, Message Content; View, Send, History, Send in Threads", () => {
  expect(INTENTS).toBe(1 + 512 + 32768);
  expect(DISCORD_PERMISSIONS).toBe(String(1024 + 2048 + 65536 + 2 ** 38));
  expect(inviteUrl("123")).toBe(`https://discord.com/oauth2/authorize?client_id=123&scope=bot&permissions=${DISCORD_PERMISSIONS}`);
});

test("settings keep only valid rules, never a token", () => {
  expect(discordRules({ enabled: true, token: "x", guilds: [{ id: G, channels: [CH, "bad", CH] }, { id: "nope" }], daily_limit: 500 }))
    .toEqual({ enabled: true, guilds: [{ id: G, channels: [CH] }], daily_limit: 100 });
  expect(discordRules({}, true)).toEqual({ enabled: false, guilds: [], daily_limit: 20, signature: "", cli: [], keywords: ["@NSH", "@huacnlee"] });
});

test("a reply passes only for a watched, spooled, human message, with a cited source", () => {
  expect(checkReply(ok, st({ seen: seen() }), cfg, today)).toBeNull();
  expect(checkReply(ok, st({ seen: seen() }), { discord: { ...cfg.discord, enabled: false } }, today)).toMatch(/turned off/);
  expect(checkReply(ok, st(), cfg, today)).toMatch(/did not come in/);
  expect(checkReply({ ...ok, channel: OTHER }, st({ seen: seen() }), cfg, today)).toMatch(/not 2/);
  expect(checkReply(ok, st({ seen: seen() }), { discord: { ...cfg.discord, guilds: [{ id: G, channels: [] }] } }, today)).toMatch(/no longer watched/);
  expect(checkReply(ok, st({ seen: seen({ author: BOT }) }), cfg, today)).toMatch(/own/);
  expect(checkReply(ok, st({ seen: seen({ bot: true }) }), cfg, today)).toMatch(/bot/);
  expect(checkReply(ok, st({ seen: seen({ replied: "r1" }) }), cfg, today)).toMatch(/already answered/);
  expect(checkReply({ ...ok, evidence: "I know it" }, st({ seen: seen() }), cfg, today)).toMatch(/evidence/);
  expect(checkReply({ ...ok, text: " " }, st({ seen: seen() }), cfg, today)).toMatch(/empty/);
});

test("roadmap, dates, promises and business never go out automatically", () => {
  for (const text of ["We will ship it next week", "下周发布", "The roadmap has it", "什么时候发布？下个版本", "Pricing is $5", "I'll fix it"])
    expect(checkReply({ ...ok, text }, st({ seen: seen() }), cfg, today)).toMatch(/promises|commits|roadmap/);
});

test("a reply the owner approved on a card skips the automatic limits; a judge, ignored or foreign card does not", () => {
  const s = st({ seen: seen(), task: "T-1", sent: { [today]: 2 } });
  const r = { channel: CH, message: "m1", text: "没问题，直接用 nsh add 就可以", decision: "D-1" };
  expect(checkReply(r, s, cfg, today, { answer: "A", task: "T-1", by: "owner(chat)" })).toBeNull();
  expect(checkReply(r, s, cfg, today, {})).toMatch(/no owner answer/);
  expect(checkReply(r, s, cfg, today, { answer: "A", task: "T-1", by: "judge" })).toMatch(/not the owner/);
  expect(checkReply(r, s, cfg, today, { answer: "A", task: "T-2", by: "owner(chat)" })).toMatch(/another task/);
  for (const answer of ["C", "忽略"]) expect(checkReply(r, s, cfg, today, { answer, task: "T-1", by: "owner(chat)" })).toMatch(/not to reply/);
  expect(checkReply(r, { ...s, cards: ["D-1"] }, cfg, today, { answer: "A", task: "T-1", by: "owner(chat)" })).toMatch(/one card covers one reply/);
  expect(checkReply(r, st({ task: "T-1" }), cfg, today, { answer: "A", task: "T-1", by: "owner" })).toMatch(/did not come in/); // still only watched messages
});

test("the daily limit counts automatic replies", () => {
  expect(checkReply(ok, st({ seen: seen(), sent: { [today]: 2 } }), cfg, today)).toMatch(/daily limit of 2/);
});

test("every reply is signed, as small text, within Discord's 2000 characters", () => {
  expect(signature({}, "claude-opus-5-5")).toBe("🤖 Noop · Opus 5.5 acting for the maintainers");
  expect(signature({ discord: { signature: "— NSH bot" } })).toBe("— NSH bot");
  expect(signature({ discord: { signature: "  " } }, "claude-sonnet-5-5")).toContain("Sonnet 5.5");
  expect(replyContent("hi", "sig")).toBe("hi\n-# sig");
  const long = replyContent("x".repeat(5000), "sig");
  expect(long.length).toBeLessThanOrEqual(2000);
  expect(long.endsWith("-# sig")).toBe(true);
});

test("only messages in watched channels, their threads and forum posts are kept; not the bot's own", () => {
  const s = st({ threads: { "300": FORUM } });
  const m = (o: Record<string, unknown>) => ({ id: "1", guild_id: G, channel_id: CH, type: 0, author: { id: "u1", username: "ann" }, content: "<@9> q", mentions: [{ id: "9", username: "huacnlee" }], ...o });
  expect(classify(m({}), cfg, s)).toMatchObject({ channel: CH, parent: CH, name: "ann" });
  expect(classify(m({ channel_id: "300" }), cfg, s)).toMatchObject({ channel: "300", parent: FORUM });
  expect(classify(m({ channel_id: OTHER }), cfg, s)).toBeNull();
  expect(classify(m({ guild_id: "1999999" }), cfg, s)).toBeNull();
  expect(classify(m({ author: { id: BOT } }), cfg, s)).toBeNull();
  expect(classify(m({ type: 7 }), cfg, s)).toBeNull(); // member join
});

test("only messages containing a configured keyword (default @NSH, @huacnlee) or pinging the bot reach the spool", () => {
  const s = st({ self: BOT, roles: { "77": "NSH", "78": "Mods" } });
  const m = (o: Record<string, unknown>) => ({ id: "1", guild_id: G, channel_id: CH, type: 0, author: { id: "u1", username: "ann" }, content: "q", ...o });
  expect(classify(m({}), cfg, s)).toBeNull();
  expect(classify(m({ content: "<@2> hi", mentions: [{ id: "2", username: "bob" }] }), cfg, s)).toBeNull();
  expect(classify(m({ content: "<@&78> hi" }), cfg, s)).toBeNull();
  expect(classify(m({ content: "NSH is nice" }), cfg, s)).toBeNull(); // no @
  expect(classify(m({ content: "<@9> hi", mentions: [{ id: "9", username: "HuaCnLee" }] }), cfg, s)).not.toBeNull();
  expect(classify(m({ content: "<@!9> hi", mentions: [{ id: "9", username: "x", global_name: "Jason", member: { nick: "j" } }] }), cfg, s)).toBeNull();
  expect(classify(m({ content: "<@&77> help" }), cfg, s)).not.toBeNull();
  expect(classify(m({ content: "typed @nsh by hand" }), cfg, s)).not.toBeNull();
  expect(classify(m({ content: `<@${BOT}> ?`, mentions: [{ id: BOT, username: "bot" }] }), cfg, s)).not.toBeNull();
  const custom = (keywords: string[]) => ({ ...cfg, discord: { ...cfg.discord, keywords } });
  expect(classify(m({ content: "how do I use DataTable" }), custom(["datatable"]), s)).not.toBeNull();
  expect(classify(m({ content: "<@9> hi", mentions: [{ id: "9", username: "huacnlee" }] }), custom(["datatable"]), s)).toBeNull();
  expect(classify(m({}), custom([]), s)).not.toBeNull(); // empty list keeps everything
});

test("the digest routine runs daily on the primary, only while Discord is on, and only when the spool grew", () => {
  const r = BUILTIN_ROUTINES.find((x: any) => x.name === "discord-digest") as any;
  expect(r).toMatchObject({ every: "daily 10:00", scheduler: "primary", only_if: "discord", signal: "noop discord size" });
  expect(r.prompt).toContain("noop discord digest --mark");
});

// ------------------------------------------------------------------ end to end against a fake Discord
let server: ReturnType<typeof Bun.serve>;
let sockets: any[] = [], identified: any[] = [], heartbeats = 0;
const posted: { channel: string; body: any }[] = [];
const realFetch = globalThis.fetch;
let stop: () => void, seq = 0, nid = 500;
const until = async (cond: () => boolean, ms = 10_000) => { for (let t = 0; t < ms; t += 20) { if (cond()) return; await Bun.sleep(20); } throw new Error("timed out"); };
const dispatch = (t: string, d: unknown) => { for (const ws of sockets) ws.send(JSON.stringify({ op: 0, t, s: ++seq, d })); };
const say = (channel: string, content: string, author = { id: "u7", username: "dev7" }) => { const id = String(++nid); dispatch("MESSAGE_CREATE", { id, channel_id: channel, guild_id: G, type: 0, author, content: `<@9> ${content}`, mentions: [{ id: "9", username: "huacnlee" }], timestamp: "2026-12-16T02:00:00Z" }); return id; };
const batchTask = () => { const id = readState().task; return id && existsSync(P("tasks", "inbox", `${id}.md`)) ? P("tasks", "inbox", `${id}.md`) : ""; };

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    fetch(req, s) { return s.upgrade(req, { data: null }) ? undefined : new Response("no", { status: 400 }); },
    websocket: {
      open(ws) { sockets.push(ws); ws.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 200 } })); },
      message(ws, raw) {
        const p = JSON.parse(String(raw));
        if (p.op === 1) { heartbeats++; ws.send(JSON.stringify({ op: 11 })); }
        if (p.op === 2) {
          identified.push(p.d);
          ws.send(JSON.stringify({ op: 0, t: "READY", s: ++seq, d: { session_id: "s1", resume_gateway_url: `ws://127.0.0.1:${server.port}`, user: { id: BOT, username: "noop-bot" }, application: { id: "app1" } } }));
          ws.send(JSON.stringify({ op: 0, t: "GUILD_CREATE", s: ++seq, d: { id: G, name: "NSH", channels: [{ id: CH, name: "help", type: 0 }, { id: FORUM, name: "questions", type: 15 }, { id: "v1", name: "voice", type: 2 }], threads: [{ id: "301", parent_id: FORUM }] } }));
        }
      },
      close(ws) { sockets = sockets.filter((x) => x !== ws); },
    },
  });
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(input?.url ?? input);
    if (!url.startsWith("https://discord.com/api/v10")) return realFetch(input, init);
    const path = url.slice("https://discord.com/api/v10".length);
    if (init?.headers?.Authorization !== "Bot test-token") return Response.json({ message: "401: Unauthorized" }, { status: 401 });
    if (path === "/gateway/bot") return Response.json({ url: `ws://127.0.0.1:${server.port}` });
    const post = path.match(/^\/channels\/(\d+)\/messages$/);
    if (post && init?.method === "POST") { const body = JSON.parse(init.body); posted.push({ channel: post[1]!, body }); return Response.json({ id: String(++nid) }); }
    return Response.json({ message: "Unknown" }, { status: 404 });
  }) as typeof fetch;
  process.env.NOOP_DISCORD_BOT_TOKEN = "test-token";
  process.env.NOOP_MODEL = "claude-opus-5-5";
  mkdirSync(P("journal"), { recursive: true });
  writeFileSync(P("settings.json"), JSON.stringify({ discord: { enabled: true, guilds: [{ id: G, name: "NSH", channels: [CH, FORUM] }], daily_limit: 5 } }));
  stop = superviseDiscord("test-host", async (fn) => fn(), 60_000);
});

afterAll(() => {
  stop?.();
  server?.stop(true);
  globalThis.fetch = realFetch;
  delete process.env.NOOP_DISCORD_BOT_TOKEN;
  delete process.env.NOOP_MODEL;
});

test("Discord end to end: connected, watched messages → one standing task → digest → a gated, signed reply", async () => {
  await until(() => discordStatus().state === "connected" && sockets.length > 0);
  expect(identified[0]).toMatchObject({ token: "test-token", intents: INTENTS });
  const v = discordStatus();
  expect(v).toMatchObject({ state: "connected", bot: "noop-bot", app: "app1" });
  expect(v.guilds?.[0]?.channels.map((c) => c.name)).toEqual(["help", "questions"]); // text and forum only

  const q = say(CH, "How do I set the window title in NSH?");
  say("301", "Forum post: Button press not firing on Linux"); // a thread under the watched forum
  say(OTHER, "off-topic chatter"); // not watched
  say(CH, "beep", { id: "b2", username: "otherbot", bot: true } as any); // another bot: spooled for context, never wakes
  await until(() => !!batchTask() && readState().acked === 3, 15_000);
  const body = readFileSync(batchTask(), "utf8");
  expect(body).toContain("How do I set the window title");
  expect(body).toContain("thread in " + FORUM);
  expect(body).not.toContain("off-topic");
  expect(body).not.toContain("beep");
  expect(body).toContain("noop discord reply");
  expect(body).toContain("The owner's own rules come first"); // the defaults told agents to answer what the owner wants asked first (T-16683)
  expect(body).toContain("`grep -i discord`");

  const d = digest(true);
  expect(d).toContain("Button press not firing");
  expect(d).toContain("otherbot (bot)");
  expect(digest(false)).toContain("No new Discord messages");

  // refused: no source, and a roadmap answer; nothing posted
  await expect(replyCmd({ discord: { enabled: true, guilds: [{ id: G, channels: [CH] }] } } as any, { channel: CH, message: q, text: "Soon, next week" , evidence: "#12" }, "test-host")).rejects.toThrow(/refused/);
  expect(posted.length).toBe(0);
  const live = JSON.parse(readFileSync(P("settings.json"), "utf8"));
  const id = await replyCmd(live, { channel: CH, message: q, text: "Use `Window.setTitle(...)`: https://nsh.dev/docs/window", evidence: "https://nsh.dev/docs/window" }, "test-host");
  expect(posted).toHaveLength(1);
  expect(posted[0]!.body.content).toContain("-# 🤖 Noop · Opus 5.5 acting for the maintainers");
  expect(posted[0]!.body.message_reference.message_id).toBe(q);
  expect(posted[0]!.body.allowed_mentions.parse).toEqual([]);
  expect(posted[0]!.body.flags).toBe(4); // SUPPRESS_EMBEDS: no link previews
  expect(readState().seen[q]?.replied).toBe(id);
  // an approved card sends one reply: it is recorded, does not use the automatic quota, and cannot be used again
  const q2 = say(CH, "@NSH is there a SafeArea?"), q3 = say(CH, "@NSH when is 1.0?");
  await until(() => !!readState().seen[q2] && !!readState().seen[q3]);
  mkdirSync(P("decisions", "closed"), { recursive: true });
  writeFileSync(P("decisions", "closed", "D-7.md"), `---\nid: D-7\ntask: ${readState().task}\nanswer: A\nanswered_by: owner(chat)\n---\n`);
  const quota = readState().sent;
  await replyCmd(live, { channel: CH, message: q2, text: "没问题，用 padding", decision: "D-7" }, "test-host");
  expect(readState()).toMatchObject({ cards: ["D-7"], sent: quota });
  await expect(replyCmd(live, { channel: CH, message: q3, text: "I'll ship it next week", decision: "D-7" }, "test-host")).rejects.toThrow(/one card covers one reply/);
  digest(true);
  // once per message
  await expect(replyCmd(live, { channel: CH, message: q, text: "again https://x.y", evidence: "https://x.y" }, "test-host")).rejects.toThrow(/already answered/);
  expect(heartbeats).toBeGreaterThan(0);
  expect(digest(false)).toContain("No new"); // the reply itself is not spooled (bot's own message)
}, 30_000);
