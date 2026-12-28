import { expect, test } from "bun:test";
import { resolve } from "node:path";

// The owner adds to a task while it runs. A child process isolates the module mocks; the tick, the worker and the writes to
// the task files are the real ones.
const setup = `
  import { mock } from "bun:test";
  import assert from "node:assert/strict";
  import { existsSync, mkdirSync } from "node:fs";
  const core = { ...await import("./src/core") };
  const accounts = { ...await import("./src/accounts") };
  const resources = { ...await import("./src/resources") };
  const github = { ...await import("./src/github") };
  const runner = { ...await import("./src/runner") };
  const { P, readDoc, writeDoc } = core;
  for (const d of ["agents", "journal", "tasks/inbox", "tasks/active", "decisions/closed"]) mkdirSync(P(d), { recursive: true });
  mock.module("./src/core", () => ({ ...core, hostName: () => "worker" }));
  const account = (name) => ({ cli: "bun", name, dir: P("account") });
  let spare = null, onNetworkBlock = () => {}; // the account a failover finds
  mock.module("./src/accounts", () => ({ ...accounts, pickAccount: () => account("one"), taskAccount: () => account("one"), failoverAccount: () => spare,
    reportFailure: async () => {}, reportNetworkBlock: async () => onNetworkBlock(), pendingLoginIds: () => new Set(), retryLogins: async () => {} }));
  mock.module("./src/resources", () => ({ ...resources, sample: () => ({ loadRatio: 0 }), allowedParallel: () => 1, canRunHeavy: () => true, ensureDisk: async () => {} }));
  mock.module("./src/github", () => ({ ...github, githubStarved: async () => ({ starved: false }) }));
  let runs = []; // one step per expected run: what happens while it runs, then its output
  const prompts = [], gates = [];
  mock.module("./src/runner", () => ({ ...runner, runAgent: async (_cli, prompt, _cwd, _cfg, _log, gate) => {
    prompts.push(prompt); gates.push(gate);
    assert.ok(runs.length, "one run too many");
    return runs.shift()();
  } }));
  const { tick } = await import("./src/cli");
  const { addFollowUp, reopenTask } = await import("./src/brain");
  const { amendDecision } = await import("./src/decisions");

  const cfg = { fleet: { primary: "primary" }, clis: { bun: {} } };
  const file = (dir, id) => P("tasks", dir, id + ".md");
  const say = (id, text) => addFollowUp(file("active", id), text, false);
  const count = (s, part) => s.split(part).length - 1;
  const result = (status, summary) => "\`\`\`json\\n" + JSON.stringify({ status, summary }) + "\\n\`\`\`";
  const QUOTA = "You've hit your usage limit";
  const run = async (id, steps, extra = {}) => {
    runs = steps; prompts.length = gates.length = 0;
    writeDoc(file("inbox", id), { id, title: "work", agent: "lead", cli: "bun", planned: "yes", created: core.now(), ...extra }, "the request");
    await tick(cfg, false);
    assert.equal(runs.length, 0, id + ": a run is missing");
  };
  const amend = (id) => { writeDoc(P("decisions", "closed", "D-1.md"), { id: "D-1", task: id, answer: "A" }, "card"); amendDecision("D-1", "do not merge", "owner(chat)"); };
  const requeuedWithMessage = (id) => {
    const { meta, body } = readDoc(file("inbox", id));
    assert.equal(count(body, "> also the docs"), 1, "the message is lost");
    assert.ok(body.startsWith("the request"));
    assert.equal(meta.claimed_by, undefined);
    assert.ok(!existsSync(file("active", id)));
  };
`;

const cases: Record<string, string> = {
  "an account failover starts the next account with the message, and nothing is left to run again for": `
    spare = account("two");
    await run("T-9601", [() => { say("T-9601", "also the docs"); return QUOTA; }, () => result("done", "did both")]);
    assert.equal(count(readDoc(file("done", "T-9601")).body, "> also the docs"), 1);
    assert.equal(count(prompts[1], "> also the docs"), 1, "the second account did not get the message");
    assert.ok(!existsSync(file("inbox", "T-9601")));`,
  "a message to the run after a failover still brings the task back": `
    spare = account("two");
    await run("T-9602", [() => { say("T-9602", "first"); return QUOTA; }, () => { say("T-9602", "second"); return result("done", "did the first"); }]);
    const { body } = readDoc(file("inbox", "T-9602"));
    assert.deepEqual([count(body, "> first"), count(body, "> second")], [1, 1]);
    assert.ok(body.indexOf("did the first") < body.indexOf("> second"), "the second message reads as answered");`,
  "a quota requeue keeps the message": `
    await run("T-9603", [() => { say("T-9603", "also the docs"); return QUOTA; }]);
    requeuedWithMessage("T-9603");`,
  "a stall requeue keeps the message": `
    await run("T-9604", [() => { say("T-9604", "also the docs"); return runner.STALLED + " no output for 20 minutes"; }]);
    requeuedWithMessage("T-9604");
    assert.equal(readDoc(file("inbox", "T-9604")).meta.stalls, "1");`,
  "a changed answer to a card runs the finished task again, without the old approval": `
    let onDisk; // what another run starts from when this one dies
    await run("T-9605", [() => { amend("T-9605"); onDisk = readDoc(file("active", "T-9605")).meta; return result("done", "merged"); }], { gate_override: "D-1" });
    const { meta, body } = readDoc(file("inbox", "T-9605"));
    assert.match(body, /do not merge/);
    assert.deepEqual([gates[0], meta.gate_override], [true, undefined]);
    assert.equal(onDisk.gate_override, undefined);`,
  "a changed answer to a card reaches the next account, without the old approval": `
    spare = account("two");
    await run("T-9606", [() => { amend("T-9606"); return QUOTA; }, () => result("done", "left it open")], { gate_override: "D-1" });
    assert.match(prompts[1], /do not merge/);
    assert.deepEqual(gates, [true, false]);`,
  "a changed answer to a card closes the gate for the checkpoint too, and brings the task back": `
    await run("T-9608", [() => { amend("T-9608"); return "working" + runner.RUN_LIMIT; }, () => result("done", "saved")], { gate_override: "D-1" });
    assert.deepEqual(gates, [true, false]);
    assert.match(readDoc(file("inbox", "T-9608")).body, /do not merge/);`,
  "an automatic retry takes in a message that reached the claim after the result": `
    onNetworkBlock = () => { // sync puts the claim back with the message pushed from another host
      const { meta } = readDoc(file("failed", "T-9609"));
      writeDoc(file("active", "T-9609"), { ...meta, status: undefined }, "the request");
      say("T-9609", "also the docs");
    };
    await run("T-9609", [() => "This model is not currently available in your location"]);
    await Bun.sleep(50); await core.locked(async () => {});
    requeuedWithMessage("T-9609");
    assert.equal(readDoc(file("inbox", "T-9609")).meta.attempt, "2");`,
  "a failed task the owner reopens before its automatic retry keeps the message": `
    onNetworkBlock = () => void core.locked(async () => reopenTask(file("failed", "T-9607"), "try the other way"));
    await run("T-9607", [() => "This model is not currently available in your location"]);
    await Bun.sleep(50); await core.locked(async () => {});
    assert.match(readDoc(file("inbox", "T-9607")).body, /> try the other way/);`,
};

for (const [name, body] of Object.entries(cases)) test(name, () => {
  const proc = Bun.spawnSync([process.execPath, "--preload", "./test/preload.ts", "--eval", `${setup}${body}\n    process.exit(0);`],
    { cwd: resolve(import.meta.dir, ".."), stdout: "pipe", stderr: "pipe", timeout: 90_000 });
  expect(proc.stderr.toString()).toBe("");
  expect(proc.exitCode).toBe(0);
}, 120_000);
