import { describe, expect, test } from "bun:test";
import { agentMergeRepos, mergePrompt, mergeRefusals, parsePrRef, pushCmd, repoFromRemote, type PrState } from "../src/merge";

const cfg = { gates: { agent_merge: ["huacnlee/omamail", "Huacnlee/Noop"] } };
const green: PrState = {
  state: "OPEN", isDraft: false, mergeable: "MERGEABLE", reviewDecision: null, headRefOid: "abc123def",
  statusCheckRollup: [
    { __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS" },
    { __typename: "CheckRun", name: "lint", status: "COMPLETED", conclusion: "SKIPPED" },
    { __typename: "StatusContext", context: "ci/legacy", state: "SUCCESS" },
  ],
};

describe("parsePrRef", () => {
  test("url, short form and number with repo", () => {
    expect(parsePrRef("https://github.com/huacnlee/omamail/pull/601")).toEqual({ repo: "huacnlee/omamail", number: 601 });
    expect(parsePrRef("huacnlee/noop#525")).toEqual({ repo: "huacnlee/noop", number: 525 });
    expect(parsePrRef("12", "longbridge/nsh")).toEqual({ repo: "longbridge/nsh", number: 12 });
    expect(parsePrRef("12")).toBeNull();
  });
});

describe("mergeRefusals", () => {
  test("listed repo with green CI is allowed, case-insensitively", () => {
    expect(mergeRefusals(cfg, "huacnlee/omamail", green)).toEqual([]);
    expect(mergeRefusals(cfg, "huacnlee/noop", green)).toEqual([]);
  });
  test("unlisted repos stay with the owner", () => {
    expect(mergeRefusals(cfg, "longbridge/nsh", green)[0]).toContain("not in [gates] agent_merge");
    expect(mergeRefusals({}, "huacnlee/omamail", green)[0]).toContain("empty");
    expect(mergeRefusals({ gates: { agent_merge: "huacnlee/omamail" } }, "huacnlee/omamail", green)).toEqual([]);
  });
  test("pending, failed or missing CI is refused", () => {
    const pending = { ...green, statusCheckRollup: [{ __typename: "CheckRun", name: "test", status: "IN_PROGRESS", conclusion: "" }] };
    expect(mergeRefusals(cfg, "huacnlee/omamail", pending)).toEqual(["test is still running"]);
    const failed = { ...green, statusCheckRollup: [{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "FAILURE" }] };
    expect(mergeRefusals(cfg, "huacnlee/omamail", failed)).toEqual(["test failure"]);
    const status = { ...green, statusCheckRollup: [{ __typename: "StatusContext", context: "ci", state: "PENDING" }] };
    expect(mergeRefusals(cfg, "huacnlee/omamail", status)).toEqual(["ci is still running"]);
    expect(mergeRefusals(cfg, "huacnlee/omamail", { ...green, statusCheckRollup: [] })[0]).toContain("no CI checks");
    expect(mergeRefusals(cfg, "huacnlee/omamail", { ...green, mergeStateStatus: "BLOCKED" })[0]).toContain("branch protection");
  });
  test("closed, draft, conflicting or changes-requested PRs are refused", () => {
    const bad = { ...green, state: "MERGED", isDraft: true, mergeable: "CONFLICTING", reviewDecision: "CHANGES_REQUESTED" };
    expect(mergeRefusals(cfg, "huacnlee/omamail", bad)).toHaveLength(4);
  });
});

test("prompt names the repos only when some are listed", () => {
  expect(mergePrompt({})).toBe("");
  expect(mergePrompt(cfg)).toContain("noop pr merge");
  expect(mergePrompt(cfg)).toContain("huacnlee/noop");
});

describe("direct_push", () => {
  const docs = { gates: { agent_merge: ["huacnlee/noop"], direct_push: ["Longbridge/nsh-docs"] } };
  test("direct_push repos merge without CI, others still need it", () => {
    expect(agentMergeRepos(docs)).toEqual(["huacnlee/noop", "longbridge/nsh-docs"]);
    expect(mergeRefusals(docs, "longbridge/nsh-docs", { ...green, statusCheckRollup: [] })).toEqual([]);
    expect(mergeRefusals(docs, "huacnlee/noop", { ...green, statusCheckRollup: [] })[0]).toContain("no CI checks");
    expect(mergeRefusals(docs, "longbridge/nsh-docs", { ...green, statusCheckRollup: [], mergeable: "CONFLICTING" })).toEqual(["PR has merge conflicts"]);
  });
  test("repoFromRemote reads https and ssh urls", () => {
    expect(repoFromRemote("https://github.com/longbridge/nsh-docs.git\n")).toBe("longbridge/nsh-docs");
    expect(repoFromRemote("git@github.com:longbridge/nsh-docs.git")).toBe("longbridge/nsh-docs");
    expect(repoFromRemote("https://github.com/longbridge/nsh-docs")).toBe("longbridge/nsh-docs");
    expect(repoFromRemote("https://example.com/x/y")).toBeNull();
    expect(repoFromRemote("https://evil.example/github.com/longbridge/nsh-docs")).toBeNull();
  });
  test("noop push refuses repos outside direct_push", async () => {
    const dir = `${require("os").tmpdir()}/noop-push-${process.pid}`;
    Bun.spawnSync(["git", "init", "-q", dir]);
    Bun.spawnSync(["git", "-C", dir, "remote", "add", "origin", "https://github.com/longbridge/nsh.git"]);
    await expect(pushCmd(docs, dir, { dryRun: true })).rejects.toThrow("not in [gates] direct_push");
    Bun.spawnSync(["git", "-C", dir, "remote", "set-url", "origin", "git@github.com:longbridge/nsh-docs.git"]);
    expect(await pushCmd(docs, dir, { dryRun: true })).toContain("allowed");
    Bun.spawnSync(["git", "-C", dir, "config", "remote.origin.pushurl", "git@github.com:longbridge/nsh.git"]);
    await expect(pushCmd(docs, dir, { dryRun: true })).rejects.toThrow("not in [gates] direct_push");
    require("fs").rmSync(dir, { recursive: true, force: true });
  });
  test("prompt explains noop push for direct_push repos", () => {
    expect(mergePrompt(docs)).toContain("noop push");
    expect(mergePrompt({ gates: { direct_push: ["longbridge/nsh-docs"] } })).toContain("longbridge/nsh-docs");
  });
});
