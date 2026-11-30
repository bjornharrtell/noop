import { expect, test } from "bun:test";
import { applyMode, namedAccounts, namedEnv, resetTime, type Account } from "../src/accounts";

test("a weekly limit's dated reset is honoured, not a 1h cooldown", () => {
  const now = new Date(2026, 10, 30, 10, 35);
  const d = resetTime("You've hit your weekly limit · resets Dec 1, 4pm (Asia/Singapore)", now);
  expect([d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()]).toEqual([11, 1, 16, 2]);
});

test("a short reset hint still works", () => {
  const d = resetTime("try again in 2h 13m");
  expect(d.getTime() - Date.now()).toBeGreaterThan(2 * 3600_000);
});

const sub: Account = { cli: "claude", name: "default", dir: "", default: true, auth: "oauth" };
const api: Account = { cli: "claude", name: "api", dir: "", default: true, auth: "api" };
const work: Account = { cli: "claude", name: "work", dir: "", default: true, auth: "api", shared: "WORK" };

test("the owner's pin keeps only that kind or that account", () => {
  expect(applyMode([sub, api, work], "auto")).toHaveLength(3);
  expect(applyMode([sub, api, work], "api").map((a) => a.name)).toEqual(["api", "work"]);
  expect(applyMode([sub, api, work], "oauth").map((a) => a.name)).toEqual(["default"]);
  expect(applyMode([sub, api, work], "work").map((a) => a.name)).toEqual(["work"]);
  // a pin naming an account that is gone does not leave the machine with nothing
  expect(applyMode([sub, api], "gone")).toHaveLength(2);
});

test("named accounts come from the shared keys and run with only their own credentials", () => {
  const shared = { CLAUDE_ACCOUNT_WORK_API_KEY: "k1", CLAUDE_ACCOUNT_WORK_BASE_URL: "https://gw.example", CLAUDE_ACCOUNT_ME_TOKEN: "sk-ant-oat-x", OTHER: "y" };
  const list = namedAccounts(shared);
  expect(list.map((a) => [a.name, a.auth])).toEqual([["me", "oauth"], ["work", "api"]]);
  expect(namedEnv(list[1], shared)).toMatchObject({ ANTHROPIC_API_KEY: "k1", ANTHROPIC_BASE_URL: "https://gw.example", CLAUDE_CODE_OAUTH_TOKEN: "" });
  expect(namedEnv(list[0], shared)).toMatchObject({ CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat-x", ANTHROPIC_API_KEY: "" });
});
