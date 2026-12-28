import { expect, mock, test } from "bun:test";
import { taskAccount } from "../src/accounts";
import { allowedClis, cliHintPatch, cliPolicy, failoverAllowed, watchClis } from "../src/core";
import { DISCORD_SOURCE, discordRules } from "../src/discord";

// src/state/hub.ts reaches "nsh" only through i18n's language signal; a plain stand-in is enough here
mock.module("nsh", () => ({ signal: <T>(v: T) => Object.assign(() => v, { set: (n: T) => { v = n; } }) }));
const { settingsShown } = await import("../../src/state/hub");

const cfg = (slack?: unknown, discord?: unknown): any => ({ clis: { agents: { lead: ["claude"] } }, slack: { cli: slack }, discord: { cli: discord } });
const slack = { agent: "lead", source: "routine:slack-watch", cli: "auto" };
const both = ["codex", "claude"];

test("the Slack/Discord order is a clean list, first choice first", () => {
  expect(watchClis(both)).toEqual(both);
  expect(watchClis(["codex", "gpt", "codex"])).toEqual(["codex"]);
  for (const none of [undefined, null, [], "auto", "gpt", {}]) expect(watchClis(none)).toEqual([]);
  // one name, as settings.json held it before the app had the setting: Codex could still fall back to Claude
  expect(watchClis("codex")).toEqual(both);
  expect(watchClis("claude")).toEqual(["claude"]);
});

test("it replaces the lead's own order, for the first run and for the failover", () => {
  expect(allowedClis(slack, cfg(both))).toEqual(both);
  expect(failoverAllowed(slack, cfg(both))("claude")).toBe(true);
  // "Codex only" stays on Codex, though the lead itself may use Claude
  expect(allowedClis(slack, cfg(["codex"]))).toEqual(["codex"]);
  expect(failoverAllowed(slack, cfg(["codex"]))("claude")).toBe(false);
  // not set: the lead's order, as for any other task
  expect(allowedClis(slack, cfg([]))).toEqual(["claude"]);
  expect(cliPolicy(slack, {} as any)).toBeNull();
  // the planner's suggestion never overrules it
  expect(cliHintPatch(slack, cliPolicy(slack, cfg(["codex"])), "claude", ["claude", "codex"])).toEqual({});
});

test("Slack and Discord are set apart, and only their own tasks follow them", () => {
  const c = cfg(["codex"], both);
  expect(allowedClis({ agent: "lead", source: DISCORD_SOURCE }, c)).toEqual(both);
  // the digest too, over a `cli` in its own routine config, and once approved
  expect(allowedClis({ agent: "lead", source: "routine:discord-digest", cli: "claude" }, c)).toEqual(both);
  expect(allowedClis({ agent: "lead", source: "routine:discord-digest", cli: "codex" }, cfg())).toEqual(["codex"]);
  expect(allowedClis({ ...slack, source: "approved:routine:slack-watch" }, c)).toEqual(["codex"]);
  expect(allowedClis({ agent: "lead", source: "owner@chat" }, c)).toEqual(["claude"]);
});

test("a task pinned by the version that copied the CLI onto it follows the setting as it is now", () => {
  expect(allowedClis({ ...slack, cli: "codex" }, cfg(["claude"]))).toEqual(["claude"]);
});

test("a Codex-only task waits when Codex is not there instead of starting on Claude", () => {
  const onlyClaude = (c: string) => c === "claude";
  expect(taskAccount(cfg(["codex"]), slack, onlyClaude)).toBeNull();
  expect(taskAccount(cfg(both), slack, onlyClaude)?.cli).toBe("claude");
});

test("the settings view always reports the order, so the app knows this primary supports it", () => {
  expect(discordRules({}, true).cli).toEqual([]);
  expect(discordRules({ cli: ["codex"] }).cli).toEqual(["codex"]);
  expect(discordRules({ enabled: true }).cli).toBeUndefined(); // a patch leaves it alone
});

test("the app shows a just-saved order, and an old one-name value as the primary reads it", () => {
  const rules = (cli?: string[]) => ({ enabled: true, channels: [], guilds: [], daily_limit: 10, signature: "", ...(cli ? { cli } : {}) });
  const view = (saved: unknown, cli?: string[]): any => ({
    current: { slack: { cli: saved }, discord: { cli: saved } }, options: { clis: [], autonomy: [] },
    effective: { agents: [], autonomy: "assisted", routines: [], max_parallel: 1, slack: { state: "off", rules: rules(cli) }, discord: { state: "off", rules: rules(cli) } },
  });
  for (const id of ["slack", "discord"] as const) {
    expect(settingsShown(view(["codex"], [])).effective[id]!.rules.cli).toEqual(["codex"]);
    expect(settingsShown(view([], ["codex"])).effective[id]!.rules.cli).toEqual([]);
    expect(settingsShown(view("codex", ["codex", "claude"])).effective[id]!.rules.cli).toEqual(["codex", "claude"]);
    expect(settingsShown(view(["codex"])).effective[id]!.rules.cli).toBeUndefined(); // older primary: no row
  }
});
