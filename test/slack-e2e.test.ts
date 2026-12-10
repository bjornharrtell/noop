// End-to-end Slack watch against a local fake Slack: the Web API (auth.test, apps.connections.open,
// conversations.replies, chat.postMessage) through a stubbed fetch, and Socket Mode through a real local websocket.
// Covers what the owner checks in a real workspace: the status turns connected, DMs and @mentions go to one standing task,
// a fact reply goes out once per thread, and nothing is posted where the owner already answered.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { P } from "../src/core";
import { readState, replyCmd, sendCmd, slackStatus, superviseSlack } from "../src/slack";

const OWNER = "U1", PEER = "U2";
const threads: Record<string, { ts: string; user: string; text: string }[]> = {};
const posted: { channel: string; thread: string; text: string; ts: string }[] = [];
let sockets: any[] = [];
let acks: string[] = [];
let server: ReturnType<typeof Bun.serve>;
let stop: () => void;
const realFetch = globalThis.fetch;
let n = 100;

const until = async (cond: () => boolean, ms = 10_000) => {
  for (let t = 0; t < ms; t += 20) { if (cond()) return; await Bun.sleep(20); }
  throw new Error("timed out");
};
const push = (event: Record<string, unknown>) => {
  const msg = { type: "message", ts: `${++n}.0`, ...event } as any;
  const k = `${msg.channel}:${msg.thread_ts ?? msg.ts}`;
  (threads[k] ??= []).push({ ts: msg.ts, user: msg.user, text: msg.text });
  for (const ws of sockets) ws.send(JSON.stringify({ type: "events_api", envelope_id: `e${n}`, payload: { event: msg } }));
  return msg.ts as string;
};
// other test files share this hub, so find the batch task by the id the watch recorded, not by counting files
const batchTask = () => { const id = readState().task; return id && existsSync(P("tasks", "inbox", `${id}.md`)) ? P("tasks", "inbox", `${id}.md`) : ""; };

beforeAll(async () => {
  server = Bun.serve({
    port: 0,
    fetch(req, s) { return s.upgrade(req, { data: null }) ? undefined : new Response("no", { status: 400 }); },
    websocket: {
      open(ws) { sockets.push(ws); ws.send(JSON.stringify({ type: "hello" })); },
      message(_ws, m) { acks.push(JSON.parse(String(m)).envelope_id); },
      close(ws) { sockets = sockets.filter((x) => x !== ws); },
    },
  });
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(input?.url ?? input);
    if (!url.startsWith("https://slack.com/api/")) return realFetch(input, init);
    const method = url.slice("https://slack.com/api/".length);
    const p = Object.fromEntries(new URLSearchParams(String(init?.body ?? "")));
    const auth = String(init?.headers?.Authorization ?? "");
    const ok = (o: object) => Response.json({ ok: true, ...o });
    if (method === "auth.test") return auth === "Bearer xoxp-test" ? ok({ user_id: OWNER, user: "owner", team: "Test WS" }) : Response.json({ ok: false, error: "invalid_auth" });
    if (method === "apps.connections.open") return auth === "Bearer xapp-test" ? ok({ url: `ws://127.0.0.1:${server.port}/` }) : Response.json({ ok: false, error: "not_allowed_token_type" });
    if (method === "conversations.replies") return ok({ messages: threads[`${p.channel}:${p.ts}`] ?? [] });
    if (method === "chat.postMessage") {
      const ts = `${++n}.0`;
      posted.push({ channel: p.channel, thread: p.thread_ts, text: p.text, ts });
      (threads[`${p.channel}:${p.thread_ts}`] ??= []).push({ ts, user: OWNER, text: p.text });
      // Slack echoes the owner-token post back as the owner's own message event
      for (const ws of sockets) ws.send(JSON.stringify({ type: "events_api", envelope_id: `e${ts}`, payload: { event: { type: "message", channel: p.channel, ts, thread_ts: p.thread_ts, user: OWNER, text: p.text } } }));
      return ok({ ts });
    }
    return Response.json({ ok: false, error: "unknown_method" });
  }) as typeof fetch;
  process.env.NOOP_SLACK_APP_TOKEN = "xapp-test";
  process.env.NOOP_SLACK_USER_TOKEN = "xoxp-test";
  mkdirSync(P("journal"), { recursive: true });
  writeFileSync(P("settings.json"), JSON.stringify({ slack: { enabled: true, channels: ["C1"], daily_limit: 5 } }));
  // a minute tick, as in the daemon: messages must still reach the task within seconds (T-12884)
  stop = superviseSlack("test-host", async (fn) => fn(), 60_000);
});

afterAll(() => {
  stop?.();
  server?.stop(true);
  globalThis.fetch = realFetch;
  delete process.env.NOOP_SLACK_APP_TOKEN;
  delete process.env.NOOP_SLACK_USER_TOKEN;
});

test("Slack end to end: connected, DM and @ become one task, one fact reply per thread, silent where the owner answered", async () => {
  // 1) the settings view shows connected, with the workspace and the owner's name
  await until(() => slackStatus().state === "connected" && sockets.length > 0);
  expect(slackStatus()).toMatchObject({ state: "connected", team: "Test WS", user: "owner" });

  // 2) a DM and an @mention reach a task; plain channel chatter does not
  const dm = push({ channel: "D9", channel_type: "im", user: PEER, text: "Is PR #12 merged?" });
  const at = push({ channel: "C1", channel_type: "channel", user: PEER, text: `<@${OWNER}> where is the release checklist?` });
  push({ channel: "C1", channel_type: "channel", user: PEER, text: "lunch anyone?" });
  await until(() => !!batchTask() && readState().acked === 2);
  const body = readFileSync(batchTask(), "utf8");
  expect(body).toContain("Is PR #12 merged?");
  expect(body).toContain("release checklist");
  expect(body).not.toContain("lunch");
  expect(body).toContain("needs_decision"); // the batch task is told to put everything else on a decision card
  expect(slackStatus().received).toBe(2);
  expect(acks.length).toBeGreaterThanOrEqual(3); // every envelope acknowledged

  // 3) a fact with evidence goes out once in a DM, with the signature; a second reply in that thread is refused
  await replyCmd({ slack: { channels: ["C1"], daily_limit: 5 } }, { channel: "D9", thread: dm, kind: "fact", evidence: "https://github.com/o/r/pull/12", text: "PR #12 was merged this morning." }, "test-host");
  expect(posted).toHaveLength(1);
  expect(posted[0]!.text).toContain("PR #12 was merged this morning.");
  expect(posted[0]!.text).toContain("huacnlee.github.io/noop|Noop>");
  expect(posted[0]!.text).toContain("acting for <@U1>");
  await expect(replyCmd({ slack: { channels: ["C1"], daily_limit: 5 } }, { channel: "D9", thread: dm, kind: "fact", evidence: "#12", text: "Also: CI is green." }, "test-host")).rejects.toThrow("one reply per thread");
  // Noop's own post, echoed back as the owner's message, is not taken for the owner speaking, nor spooled again
  await Bun.sleep(300);
  expect(readState().threads[`D9:${dm}`]?.owner).toBeFalsy();
  expect(slackStatus().received).toBe(2);

  // 4) the owner answers the @mention thread themselves → Noop does not post there
  push({ channel: "C1", channel_type: "channel", thread_ts: at, user: OWNER, text: "It's in docs/release.md" });
  await until(() => readState().threads[`C1:${at}`]?.owner === true);
  await expect(replyCmd({ slack: { channels: ["C1"], daily_limit: 5 } }, { channel: "C1", thread: at, kind: "fact", evidence: "https://github.com/o/r/blob/main/docs/release.md", text: "See docs/release.md." }, "test-host")).rejects.toThrow("owner already replied");
  expect(posted).toHaveLength(1);
});

test("the owner answering after the watch saw the thread is caught right before sending", async () => {
  // a fresh @mention, then the owner replies in Slack while the listener is not told (e.g. it was reconnecting)
  const at = push({ channel: "C1", channel_type: "channel", user: PEER, text: `<@${OWNER}> is CI green on #13?` });
  await until(() => !!readState().threads[`C1:${at}`]);
  threads[`C1:${at}`]!.push({ ts: `${++n}.0`, user: OWNER, text: "yes" }); // only visible to conversations.replies
  await expect(replyCmd({ slack: { channels: ["C1"], daily_limit: 5 } }, { channel: "C1", thread: at, kind: "fact", evidence: "#13", text: "CI on #13 is green." }, "test-host")).rejects.toThrow("owner already replied");
  expect(posted).toHaveLength(1);
});

test("later messages go to the same Slack task instead of a new one each time", async () => {
  const id = readState().task!;
  // still queued: the new message is added to it
  push({ channel: "D9", channel_type: "im", user: PEER, text: "Can you look at #14?" });
  await until(() => readFileSync(batchTask(), "utf8").includes("look at #14"));
  expect(readState().task).toBe(id);
  expect(readFileSync(batchTask(), "utf8")).toContain("Is PR #12 merged?");
  // finished: the same task is reopened with only the new message
  const done = P("tasks", "done", `${id}.md`);
  mkdirSync(P("tasks", "done"), { recursive: true });
  renameSync(batchTask(), done);
  push({ channel: "D9", channel_type: "im", user: PEER, text: "And #15?" });
  await until(() => !!batchTask() && readFileSync(batchTask(), "utf8").includes("And #15?"));
  expect(readState().task).toBe(id);
  expect(existsSync(done)).toBe(false);
  const body = readFileSync(batchTask(), "utf8");
  expect(body).not.toContain("look at #14");
  expect(body).toContain("title: Slack：1 条消息待看");
});

test("noop slack send opens a DM with a listed contact and posts once, signed; anyone else is refused", async () => {
  const cfg = { slack: { enabled: true, channels: ["C1"], daily_limit: 50, contacts: { U0PIGGY1: "猪猪bond" } } };
  const before = posted.length;
  const ts = await sendCmd(cfg, { to: "猪猪bond", text: "NSH 0.9.0 is being packaged: crates.io is out, macOS builds are running." }, "test-host");
  expect(posted).toHaveLength(before + 1);
  const p = posted.at(-1)!;
  expect(p).toMatchObject({ channel: "U0PIGGY1", ts }); // Slack posts it in the owner's DM with that person
  expect(p.thread).toBeUndefined(); // a new message, not a thread reply
  expect(p.text).toContain("NSH 0.9.0 is being packaged");
  expect(p.text).toContain("acting for <@U1>");
  expect(readState().ours).toContain(ts);
  await expect(sendCmd(cfg, { to: "U0STRANGER", text: "hello" }, "test-host")).rejects.toThrow("not in [slack] contacts");
  expect(posted).toHaveLength(before + 1);
});
