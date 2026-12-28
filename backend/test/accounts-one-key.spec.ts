// One Claude API account holds one API key and one host (owner, T-13927, 2026-12-07); another key is another account.
// Noop 1.2.11 (#587) could store extra keys as numbered siblings, and an account may be left with only those.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { accountEnv, accounts, sharedKeyId, sharedValue } from "../src/accounts";
import { HOME_DIR, P } from "../src/core";
import { _resetSecretCache, sharedSecrets } from "../src/secrets";

mkdtempSync(join(tmpdir(), "one-key-"));
mkdirSync(P("journal"), { recursive: true });
const cfg = { server: { token: "t" }, cloud: { url: "http://hub.test" }, accounts: [], clis: { preference: ["claude"] } } as any;
const share = async (values: Record<string, string>) => {
  _resetSecretCache();
  await sharedSecrets(cfg, (async () => Response.json({ values })) as any);
};
const named = (n: string) => accounts(cfg, "claude").filter((a) => a.name === n);

beforeEach(() => { _resetSecretCache(); rmSync(join(HOME_DIR, "accounts", "state.json"), { force: true }); });
// The cache is module state shared by every test file in the run; leave it empty for the next file.
afterEach(() => _resetSecretCache());

test("the plain name wins; else the lowest-numbered leftover stands in", () => {
  expect(sharedValue({ K: "a", K_2: "b" }, "K")).toBe("a");
  expect(sharedValue({ K_3: "c", K_2: "b" }, "K")).toBe("b");
  expect(sharedValue({ K_2: "", K_10: "d", K_X: "y" }, "K")).toBe("d");
  expect(sharedValue({ OTHER: "x" }, "K")).toBe("");
});

test("an account with several keys runs as one account on its first key", async () => {
  await share({ CLAUDE_ACCOUNT_GW_API_KEY: "k1", CLAUDE_ACCOUNT_GW_API_KEY_2: "k2", CLAUDE_ACCOUNT_GW_BASE_URL: "https://a.example", CLAUDE_ACCOUNT_GW_BASE_URL_2: "https://b.example" });
  const list = named("gw");
  expect(list.length).toBe(1);
  expect(accountEnv(list[0])).toMatchObject({ ANTHROPIC_API_KEY: "k1", ANTHROPIC_BASE_URL: "https://a.example" });
});

test("an account left with only a numbered key still runs on it", async () => {
  // what Settings held on 2026-12-07: CLAUDE_ACCOUNT_CLAUDE_API_SE_API_KEY_2 and _BASE_URL, no plain _API_KEY
  await share({ CLAUDE_ACCOUNT_CLAUDE_API_SE_API_KEY_2: "k2", CLAUDE_ACCOUNT_CLAUDE_API_SE_BASE_URL: "https://gw.example" });
  const [a] = named("claude_api_se");
  expect(a).toMatchObject({ auth: "api", shared: "CLAUDE_API_SE" });
  expect(accountEnv(a)).toMatchObject({ NOOP_CLAUDE_AUTH: "api", ANTHROPIC_API_KEY: "k2", ANTHROPIC_BASE_URL: "https://gw.example" });
  expect(sharedKeyId(a)).toBe(Bun.hash("k2").toString(36));
});

test("a numbered token is not a subscription account", async () => {
  await share({ CLAUDE_ACCOUNT_X_TOKEN_2: "t2" });
  expect(named("x")).toEqual([]);
});

test("the team key falls back to a numbered leftover too", async () => {
  await share({ CLAUDE_CODE_OAUTH_TOKEN: "o", ANTHROPIC_API_KEY_2: "team2" });
  const api = accounts(cfg, "claude").find((a) => a.name === "api");
  expect(api && accountEnv(api).ANTHROPIC_API_KEY).toBe("team2");
});
