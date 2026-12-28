import { expect, test } from "bun:test";
import { resolve } from "node:path";

test("closing a task discards only the run that was alive: the run after a reopen reports", () => {
  // A child process isolates module mocks and daemon counters. The tick, the close and the reopen are the real ones.
  const proc = Bun.spawnSync([process.execPath, "--preload", "./test/preload.ts", "--eval", `
    import { mock } from "bun:test";
    import assert from "node:assert/strict";
    import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
    const core = { ...await import("./src/core") };
    const accounts = { ...await import("./src/accounts") };
    const resources = { ...await import("./src/resources") };
    const github = { ...await import("./src/github") };
    const { P, readDoc, writeDoc } = core;
    for (const d of ["agents", "journal", "tasks/inbox", "tasks/waiting", "tasks/active", "tasks/rejected", "fleet/hosts"]) mkdirSync(P(d), { recursive: true });
    mock.module("./src/core", () => ({ ...core, hostName: () => "worker" }));
    const account = { cli: "bun", name: "default", dir: P("account") };
    mock.module("./src/accounts", () => ({ ...accounts, pickAccount: () => account, taskAccount: () => account, pendingLoginIds: () => new Set(), retryLogins: async () => {} }));
    mock.module("./src/resources", () => ({ ...resources, sample: () => ({ loadRatio: 0 }), allowedParallel: () => 3, canRunHeavy: () => true, ensureDisk: async () => {} }));
    mock.module("./src/github", () => ({ ...github, githubStarved: async () => ({ starved: false }) }));
    console.error = () => {};
    const { closeTask, tick } = await import("./src/cli");
    const { reopenTask } = await import("./src/brain");

    // the agent logs its start and runs until the test lets it finish
    const starts = P("starts"), go = P("go");
    const agent = 'const fs = require("node:fs"); fs.appendFileSync(process.argv[1], "x");'
      + 'const t = setInterval(() => { if (!fs.existsSync(process.argv[2])) return; clearInterval(t);'
      + 'console.log("\`\`\`json\\\\n" + JSON.stringify({ status: "done", summary: "agent result" }) + "\\\\n\`\`\`"); }, 20);';
    const cfg = { fleet: { primary: "primary" }, clis: { bun: { command: [process.execPath, "-e", agent, starts, go] } } };
    const file = (dir, id) => P("tasks", dir, id + ".md");
    const add = (dir, id) => writeDoc(file(dir, id), { id, title: "work", agent: "lead", cli: "bun", planned: "yes", created: core.now() }, "work");
    const started = () => existsSync(starts) ? readFileSync(starts, "utf8").length : 0;
    const reset = () => { rmSync(starts, { force: true }); rmSync(go, { force: true }); };
    const until = async (ok) => { for (let i = 0; i < 500 && !ok(); i++) await Bun.sleep(20); assert.ok(ok(), String(ok) + "\\n" + readFileSync(P("journal", core.today() + ".md"), "utf8")); };
    const begin = async (id) => { reset(); add("inbox", id); await tick(cfg, true); await until(() => started() === 1); };
    // one full run; its result must be the one on the task
    const runReopened = async (id) => {
      reset(); writeFileSync(go, "");
      reopenTask(file("done", id), "one more thing");
      // a run that was just stopped may still be ending: the task is picked up once it has
      for (let i = 0; i < 100 && !started(); i++) { await tick(cfg, false); if (!started()) await Bun.sleep(200); }
      assert.equal(started(), 1, id + " agent starts");
      assert.ok(existsSync(file("done", id)), id + ": the reopened run's result was dropped");
      assert.match(readDoc(file("done", id)).body, /agent result/);
      assert.ok(!existsSync(file("active", id)));
    };

    // 1. Cancelling a running task stops its agent and drops its result.
    await begin("T-9601");
    assert.equal(await closeTask("worker", "T-9601"), "cancelled");
    await tick(cfg, false);
    await Bun.sleep(500);
    writeFileSync(go, "");
    await Bun.sleep(500);
    assert.equal(started(), 1);
    assert.ok(existsSync(file("rejected", "T-9601")) && !["active", "inbox", "done", "failed"].some((d) => existsSync(file(d, "T-9601"))));
    assert.doesNotMatch(readDoc(file("rejected", "T-9601")).body, /agent result/);

    // 2. Marked done while it ran, then reopened: the next run counts.
    await begin("T-9602");
    assert.equal(await closeTask("worker", "T-9602", true), "done");
    assert.doesNotMatch(readDoc(file("done", "T-9602")).body, /agent result/);
    await runReopened("T-9602");

    // 3. Marked done while it waited, with no run to stop, then reopened: the next run counts too.
    add("waiting", "T-9603");
    assert.equal(await closeTask("worker", "T-9603", true), "done");
    await runReopened("T-9603");
    process.exit(0);
  `], { cwd: resolve(import.meta.dir, ".."), stdout: "pipe", stderr: "pipe", timeout: 90_000 });
  expect(proc.stderr.toString()).toBe("");
  expect(proc.exitCode).toBe(0);
}, 120_000);
