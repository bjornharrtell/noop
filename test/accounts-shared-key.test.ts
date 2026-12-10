// A subscription parked for login stayed parked after the owner shared a setup-token in Settings → Keys: the shared token
// never touches .credentials.json, so huacnlee-omarchy-lb ran without its subscription for a day and chat reported
// "No Claude account available" as soon as the API key hit its limit (T-12665, 2026-12-02).
import { beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { accounts, pendingLoginIds, reportFailure, sharedKeyId, usable } from "../src/accounts";
import { HOME_DIR, P } from "../src/core";
import { _resetSecretCache, sharedSecrets } from "../src/secrets";

const dir = mkdtempSync(join(tmpdir(), "shared-key-"));
mkdirSync(P("journal"), { recursive: true });
const cfg = { accounts: [{ cli: "claude", name: "shared-sub", dir: join(dir, "shared-sub") }], server: { token: "t" }, cloud: { url: "http://hub.test" } } as any;
const share = async (values: Record<string, string>) => {
  _resetSecretCache();
  await sharedSecrets(cfg, (async () => Response.json({ values })) as any);
};
const STATE = join(HOME_DIR, "accounts", "state.json");
const park = (st: object) => {
  const s = existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : { accounts: {}, seq: 0 };
  s.accounts["claude-shared-sub"] = st;
  mkdirSync(join(HOME_DIR, "accounts"), { recursive: true });
  writeFileSync(STATE, JSON.stringify(s));
};

beforeEach(() => _resetSecretCache());

test("a login flag from before a shared token was added clears once the token is there", async () => {
  park({ needs_login: true, login_fails: 7 });
  const [a] = accounts(cfg, "claude");
  await share({});
  expect(usable(a)).toBe(false);
  await share({ CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat-new" });
  expect(usable(a)).toBe(true);
  expect(usable(a)).toBe(true); // cleared for good, not just once
});

test("a rejected shared token parks the account without a login, until the token is replaced", async () => {
  await share({ CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat-old" });
  const [a] = accounts(cfg, "claude");
  await reportFailure(a, "auth", "OAuth token has expired", cfg);
  expect(pendingLoginIds().size).toBe(0);
  expect(usable(a)).toBe(false);
  await share({ CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat-fresh" });
  expect(usable(a)).toBe(true);
});

test("a limit on one shared API key does not outlive the key", async () => {
  const api = { cli: "claude", name: "shared-sub", dir: "", auth: "api" as const };
  await share({ ANTHROPIC_API_KEY: "k1" });
  park({ cooldown_until: new Date(Date.now() + 3600_000).toISOString(), key: sharedKeyId(api) });
  expect(usable(api)).toBe(false);
  await share({ ANTHROPIC_API_KEY: "k2" });
  expect(usable(api)).toBe(true);
});

test("the fingerprint never carries the secret", () => {
  const a = { cli: "claude", name: "x", dir: "" };
  const id = sharedKeyId(a, { CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat-secret" });
  expect(id).not.toBe("");
  expect(id).not.toContain("secret");
  expect(sharedKeyId(a, {})).toBe("");
});

import { byPriority } from "../src/accounts";
import { accountPrefsPatch } from "../src/server";
test("accounts are ordered by owner priority, then subscriptions before API keys", () => {
  const list = [
    { cli: "claude", name: "default", dir: "", auth: "oauth" as const },
    { cli: "claude", name: "api", dir: "", auth: "api" as const },
    { cli: "claude", name: "work", dir: "", auth: "oauth" as const, shared: "WORK" },
  ];
  expect(byPriority(list, {}).map((a) => a.name)).toEqual(["default", "work", "api"]);
  expect(byPriority(list, { claude_accounts: { work: { priority: 5 } } }).map((a) => a.name)).toEqual(["work", "default", "api"]);
  expect(byPriority(list, { claude_accounts: { api: { priority: 1 } } }).map((a) => a.name)).toEqual(["api", "default", "work"]);
  // Codex accounts take their priority from "codex.<name>", never from a Claude account's same name
  const codex = [{ cli: "codex", name: "default", dir: "" }, { cli: "codex", name: "work", dir: "/x" }] as any;
  expect(byPriority(codex, { claude_accounts: { "codex.work": { priority: 2 }, default: { priority: 9 } } }).map((a: any) => a.name)).toEqual(["work", "default"]);
});
test("account prefs are sanitized", () => {
  expect(accountPrefsPatch({ work: { label: "  Work  ", priority: 300 }, "Bad Name": { label: "x" }, api: { priority: null } }))
    .toEqual({ work: { label: "Work", priority: 99 }, api: { priority: 0 } });
  // the on/off switch is a boolean or nothing, and saving only it leaves the label and priority alone
  expect(accountPrefsPatch({ work: { enabled: false }, api: { enabled: "no" } })).toEqual({ work: { enabled: false }, api: {} });
});
