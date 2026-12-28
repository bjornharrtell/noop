import { expect, test } from "bun:test";
import { resolve } from "node:path";

test("a task requeued by a host that wrongly thinks this one is offline keeps its one run", () => {
  // A child process isolates module mocks and daemon counters. The tick, the reaper and the worker are the real ones.
  const proc = Bun.spawnSync([process.execPath, "--preload", "./test/preload.ts", "--eval", `
    import { mock } from "bun:test";
    import assert from "node:assert/strict";
    import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
    const core = { ...await import("./src/core") };
    const accounts = { ...await import("./src/accounts") };
    const resources = { ...await import("./src/resources") };
    const github = { ...await import("./src/github") };
    const { P, readDoc, writeDoc } = core;
    for (const d of ["agents", "journal", "tasks/inbox", "tasks/active", "tasks/rejected", "fleet/hosts"]) mkdirSync(P(d), { recursive: true });
    mock.module("./src/core", () => ({ ...core, hostName: () => "worker" }));
    const account = { cli: "bun", name: "default", dir: P("account") };
    mock.module("./src/accounts", () => ({ ...accounts, pickAccount: () => account, taskAccount: () => account, pendingLoginIds: () => new Set(), retryLogins: async () => {} }));
    mock.module("./src/resources", () => ({ ...resources, sample: () => ({ loadRatio: 0 }), allowedParallel: () => 3, canRunHeavy: () => true, ensureDisk: async () => {} }));
    mock.module("./src/github", () => ({ ...github, githubStarved: async () => ({ starved: false }) }));
    console.error = () => {};
    const { reapStale, tick } = await import("./src/cli");

    // the agent logs its start and runs until the test lets it finish
    const starts = P("starts"), go = P("go");
    const agent = 'const fs = require("node:fs"); fs.appendFileSync(process.argv[1], "x");'
      + 'const t = setInterval(() => { if (!fs.existsSync(process.argv[2])) return; clearInterval(t);'
      + 'console.log("\`\`\`json\\\\n" + JSON.stringify({ status: "done", summary: "finished once" }) + "\\\\n\`\`\`"); }, 20);';
    const cfg = { fleet: { primary: "primary", reap_after_minutes: 0 }, clis: { bun: { command: [process.execPath, "-e", agent, starts, go] } } };
    const file = (dir, id) => P("tasks", dir, id + ".md");
    const until = async (ok) => { for (let i = 0; i < 500 && !ok(); i++) await Bun.sleep(20); assert.ok(ok(), String(ok) + "\\n" + readFileSync(P("journal", core.today() + ".md"), "utf8")); };
    const started = () => existsSync(starts) ? readFileSync(starts, "utf8").length : 0;
    const begin = async (id) => {
      rmSync(starts, { force: true }); rmSync(go, { force: true });
      writeDoc(file("inbox", id), { id, title: "work", agent: "lead", cli: "bun", planned: "yes", created: core.now() }, "work");
      await tick(cfg, true);
      await until(() => started() === 1);
      return readDoc(file("active", id)).meta;
    };
    // the primary has not heard from this host for half an hour (reap_after_minutes 0 stands in for the task's age)
    const requeue = async (id) => {
      await Bun.sleep(1100); // timestamps have whole seconds
      writeFileSync(P("fleet", "hosts", "worker.json"), JSON.stringify({ host: "worker", caps: [], seen: new Date(Date.now() - 1_800_000).toISOString() }));
      reapStale(cfg, "primary");
      assert.ok(existsSync(file("inbox", id)) && !existsSync(file("active", id)));
    };

    // 1. The next tick starts nothing and restores the claim as it was.
    const claim = await begin("T-9501");
    await requeue("T-9501");
    await tick(cfg, true);
    await Bun.sleep(1500); // long enough for a second agent to start
    assert.equal(started(), 1, "second run started");
    assert.ok(!existsSync(file("inbox", "T-9501")));
    const back = readDoc(file("active", "T-9501")).meta;
    assert.deepEqual([back.claimed_by, back.started, back.requeued, back.requeue_note], ["worker", claim.started, undefined, undefined]);
    writeFileSync(go, "");
    await until(() => existsSync(file("done", "T-9501")));
    assert.ok(!existsSync(file("active", "T-9501")));

    // 2. The run finishes before any tick sees the requeue: its result counts and nothing is left to run again.
    await begin("T-9502");
    await requeue("T-9502");
    writeFileSync(go, "");
    await until(() => existsSync(file("done", "T-9502")));
    assert.ok(!existsSync(file("inbox", "T-9502")), "left in the queue");

    // 3. Another host claimed the requeued copy first: this run's result is dropped, that claim stays.
    await begin("T-9503");
    await requeue("T-9503");
    const { meta, body } = readDoc(file("inbox", "T-9503"));
    writeDoc(file("active", "T-9503"), { ...meta, claimed_by: "other", started: core.now() }, body);
    rmSync(file("inbox", "T-9503"));
    writeFileSync(go, "");
    await until(() => /T-9503.*(dropped|不采用)/.test(readFileSync(P("journal", core.today() + ".md"), "utf8")));
    assert.ok(!existsSync(file("done", "T-9503")));
    assert.equal(readDoc(file("active", "T-9503")).meta.claimed_by, "other");
    rmSync(file("active", "T-9503"));

    // 4. That other run gave the task back (stall, answered card): its copy stays queued and this run's result is dropped.
    await begin("T-9504");
    await requeue("T-9504");
    const copy = readDoc(file("inbox", "T-9504"));
    writeDoc(file("inbox", "T-9504"), { ...copy.meta, started: core.now() }, copy.body + "\\n\\nanswer");
    writeFileSync(go, "");
    await until(() => /T-9504.*(dropped|不采用)/.test(readFileSync(P("journal", core.today() + ".md"), "utf8")));
    assert.ok(!existsSync(file("done", "T-9504")));
    assert.match(readDoc(file("inbox", "T-9504")).body, /answer/);
    rmSync(file("inbox", "T-9504"));

    // The owner cancelled the requeued copy: the late result does not bring the task back.
    await begin("T-9507");
    await requeue("T-9507");
    const gone = readDoc(file("inbox", "T-9507"));
    writeDoc(file("rejected", "T-9507"), gone.meta, gone.body);
    rmSync(file("inbox", "T-9507"));
    writeFileSync(go, "");
    await until(() => /T-9507.*(dropped|不采用)/.test(readFileSync(P("journal", core.today() + ".md"), "utf8")));
    assert.ok(!existsSync(file("done", "T-9507")));

    // 5. The run reported while cut off from the Hub and the requeue arrives after that: it is not run again, unless the
    // owner added to the queued copy.
    await begin("T-9505");
    const mid = readDoc(file("active", "T-9505"));
    writeFileSync(go, "");
    await until(() => existsSync(file("done", "T-9505")));
    const late = { ...mid.meta, claimed_by: undefined, requeued: new Date(Date.now() + 60_000).toISOString() };
    writeDoc(file("inbox", "T-9505"), late, mid.body);
    await tick(cfg, false);
    assert.ok(!existsSync(file("inbox", "T-9505")));
    assert.equal(started(), 1, "finished run started again");
    writeDoc(file("inbox", "T-9505"), late, mid.body + "\\n\\n## Owner follow-up\\nmore");
    await tick(cfg, false);
    assert.equal(started(), 2, "the owner's addition was lost");

    // 6. A primary that cannot sync knows nothing about the other hosts: it requeues none of their tasks.
    const sync = await import("./src/sync");
    writeDoc(file("active", "T-9506"), { id: "T-9506", title: "elsewhere", claimed_by: "other", started: "2026-01-01T00:00:00Z" }, "work");
    sync.setTransport(async () => null);
    await tick({ ...cfg, fleet: { ...cfg.fleet, primary: "worker" }, supervisor: { enabled: false }, idle: { enabled: false } }, false);
    assert.ok(existsSync(file("active", "T-9506")), "requeued without a sync");
    process.exit(0);
  `], { cwd: resolve(import.meta.dir, ".."), stdout: "pipe", stderr: "pipe", timeout: 90_000 });
  expect(proc.stderr.toString()).toBe("");
  expect(proc.exitCode).toBe(0);
}, 120_000);
