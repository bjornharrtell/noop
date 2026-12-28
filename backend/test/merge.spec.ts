import { describe, expect, test } from "bun:test";
import { agentMergeRepos, mergePrompt, mergeRefusals, parsePrRef, pushCmd, repoFromRemote, type PrState, type WorkflowRun } from "../src/merge";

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
  describe("several runs on one head", () => {
    const job = (run: number, name: string, conclusion: string, status = "COMPLETED") =>
      ({ __typename: "CheckRun", name, status, conclusion, detailsUrl: `https://github.com/huacnlee/omamail/actions/runs/${run}/job/1${run}` });
    const run = (id: number, conclusion: string | null, started: string, o: Partial<WorkflowRun> = {}): WorkflowRun =>
      ({ id, name: "ci", workflow_id: 7, event: "pull_request", status: conclusion ? "completed" : "in_progress", conclusion, run_started_at: `2026-12-26T${started}Z`, ...o });
    const refusals = (statusCheckRollup: PrState["statusCheckRollup"], runs?: WorkflowRun[]) => mergeRefusals(cfg, "huacnlee/omamail", { ...green, statusCheckRollup, runs });
    const old = run(1, "cancelled", "05:22:46");

    test("an older canceled run does not count once a newer one is green", () => {
      const checks = [job(1, "test", "CANCELLED"), job(2, "test", "SUCCESS"), job(2, "emulator", "SKIPPED")];
      expect(refusals(checks, [run(2, "success", "05:24:10"), old])).toEqual([]);
      expect(refusals(checks)).toEqual(["test cancelled"]); // runs unknown: everything counts
    });
    test("nor does its job with an unexpanded name", () => {
      const raw = "github.event_name == 'pull_request' && 'walks' || 'full'";
      expect(refusals([job(1, raw, "CANCELLED"), job(2, "walks", "SUCCESS")], [old, run(2, "success", "05:24:10")])).toEqual([]);
    });
    test("a failed check of an older run counts until the newer run really passes it", () => {
      const was = run(1, "failure", "05:22:46");
      const failed = job(1, "test", "FAILURE");
      // a label event started a run that skips the job
      for (const c of ["skipped", "success"]) {
        const runs = [was, run(2, c, "05:24:10")];
        expect(refusals([failed, job(2, "test", "SKIPPED")], runs)).toEqual(["test failure"]);
        expect(refusals([failed, job(2, "lint", "SUCCESS")], runs)).toEqual(["test failure"]);
      }
      expect(refusals([failed, job(2, "test", "SUCCESS")], [was, run(2, "success", "05:24:10")])).toEqual([]);
    });
    test("a newest run that is canceled, failed or running refuses, whatever the older one says", () => {
      const was = run(1, "success", "05:22:46");
      for (const c of ["cancelled", "failure"])
        expect(refusals([job(1, "test", "SUCCESS"), job(2, "test", c.toUpperCase())], [was, run(2, c, "05:24:10")])).toEqual([`newest run of ci (pull_request) ${c}`, `test ${c}`]);
      expect(refusals([job(1, "test", "SUCCESS"), job(2, "test", "", "IN_PROGRESS")], [was, run(2, null, "05:24:10")])).toContain("test is still running");
      // its jobs are not reported yet
      expect(refusals([job(1, "test", "SUCCESS")], [was, run(2, null, "05:24:10")])).toEqual(["newest run of ci (pull_request) is still running"]);
    });
    test("an older run started again is the newest", () => {
      expect(refusals([job(1, "test", "CANCELLED"), job(2, "test", "SUCCESS")], [run(1, "cancelled", "08:30:05"), run(2, "success", "05:24:10")])).toContain("test cancelled");
    });
    test("another workflow or event does not replace a run", () => {
      const checks = [job(1, "test", "CANCELLED"), job(2, "test", "SUCCESS")];
      expect(refusals(checks, [old, run(2, "success", "05:24:10", { workflow_id: 8 })])).toEqual(["test cancelled"]);
      expect(refusals(checks, [old, run(2, "success", "05:24:10", { event: "push" })])).toEqual(["test cancelled"]);
    });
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
