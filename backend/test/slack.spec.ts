import { expect, test } from "bun:test";
import { type Cfg, modelLabel } from "../src/core";
import { type Answered, answered, batchBody, cardShows, who, named, checkPost, checkReply, checkSend, contactId, contacts, checkSlack, concernsOwner, explain, fromSocket, isOurs, MARK, ownerSpoke, nameChannels, replyBlocks, signature, SLACK_MANIFEST, slackOn, slackTokens, type SlackEvent, type SlackState, socketOnce } from "../src/slack";

const ev = (o: Record<string, unknown> = {}) => fromSocket({ type: "message", channel: "C1", channel_type: "channel", ts: "2.2", thread_ts: "1.1", user: "U2", text: "fyi", ...o }, "U1") as SlackEvent;

const st = (threads: SlackState["threads"] = {}, sent: Record<string, number> = {}): SlackState => ({ acked: 0, threads, sent });
const cfg = { slack: { channels: ["C1"], daily_limit: 2 } };
const today = "2026-12-02";

test("Slack is on when the app turned it on, or when config.toml has a token and it is not turned off", () => {
  expect(slackOn(undefined)).toBe(false);
  expect(slackOn({ channels: ["C1"] })).toBe(false);
  expect(slackOn({ enabled: true })).toBe(true);
  expect(slackOn({ app_token: "xapp-1" })).toBe(true);
  expect(slackOn({ app_token: "xapp-1", enabled: false })).toBe(false);
});

test("tokens come from the team's shared keys the app stores, then config.toml", () => {
  expect(slackTokens({}, { SLACK_APP_TOKEN: "xapp-1", SLACK_USER_TOKEN: "xoxp-1" })).toEqual({ app: "xapp-1", user: "xoxp-1" });
  expect(slackTokens({ slack: { app_token: "xapp-2", user_token: "xoxp-2" } }, {})).toEqual({ app: "xapp-2", user: "xoxp-2" });
});

test("Slack errors the owner can fix become codes the app explains", () => {
  expect(explain(new Error("slack auth.test: invalid_auth"))).toBe("token_rejected");
  expect(explain(new Error("slack apps.connections.open: not_allowed_token_type"))).toBe("token_type");
  expect(explain(new Error("slack conversations.replies: missing_scope"))).toBe("missing_scope");
});

test("the app manifest asks only for the owner's own message scopes, over Socket Mode", () => {
  expect(SLACK_MANIFEST.settings.socket_mode_enabled).toBe(true);
  expect(SLACK_MANIFEST.oauth_config.scopes.user).toContain("chat:write");
  expect(JSON.stringify(SLACK_MANIFEST)).not.toContain("bot");
});

test("Noop's own posts are recognised by their ts, so an empty signature still works", () => {
  const s: SlackState = { acked: 0, threads: {}, sent: {}, ours: ["5.5"] };
  expect(isOurs(s, { ts: "5.5", text: "PR merged." })).toBe(true);
  expect(isOurs(s, { ts: "6.6", text: "PR merged." })).toBe(false);
  expect(isOurs(s, { ts: "6.6", text: `ok\n\n${MARK}` })).toBe(true);
});

test("only DMs, mentions and the owner's threads reach the spool; never the owner's or Noop's own lines", () => {
  const e = ev();
  expect(concernsOwner(e, new Set())).toBe(false);
  expect(concernsOwner(e, new Set(["C1:1.1"]))).toBe(true);
  expect(concernsOwner({ ...e, mention: true }, new Set())).toBe(true);
  expect(concernsOwner({ ...e, dm: true, self: true }, new Set())).toBe(false);
  expect(concernsOwner({ ...e, dm: true, text: `ok\n\n${MARK}` }, new Set())).toBe(false);
});

test("automatic replies: facts and precedents with evidence, in an allowed place, without commitments", () => {
  const s = st({ "C1:1.1": { task: "T-1" }, "C2:1.1": {}, "D5:1.1": {} });
  const ok = { channel: "C1", thread: "1.1", text: "PR #12 merged this morning.", kind: "fact", evidence: "https://github.com/o/r/pull/12" };
  expect(checkReply(ok, s, cfg, today)).toBeNull();
  expect(checkReply({ ...ok, channel: "D5" }, s, cfg, today)).toBeNull(); // DMs are allowed
  expect(checkReply({ ...ok, channel: "C2" }, s, cfg, today)).toContain("not in [slack] channels");
  expect(checkReply({ ...ok, thread: "9.9" }, s, cfg, today)).toContain("did not come in");
  expect(checkReply({ ...ok, kind: "opinion" }, s, cfg, today)).toContain("card");
  expect(checkReply({ ...ok, evidence: "I looked" }, s, cfg, today)).toContain("--evidence");
  for (const t of ["没问题，下周给你", "I'll send it tomorrow", "同意", "报价 ¥ 3000", "12月5日前完成", "Sounds good"])
    expect(checkReply({ ...ok, text: t }, s, cfg, today)).toContain("commits the owner");
  expect(checkReply(ok, st({ "C1:1.1": { replied: "2.0" } }), cfg, today)).toContain("one reply per thread");
  expect(checkReply(ok, st({ "C1:1.1": { owner: true } }), cfg, today)).toContain("owner already replied");
  // an old owner reply above a newer question does not block; one after it does (T-12986)
  const said = (ts: string, asked?: string) => ({ ...st({ "C1:1.1": { owner: true, asked } }), said: { "C1:1.1": ts } });
  expect(checkReply(ok, said("1.5", "2.0"), cfg, today)).toBeNull();
  expect(checkReply(ok, said("2.5", "2.0"), cfg, today)).toContain("owner already replied");
  expect(checkReply(ok, said("1.5"), cfg, today)).toContain("owner already replied");
  expect(checkReply(ok, st({ "C1:1.1": {} }, { [today]: 2 }), cfg, today)).toContain("daily limit");
});

test("a reply the owner chose on a card goes out only after the answer, from that card's task, unless C", () => {
  const s = st({ "C2:1.1": { task: "T-1" } }); // C2 is not allowlisted: an owner-approved reply may still go there
  const r = { channel: "C2", thread: "1.1", text: "Yes, ship it on Friday.", decision: "D-1" };
  expect(checkReply(r, s, cfg, today, {})).toContain("no owner answer");
  expect(checkReply(r, s, cfg, today, { answer: "A", task: "T-2", by: "owner(chat)" })).toContain("another task");
  expect(checkReply(r, s, cfg, today, { answer: "C: 不回复", by: "owner" })).toContain("chose not to reply");
  expect(checkReply(r, s, cfg, today, { answer: "忽略", by: "owner(chat)" })).toContain("chose not to reply");
  expect(checkReply(r, s, cfg, today, { answer: "A", task: "T-1", by: "owner(chat)" })).toBeNull();
  // the judge never picks a reply that goes out under the owner's name (T-13840)
  expect(checkReply(r, s, cfg, today, { answer: "A", task: "T-1", by: "judge" })).toContain("not the owner");
  expect(checkReply(r, s, cfg, today, { answer: "A", task: "T-1" })).toContain("not the owner");
});

test("where the owner already answered, only a card that showed them the thread and the exact reply sends it (D-J0382)", () => {
  const sec = (iso: string) => String(Date.parse(iso) / 1000);
  // the peer asked, the owner answered at 04:35, then asked Noop to add two links; the card is another task's (T-16803)
  const s: SlackState = { ...st({ "D5ABC:1797990270.751659": { task: "T-1", owner: true, asked: sec("2026-12-23T04:33:45Z") } }), said: { "D5ABC:1797990270.751659": sec("2026-12-23T04:35:02Z"), D5ABC: sec("2026-12-23T04:35:02Z") } };
  const text = "https://x.dev/?prompt=otp\nhttps://x.dev/?prompt=bubble", link = "https://w.slack.com/archives/D5ABC/p1797990270751659";
  const body = `## Context\n线程：${link}\n\n正文：\n看这两个：\n${text}\n\n## Options\n- A\n\n## Answer (owner(chat))\nB\n`;
  const card: Answered = { answer: "B", task: "T-2", by: "owner(chat)", created: "2026-12-23T07:18:14Z", options: "A: 您自己粘贴到线程里 — Noop 的发送规则不变 | B: 由 Noop 发这两条 | C: 不回复", body };
  const r = { channel: "D5ABC", thread: "1797990270.751659", text, decision: "D-1" };
  const check = (o: object = {}, c: object = {}, state = s) => checkReply({ ...r, ...o }, state, cfg, today, { ...card, ...c });
  expect(check()).toBeNull();
  expect(check({ text: `看这两个：\n${text}` })).toBeNull();
  // without the card, or with one that did not show it: refused as before
  expect(checkReply({ ...r, decision: undefined, kind: "fact", evidence: "T-1" }, s, cfg, today)).toContain("owner already replied");
  for (const o of [{ text: `${text}\n已开通` }, { text: "看这两个：" }, { text: text.split("\n")[0] }, { text: "B" }]) expect(check(o)).toContain("owner already replied");
  for (const c of [
    {}, // an unanswered card
    { ...card, body: body.replace(link, "") }, { ...card, body: body.replace(link, `${link}0`) }, { ...card, body: body.replace("D5ABC", "D9ABC") },
    { ...card, body: `## Context\n${link}\n\n## Answer (owner)\nB\n${text}` }, // added after the owner looked
    { ...card, answer: "A" }, { ...card, answer: "B 但先别发" }, { ...card, answer: "忽略" },
    ...["不由 Noop 发", "您自己发，不用由 Noop 发送", "无需由 Noop 发送", "不要再由 Noop 发送", "Noop sends nothing", "You paste it before Noop replies"].map((o) => ({ ...card, options: `B: ${o}` })),
    { ...card, options: "A: 由 Noop 发送草稿一 | B: 由 Noop 发送草稿二" }, // which text the pick means is unclear
    { ...card, created: "2026-12-23T04:30:00Z" }, { ...card, created: undefined }, // the owner answered after the card
  ]) expect(checkReply(r, s, cfg, today, c)).toContain("owner already replied");
  // the owner wrote elsewhere in the DM since: they may have sent it themselves
  expect(check({}, {}, { ...s, said: { ...s.said, D5ABC: sec("2026-12-23T07:20:00Z") } })).toContain("owner already replied");
  // handled since, or never answered by the owner: another task's card has no say, as before
  const thanked = { ...s, said: { "D5ABC:1797990270.751659": sec("2026-12-23T08:00:00Z") }, threads: { "D5ABC:1797990270.751659": { task: "T-1", owner: true, asked: sec("2026-12-23T08:05:00Z") } } };
  expect(check({}, {}, thanked)).toContain("another task");
  expect(check({}, {}, st({ "D5ABC:1797990270.751659": { task: "T-1" } }))).toContain("another task");
  // the other rules of a card still hold
  expect(check({}, { by: "judge" })).toContain("not the owner");
  expect(check({}, {}, { ...s, cards: ["D-1"] })).toContain("one card covers one reply");
  expect(check({}, {}, { ...s, threads: { "D5ABC:1797990270.751659": { task: "T-1", replied: "2.0" } } })).toContain("one reply per thread");
  expect(check({ thread: "9.9" })).toContain("did not come in");
  expect(cardShows({ ...r, channel: "D5" }, card)).toBe(false);
});

test("a channel message goes out only as a card showed it: channel, text, image, and the option the owner picked (D-1743)", () => {
  const text = "其实也是经历了这样失败的过程的", image = "/tmp/a/1.png", at = Date.parse("2026-12-23T09:09:58Z");
  const body = `## Context\n图还没发到 #general。\n\n收件频道：#nsh\n\n拟发原文（配这张图）：\n\n${text}\n\n选 A 的话要重新授权。\n\n## Options\n- A\n\n## Answer (owner(chat))\nA\n`;
  const card: Answered = { answer: "A", task: "T-2", by: "owner(chat)", created: "2026-12-23T09:09:58Z", options: "A: 由 Noop 发送：加上发图功能，以后也能由 Noop 发 | B: 您自己发：Noop 不改", body, attachments: image };
  const on = { slack: { enabled: true } } as Cfg;
  const check = (o: object = {}, c: object = {}, state = st(), name = "nsh", changed: number | undefined = at - 5000) =>
    checkPost({ channel: "C1", text, image, decision: "D-1", ...o }, name, changed, state, on, { ...card, ...c });
  expect(check()).toBeNull();
  expect(check({ image: undefined }, { attachments: undefined })).toBeNull();
  expect(check({}, { body: body.replace("收件频道：#nsh", "Channel: #nsh") })).toBeNull();
  // another channel, text or image than the owner saw
  expect(check({}, {}, st(), "general")).toContain("did not show the owner");
  expect(check({}, { body: body.replace("#nsh", "#nsh\nChannel: #general") })).toContain("did not show the owner");
  for (const t of [`${text}。`, "其实也是", "A"]) expect(check({ text: t })).toContain("did not show the owner");
  expect(check({}, { body: body.replace(text, "x") + text })).toContain("did not show the owner"); // added after they looked
  expect(check({ image: "/tmp/a/2.png" })).toContain("showed the owner /tmp/a/1.png");
  expect(check({ image: undefined })).toContain("showed the owner /tmp/a/1.png");
  expect(check({}, { attachments: undefined })).toContain("showed the owner no image");
  expect(check({}, {}, st(), "nsh", at + 60_000)).toContain("changed after");
  expect(checkPost({ channel: "C1", text, image, decision: "D-1" }, "nsh", undefined, st(), on, card)).toContain("does not exist");
  expect(check({ image: "/etc/passwd" }, { attachments: "/etc/passwd" })).toContain("is not a PNG");
  // no card, no owner, another option, a spent card, Slack off
  expect(check({ decision: undefined })).toContain("on a card");
  expect(check({}, { by: "judge" })).toContain("not the owner");
  expect(check({}, { answer: undefined })).toContain("no owner answer");
  for (const answer of ["B", "A 但换句话"]) expect(check({}, { answer })).toContain("did not pick the option");
  expect(check({}, {}, { ...st(), cards: ["D-1"] })).toContain("already sent");
  expect(checkPost({ channel: "C1", text, image, decision: "D-1" }, "nsh", at, st(), { slack: { enabled: false } } as Cfg, card)).toContain("turned off");
});

test("the batch task tells the agent to post only through noop slack reply", () => {
  const b = batchBody([{ ...ev({ channel_type: "im", text: "when is the release?" }), channel: "D9", thread: "1.1" }], {});
  expect(b).toContain("noop slack reply");
  expect(b).toContain("D9 thread=1.1");
  expect(b).toContain("noop slack thread --channel <channel>");
  expect(b).toContain("Never post to Slack any other way");
  expect(b).toContain("no Slack connector or MCP");
  expect(b).toContain("no card: a card whose best option is to do nothing"); // T-16683: owner ignored nearly all of these
});

test("Socket Mode message events become watch events; edits, joins and bot posts do not", () => {
  const ev = { type: "message", channel: "C1", channel_type: "channel", user: "U2", ts: "2.2", thread_ts: "1.1", text: "<@U1> can you look?" };
  expect(fromSocket(ev, "U1")).toEqual({ channel: "C1", ts: "2.2", thread: "1.1", user: "U2", dm: false, mention: true, self: false, text: "<@U1> can you look?" });
  expect(fromSocket({ ...ev, channel_type: "im", thread_ts: undefined, text: "hi" }, "U1")).toMatchObject({ dm: true, mention: false, thread: "2.2" });
  expect(fromSocket({ ...ev, user: "U1" }, "U1")?.self).toBe(true);
  expect(fromSocket({ ...ev, subtype: "message_changed" }, "U1")).toBeNull();
  expect(fromSocket({ ...ev, subtype: "channel_join" }, "U1")).toBeNull();
  expect(fromSocket({ type: "message", subtype: "bot_message", channel: "C1", ts: "3", bot_id: "B1" }, "U1")).toBeNull();
  expect(fromSocket({ type: "reaction_added" }, "U1")).toBeNull();
});

test("Socket Mode: each envelope is acknowledged after the event was handed over, and disconnect closes", async () => {
  const order: string[] = [];
  const server = Bun.serve({
    port: 0,
    fetch: (req, srv) => (srv.upgrade(req) ? undefined : new Response("no", { status: 400 })),
    websocket: {
      open(ws) {
        ws.send(JSON.stringify({ type: "hello" }));
        ws.send(JSON.stringify({ envelope_id: "e1", type: "events_api", payload: { event: { type: "message", channel: "D9", channel_type: "im", user: "U2", ts: "1.1", text: "ping" } } }));
        ws.send(JSON.stringify({ envelope_id: "e2", type: "events_api", payload: { event: { type: "message", subtype: "message_deleted", channel: "D9", ts: "1.2" } } }));
      },
      message(ws, m) {
        order.push(`ack ${JSON.parse(String(m)).envelope_id}`);
        // disconnect once both envelopes are acknowledged (not after the first ack: `order` holds the event too)
        if (order.filter((o) => o.startsWith("ack ")).length === 2) ws.send(JSON.stringify({ type: "disconnect", reason: "refresh_requested" }));
      },
    },
  });
  try {
    const got: SlackEvent[] = [];
    const c = socketOnce(`ws://localhost:${server.port}`, "U1", (e) => { order.push(`event ${e.ts}`); got.push(e); });
    expect(await c.done).toContain("closed");
    expect(order).toEqual(["event 1.1", "ack e1", "ack e2"]);
    expect(got[0]).toMatchObject({ channel: "D9", dm: true, text: "ping" });
  } finally { server.stop(true); }
});

test("replies are signed like Noop's GitHub comments, in muted text under the reply", () => {
  const cfg = {} as Cfg;
  const sig = signature(cfg, "U1", "lead", "claude-opus-5-5");
  expect(sig).toBe("🤖 <https://huacnlee.github.io/noop|Noop> (lead) · Opus 5.5 acting for <@U1>");
  expect(signature({ slack: { signature: "— sent by Noop for the owner" } } as Cfg, "U1", "lead", "claude-sonnet-5-5")).toContain("Sonnet 5.5");
  expect(signature({ slack: { signature: "Sent by my assistant" } } as Cfg, "U1")).toBe("Sent by my assistant");
  expect(signature({ slack: { signature: "none" } } as Cfg, "U1")).toBe("");
  expect(modelLabel("gpt-6-luna")).toBe("gpt-6-luna");
  expect(modelLabel(undefined)).toBe("AI agent");

  const m = replyBlocks("PR merged.\n", sig);
  expect(m.blocks).toEqual([
    { type: "section", text: { type: "mrkdwn", text: "PR merged." } },
    { type: "context", elements: [{ type: "mrkdwn", text: sig }] },
  ]);
  // the fallback text carries the mark, so the reply coming back over the socket is known as Noop's
  expect(isOurs({ acked: 0, threads: {}, sent: {} }, { ts: "7.7", text: m.text })).toBe(true);
  expect(replyBlocks("x".repeat(3001), "").blocks.length).toBe(2);
});

test("nameChannels: one conversations.info per new ID; an ID Slack will not name waits an hour", async () => {
  const calls: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (_u: string, init: RequestInit) => {
    const id = new URLSearchParams(String(init.body)).get("channel")!;
    calls.push(id);
    return Response.json(id === "CNAMED1" ? { ok: true, channel: { id, name: "eng-release" } } : { ok: false, error: "missing_scope" });
  }) as typeof fetch;
  try {
    await nameChannels("xoxp-1", ["CNAMED1", "CSECRET1"], 1_000);
    await nameChannels("xoxp-1", ["CNAMED1", "CSECRET1"], 60_000);
    expect(calls).toEqual(["CNAMED1", "CSECRET1"]);
    await nameChannels("xoxp-1", ["CNAMED1", "CSECRET1"], 3_700_000);
    expect(calls).toEqual(["CNAMED1", "CSECRET1", "CSECRET1"]);
  } finally { globalThis.fetch = real; }
});

test("the manifest asks to read channel names", () => {
  expect(SLACK_MANIFEST.oauth_config.scopes.user).toEqual(expect.arrayContaining(["channels:read", "groups:read"]));
});

test("checkSlack: both tokens, every manifest scope from x-oauth-scopes, and each allowed channel", async () => {
  const real = globalThis.fetch;
  process.env.NOOP_SLACK_APP_TOKEN = "xapp-1"; process.env.NOOP_SLACK_USER_TOKEN = "xoxp-1";
  const granted = SLACK_MANIFEST.oauth_config.scopes.user.filter((x) => x !== "groups:read");
  globalThis.fetch = (async (u: string, init: RequestInit) => {
    const m = String(u).split("/").pop();
    const ch = new URLSearchParams(String(init.body ?? "")).get("channel");
    if (m === "apps.connections.open") return Response.json({ ok: true, url: "wss://x" });
    if (m === "auth.test") return Response.json({ ok: true, user: "jason", team: "Acme" }, { headers: { "x-oauth-scopes": granted.join(",") } });
    if (m === "conversations.info") return Response.json(ch === "CIN1" ? { ok: true, channel: { name: "eng", is_member: true } } : ch === "COUT1" ? { ok: true, channel: { name: "random", is_member: false } } : { ok: false, error: "channel_not_found" });
    throw new Error(`unexpected ${u}`);
  }) as typeof fetch;
  try {
    const c = await checkSlack({ slack: { channels: ["CIN1", "COUT1", "CGONE1"] } } as Cfg, "2026-12-02T10:00:00Z");
    const by = Object.fromEntries(c.items.map((i) => [i.id, i]));
    expect(by.app_token!.status).toBe("ok");
    expect(by.user_token).toEqual({ id: "user_token", status: "ok", detail: "@jason · Acme" });
    expect(by["scope:groups:read"]).toEqual({ id: "scope:groups:read", status: "fail", code: "missing" });
    expect(by["scope:chat:write"]!.status).toBe("ok");
    expect(by["channel:CIN1"]).toEqual({ id: "channel:CIN1", status: "ok", detail: "eng" });
    expect(by["channel:COUT1"]).toEqual({ id: "channel:COUT1", status: "warn", detail: "random", code: "not_in_channel" });
    expect(by["channel:CGONE1"]).toEqual({ id: "channel:CGONE1", status: "fail", code: "channel_not_found" });
  } finally { globalThis.fetch = real; delete process.env.NOOP_SLACK_APP_TOKEN; delete process.env.NOOP_SLACK_USER_TOKEN; }
});

test("messages the owner answered after they arrived are not handed to the agent", () => {
  const s = st();
  const e = ev(); // C1 thread 1.1, ts 2.2
  expect(answered(e, s)).toBe(false);
  ownerSpoke({ ...e, ts: "1.5", self: true }, s); // owner spoke before the message: still pending
  expect(answered(e, s)).toBe(false);
  ownerSpoke({ ...e, ts: "3.3", self: true }, s);
  expect(answered(e, s)).toBe(true);
  expect(s.threads["C1:1.1"].owner).toBe(true);
  expect(answered({ ...e, thread: "9.9" }, s)).toBe(false); // other threads untouched
  // a DM answered by a later top-level message in the same conversation
  const dm = ev({ channel: "D1", channel_type: "im", ts: "4.4", thread_ts: undefined });
  ownerSpoke({ ...dm, ts: "5.5", thread: "5.5", self: true }, s);
  expect(answered(dm, s)).toBe(true);
  expect(answered({ ...dm, ts: "6.6", thread: "6.6" }, s)).toBe(false);
});

test("reports name Slack people and mentions once their names are known", () => {
  const s = { people: { U1: "Alice" } };
  expect(who("U1", s)).toBe("Alice (U1)");
  expect(who("U2", s)).toBe("U2");
  expect(named("hi <@U1> and <@U2>", s)).toBe("hi @Alice and <@U2>");
  expect(SLACK_MANIFEST.oauth_config.scopes.user).toContain("users:read");
});

test("Slack watch cards are never answered by the judge", async () => {
  const { isReplyCard } = await import("../src/decisions");
  expect(isReplyCard({ source: "routine:slack-watch" })).toBe(true);
  expect(isReplyCard({ source: "routine:discord-watch" })).toBe(true); // "ask the owner first" must reach the owner (T-16683)
  expect(isReplyCard({ source: "owner@chat" })).toBe(false);
});

test("noop slack send messages only the owner's listed contacts, by user ID or name", () => {
  const c = { slack: { enabled: true, daily_limit: 2, contacts: { U0PIGGY1: "猪猪bond", "not-an-id": "x" } } };
  expect(contacts(c)).toEqual({ U0PIGGY1: "猪猪bond" });
  expect(contactId(c, "U0PIGGY1")).toBe("U0PIGGY1");
  expect(contactId(c, "猪猪bond")).toBe("U0PIGGY1");
  expect(contactId(c, "@猪猪BOND")).toBe("U0PIGGY1");
  // inside the list: allowed
  expect(checkSend({ to: "猪猪bond", text: "NSH 0.9.0 is out: https://github.com/longbridge/nsh/releases" }, st(), c, today)).toBeNull();
  // outside the list: refused, whatever the text
  expect(checkSend({ to: "U0STRANGER", text: "NSH 0.9.0 is out." }, st(), c, today)).toContain("not in [slack] contacts");
  expect(checkSend({ to: "someone", text: "hi" }, st(), c, today)).toContain("not in [slack] contacts");
  expect(checkSend({ to: "U0PIGGY1", text: "hi" }, st(), { slack: { enabled: true } }, today)).toContain("not in [slack] contacts");
  expect(checkSend({ to: "猪猪bond", text: "out now" }, st(), { slack: { ...c.slack, enabled: false } }, today)).toContain("turned off");
  // the reply rules still hold: no commitment for the owner, empty text, daily limit
  expect(checkSend({ to: "猪猪bond", text: "I will post it tomorrow" }, st(), c, today)).toContain("commits the owner");
  expect(checkSend({ to: "猪猪bond", text: "  " }, st(), c, today)).toBe("empty message");
  expect(checkSend({ to: "猪猪bond", text: "out now" }, st({}, { [today]: 2 }), c, today)).toContain("daily limit");
});
