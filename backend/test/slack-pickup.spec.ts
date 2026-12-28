// Tokens pasted in Settings after Slack was turned on: the primary first read the shared keys before they existed, then
// waited five minutes before reading them again, so the page stayed on "Waiting for the two tokens" with both saved.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { P } from "../src/core";
import { _resetSecretCache } from "../src/secrets";
import { slackStatus, superviseSlack } from "../src/slack";

const realFetch = globalThis.fetch;
let stop: (() => void) | undefined;

afterAll(() => {
  stop?.();
  globalThis.fetch = realFetch;
  rmSync(P("config.local.toml"), { force: true });
  _resetSecretCache();
});

test("tokens saved after Slack was turned on are picked up on a later tick", async () => {
  let values: Record<string, string> = {};
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(input?.url ?? input);
    if (url === "https://hub.example/api/secrets/values") return Response.json({ values });
    if (url === "https://slack.com/api/auth.test") return Response.json({ ok: false, error: "invalid_auth" });
    return realFetch(input, init);
  }) as typeof fetch;
  mkdirSync(P("journal"), { recursive: true });
  writeFileSync(P("config.local.toml"), `[server]\ntoken = "tok"\n[cloud]\nurl = "https://hub.example"\n`);
  writeFileSync(P("settings.json"), JSON.stringify({ slack: { enabled: true } }));
  _resetSecretCache();
  stop = superviseSlack("test-host", async (fn) => fn(), 100);
  const until = async (cond: () => boolean) => { for (let t = 0; t < 5000; t += 20) { if (cond()) return; await Bun.sleep(20); } throw new Error("timed out"); };
  await until(() => slackStatus().state === "setup");

  values = { SLACK_APP_TOKEN: "xapp-x", SLACK_USER_TOKEN: "xoxp-x" };
  _resetSecretCache(); // the shared-key cache lasts a minute; past it, the next tick must fetch again
  await until(() => slackStatus().state !== "setup");
  expect(slackStatus().state).not.toBe("setup");
});
