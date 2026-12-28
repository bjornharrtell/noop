// End-to-end Slack watch against a local fake Slack: the Web API (auth.test, apps.connections.open,
// conversations.replies, chat.postMessage) through a stubbed fetch, and Socket Mode through a real local websocket.
// Covers what the owner checks in a real workspace: the status turns connected, DMs and @mentions go to one standing task,
// a fact reply goes out once per thread, and nothing is posted where the owner already answered.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { P } from "../src/core";
import { postCmd, readState, updateState, replyCmd, sendCmd, slackDir, slackStatus, superviseSlack } from "../src/slack";

const OWNER = "U1", PEER = "U2";
const threads: Record<string, { ts: string; user: string; text: string }[]> = {};
const posted: { channel: string; thread: string; text: string; ts: string }[] = [];
const history: Record<string, { ts: string; user: string; text: string; files: { id: string }[] }[]> = {};
let sockets: any[] = [];
let acks: string[] = [];
let server: ReturnType<typeof Bun.serve>;
let stop: () => void;
const realFetch = globalThis.fetch;
let n = 100;
const images: { id: string; bytes: number; filename: string }[] = [];
let uploads: "ok" | "missing_scope" | "http500" = "ok"; // what happens to an image upload
let share: "ok" | "invalid_blocks" | "internal_error" | "cut" = "ok"; // and to sharing it
let down = false; // posts to D8 fail without an answer from Slack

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
    if (url === "https://files.slack.com/upload/F1") { images.at(-1)!.bytes = init.body.length; return new Response("OK", { status: uploads === "http500" ? 500 : 200 }); }
    if (!url.startsWith("https://slack.com/api/")) return realFetch(input, init);
    const method = url.slice("https://slack.com/api/".length);
    const p = Object.fromEntries(new URLSearchParams(String(init?.body ?? "")));
    const auth = String(init?.headers?.Authorization ?? "");
    const ok = (o: object) => Response.json({ ok: true, ...o });
    if (method === "auth.test") return auth === "Bearer xoxp-test" ? ok({ user_id: OWNER, user: "owner", team: "Test WS" }) : Response.json({ ok: false, error: "invalid_auth" });
    if (method === "apps.connections.open") return auth === "Bearer xapp-test" ? ok({ url: `ws://127.0.0.1:${server.port}/` }) : Response.json({ ok: false, error: "not_allowed_token_type" });
    if (method === "conversations.info") return ok({ channel: { name: p.channel === "C5" ? "nsh" : "general", is_member: true } });
    if (method === "files.getUploadURLExternal") {
      if (uploads === "missing_scope") return Response.json({ ok: false, error: "missing_scope" });
      images.push({ id: "F1", bytes: 0, filename: p.filename! });
      return ok({ upload_url: "https://files.slack.com/upload/F1", file_id: "F1", length: p.length });
    }
    if (method === "files.completeUploadExternal") {
      if (share === "invalid_blocks" || share === "internal_error") return Response.json({ ok: false, error: share });
      if (share === "cut") throw new Error("connection reset");
      const ts = `${++n}.0`, text = JSON.parse(p.blocks!).map((b: any) => b.text?.text ?? b.elements[0].text).join("\n");
      setTimeout(() => (history[p.channel_id!] ??= []).unshift({ ts, user: OWNER, text, files: JSON.parse(p.files!) }), 30); // shared a moment later
      return ok({ files: JSON.parse(p.files!) });
    }
    if (method === "conversations.history") return ok({ messages: history[p.channel!] ?? [] });
    if (method === "conversations.replies") return ok({ messages: threads[`${p.channel}:${p.ts}`] ?? [] });
    if (method === "chat.postMessage") {
      if (p.channel === "D8" && down) throw new Error("connection reset");
      const ts = `${++n}.0`;
      posted.push({ channel: p.channel, thread: p.thread_ts, text: p.text, ts });
      (threads[`${p.channel}:${p.thread_ts}`] ??= []).push({ ts, user: OWNER, text: p.text });
      // Slack echoes the owner-token post back as the owner's own message event
      for (const ws of sockets) ws.send(JSON.stringify({ type: "events_api", envelope_id: `e${ts}`, payload: { event: { type: "message", channel: p.channel, ts, thread_ts: p.thread_ts, user: OWNER, text: p.text } } }));
      if (p.channel === "D6") await Bun.sleep(200); // the echo reaches the listener before the sender knows the ts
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

test("a card that showed the exact reply sends it where the owner already answered, once (D-J0382)", async () => {
  const cfg = { slack: { channels: ["C1"], daily_limit: 5 } };
  const at = push({ channel: "D7", channel_type: "im", user: PEER, text: "Where was that site?" });
  await until(() => !!readState().threads[`D7:${at}`]);
  push({ channel: "D7", channel_type: "im", thread_ts: at, user: OWNER, text: "https://a.dev" });
  await until(() => readState().threads[`D7:${at}`]?.owner === true);
  mkdirSync(P("decisions", "closed"), { recursive: true });
  writeFileSync(P("decisions", "closed", "D-9901.md"), `---\nid: D-9901\ntask: T-9901\ncreated: ${new Date().toISOString()}\noptions: A: 由 Noop 发送 | B: 我自己发\nanswer: A\nanswered_by: owner(chat)\n---\n## Context\nhttps://w.slack.com/archives/D7/p${at.replace(".", "")}\n\nhttps://b.dev/?p=1\n\n## Answer (owner(chat))\nA\n`);
  const r = { channel: "D7", thread: at, text: "https://b.dev/?p=1" }, before = posted.length;
  await expect(replyCmd(cfg, { ...r, kind: "fact", evidence: "https://b.dev" }, "test-host")).rejects.toThrow("owner already replied");
  await expect(replyCmd(cfg, { ...r, text: "https://c.dev", decision: "D-9901" }, "test-host")).rejects.toThrow("owner already replied");
  await replyCmd(cfg, { ...r, decision: "D-9901" }, "test-host");
  expect(posted).toHaveLength(before + 1);
  expect(posted.at(-1)).toMatchObject({ channel: "D7", thread: at });
  await expect(replyCmd(cfg, { ...r, decision: "D-9901" }, "test-host")).rejects.toThrow("one reply per thread");
  expect(posted).toHaveLength(before + 1);
});

test("Noop's own post, echoed before its ts is known, is recorded as Noop's, not as the owner speaking", async () => {
  // a signature of the owner's own: nothing in the text tells the echo is Noop's
  const cfg = { slack: { channels: ["C1"], daily_limit: 50, signature: "🤖 for the owner" } };
  const at = push({ channel: "D6", channel_type: "im", user: PEER, text: "Is #20 merged?" });
  await until(() => !!readState().threads[`D6:${at}`]);
  const r = { channel: "D6", thread: at, kind: "fact", evidence: "#20", text: "#20 was merged today." }, before = posted.length;
  const both = await Promise.allSettled([replyCmd(cfg, r, "test-host"), replyCmd(cfg, r, "test-host")]);
  expect(both.map((x) => x.status).sort()).toEqual(["fulfilled", "rejected"]); // two runs at once still send one reply
  expect(posted).toHaveLength(before + 1);
  await Bun.sleep(100);
  const s = readState(), ts = posted.at(-1)!.ts;
  expect(s.threads[`D6:${at}`]).toMatchObject({ replied: ts });
  expect(s.threads[`D6:${at}`]!.owner).toBeUndefined();
  expect(s.ours).toContain(ts);
  expect([s.said?.[`D6:${at}`], s.said?.D6]).toEqual([undefined, undefined]);
});

test("a reply cut off before Slack answered can be sent again later, but not at once", async () => {
  const cfg = { slack: { channels: ["C1"], daily_limit: 50 } };
  const at = push({ channel: "D8", channel_type: "im", user: PEER, text: "Is #21 merged?" }), k = `D8:${at}`;
  await until(() => !!readState().threads[k]);
  const r = { channel: "D8", thread: at, kind: "fact", evidence: "#21", text: "#21 was merged today." }, before = posted.length;
  down = true;
  await expect(replyCmd(cfg, r, "test-host")).rejects.toThrow("connection reset");
  down = false;
  await expect(replyCmd(cfg, r, "test-host")).rejects.toThrow("another run is sending"); // it may still arrive
  updateState((s) => { s.threads[k]!.replied = `sending:${Date.now() - 180_000}`; });
  await replyCmd(cfg, r, "test-host");
  expect(posted).toHaveLength(before + 1);
  expect(readState().threads[k]!.replied).toBe(posted.at(-1)!.ts);
});

test("two processes changing the state at once lose nothing", async () => {
  const code = `import { updateState } from ${JSON.stringify(join(import.meta.dir, "../src/slack.ts"))}; for (let i = 0; i < 100; i++) updateState((s) => { s.sent.race = (s.sent.race ?? 0) + 1; }); process.exit(0);`;
  const runs = [1, 2].map(() => Bun.spawn([process.execPath, "-e", code], { env: process.env as any, stdout: "ignore", stderr: "inherit" }));
  expect(await Promise.all(runs.map((x) => x.exited))).toEqual([0, 0]);
  expect(readState().sent.race).toBe(200);
  updateState((s) => { delete s.sent.race; });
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

test("noop slack send --channel posts the image and text of the owner's card once, and answers under it reach Noop", async () => {
  const cfg = { fleet: { primary: "test-host" }, slack: { enabled: true, channels: ["C1"], daily_limit: 5 } };
  const image = join(slackDir(), "design.PNG"), text = "其实也是经历了这样失败的过程的";
  writeFileSync(image, "0123456789");
  mkdirSync(P("decisions", "closed"), { recursive: true });
  const card = (id: string, attachments = `attachments: ${image}\n`) => writeFileSync(P("decisions", "closed", `${id}.md`), `---\nid: ${id}\ntask: T-9902\ncreated: ${new Date().toISOString()}\noptions: A: 由 Noop 发送 | B: 我自己发\n${attachments}answer: A\nanswered_by: owner(chat)\n---\n## Context\n收件频道：#nsh\n\n${text}\n\n## Answer (owner(chat))\nA\n`);
  card("D-9902");
  const r = { channel: "C5", text, image, decision: "D-9902" };
  const spent = () => (readState().cards ?? []).includes("D-9902");
  await expect(postCmd(cfg, { ...r, channel: "C6" }, "test-host", 20)).rejects.toThrow("did not show the owner this text for #general");
  // nothing was posted: the card still sends once the cause is gone
  uploads = "missing_scope";
  await expect(postCmd(cfg, r, "test-host", 20)).rejects.toThrow("adds files:write");
  uploads = "http500";
  await expect(postCmd(cfg, r, "test-host", 20)).rejects.toThrow("HTTP 500");
  uploads = "ok"; share = "invalid_blocks";
  await expect(postCmd(cfg, r, "test-host", 20)).rejects.toThrow("invalid_blocks");
  expect(spent()).toBe(false);
  share = "ok";
  const ts = await postCmd(cfg, r, "test-host", 20);
  expect(images.at(-1)).toEqual({ id: "F1", bytes: 10, filename: "image.png" });
  expect(history.C5).toHaveLength(1);
  expect(history.C5![0]).toMatchObject({ ts });
  expect(history.C5![0]!.text).toStartWith(`${text}\n🤖`);
  expect(readState().ours).toContain(ts);
  await expect(postCmd(cfg, r, "test-host", 20)).rejects.toThrow("already sent");
  expect(history.C5).toHaveLength(1);
  // an answer under it is the owner's business, as under their own message
  push({ channel: "C5", channel_type: "channel", thread_ts: ts, user: PEER, text: "哪一版最后用了？" });
  await until(() => !!batchTask() && readFileSync(batchTask(), "utf8").includes("哪一版最后用了"));
  // a share that may be there keeps its card spent: no answer, or an error Slack can give after sharing it
  for (const [id, how, error] of [["D-9903", "cut", "connection reset"], ["D-9905", "internal_error", "internal_error"]] as const) {
    card(id); share = how;
    await expect(postCmd(cfg, { ...r, decision: id }, "test-host", 20)).rejects.toThrow(error);
    share = "ok";
    await expect(postCmd(cfg, { ...r, decision: id }, "test-host", 20)).rejects.toThrow("already sent");
  }
  // another image moved over the one on the card, with its old mtime
  card("D-9906"); await Bun.sleep(1100);
  const other = join(slackDir(), "other.png");
  writeFileSync(other, "other"); utimesSync(other, 1, 1); renameSync(other, image);
  await expect(postCmd(cfg, { ...r, decision: "D-9906" }, "test-host", 20)).rejects.toThrow("changed after");
  await expect(postCmd({ ...cfg, fleet: { primary: "elsewhere" } }, r, "test-host", 20)).rejects.toThrow("only the primary");
  // text alone
  card("D-9904", "");
  await postCmd(cfg, { channel: "C5", text, decision: "D-9904" }, "test-host", 20);
  expect(posted.at(-1)).toMatchObject({ channel: "C5" });
});

test("nothing is posted when the state cannot be written: it would be sent again on a retry", async () => {
  const cfg = { slack: { enabled: true, channels: ["C1"], daily_limit: 50, contacts: { U0PIGGY1: "猪猪bond" } } };
  const at = push({ channel: "D9", channel_type: "im", user: PEER, text: "Is #16 merged?" });
  await until(() => !!readState().threads[`D9:${at}`]);
  const before = posted.length;
  const file = join(slackDir(), "state.json");
  chmodSync(file, 0o444); // what a sandbox that leaves this dir out does
  try {
    await expect(sendCmd(cfg, { to: "猪猪bond", text: "NSH 0.9.1 is out." }, "test-host")).rejects.toThrow();
    await expect(replyCmd(cfg, { channel: "D9", thread: at, kind: "fact", evidence: "#16", text: "#16 was merged today." }, "test-host")).rejects.toThrow();
  } finally { chmodSync(file, 0o644); }
  expect(posted).toHaveLength(before);
});
