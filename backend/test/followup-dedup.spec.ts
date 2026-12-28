import { expect, test } from "bun:test";
import { appendFileSync } from "node:fs";
import { openFollowups, sameFollowup } from "../src/cli";
import { newTask } from "../src/core";

const open = [
  { id: "T-1", agent: "reviewer", requires: "ios", title: "Check the app on iOS" },
  { id: "T-2", agent: "maintainer", title: "Fix the app" },
];
const retry = { agent: "reviewer", title: "Verify the iPhone app", requires: "ios" };

test("the same device check asked again by a rerun reuses the open followup", () => {
  expect(sameFollowup(open, retry)?.id).toBe("T-1");
  expect(sameFollowup(open, { ...retry, requires: " ios " })?.id).toBe("T-1");
  // Stored with the repo's cli tag appended by newTask.
  const withTool = [{ ...open[0]!, requires: "ios,cli:cargo" }];
  expect(sameFollowup(withTool, { ...retry, requires: "iOS" })?.id).toBe("T-1");
  const onPhoneHost = [{ ...open[0]!, requires: "ios,host:phone" }];
  expect(sameFollowup(onPhoneHost, { ...retry, requires: "host:phone,os:ios" })?.id).toBe("T-1");
});

test("different agent, requirement, or a plain code followup is a new task", () => {
  expect(sameFollowup(open, { ...retry, agent: "maintainer" })).toBeUndefined();
  expect(sameFollowup(open, { ...retry, requires: "os:macos" })).toBeUndefined();
  expect(sameFollowup(open, { ...retry, agent: "maintainer", requires: "" })).toBeUndefined();
});

test("a host pin does not conflate distinct engineering followups", () => {
  const parent = "T-900001";
  const request = {
    agent: "maintainer",
    requires: "host:builder,docker",
    title: "Fix the dashboard\ntotals",
    repo: " acme/dashboard ",
    body: "Compare the daily totals.",
  };
  const id = newTask(request.title, request.body, { ...request, source: `followup:${parent}` });
  const [first] = openFollowups(parent);
  expect(first?.id).toBe(id);
  appendFileSync(first!.path, "\n\n## Run 2026-01-01T00:00:00Z · builder · codex\n**waiting** — waiting for a build\n");
  const children = openFollowups(parent);
  expect(sameFollowup(children, request)?.id).toBe(id);
  expect(sameFollowup(children, { ...request, title: "Backfill archive records" })).toBeUndefined();
  expect(sameFollowup(children, { ...request, repo: "acme/reports" })).toBeUndefined();
  expect(sameFollowup(children, { ...request, body: "Only check the monthly totals." })).toBeUndefined();
});

test("a new task with an explicit host matches an exact repeat on that host", () => {
  const parent = "T-900002";
  const request = { title: "Verify the migration", body: "Check the import.", agent: "maintainer", host: "builder" };
  const id = newTask(request.title, request.body, { ...request, source: `followup:${parent}` });
  const children = openFollowups(parent);
  expect(sameFollowup(children, request)?.id).toBe(id);
  expect(sameFollowup(children, { ...request, host: "other-builder" })).toBeUndefined();
});
